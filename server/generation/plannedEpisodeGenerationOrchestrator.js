"use strict";

// Planner-aware episode generation orchestrator (Phase 2B).
//
// This module wires the planner architecture to the finalized generation
// pipeline through a strict, deterministic stage sequence:
//
//   input_validation -> planning -> plan_validation -> adaptation
//     -> planned_input_validation -> execution
//
// HARD RULES:
// - Every dependency (planner, executor, and the validation/adaptation helpers)
//   is injected so it can be tested in isolation.
// - It is NOT wired into /api/generate-lesson and performs no HTTP or UI work.
// - It never retries, never mutates any intermediate object, and never logs or
//   returns raw request text or image data URLs.
// - The planner is always awaited so a future asynchronous real planner is a
//   drop-in replacement.
// - planner.planEpisode and executor.execute are each invoked at most once.

const { normalizeEpisodeInputRequest } = require("./episodeInputContract");
const { validateEpisodePlan } = require("./episodePlanContract");
const { isRetiredPracticeFormat } = require("./episodePracticeFormatRegistry");
const { adaptEpisodePlanToGenerationInput } = require("./episodePlanToGenerationInputAdapter");
const { validatePlannedGenerationInput } = require("./plannedGenerationInputContract");
const { sanitizeErrorCodes } = require("./plannedOrchestrationErrorSanitizer");
const { sanitizePlannedFailureDiagnostics } = require("./plannedFailureDiagnostics");
const { resolveEpisodeDisplayTitle } = require("./episodeDisplayTitle");
const { compileOwnTextMemorization, OWN_TEXT_FORMAT } = require("./ownTextMemorizationCompiler");
const { generateOwnTextPlan } = require("./ownTextMeanings");
const { PRACTICE_FORMAT_IDS } = require("./episodePracticeFormatRegistry");
const { DEFAULT_GENERATION_SETTINGS } = require("./generationSettings");
const { MATERIAL_KEYS } = require("./episodePlanContract");

const PLANNED_ORCHESTRATION_SCHEMA_VERSION = "planned_episode_orchestration_v1";

const ORCHESTRATION_STAGES = Object.freeze({
  INPUT_VALIDATION: "input_validation",
  PLANNING: "planning",
  PLAN_VALIDATION: "plan_validation",
  ADAPTATION: "adaptation",
  PLANNED_INPUT_VALIDATION: "planned_input_validation",
  EXECUTION: "execution"
});

const PLANNED_ORCHESTRATION_ERROR_CODES = Object.freeze({
  PLANNED_ORCHESTRATION_INPUT_INVALID: "PLANNED_ORCHESTRATION_INPUT_INVALID",
  PLANNED_ORCHESTRATION_PLANNER_FAILED: "PLANNED_ORCHESTRATION_PLANNER_FAILED",
  PLANNED_ORCHESTRATION_PLANNER_THROWN: "PLANNED_ORCHESTRATION_PLANNER_THROWN",
  PLANNED_ORCHESTRATION_PLAN_INVALID: "PLANNED_ORCHESTRATION_PLAN_INVALID",
  PLANNED_ORCHESTRATION_ADAPTATION_FAILED: "PLANNED_ORCHESTRATION_ADAPTATION_FAILED",
  PLANNED_ORCHESTRATION_PLANNED_INPUT_INVALID: "PLANNED_ORCHESTRATION_PLANNED_INPUT_INVALID",
  PLANNED_ORCHESTRATION_EXECUTION_FAILED: "PLANNED_ORCHESTRATION_EXECUTION_FAILED",
  PLANNED_ORCHESTRATION_EXECUTOR_THROWN: "PLANNED_ORCHESTRATION_EXECUTOR_THROWN"
});

function safeUnderlyingCodes(value) {
  return sanitizeErrorCodes(value);
}

