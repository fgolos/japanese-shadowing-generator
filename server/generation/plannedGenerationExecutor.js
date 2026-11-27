"use strict";

// Planned generation executor (Phase 2B).
//
// This module deterministically translates a validated planned_generation_input_v1
// object into the input shape the existing finalized generateLessonService
// already accepts, then invokes that injected service. It is the ONLY boundary
// where the planner architecture meets the finalized generation pipeline.
//
// HARD RULES:
// - The generation service is injected. This module never instantiates
//   createGenerateLessonService.
// - It never calls contentSourcePracticeRouter and never infers or reselects a
//   format: the planned input already names the format and canonical episode
//   type.
// - It never retries generation and never mutates plannedGenerationInput.
// - Transformation execution forwards every planned image, in order, to the
//   service: zero images take the instruction-only analysis path, one or more
//   are analyzed together as one source-bound worksheet. No image is dropped.
// - It never leaks raw input text, image data URLs, provider prompts, or raw
//   provider output into its own error metadata.

const { PRACTICE_FORMAT_IDS } = require("./episodePracticeFormatRegistry");
const { validatePlannedGenerationInput } = require("./plannedGenerationInputContract");
const { sanitizeErrorCodes, sanitizeRequestId } = require("./plannedOrchestrationErrorSanitizer");
const { sanitizePlannedFailureDiagnostics } = require("./plannedFailureDiagnostics");

// Single generic failure message. The executor never surfaces a provider or
// service userMessage, which could echo raw input or provider output.
const GENERIC_GENERATION_FAILURE_MESSAGE = "Planned episode generation failed.";

const PLANNED_EXECUTION_ERROR_CODES = Object.freeze({
  PLANNED_EXECUTION_INPUT_INVALID: "PLANNED_EXECUTION_INPUT_INVALID",
  PLANNED_EXECUTION_SERVICE_UNAVAILABLE: "PLANNED_EXECUTION_SERVICE_UNAVAILABLE",
  PLANNED_EXECUTION_SERVICE_THROWN: "PLANNED_EXECUTION_SERVICE_THROWN",
  PLANNED_EXECUTION_GENERATION_FAILED: "PLANNED_EXECUTION_GENERATION_FAILED"
});

// Fixed common fields every finalized generateLessonService call expects. The
// service branches on canonicalEpisodeType; episodeType stays the canonical
// container value the finalized pipeline uses.
const COMMON_FORMAT_VERSION = "episode_v1";
const COMMON_EPISODE_TYPE = "podcast_drill";
const COMMON_EPISODE_GENERATION_MODE = "real";

// Deep-clone a JSON-serializable value. Every translated service-input field
// (settings, bannedConcepts, topicPreferences, image, vocabularyTerms, scalar
// fields) is JSON-safe, so this fully isolates the object handed to the service.
function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function failure(stage, errorCodes, userMessage, extra) {
  return Object.assign(
    {
      ok: false,
      stage,
      errorCodes: Array.isArray(errorCodes) ? errorCodes.slice() : [errorCodes],
      userMessage
    },
    extra || {}
  );
}

// Extract the SAFE diagnostics the finalized generation service ALREADY emits on
// failure and reduce them to the allowlisted shape. The service failure payload
// carries the real failing stage, stable error/warning codes, sanitized
// validation detail strings, and (when present) attempt count and provider
// metadata inside validationMeta; this helper threads exactly those through and
// never the service userMessage, raw provider output, prompts, or nested plans.
// The result is already allowlist-sanitized, so the executor honors its hard
// rule of never returning raw service metadata.
function extractServiceFailureDiagnostics(serviceResult, validatedInput, safeErrorCodes) {
  const result = (serviceResult && typeof serviceResult === "object") ? serviceResult : {};
  const validationMeta = (result.validationMeta && typeof result.validationMeta === "object")
    ? result.validationMeta
    : {};
  const podcastDrillRealError = (validationMeta.podcastDrillRealError && typeof validationMeta.podcastDrillRealError === "object")
    ? validationMeta.podcastDrillRealError
    : {};
  // Attempt count / provider metadata may live on the service result or inside
  // validationMeta depending on the generator; read both, where available.
  const attemptCount = typeof result.attemptCount === "number"
    ? result.attemptCount
    : validationMeta.attemptCount;
  const provider = (result.provider && typeof result.provider === "object")
    ? result.provider
    : validationMeta.provider;

  return sanitizePlannedFailureDiagnostics({
    stage: podcastDrillRealError.stage || validationMeta.generationPath,
    generatorId: validatedInput.generatorInput && validatedInput.generatorInput.kind,
    selectedPracticeFormat: validatedInput.selectedPracticeFormat,
    canonicalEpisodeType: validatedInput.canonicalEpisodeType,
    attemptCount,
    errorCodes: safeErrorCodes,
    validationCodes: validationMeta.warningCodes,
    validationErrors: validationMeta.diagnostics,
    retryable: Boolean(result.retryable),
    provider
  });
}

