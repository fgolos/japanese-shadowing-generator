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
// - Transformation execution currently supports exactly one image. Zero images
//   and multiple images both fail BEFORE the service is called.
// - It never leaks raw input text, image data URLs, provider prompts, or raw
//   provider output into its own error metadata.

const { PRACTICE_FORMAT_IDS } = require("./episodePracticeFormatRegistry");
const { validatePlannedGenerationInput } = require("./plannedGenerationInputContract");

const PLANNED_EXECUTION_ERROR_CODES = Object.freeze({
  PLANNED_EXECUTION_INPUT_INVALID: "PLANNED_EXECUTION_INPUT_INVALID",
  PLANNED_EXECUTION_SERVICE_UNAVAILABLE: "PLANNED_EXECUTION_SERVICE_UNAVAILABLE",
  PLANNED_EXECUTION_TRANSFORMATION_IMAGE_REQUIRED: "PLANNED_EXECUTION_TRANSFORMATION_IMAGE_REQUIRED",
  PLANNED_EXECUTION_MULTIPLE_IMAGES_UNSUPPORTED: "PLANNED_EXECUTION_MULTIPLE_IMAGES_UNSUPPORTED",
  PLANNED_EXECUTION_SERVICE_THROWN: "PLANNED_EXECUTION_SERVICE_THROWN",
  PLANNED_EXECUTION_GENERATION_FAILED: "PLANNED_EXECUTION_GENERATION_FAILED"
});

// Fixed common fields every finalized generateLessonService call expects. The
// service branches on canonicalEpisodeType; episodeType stays the canonical
// container value the finalized pipeline uses.
const COMMON_FORMAT_VERSION = "episode_v1";
const COMMON_EPISODE_TYPE = "podcast_drill";
const COMMON_EPISODE_GENERATION_MODE = "real";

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

// Build the shared, format-agnostic portion of the generation-service input.
function buildCommonGenerationServiceInput(plannedGenerationInput) {
  return {
    formatVersion: COMMON_FORMAT_VERSION,
    episodeType: COMMON_EPISODE_TYPE,
    episodeGenerationMode: COMMON_EPISODE_GENERATION_MODE,
    canonicalEpisodeType: plannedGenerationInput.canonicalEpisodeType,
    targetDurationSec: plannedGenerationInput.targetDurationSec,
    settings: plannedGenerationInput.settings
  };
}

// Deterministically translate a planned_generation_input_v1 object into the
// existing generateLessonService input. This is a pure translation: it performs
// no validation and assumes the planned input is already structurally valid.
//
// For transformation_drill it maps the single image at index 0; callers must
// enforce the one-image execution constraint before relying on this output.
function buildGenerationServiceInput(plannedGenerationInput) {
  const common = buildCommonGenerationServiceInput(plannedGenerationInput);
  const generatorInput = plannedGenerationInput.generatorInput;

  switch (generatorInput.kind) {
    case PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE:
      return Object.assign(common, {
        topic: generatorInput.topic,
        grammarFocus: generatorInput.grammarFocus,
        learnerBoundaryText: generatorInput.learnerBoundaryText,
        bannedConcepts: generatorInput.bannedConcepts
      });
    case PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL:
      return Object.assign(common, {
        topic: generatorInput.topic,
        grammarTarget: generatorInput.grammarTarget,
        learnerLevel: generatorInput.learnerLevel,
        topicPreferences: generatorInput.topicPreferences
      });
    case PRACTICE_FORMAT_IDS.VOCABULARY_DRILL:
      return Object.assign(common, {
        topic: generatorInput.topic,
        learnerLevel: generatorInput.learnerLevel,
        // contentSource is a private compatibility field consumed directly by the
        // existing vocabulary generator path. It must never be reflected back
        // into the universal request.
        contentSource: generatorInput.contentSource,
        vocabularyTerms: generatorInput.vocabularyTerms
      });
    case PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL:
      return Object.assign(common, {
        topic: generatorInput.topic,
        image: generatorInput.images[0],
        optionalInstruction: generatorInput.optionalInstruction
      });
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

    // 2. Transformation execution constraint: exactly one image. Enforce this
    //    BEFORE building the service input and BEFORE calling the service.
    if (validatedInput.generatorInput.kind === PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL) {
      const imageCount = validatedInput.generatorInput.images.length;
      if (imageCount === 0) {
        return failure(
          "translation",
          [PLANNED_EXECUTION_ERROR_CODES.PLANNED_EXECUTION_TRANSFORMATION_IMAGE_REQUIRED],
          "Transformation drill execution requires exactly one image."
        );
      }
      if (imageCount > 1) {
        return failure(
          "translation",
          [PLANNED_EXECUTION_ERROR_CODES.PLANNED_EXECUTION_MULTIPLE_IMAGES_UNSUPPORTED],
          "Transformation drill execution supports only one image."
        );
      }
    }

    // 3. Deterministically translate to the finalized service input.
    const generationServiceInput = buildGenerationServiceInput(validatedInput);

    // 4. Invoke the injected service exactly once. Never retry.
    let serviceResult;
    try {
      serviceResult = await generationService.generateLesson(generationServiceInput, runtimeOptions);
    } catch (_error) {
      // Never expose stack traces or thrown error details.
      return failure(
        "generation",
        [PLANNED_EXECUTION_ERROR_CODES.PLANNED_EXECUTION_SERVICE_THROWN],
        "Planned episode generation failed."
      );
    }

    // 5. Normalize the result. The existing service uses status "ok"/"error".
    if (!serviceResult || serviceResult.status !== "ok") {
      const underlyingCodes = serviceResult && Array.isArray(serviceResult.errorCodes)
        ? serviceResult.errorCodes
        : [];
      return failure(
        "generation",
        [PLANNED_EXECUTION_ERROR_CODES.PLANNED_EXECUTION_GENERATION_FAILED].concat(underlyingCodes),
        (serviceResult && serviceResult.userMessage) || "Planned episode generation failed.",
        { generationResult: serviceResult || null }
      );
    }

    // Success: preserve the existing service output unchanged.
    return { ok: true, generationResult: serviceResult };
  }

  return { execute };
}

module.exports = {
  PLANNED_EXECUTION_ERROR_CODES,
  buildGenerationServiceInput,
  createPlannedGenerationExecutor
};