// A copy of the service result whose episode carries the short display title. `validationMeta.displayTitle`
// tells the library to use it as the episode's generated name. The executor's result is never mutated.
function applyDisplayTitle(serviceResult, displayTitle) {
  if (!serviceResult || typeof serviceResult !== "object") {
    return serviceResult;
  }
  const inner = serviceResult.generationResult;
  const episode = inner && typeof inner === "object" ? inner.episode : null;
  return {
    ...serviceResult,
    validationMeta: { ...(serviceResult.validationMeta || {}), displayTitle },
    ...(episode && typeof episode === "object"
      ? { generationResult: { ...inner, episode: { ...episode, title: displayTitle } } }
      : {})
  };
}

function failure(stage, orchestrationCode, underlyingCodes, userMessage, diagnostics) {
  const errorCodes = [orchestrationCode].concat(safeUnderlyingCodes(underlyingCodes));
  const result = {
    ok: false,
    stage,
    errorCodes,
    userMessage
  };
  if (diagnostics && typeof diagnostics === "object") {
    result.diagnostics = diagnostics;
  }
  return result;
}

function createPlannedEpisodeGenerationOrchestrator(options) {
  const cfg = options && typeof options === "object" ? options : {};
  const planner = cfg.planner || null;
  const executor = cfg.executor || null;
  const normalizeRequest = typeof cfg.normalizeRequest === "function"
    ? cfg.normalizeRequest
    : normalizeEpisodeInputRequest;
  const validatePlan = typeof cfg.validatePlan === "function" ? cfg.validatePlan : validateEpisodePlan;
  const adaptPlan = typeof cfg.adaptPlan === "function" ? cfg.adaptPlan : adaptEpisodePlanToGenerationInput;
  const validatePlannedInput = typeof cfg.validatePlannedInput === "function"
    ? cfg.validatePlannedInput
    : validatePlannedGenerationInput;

  async function generate(universalRequest, runtimeOptions) {
    const onProgress = runtimeOptions && typeof runtimeOptions.onProgress === "function"
      ? runtimeOptions.onProgress
      : null;
    const completedStages = [];

    // Emit an orchestration-scope progress event. A throwing consumer must never
    // fail generation. No timing is invented for orchestration stages.
    const emitOrchestration = (stage) => {
      if (!onProgress) {
        return;
      }
      try {
        onProgress({ scope: "orchestration", stage });
      } catch (_error) {
        // Intentionally ignored.
      }
    };

    // --- Stage 1: input_validation ---
    emitOrchestration(ORCHESTRATION_STAGES.INPUT_VALIDATION);
    let normalization;
    try {
      normalization = normalizeRequest(universalRequest);
    } catch (_error) {
      // A throwing normalizer must never expose its exception. Fail this exact
      // stage and stop before invoking the planner.
      return failure(
        ORCHESTRATION_STAGES.INPUT_VALIDATION,
        PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_INPUT_INVALID,
        [],
        "The episode request is invalid."
      );
    }
    if (!normalization || !normalization.ok) {
      return failure(
        ORCHESTRATION_STAGES.INPUT_VALIDATION,
        PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_INPUT_INVALID,
        normalization && normalization.errorCodes,
        "The episode request is invalid."
      );
    }
    completedStages.push(ORCHESTRATION_STAGES.INPUT_VALIDATION);
    const normalizedRequest = normalization.normalizedRequest;

    // The model supplies meanings only; the source-bound compiler owns the plan.
    if (normalizedRequest.practiceFormat === PRACTICE_FORMAT_IDS.OWN_TEXT_MEMORIZATION
      || normalizedRequest.practiceFormat === OWN_TEXT_FORMAT) {
      let confirmation = normalizedRequest.ownTextConfirmation;
      let compiled;
      if (confirmation) {
        compiled = compileOwnTextMemorization(normalizedRequest);
      } else {
        emitOrchestration(ORCHESTRATION_STAGES.PLANNING);
        compiled = await generateOwnTextPlan(normalizedRequest, cfg.ownTextMeaningAdapter);
        if (compiled.ok) confirmation = compiled.confirmation;
        completedStages.push(ORCHESTRATION_STAGES.PLANNING);
      }
      emitOrchestration(ORCHESTRATION_STAGES.PLAN_VALIDATION);
      if (!compiled.ok) {
        const meaningFailure = compiled.errorCodes && compiled.errorCodes.some((code) => code.startsWith("OWN_TEXT_MEANINGS_"));
        return failure(
          meaningFailure ? ORCHESTRATION_STAGES.PLANNING : ORCHESTRATION_STAGES.PLAN_VALIDATION,
          meaningFailure
            ? PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLANNER_FAILED
            : PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLAN_INVALID,
          compiled.errorCodes,
          compiled.userMessage
        );
      }
      completedStages.push(ORCHESTRATION_STAGES.PLAN_VALIDATION);
      if (!executor || typeof executor.execute !== "function") {
        return failure(
          ORCHESTRATION_STAGES.EXECUTION,
          PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_EXECUTION_FAILED,
          [],
          "The executor is unavailable."
        );
      }
      emitOrchestration(ORCHESTRATION_STAGES.EXECUTION);
      let executionResult;
      try {
        const emptyMaterial = MATERIAL_KEYS.reduce((result, key) => {
          result[key] = [];
          return result;
        }, {});
        executionResult = await executor.execute({
          schemaVersion: "planned_generation_input_v1",
          selectedPracticeFormat: OWN_TEXT_FORMAT,
          canonicalEpisodeType: OWN_TEXT_FORMAT,
          targetDurationSec: normalizedRequest.targetDurationSec,
          practiceLength: normalizedRequest.practiceLength,
          settings: Object.assign({}, DEFAULT_GENERATION_SETTINGS, {
            targetDurationSec: normalizedRequest.targetDurationSec,
            practiceLength: normalizedRequest.practiceLength
          }),
          grounding: {
            mode: "source_bound",
            observedMaterial: Object.assign({}, emptyMaterial),
            generatedSupportingMaterial: Object.assign({}, emptyMaterial)
          },
          generatorInput: {
            kind: OWN_TEXT_FORMAT,
            topic: normalizedRequest.input.text,
            ownTextConfirmation: confirmation,
            episode: compiled.episode
          },
          planningMetadata: {
            requestedPracticeFormat: OWN_TEXT_FORMAT,
            selectionReason: normalizedRequest.ownTextConfirmation
              ? "explicit_source_bound_confirmation"
              : "automatic_source_bound_plan",
            confidence: 1,
            interpretedGoal: "own_text_memorization"
          },
          adaptationDiagnostics: {
            appliedPlanFields: [],
            unappliedPlanFields: [],
            warnings: []
          }
        }, runtimeOptions && runtimeOptions.onProgress ? runtimeOptions : undefined);
      } catch (_error) {
        return failure(
          ORCHESTRATION_STAGES.EXECUTION,
          PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_EXECUTOR_THROWN,
          [],
          "Own-text episode generation failed."
        );
      }
      if (!executionResult || !executionResult.ok) {
        return failure(
          ORCHESTRATION_STAGES.EXECUTION,
          PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_EXECUTION_FAILED,
          executionResult && executionResult.errorCodes,
          "Own-text episode generation failed."
        );
      }
      completedStages.push(ORCHESTRATION_STAGES.EXECUTION);
      return {
        ok: true,
        generationResult: applyDisplayTitle(executionResult.generationResult, compiled.episode.title),
        ownTextConfirmation: confirmation,
        orchestrationMeta: {
          schemaVersion: PLANNED_ORCHESTRATION_SCHEMA_VERSION,
          requestedPracticeFormat: OWN_TEXT_FORMAT,
          selectedPracticeFormat: OWN_TEXT_FORMAT,
          canonicalEpisodeType: OWN_TEXT_FORMAT,
          groundingMode: "source_bound",
          plannerConfidence: 1,
          stages: completedStages.slice()
        }
      };
    }

    if (!planner || typeof planner.planEpisode !== "function") {
      return failure(
        ORCHESTRATION_STAGES.PLANNING,
        PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLANNER_FAILED,
        [],
        "The planner is unavailable."
      );
    }

    // --- Stage 2: planning (planner is always awaited) ---
    emitOrchestration(ORCHESTRATION_STAGES.PLANNING);
    let plannerResult;
    try {
      plannerResult = await planner.planEpisode(normalizedRequest);
    } catch (_error) {
      // Never expose thrown planner details (may echo raw input).
      return failure(
        ORCHESTRATION_STAGES.PLANNING,
        PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLANNER_THROWN,
        [],
        "Episode planning failed."
      );
    }
    if (!plannerResult || !plannerResult.ok) {
      return failure(
        ORCHESTRATION_STAGES.PLANNING,
        PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLANNER_FAILED,
        plannerResult && plannerResult.errorCodes,
        "Episode planning could not produce a plan."
      );
    }
    completedStages.push(ORCHESTRATION_STAGES.PLANNING);
    const episodePlan = plannerResult.plan;

    // --- Stage 3: plan_validation (independent of the planner) ---
    emitOrchestration(ORCHESTRATION_STAGES.PLAN_VALIDATION);
    let planValidation;
    try {
      planValidation = validatePlan(episodePlan);
    } catch (_error) {
      return failure(
        ORCHESTRATION_STAGES.PLAN_VALIDATION,
        PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLAN_INVALID,
        [],
        "The produced episode plan is invalid."
      );
    }
    if (!planValidation || !planValidation.ok) {
      return failure(
        ORCHESTRATION_STAGES.PLAN_VALIDATION,
        PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLAN_INVALID,
        planValidation && planValidation.errorCodes,
        "The produced episode plan is invalid."
      );
    }
    // A plan may only select a format the learner can use. Auto must never end up on a retired
    // one (the planner prompt does not offer them); if it does, stop here instead of swapping.
    if (isRetiredPracticeFormat(planValidation.plan && planValidation.plan.selectedPracticeFormat)) {
      return failure(
        ORCHESTRATION_STAGES.PLAN_VALIDATION,
        PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLAN_INVALID,
        ["PLAN_SELECTED_RETIRED_FORMAT"],
        "The produced episode plan selects a format that is not available."
      );
    }
    completedStages.push(ORCHESTRATION_STAGES.PLAN_VALIDATION);
    // Use the validated plan from here on, never the raw planner output.
    const validatedPlan = planValidation.plan;

    // --- Stage 4: adaptation ---
    emitOrchestration(ORCHESTRATION_STAGES.ADAPTATION);
    let adaptation;
    try {
      adaptation = adaptPlan(normalizedRequest, validatedPlan);
    } catch (_error) {
      return failure(
        ORCHESTRATION_STAGES.ADAPTATION,
        PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_ADAPTATION_FAILED,
        [],
        "The episode plan could not be adapted to a generation input."
      );
    }
    if (!adaptation || !adaptation.ok) {
      return failure(
        ORCHESTRATION_STAGES.ADAPTATION,
        PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_ADAPTATION_FAILED,
        adaptation && adaptation.errorCodes,
        "The episode plan could not be adapted to a generation input."
      );
    }
    completedStages.push(ORCHESTRATION_STAGES.ADAPTATION);
    const plannedGenerationInput = adaptation.plannedGenerationInput;

    // --- Stage 5: planned_input_validation (independent re-check) ---
    emitOrchestration(ORCHESTRATION_STAGES.PLANNED_INPUT_VALIDATION);
    let plannedInputValidation;
    try {
      plannedInputValidation = validatePlannedInput(plannedGenerationInput);
    } catch (_error) {
      return failure(
        ORCHESTRATION_STAGES.PLANNED_INPUT_VALIDATION,
        PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLANNED_INPUT_INVALID,
        [],
        "The planned generation input is invalid."
      );
    }
    if (!plannedInputValidation || !plannedInputValidation.ok) {
      return failure(
        ORCHESTRATION_STAGES.PLANNED_INPUT_VALIDATION,
        PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLANNED_INPUT_INVALID,
        plannedInputValidation && plannedInputValidation.errorCodes,
        "The planned generation input is invalid."
      );
    }
    completedStages.push(ORCHESTRATION_STAGES.PLANNED_INPUT_VALIDATION);
    // Use the validated planned input for execution and for orchestration
    // metadata, never the raw adapter output.
    const validatedPlannedGenerationInput = plannedInputValidation.plannedGenerationInput;

    if (!executor || typeof executor.execute !== "function") {
      return failure(
        ORCHESTRATION_STAGES.EXECUTION,
        PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_EXECUTION_FAILED,
        [],
        "The executor is unavailable."
      );
    }

    // --- Stage 6: execution ---
    emitOrchestration(ORCHESTRATION_STAGES.EXECUTION);
    // Forward downstream generateLessonService progress as generation-scope
    // events. Wrap the consumer so a throwing callback never fails generation.
    const executorRuntimeOptions = Object.assign({}, runtimeOptions || {}, {
      onProgress: onProgress
        ? (entry) => {
          try {
            onProgress({
              scope: "generation",
              stage: entry && entry.stage,
              elapsedMs: entry && entry.elapsedMs
            });
          } catch (_error) {
            // Intentionally ignored.
          }
        }
        : undefined
    });

    let executionResult;
    try {
      executionResult = await executor.execute(validatedPlannedGenerationInput, executorRuntimeOptions);
    } catch (_error) {
      return failure(
        ORCHESTRATION_STAGES.EXECUTION,
        PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_EXECUTOR_THROWN,
        [],
        "Planned episode generation failed."
      );
    }
    if (!executionResult || !executionResult.ok) {
      // The executor already returns generic, sanitized failures; the
      // orchestrator additionally uses a generic message and sanitizes the
      // forwarded codes rather than echoing any executor-supplied message.
      // Preserve a SMALL allowlisted set of triage diagnostics: the failing
      // component, the selected format/canonical type (already exposed as safe
      // scalars on success), and any safe executor-supplied diagnostics. The
      // sanitizer drops everything else, so no provider body, prompt, or raw
      // output can leak through this channel.
      const executorDiagnostics = executionResult && typeof executionResult.diagnostics === "object"
        ? executionResult.diagnostics
        : {};
      const diagnostics = sanitizePlannedFailureDiagnostics(Object.assign(
        {},
        executorDiagnostics,
        {
          component: typeof (executionResult && executionResult.stage) === "string"
            ? executionResult.stage
            : undefined,
          selectedPracticeFormat: validatedPlannedGenerationInput.selectedPracticeFormat,
          canonicalEpisodeType: validatedPlannedGenerationInput.canonicalEpisodeType,
          errorCodes: safeUnderlyingCodes(executionResult && executionResult.errorCodes)
        }
      ));
      return failure(
        ORCHESTRATION_STAGES.EXECUTION,
        PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_EXECUTION_FAILED,
        executionResult && executionResult.errorCodes,
        "Planned episode generation failed.",
        diagnostics
      );
    }
    completedStages.push(ORCHESTRATION_STAGES.EXECUTION);

    // The episode's short Russian name replaces the generator's own title, which echoes the planner's
    // (English) scenario. The audio and its timings do not depend on the title.
    const displayTitle = resolveEpisodeDisplayTitle({
      proposedTitle: validatedPlannedGenerationInput.planningMetadata.titleRu,
      selectedPracticeFormat: validatedPlannedGenerationInput.selectedPracticeFormat,
      request: normalizedRequest
    });

    // Success: expose only the safe scalar orchestration metadata. Never return
    // the normalized request, the episode plan, the planned generation input,
    // input text, images, or data URLs.
    return {
      ok: true,
      generationResult: applyDisplayTitle(executionResult.generationResult, displayTitle),
      orchestrationMeta: {
        schemaVersion: PLANNED_ORCHESTRATION_SCHEMA_VERSION,
        requestedPracticeFormat: validatedPlannedGenerationInput.planningMetadata.requestedPracticeFormat,
        selectedPracticeFormat: validatedPlannedGenerationInput.selectedPracticeFormat,
        canonicalEpisodeType: validatedPlannedGenerationInput.canonicalEpisodeType,
        groundingMode: validatedPlannedGenerationInput.grounding.mode,
        plannerConfidence: validatedPlannedGenerationInput.planningMetadata.confidence,
        stages: completedStages.slice()
      }
    };
  }

  return { generate };
}

module.exports = {
  PLANNED_ORCHESTRATION_SCHEMA_VERSION,
  PLANNED_ORCHESTRATION_ERROR_CODES,
  createPlannedEpisodeGenerationOrchestrator
};