// Build the shared, format-agnostic portion of the generation-service input.
function buildCommonGenerationServiceInput(plannedGenerationInput) {
  const common = {
    formatVersion: COMMON_FORMAT_VERSION,
    episodeType: COMMON_EPISODE_TYPE,
    episodeGenerationMode: COMMON_EPISODE_GENERATION_MODE,
    canonicalEpisodeType: plannedGenerationInput.canonicalEpisodeType,
    targetDurationSec: plannedGenerationInput.targetDurationSec,
    settings: plannedGenerationInput.settings
  };
  // Forward the planner-selected, contract-validated grounding block UNCHANGED.
  // The finalized generation service enforces grounding as an execution
  // contract; dropping it here would let the service silently run without the
  // planner's authoritative mode. The whole service input is deep-cloned by the
  // caller, so the forwarded grounding is isolated from the planned input.
  if (plannedGenerationInput.grounding && typeof plannedGenerationInput.grounding === "object") {
    common.grounding = plannedGenerationInput.grounding;
  }
  return common;
}

// Forward whichever learner-level fact the planned input carries: the level, or the
// learner's stated scope (never both; the contract makes them exclusive).
function levelOrScope(generatorInput) {
  if (generatorInput.learnerScope !== undefined) {
    return { learnerScope: generatorInput.learnerScope };
  }
  return generatorInput.learnerLevel !== undefined ? { learnerLevel: generatorInput.learnerLevel } : {};
}

// Deterministically translate a planned_generation_input_v1 object into the
// existing generateLessonService input. This is a pure translation: it performs
// no validation and assumes the planned input is already structurally valid.
//
// For transformation_drill it forwards all planned images, in order, as
// `images`, and omits the field entirely for the zero-image instruction-only
// path.
function buildGenerationServiceInput(plannedGenerationInput) {
  const common = buildCommonGenerationServiceInput(plannedGenerationInput);
  const generatorInput = plannedGenerationInput.generatorInput;

  switch (generatorInput.kind) {
    case PRACTICE_FORMAT_IDS.OWN_TEXT_MEMORIZATION:
      return Object.assign(common, {
        topic: generatorInput.topic,
        generatorInput: {
          kind: PRACTICE_FORMAT_IDS.OWN_TEXT_MEMORIZATION,
          episode: generatorInput.episode
        }
      });
    case PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE:
      return Object.assign(common, {
        topic: generatorInput.topic,
        grammarFocus: generatorInput.grammarFocus,
        learnerBoundaryText: generatorInput.learnerBoundaryText,
        bannedConcepts: generatorInput.bannedConcepts
      }, generatorInput.communicativeObjective !== undefined && generatorInput.communicativeObjective !== null
        ? { communicativeObjective: generatorInput.communicativeObjective }
        : {});
    case PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL:
      return Object.assign(common, {
        topic: generatorInput.topic,
        grammarFocus: generatorInput.grammarFocus,
        learnerBoundaryText: generatorInput.learnerBoundaryText,
        bannedConcepts: generatorInput.bannedConcepts
      }, generatorInput.mixedReview ? { mixedReview: generatorInput.mixedReview } : {});
    case PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL:
      return Object.assign(common, {
        topic: generatorInput.topic,
        grammarTarget: generatorInput.grammarTarget,
        topicPreferences: generatorInput.topicPreferences
      }, levelOrScope(generatorInput));
    case PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON:
      return Object.assign(common, {
        topic: generatorInput.topic,
        grammarFocus: generatorInput.grammarFocus,
        bannedConcepts: generatorInput.bannedConcepts
      }, levelOrScope(generatorInput),
      generatorInput.sourceMaterial !== undefined && generatorInput.sourceMaterial !== null
        ? { sourceMaterial: generatorInput.sourceMaterial }
        : {},
      generatorInput.learnerBoundaryText !== undefined && generatorInput.learnerBoundaryText !== null
        ? { learnerBoundaryText: generatorInput.learnerBoundaryText }
        : {});
    case PRACTICE_FORMAT_IDS.VOCABULARY_DRILL:
      return Object.assign(common, {
        topic: generatorInput.topic,
        learnerLevel: generatorInput.learnerLevel,
        // contentSource is a private compatibility field consumed directly by the
        // existing vocabulary generator path. It must never be reflected back
        // into the universal request.
        contentSource: generatorInput.contentSource,
        vocabularyTerms: generatorInput.vocabularyTerms,
        // vocabularyItemOrigin is the authoritative item provenance. The contract
        // guarantees it is always present and valid, so it is forwarded
        // unconditionally and unchanged. Grounding derives truthful supplied /
        // generated counts from this origin, never from term or mode presence.
        vocabularyItemOrigin: generatorInput.vocabularyItemOrigin
      }, Object.prototype.hasOwnProperty.call(generatorInput, "vocabularyItemModes")
        // vocabularyItemModes carries the authoritative per-item exact_term /
        // requested_concept metadata. It MUST be forwarded to the vocabulary
        // generator (in original order) so requested_concept items are never
        // lost on the real execution path. It is forwarded only when present so
        // the free_topic shape (no modes) stays unchanged. The whole service
        // input is deep-cloned by the caller, which isolates this array too.
        ? { vocabularyItemModes: generatorInput.vocabularyItemModes }
        : {});
    case PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL:
      return Object.assign(common, {
        topic: generatorInput.topic,
        optionalInstruction: generatorInput.optionalInstruction
      }, generatorInput.images.length > 0 ? { images: generatorInput.images } : {},
      generatorInput.requiredItemCount ? {
        transformationPatterns: generatorInput.transformationPatterns,
        examplesPerPattern: generatorInput.examplesPerPattern,
        requiredItemCount: generatorInput.requiredItemCount
      } : {});
    default:
      return common;
  }
}

