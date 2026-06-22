"use strict";

// Planned generation input contract (planned_generation_input_v1).
//
// Phase 2A: this is the deterministic, runtime-inert boundary between the
// universal episode planner (episode_plan_v1) and the existing finalized
// generators. It defines a STRICT discriminated union describing exactly what a
// downstream generator would need, derived purely from a validated plan.
//
// IMPORTANT DESIGN CONSTRAINTS:
// - Validation here is STRUCTURAL only. It never inspects text using keywords,
//   prefixes, regexes, script detection, line counts, or vocabulary lists.
// - This contract is not wired into /api/generate-lesson and no generator,
//   analyzer, provider, audio, or artifact service is invoked.
// - Universal-request fields (for example contentSource) are NOT part of the
//   common output. The vocabulary `contentSource` discriminator is an
//   internal-only compatibility value that lives solely inside the private
//   vocabulary generatorInput variant.

const {
  PRACTICE_FORMAT_IDS,
  isKnownPracticeFormat,
  isEnabledPracticeFormat
} = require("./episodePracticeFormatRegistry");
const { GROUNDING_MODES, MATERIAL_KEYS } = require("./episodePlanContract");
const {
  TARGET_DURATION_BANDS,
  LEARNER_LEVELS,
  validateAndNormalizeGenerationSettings
} = require("./generationSettings");

const PLANNED_GENERATION_INPUT_SCHEMA_VERSION = "planned_generation_input_v1";

// Structural mapping from a planner practice format to the canonical episode
// type the existing generators emit. This is the single source of truth for the
// adapter and the contract.
const FORMAT_TO_CANONICAL_EPISODE_TYPE = Object.freeze({
  [PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL]: "transformation_drill",
  [PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL]: "progressive_grammar_drill",
  [PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE]: "dialogue_practice",
  [PRACTICE_FORMAT_IDS.VOCABULARY_DRILL]: "vocabulary_drill"
});

// Internal-only vocabulary content-source compatibility values. These are NOT
// universal-request content sources; they exist only to drive the existing
// vocabulary generator's manual-list vs free-topic behavior.
const VOCABULARY_CONTENT_SOURCES = Object.freeze({
  MANUAL_VOCABULARY_LIST: "manual_vocabulary_list",
  FREE_TOPIC: "free_topic"
});

const GROUNDING_MODE_SET = new Set(Object.values(GROUNDING_MODES));
const LEARNER_LEVEL_SET = new Set(LEARNER_LEVELS);
const ALLOWED_TARGET_DURATIONS_SEC = Object.freeze(
  Object.keys(TARGET_DURATION_BANDS).map((value) => Number(value))
);
const ALLOWED_TARGET_DURATION_SET = new Set(ALLOWED_TARGET_DURATIONS_SEC);

const ALLOWED_TOP_LEVEL_KEYS = new Set([
  "schemaVersion",
  "selectedPracticeFormat",
  "canonicalEpisodeType",
  "targetDurationSec",
  "settings",
  "grounding",
  "generatorInput",
  "adaptationDiagnostics"
]);
const ALLOWED_GROUNDING_KEYS = new Set([
  "mode",
  "observedMaterial",
  "generatedSupportingMaterial"
]);
const ALLOWED_DIAGNOSTICS_KEYS = new Set([
  "appliedPlanFields",
  "unappliedPlanFields",
  "warnings"
]);
const ALLOWED_IMAGE_KEYS = new Set(["mimeType", "dataUrl"]);

// Allowed generatorInput keys per format (includes the `kind` discriminator).
const ALLOWED_GENERATOR_INPUT_KEYS = Object.freeze({
  [PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE]: new Set([
    "kind",
    "topic",
    "grammarFocus",
    "learnerBoundaryText",
    "bannedConcepts"
  ]),
  [PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL]: new Set([
    "kind",
    "topic",
    "grammarTarget",
    "learnerLevel",
    "topicPreferences"
  ]),
  [PRACTICE_FORMAT_IDS.VOCABULARY_DRILL]: new Set([
    "kind",
    "topic",
    "learnerLevel",
    "contentSource",
    "vocabularyTerms"
  ]),
  [PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL]: new Set([
    "kind",
    "topic",
    "images",
    "optionalInstruction",
    "requiresAnalysis"
  ])
});

