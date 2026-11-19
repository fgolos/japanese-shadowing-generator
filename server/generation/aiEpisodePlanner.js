"use strict";

const { stripMarkdownFence } = require("./providerAdapter");
const { normalizeEpisodeInputRequest } = require("./episodeInputContract");
const { validateEpisodePlan } = require("./episodePlanContract");
const { AUTO_PRACTICE_FORMAT, isAutoSelectableFormat } = require("./episodePracticeFormatRegistry");
const { buildEpisodePlannerPrompt } = require("./episodePlannerPromptBuilder");
const { createEpisodePlannerProviderAdapter } = require("./episodePlannerProviderAdapter");
const { sanitizeErrorCodes } = require("./plannedOrchestrationErrorSanitizer");

const AI_EPISODE_PLANNER_ERROR_CODES = Object.freeze({
  REQUEST_INVALID: "AI_EPISODE_PLANNER_REQUEST_INVALID",
  PROVIDER_FAILED: "AI_EPISODE_PLANNER_PROVIDER_FAILED",
  PROVIDER_THROWN: "AI_EPISODE_PLANNER_PROVIDER_THROWN",
  RESPONSE_EMPTY: "AI_EPISODE_PLANNER_RESPONSE_EMPTY",
  RESPONSE_INVALID_JSON: "AI_EPISODE_PLANNER_RESPONSE_INVALID_JSON",
  PLAN_INVALID: "AI_EPISODE_PLANNER_PLAN_INVALID",
  REQUEST_PLAN_MISMATCH: "AI_EPISODE_PLANNER_REQUEST_PLAN_MISMATCH"
});

const PLANNER_USER_MESSAGE = "Episode planning failed.";

// A plan the model gets wrong is asked for again, with the validator's findings,
// up to this many provider calls in total. A provider failure (transport,
// timeout, configuration) is never retried here.
const DEFAULT_MAX_ATTEMPTS = 3;

function resolveMaxAttempts(env) {
  const parsed = Number(env && env.EPISODE_PLANNER_MAX_ATTEMPTS);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : DEFAULT_MAX_ATTEMPTS;
}

const UNUSABLE_ANSWER_PROBLEM =
  "The answer was not a single JSON object. Return only the episode_plan_v1 JSON object, "
  + "with no text before or after it.";

function failure(codes) {
  // The error-code channel is the only failure detail exposed. Every code is
  // reduced to a clean identifier so raw provider output, prompts, source text,
  // image data URLs, or messages can never ride along inside the failure.
  return {
    ok: false,
    errorCodes: sanitizeErrorCodes(codes),
    userMessage: PLANNER_USER_MESSAGE
  };
}

