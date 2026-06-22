"use strict";

// Episode planner output contract (episode_plan_v1).
//
// The planner consumes a normalized universal request plus the practice-format
// registry and produces an episode plan describing:
//   - which finalized practice format was selected and why;
//   - how the produced episode should relate to the user's material
//     (grounding mode);
//   - a format-specific generation brief for the downstream generator.
//
// IMPORTANT: Validation in this module is deterministic and STRUCTURAL only. It
// must NOT judge Japanese linguistic correctness, and it must NOT classify
// input. It only checks shape, enum membership, ranges, and required presence.

const {
  AUTO_PRACTICE_FORMAT,
  isKnownPracticeFormat,
  isEnabledPracticeFormat
} = require("./episodePracticeFormatRegistry");

const EPISODE_PLAN_SCHEMA_VERSION = "episode_plan_v1";

const GROUNDING_MODES = Object.freeze({
  SOURCE_BOUND: "source_bound",
  SOURCE_PLUS_GENERATED: "source_plus_generated",
  TOPIC_INSPIRED: "topic_inspired"
});

const GROUNDING_MODE_SET = new Set(Object.values(GROUNDING_MODES));

const OBSERVED_MATERIAL_KEYS = Object.freeze([
  "grammarPoints",
  "vocabulary",
  "examples",
  "instructions"
]);

// Identifiers for the format-specific generation-brief contracts. The briefs
// themselves are documented, lightweight structured contracts; downstream
// adapters (a later phase) translate them into existing generator inputs.
const GENERATION_BRIEF_SCHEMA_IDS = Object.freeze({
  transformation_drill: "transformation_drill_brief_v1",
  progressive_sentence_drill: "progressive_sentence_drill_brief_v1",
  dialogue_practice: "dialogue_practice_brief_v1",
  vocabulary_drill: "vocabulary_drill_brief_v1"
});

// Documented field expectations for each format-specific brief. These are used
// for human reference and light structural hints only; they are NOT used to
// validate Japanese content correctness.
const GENERATION_BRIEF_FIELD_CONTRACTS = Object.freeze({
  transformation_drill_brief_v1: Object.freeze([
    "learningTarget",
    "transformationDimension",
    "sourceMaterialSummary",
    "generationConstraints"
  ]),
  progressive_sentence_drill_brief_v1: Object.freeze([
    "targetStructureOrGoal",
    "progressionObjective",
    "sourceMaterialSummary",
    "generationConstraints"
  ]),
  dialogue_practice_brief_v1: Object.freeze([
    "scenario",
    "communicativeObjective",
    "targetLanguageOrMaterial",
    "generationConstraints"
  ]),
  vocabulary_drill_brief_v1: Object.freeze([
    "vocabularySelectionObjective",
    "suppliedTerms",
    "topicOrSourceScope",
    "generationConstraints"
  ])
});