const PLANNED_GENERATION_INPUT_ERROR_CODES = Object.freeze({
  PLANNED_INPUT_NOT_OBJECT: "PLANNED_INPUT_NOT_OBJECT",
  PLANNED_INPUT_UNKNOWN_FIELD: "PLANNED_INPUT_UNKNOWN_FIELD",
  PLANNED_INPUT_SCHEMA_VERSION_INVALID: "PLANNED_INPUT_SCHEMA_VERSION_INVALID",
  PLANNED_INPUT_SELECTED_FORMAT_UNKNOWN: "PLANNED_INPUT_SELECTED_FORMAT_UNKNOWN",
  PLANNED_INPUT_SELECTED_FORMAT_DISABLED: "PLANNED_INPUT_SELECTED_FORMAT_DISABLED",
  PLANNED_INPUT_CANONICAL_TYPE_INVALID: "PLANNED_INPUT_CANONICAL_TYPE_INVALID",
  PLANNED_INPUT_TARGET_DURATION_INVALID: "PLANNED_INPUT_TARGET_DURATION_INVALID",
  PLANNED_INPUT_SETTINGS_INVALID: "PLANNED_INPUT_SETTINGS_INVALID",
  PLANNED_INPUT_GROUNDING_INVALID: "PLANNED_INPUT_GROUNDING_INVALID",
  PLANNED_INPUT_GENERATOR_INPUT_INVALID: "PLANNED_INPUT_GENERATOR_INPUT_INVALID",
  PLANNED_INPUT_GENERATOR_INPUT_KIND_MISMATCH: "PLANNED_INPUT_GENERATOR_INPUT_KIND_MISMATCH",
  PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID: "PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID",
  PLANNED_INPUT_DIAGNOSTICS_INVALID: "PLANNED_INPUT_DIAGNOSTICS_INVALID"
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isArrayOfNonEmptyStrings(value) {
  return Array.isArray(value) && value.every((item) => isNonEmptyString(item));
}

function hasOnlyAllowedKeys(object, allowedKeys) {
  return Object.keys(object).every((key) => allowedKeys.has(key));
}

function isStrictMaterialContainer(container) {
  if (!isPlainObject(container)) {
    return false;
  }
  for (const key of Object.keys(container)) {
    if (!MATERIAL_KEYS.includes(key)) {
      return false;
    }
  }
  return MATERIAL_KEYS.every((key) => Array.isArray(container[key]));
}

function isValidNormalizedImage(entry) {
  if (!isPlainObject(entry)) {
    return false;
  }
  if (!hasOnlyAllowedKeys(entry, ALLOWED_IMAGE_KEYS)) {
    return false;
  }
  return isNonEmptyString(entry.mimeType) && isNonEmptyString(entry.dataUrl);
}

function fail(errorCode, userMessage) {
  return { ok: false, errorCodes: [errorCode], userMessage };
}

// Validate a format-specific generatorInput. Returns { ok: true } or
// { ok: false, errorCode }.
function validateGeneratorInput(generatorInput, selectedPracticeFormat) {
  if (!isPlainObject(generatorInput)) {
    return { ok: false, errorCode: PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_INVALID };
  }

  if (generatorInput.kind !== selectedPracticeFormat) {
    return { ok: false, errorCode: PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_KIND_MISMATCH };
  }

  const allowedKeys = ALLOWED_GENERATOR_INPUT_KEYS[selectedPracticeFormat];
  if (!allowedKeys) {
    return { ok: false, errorCode: PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_INVALID };
  }
  if (!hasOnlyAllowedKeys(generatorInput, allowedKeys)) {
    return { ok: false, errorCode: PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID };
  }

  const fieldInvalid = {
    ok: false,
    errorCode: PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID
  };

  switch (selectedPracticeFormat) {
    case PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE: {
      if (!isNonEmptyString(generatorInput.topic)) {
        return fieldInvalid;
      }
      if (!isNonEmptyString(generatorInput.grammarFocus)) {
        return fieldInvalid;
      }
      if (!isNonEmptyString(generatorInput.learnerBoundaryText)) {
        return fieldInvalid;
      }
      if (!Array.isArray(generatorInput.bannedConcepts) || !isArrayOfNonEmptyStrings(generatorInput.bannedConcepts)) {
        return fieldInvalid;
      }
      return { ok: true };
    }
    case PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL: {
      if (!isNonEmptyString(generatorInput.topic)) {
        return fieldInvalid;
      }
      if (!isNonEmptyString(generatorInput.grammarTarget)) {
        return fieldInvalid;
      }
      if (!LEARNER_LEVEL_SET.has(generatorInput.learnerLevel)) {
        return fieldInvalid;
      }
      if (!isArrayOfNonEmptyStrings(generatorInput.topicPreferences)) {
        return fieldInvalid;
      }
      return { ok: true };
    }
    case PRACTICE_FORMAT_IDS.VOCABULARY_DRILL: {
      if (!isNonEmptyString(generatorInput.topic)) {
        return fieldInvalid;
      }
      if (!LEARNER_LEVEL_SET.has(generatorInput.learnerLevel)) {
        return fieldInvalid;
      }
      const contentSource = generatorInput.contentSource;
      if (
        contentSource !== VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST
        && contentSource !== VOCABULARY_CONTENT_SOURCES.FREE_TOPIC
      ) {
        return fieldInvalid;
      }
      if (typeof generatorInput.vocabularyTerms !== "string") {
        return fieldInvalid;
      }
      if (contentSource === VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST) {
        if (generatorInput.vocabularyTerms.trim().length === 0) {
          return fieldInvalid;
        }
      } else if (generatorInput.vocabularyTerms.length !== 0) {
        // free_topic must carry an empty vocabularyTerms string.
        return fieldInvalid;
      }
      return { ok: true };
    }
    case PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL: {
      if (!isNonEmptyString(generatorInput.topic)) {
        return fieldInvalid;
      }
      if (!Array.isArray(generatorInput.images) || !generatorInput.images.every(isValidNormalizedImage)) {
        return fieldInvalid;
      }
      if (!isNonEmptyString(generatorInput.optionalInstruction)) {
        return fieldInvalid;
      }
      if (generatorInput.requiresAnalysis !== true) {
        return fieldInvalid;
      }
      return { ok: true };
    }
    default:
      return { ok: false, errorCode: PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_INVALID };
  }
}

// Structurally validate a planned_generation_input_v1 object.
//
// Returns:
//   { ok: true, plannedGenerationInput }
//   { ok: false, errorCodes: [...], userMessage }
function validatePlannedGenerationInput(plannedGenerationInput) {
  const input = plannedGenerationInput;
  if (!isPlainObject(input)) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_NOT_OBJECT,
      "Planned generation input must be an object."
    );
  }

  if (!hasOnlyAllowedKeys(input, ALLOWED_TOP_LEVEL_KEYS)) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_UNKNOWN_FIELD,
      "Planned generation input has an unsupported top-level field."
    );
  }

  if (input.schemaVersion !== PLANNED_GENERATION_INPUT_SCHEMA_VERSION) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_SCHEMA_VERSION_INVALID,
      "Planned generation input schemaVersion is invalid."
    );
  }

  const selectedPracticeFormat = input.selectedPracticeFormat;
  if (!isKnownPracticeFormat(selectedPracticeFormat)) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_SELECTED_FORMAT_UNKNOWN,
      "Planned generation input selectedPracticeFormat is not recognized."
    );
  }
  if (!isEnabledPracticeFormat(selectedPracticeFormat)) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_SELECTED_FORMAT_DISABLED,
      "Planned generation input selectedPracticeFormat is not enabled."
    );
  }

  const expectedCanonicalType = FORMAT_TO_CANONICAL_EPISODE_TYPE[selectedPracticeFormat];
  if (input.canonicalEpisodeType !== expectedCanonicalType) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_CANONICAL_TYPE_INVALID,
      "Planned generation input canonicalEpisodeType does not match the selected format."
    );
  }

  if (
    typeof input.targetDurationSec !== "number"
    || !Number.isFinite(input.targetDurationSec)
    || !ALLOWED_TARGET_DURATION_SET.has(input.targetDurationSec)
  ) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_TARGET_DURATION_INVALID,
      "Planned generation input targetDurationSec must be one of 180, 300, or 420."
    );
  }

  // settings must be a complete, valid, normalized generation-settings object.
  if (!isPlainObject(input.settings)) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_SETTINGS_INVALID,
      "Planned generation input settings must be a normalized settings object."
    );
  }
  const settingsValidation = validateAndNormalizeGenerationSettings(input.settings);
  if (!settingsValidation.ok) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_SETTINGS_INVALID,
      "Planned generation input settings are not a valid normalized settings object."
    );
  }
  // Require the provided settings to already be fully normalized (no missing or
  // extra keys, identical values), so nothing is silently filled in.
  const normalizedSettings = settingsValidation.settings;
  const settingsKeysMatch = Object.keys(normalizedSettings).length === Object.keys(input.settings).length
    && Object.keys(normalizedSettings).every(
      (key) => Object.prototype.hasOwnProperty.call(input.settings, key)
        && input.settings[key] === normalizedSettings[key]
    );
  if (!settingsKeysMatch) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_SETTINGS_INVALID,
      "Planned generation input settings must be a fully normalized settings object."
    );
  }

  // grounding: strict { mode, observedMaterial, generatedSupportingMaterial }.
  const grounding = input.grounding;
  if (!isPlainObject(grounding) || !hasOnlyAllowedKeys(grounding, ALLOWED_GROUNDING_KEYS)) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GROUNDING_INVALID,
      "Planned generation input grounding has an invalid shape."
    );
  }
  if (!GROUNDING_MODE_SET.has(grounding.mode)) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GROUNDING_INVALID,
      "Planned generation input grounding.mode is invalid."
    );
  }
  if (!isStrictMaterialContainer(grounding.observedMaterial)) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GROUNDING_INVALID,
      "Planned generation input grounding.observedMaterial is invalid."
    );
  }
  if (!isStrictMaterialContainer(grounding.generatedSupportingMaterial)) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GROUNDING_INVALID,
      "Planned generation input grounding.generatedSupportingMaterial is invalid."
    );
  }

  // generatorInput: discriminated by kind === selectedPracticeFormat.
  const generatorInputResult = validateGeneratorInput(input.generatorInput, selectedPracticeFormat);
  if (!generatorInputResult.ok) {
    const userMessage = generatorInputResult.errorCode === PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_KIND_MISMATCH
      ? "Planned generation input generatorInput.kind must equal selectedPracticeFormat."
      : "Planned generation input generatorInput is missing or has invalid fields.";
    return fail(generatorInputResult.errorCode, userMessage);
  }

  // adaptationDiagnostics: strict arrays.
  const diagnostics = input.adaptationDiagnostics;
  if (!isPlainObject(diagnostics) || !hasOnlyAllowedKeys(diagnostics, ALLOWED_DIAGNOSTICS_KEYS)) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_DIAGNOSTICS_INVALID,
      "Planned generation input adaptationDiagnostics has an invalid shape."
    );
  }
  for (const key of ALLOWED_DIAGNOSTICS_KEYS) {
    if (!Array.isArray(diagnostics[key])) {
      return fail(
        PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_DIAGNOSTICS_INVALID,
        `Planned generation input adaptationDiagnostics.${key} must be an array.`
      );
    }
  }

  return { ok: true, plannedGenerationInput: input };
}

module.exports = {
  PLANNED_GENERATION_INPUT_SCHEMA_VERSION,
  FORMAT_TO_CANONICAL_EPISODE_TYPE,
  VOCABULARY_CONTENT_SOURCES,
  ALLOWED_GENERATOR_INPUT_KEYS,
  PLANNED_GENERATION_INPUT_ERROR_CODES,
  validatePlannedGenerationInput
};
