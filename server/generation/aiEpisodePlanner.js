"use strict";

const { stripMarkdownFence } = require("./providerAdapter");
const { normalizeEpisodeInputRequest } = require("./episodeInputContract");
const { validateEpisodePlan } = require("./episodePlanContract");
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

    // (2) Build the prompt. A thrown builder is treated as a sanitized failure.
    let prompt;
    try {
      prompt = promptBuilder(normalizedRequest);
    } catch (_error) {
      return failure([AI_EPISODE_PLANNER_ERROR_CODES.REQUEST_INVALID]);
    }

    // (3) Call the provider exactly once. No retries, no repair, no fallback.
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

    // (4) Reject empty provider output.
    const rawOutput = typeof providerResult.rawOutput === "string" ? providerResult.rawOutput : "";
    if (!rawOutput.trim()) {
      return failure([AI_EPISODE_PLANNER_ERROR_CODES.RESPONSE_EMPTY]);
    }

    // (5) Strip only a single outer markdown fence. No broad extraction or repair.
    const stripped = stripMarkdownFence(rawOutput);

    // (6) Parse JSON exactly once.
    let parsedPlan;
    try {
      parsedPlan = JSON.parse(stripped);
    } catch (_error) {
      return failure([AI_EPISODE_PLANNER_ERROR_CODES.RESPONSE_INVALID_JSON]);
    }

    // (7) Validate against the strict local contract. No coercion. A thrown
    // validator must never leak its exception message or stack.
    let validation;
    try {
      validation = validatePlan(parsedPlan);
    } catch (_error) {
      return failure([AI_EPISODE_PLANNER_ERROR_CODES.PLAN_INVALID]);
    }
    if (!validation || validation.ok !== true) {
      return failure([
        AI_EPISODE_PLANNER_ERROR_CODES.PLAN_INVALID,
        ...((validation && validation.errorCodes) || [])
      ]);
    }
    const validatedPlan = validation.plan;

    // (8) Bind the validated plan to the normalized request.
    if (validatedPlan.requestedPracticeFormat !== normalizedRequest.practiceFormat) {
      return failure([AI_EPISODE_PLANNER_ERROR_CODES.REQUEST_PLAN_MISMATCH]);
    }

    // (9) Success.
    return { ok: true, plan: validatedPlan };
  }

  return { planEpisode };
}

module.exports = {
  createAiEpisodePlanner,
  AI_EPISODE_PLANNER_ERROR_CODES
};