function createPlannedGenerationExecutor(options) {
  const cfg = options && typeof options === "object" ? options : {};
  const generationService = cfg.generationService || null;

  async function execute(plannedGenerationInput, runtimeOptions) {
    // 1. Validate the planned input. Never trust the caller; the executor must
    //    not feed an unvalidated input to the finalized service.
    const validation = validatePlannedGenerationInput(plannedGenerationInput);
    if (!validation.ok) {
      return failure(
        "validation",
        [PLANNED_EXECUTION_ERROR_CODES.PLANNED_EXECUTION_INPUT_INVALID].concat(validation.errorCodes || []),
        "Planned generation input is invalid."
      );
    }
    const validatedInput = validation.plannedGenerationInput;

    if (!generationService || typeof generationService.generateLesson !== "function") {
      return failure(
        "service",
        [PLANNED_EXECUTION_ERROR_CODES.PLANNED_EXECUTION_SERVICE_UNAVAILABLE],
        "Generation service is unavailable."
      );
    }

    // 2. Deterministically translate to the finalized service input, then
    //    deep-clone it. The service receives only an isolated copy, so even a
    //    deliberately mutating service cannot alter the caller's planned input.
    const generationServiceInput = deepClone(buildGenerationServiceInput(validatedInput));

    // 3. Invoke the injected service exactly once. Never retry.
    let serviceResult;
    try {
      serviceResult = await generationService.generateLesson(generationServiceInput, runtimeOptions);
    } catch (_error) {
      // Never expose stack traces or thrown error details.
      return failure(
        "generation",
        [PLANNED_EXECUTION_ERROR_CODES.PLANNED_EXECUTION_SERVICE_THROWN],
        GENERIC_GENERATION_FAILURE_MESSAGE
      );
    }

    // 4. Normalize the result. The existing service uses status "ok"/"error".
    //    On failure, return ONLY a sanitized summary: never the full service
    //    result, its userMessage, validationMeta, diagnostics, or nested
    //    provider output.
    if (!serviceResult || serviceResult.status !== "ok") {
      const safeErrorCodes = sanitizeErrorCodes(serviceResult && serviceResult.errorCodes);
      // Thread the safe diagnostics the service already produced (failing stage,
      // stable codes, sanitized validation details, attempt count, provider
      // metadata). Already allowlist-sanitized; omitted when nothing is safe.
      const diagnostics = extractServiceFailureDiagnostics(serviceResult, validatedInput, safeErrorCodes);
      return failure(
        "generation",
        [PLANNED_EXECUTION_ERROR_CODES.PLANNED_EXECUTION_GENERATION_FAILED].concat(safeErrorCodes),
        GENERIC_GENERATION_FAILURE_MESSAGE,
        Object.assign(
          {
            generationResult: {
              status: "error",
              requestId: sanitizeRequestId(serviceResult && serviceResult.requestId),
              retryable: Boolean(serviceResult && serviceResult.retryable),
              errorCodes: safeErrorCodes
            }
          },
          diagnostics ? { diagnostics } : {}
        )
      );
    }

    // Success: preserve the existing service output unchanged. The success path
    // returns the service's own result and may carry its existing service
    // metadata; only failures are sanitized.
    return { ok: true, generationResult: serviceResult };
  }

  return { execute };
}

module.exports = {
  PLANNED_EXECUTION_ERROR_CODES,
  buildGenerationServiceInput,
  createPlannedGenerationExecutor
};