function createAiEpisodePlanner(env, options) {
  const settings = options && typeof options === "object" ? options : {};
  const provider =
    settings.provider && typeof settings.provider.generateEpisodePlan === "function"
      ? settings.provider
      : createEpisodePlannerProviderAdapter(env);
  const promptBuilder =
    typeof settings.promptBuilder === "function" ? settings.promptBuilder : buildEpisodePlannerPrompt;
  const normalizeRequest =
    typeof settings.normalizeRequest === "function" ? settings.normalizeRequest : normalizeEpisodeInputRequest;
  const validatePlan =
    typeof settings.validatePlan === "function" ? settings.validatePlan : validateEpisodePlan;
  const maxAttempts = resolveMaxAttempts(env);

  // Turn one raw provider answer into a validated plan, or into the failure
  // codes plus the sentences that tell the model what to correct. Nothing is
  // repaired or extracted locally: an answer is either accepted as written or
  // rejected.
  function interpretAnswer(rawOutput, normalizedRequest) {
    // Reject empty provider output.
    if (!rawOutput.trim()) {
      return {
        ok: false,
        errorCodes: [AI_EPISODE_PLANNER_ERROR_CODES.RESPONSE_EMPTY],
        problems: ["The answer was empty.", UNUSABLE_ANSWER_PROBLEM]
      };
    }

    // Strip only a single outer markdown fence, then parse JSON exactly once.
    let parsedPlan;
    try {
      parsedPlan = JSON.parse(stripMarkdownFence(rawOutput));
    } catch (_error) {
      return {
        ok: false,
        errorCodes: [AI_EPISODE_PLANNER_ERROR_CODES.RESPONSE_INVALID_JSON],
        problems: [UNUSABLE_ANSWER_PROBLEM]
      };
    }

    // Validate against the strict local contract. No coercion. A thrown
    // validator must never leak its exception message or stack. It is a defect
    // in the application, not in the answer, so asking again cannot help.
    let validation;
    try {
      validation = validatePlan(parsedPlan);
    } catch (_error) {
      return {
        ok: false,
        final: true,
        errorCodes: [AI_EPISODE_PLANNER_ERROR_CODES.PLAN_INVALID]
      };
    }
    if (!validation || validation.ok !== true) {
      const described = validation && Array.isArray(validation.problems) && validation.problems.length > 0
        ? validation.problems
        : [validation && typeof validation.userMessage === "string" && validation.userMessage
          ? validation.userMessage
          : "The plan does not match the episode_plan_v1 schema."];
      return {
        ok: false,
        errorCodes: [
          AI_EPISODE_PLANNER_ERROR_CODES.PLAN_INVALID,
          ...((validation && validation.errorCodes) || []),
          ...((validation && validation.reasonCodes) || [])
        ],
        problems: described
      };
    }

    // Bind the validated plan to the normalized request.
    if (validation.plan.requestedPracticeFormat !== normalizedRequest.practiceFormat) {
      return {
        ok: false,
        errorCodes: [AI_EPISODE_PLANNER_ERROR_CODES.REQUEST_PLAN_MISMATCH],
        problems: [
          `requestedPracticeFormat must be exactly "${normalizedRequest.practiceFormat}", `
            + "the value given at the top of this request."
        ]
      };
    }

    // Product policy belongs to the AI Auto boundary, not to the shared
    // historical plan contract used by explicit legacy/evaluation fixtures.
    // The live planner must never turn an Auto request into a retired format.
    if (normalizedRequest.practiceFormat === AUTO_PRACTICE_FORMAT
      && !isAutoSelectableFormat(validation.plan.selectedPracticeFormat)) {
      return {
        ok: false,
        errorCodes: [AI_EPISODE_PLANNER_ERROR_CODES.PLAN_INVALID],
        problems: ["Automatic selection must use one of the four learner-approved formats."]
      };
    }

    return { ok: true, plan: validation.plan };
  }

  async function planEpisode(request) {
    // (1) Normalize and validate the request. Use only the normalized output.
    // A thrown normalizer must never expose its exception (it may echo raw
    // input) and must stop before the provider is ever called.
    let normalization;
    try {
      normalization = normalizeRequest(request);
    } catch (_error) {
      return failure([AI_EPISODE_PLANNER_ERROR_CODES.REQUEST_INVALID]);
    }
    if (!normalization || normalization.ok !== true) {
      return failure([
        AI_EPISODE_PLANNER_ERROR_CODES.REQUEST_INVALID,
        ...((normalization && normalization.errorCodes) || [])
      ]);
    }
    const normalizedRequest = normalization.normalizedRequest;

    let rejection = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      // (2) Build the prompt. After a rejected answer it also carries what the
      // validator found. A thrown builder is treated as a sanitized failure.
      let prompt;
      try {
        prompt = rejection
          ? promptBuilder(normalizedRequest, { rejectedPlanProblems: rejection.problems })
          : promptBuilder(normalizedRequest);
      } catch (_error) {
        return failure([AI_EPISODE_PLANNER_ERROR_CODES.REQUEST_INVALID]);
      }

      // (3) Call the provider once per attempt. A provider failure ends
      // planning: only a rejected answer is asked for again.
      let providerResult;
      try {
        providerResult = await provider.generateEpisodePlan({
          systemPrompt: prompt.systemPrompt,
          userPrompt: prompt.userPrompt,
          images: normalizedRequest.input.images,
          practiceLength: normalizedRequest.practiceLength
        });
      } catch (_error) {
        return failure([AI_EPISODE_PLANNER_ERROR_CODES.PROVIDER_THROWN]);
      }

      if (!providerResult || providerResult.ok !== true) {
        return failure([
          AI_EPISODE_PLANNER_ERROR_CODES.PROVIDER_FAILED,
          ...((providerResult && providerResult.errorCodes) || [])
        ]);
      }

      // (4) Accept the answer as written, or reject it and ask again.
      const rawOutput = typeof providerResult.rawOutput === "string" ? providerResult.rawOutput : "";
      const interpreted = interpretAnswer(rawOutput, normalizedRequest);
      if (interpreted.ok) {
        return { ok: true, plan: interpreted.plan };
      }
      rejection = interpreted;
      if (interpreted.final) {
        break;
      }
    }

    // (5) No answer was accepted: report the last rejection.
    return failure(rejection.errorCodes);
  }

  return { planEpisode };
}

module.exports = {
  createAiEpisodePlanner,
  AI_EPISODE_PLANNER_ERROR_CODES
};