const EPISODE_PLAN_ERROR_CODES = Object.freeze({
  EPISODE_PLAN_NOT_OBJECT: "EPISODE_PLAN_NOT_OBJECT",
  EPISODE_PLAN_SCHEMA_VERSION_INVALID: "EPISODE_PLAN_SCHEMA_VERSION_INVALID",
  EPISODE_PLAN_REQUESTED_FORMAT_INVALID: "EPISODE_PLAN_REQUESTED_FORMAT_INVALID",
  EPISODE_PLAN_SELECTED_FORMAT_UNKNOWN: "EPISODE_PLAN_SELECTED_FORMAT_UNKNOWN",
  EPISODE_PLAN_SELECTED_FORMAT_DISABLED: "EPISODE_PLAN_SELECTED_FORMAT_DISABLED",
  EPISODE_PLAN_FORMAT_MISMATCH: "EPISODE_PLAN_FORMAT_MISMATCH",
  EPISODE_PLAN_SELECTION_REASON_EMPTY: "EPISODE_PLAN_SELECTION_REASON_EMPTY",
  EPISODE_PLAN_INTERPRETED_GOAL_EMPTY: "EPISODE_PLAN_INTERPRETED_GOAL_EMPTY",
  EPISODE_PLAN_CONFIDENCE_INVALID: "EPISODE_PLAN_CONFIDENCE_INVALID",
  EPISODE_PLAN_GROUNDING_MODE_INVALID: "EPISODE_PLAN_GROUNDING_MODE_INVALID",
  EPISODE_PLAN_OBSERVED_MATERIAL_INVALID: "EPISODE_PLAN_OBSERVED_MATERIAL_INVALID",
  EPISODE_PLAN_GENERATION_BRIEF_INVALID: "EPISODE_PLAN_GENERATION_BRIEF_INVALID"
});

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// Validate an episode_plan_v1 object structurally.
//
// Returns:
//   { ok: true, plan }
//   { ok: false, errorCodes: [...], userMessage }
function validateEpisodePlan(plan) {
  if (!isPlainObject(plan)) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_NOT_OBJECT],
      userMessage: "Episode plan must be an object."
    };
  }

  if (plan.schemaVersion !== EPISODE_PLAN_SCHEMA_VERSION) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_SCHEMA_VERSION_INVALID],
      userMessage: "Episode plan schemaVersion is invalid."
    };
  }

  const requestedPracticeFormat = plan.requestedPracticeFormat;
  const requestedIsValid = requestedPracticeFormat === AUTO_PRACTICE_FORMAT
    || isKnownPracticeFormat(requestedPracticeFormat);
  if (!requestedIsValid) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_REQUESTED_FORMAT_INVALID],
      userMessage: "Episode plan requestedPracticeFormat is invalid."
    };
  }

  const selectedPracticeFormat = plan.selectedPracticeFormat;
  if (!isKnownPracticeFormat(selectedPracticeFormat)) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_SELECTED_FORMAT_UNKNOWN],
      userMessage: "Episode plan selectedPracticeFormat is not recognized."
    };
  }

  if (!isEnabledPracticeFormat(selectedPracticeFormat)) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_SELECTED_FORMAT_DISABLED],
      userMessage: "Episode plan selected a practice format that is not enabled."
    };
  }

  // Explicit requested format must normally remain selected. The only allowed
  // exception is when the planner explicitly reports it could not honor the
  // request via requestedFormatUnavailable === true.
  if (
    requestedPracticeFormat !== AUTO_PRACTICE_FORMAT
    && selectedPracticeFormat !== requestedPracticeFormat
    && plan.requestedFormatUnavailable !== true
  ) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_FORMAT_MISMATCH],
      userMessage: "Episode plan selected a different format than explicitly requested."
    };
  }

  if (!isNonEmptyString(plan.selectionReason)) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_SELECTION_REASON_EMPTY],
      userMessage: "Episode plan selectionReason must be a non-empty string."
    };
  }

  if (!isNonEmptyString(plan.interpretedGoal)) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_INTERPRETED_GOAL_EMPTY],
      userMessage: "Episode plan interpretedGoal must be a non-empty string."
    };
  }

  const confidence = plan.confidence;
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_CONFIDENCE_INVALID],
      userMessage: "Episode plan confidence must be a number between 0 and 1."
    };
  }

  if (!GROUNDING_MODE_SET.has(plan.groundingMode)) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GROUNDING_MODE_INVALID],
      userMessage: "Episode plan groundingMode is invalid."
    };
  }

  const observedMaterial = plan.observedMaterial;
  if (!isPlainObject(observedMaterial)) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_OBSERVED_MATERIAL_INVALID],
      userMessage: "Episode plan observedMaterial must be an object with array fields."
    };
  }
  for (const key of OBSERVED_MATERIAL_KEYS) {
    if (!Array.isArray(observedMaterial[key])) {
      return {
        ok: false,
        errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_OBSERVED_MATERIAL_INVALID],
        userMessage: `Episode plan observedMaterial.${key} must be an array.`
      };
    }
  }

  if (!isPlainObject(plan.generationBrief)) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_INVALID],
      userMessage: "Episode plan generationBrief must be an object."
    };
  }

  return { ok: true, plan };
}

module.exports = {
  EPISODE_PLAN_SCHEMA_VERSION,
  GROUNDING_MODES,
  OBSERVED_MATERIAL_KEYS,
  GENERATION_BRIEF_SCHEMA_IDS,
  GENERATION_BRIEF_FIELD_CONTRACTS,
  EPISODE_PLAN_ERROR_CODES,
  validateEpisodePlan
};
