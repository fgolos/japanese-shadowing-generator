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
  AUTO_PRACTICE_FORMAT,
  isKnownPracticeFormat,
  isEnabledPracticeFormat
} = require("./episodePracticeFormatRegistry");
const { GROUNDING_MODES, MATERIAL_KEYS, BRIEF_LEARNER_SCOPE_MAX_CHARS, VOCABULARY_ITEM_MODES, VOCABULARY_ITEM_ORIGINS, VOCABULARY_ITEM_ORIGIN_SET } = require("./episodePlanContract");
const {
  TARGET_DURATION_BANDS,
  LEARNER_LEVELS,
  validateAndNormalizeGenerationSettings
} = require("./generationSettings");
const { isValidPracticeLength } = require("./drillCoreProfiles");
const { isStructurallyValidNormalizedImage } = require("./episodeInputContract");
const { resolveMixedReviewSelection } = require("./mixedReviewPlan");
const { MANUAL_VOCABULARY_MAX_TERMS } = require("./generatorCompatibilityProfiles");
const { parseManualVocabularyList } = require("./vocabularyListParser");

const PLANNED_GENERATION_INPUT_SCHEMA_VERSION = "planned_generation_input_v1";

// Structural mapping from a planner practice format to the canonical episode
// type the existing generators emit. This is the single source of truth for the
// adapter and the contract.
const FORMAT_TO_CANONICAL_EPISODE_TYPE = Object.freeze({
  [PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL]: "transformation_drill",
  [PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL]: "progressive_grammar_drill",
  [PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE]: "dialogue_practice",
  [PRACTICE_FORMAT_IDS.VOCABULARY_DRILL]: "vocabulary_drill",
  [PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON]: "guided_grammar_lesson",
  [PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL]: "active_production_drill",
  [PRACTICE_FORMAT_IDS.OWN_TEXT_MEMORIZATION]: "own_text_memorization"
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
// The only two accepted per-item vocabulary modes. exact_term preserves the
// supplied Japanese lexical form; requested_concept is realized by the generator
// as one Japanese item whose meaning the reviewer validates.
const VOCABULARY_ITEM_MODE_SET = new Set(Object.values(VOCABULARY_ITEM_MODES));
const ALLOWED_TARGET_DURATIONS_SEC = Object.freeze(
  Object.keys(TARGET_DURATION_BANDS).map((value) => Number(value))
);
const ALLOWED_TARGET_DURATION_SET = new Set(ALLOWED_TARGET_DURATIONS_SEC);

const ALLOWED_TOP_LEVEL_KEYS = new Set([
  "schemaVersion",
  "selectedPracticeFormat",
  "canonicalEpisodeType",
  "targetDurationSec",
  "practiceLength",
  "settings",
  "grounding",
  "generatorInput",
  "planningMetadata",
  "adaptationDiagnostics"
]);
const ALLOWED_GROUNDING_KEYS = new Set([
  "mode",
  "observedMaterial",
  "generatedSupportingMaterial"
]);
const ALLOWED_PLANNING_METADATA_KEYS = new Set([
  "requestedPracticeFormat",
  "selectionReason",
  "confidence",
  "interpretedGoal",
  "titleRu"
]);
const ALLOWED_DIAGNOSTICS_KEYS = new Set([
  "appliedPlanFields",
  "unappliedPlanFields",
  "warnings"
]);
// Allowed generatorInput keys per format (includes the `kind` discriminator).
const ALLOWED_GENERATOR_INPUT_KEYS = Object.freeze({
  [PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE]: new Set([
    "kind",
    "topic",
    "grammarFocus",
    "communicativeObjective",
    "learnerBoundaryText",
    "bannedConcepts"
  ]),
  [PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL]: new Set([
    "kind",
    "topic",
    "grammarTarget",
    "learnerLevel",
    "learnerScope",
    "topicPreferences"
  ]),
  [PRACTICE_FORMAT_IDS.VOCABULARY_DRILL]: new Set([
    "kind",
    "topic",
    "learnerLevel",
    "contentSource",
    "vocabularyTerms",
    "vocabularyItemModes",
    "vocabularyItemOrigin"
  ]),
  [PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL]: new Set([
    "kind",
    "topic",
    "grammarFocus",
    "learnerBoundaryText",
    "bannedConcepts",
    "mixedReview"
  ]),
  [PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON]: new Set([
    "kind",
    "topic",
    "grammarFocus",
    "learnerLevel",
    "learnerScope",
    "sourceMaterial",
    "learnerBoundaryText",
    "bannedConcepts"
  ]),
  [PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL]: new Set([
    "kind",
    "topic",
    "images",
    "optionalInstruction",
    "requiresAnalysis",
    "transformationPatterns",
    "examplesPerPattern",
    "requiredItemCount"
  ]),
  [PRACTICE_FORMAT_IDS.OWN_TEXT_MEMORIZATION]: new Set([
    "kind",
    "topic",
    "ownTextConfirmation",
    "episode"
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
  PLANNED_INPUT_PRACTICE_LENGTH_INVALID: "PLANNED_INPUT_PRACTICE_LENGTH_INVALID",
  PLANNED_INPUT_SETTINGS_INVALID: "PLANNED_INPUT_SETTINGS_INVALID",
  PLANNED_INPUT_DURATION_MISMATCH: "PLANNED_INPUT_DURATION_MISMATCH",
  PLANNED_INPUT_PRACTICE_LENGTH_MISMATCH: "PLANNED_INPUT_PRACTICE_LENGTH_MISMATCH",
  PLANNED_INPUT_GROUNDING_INVALID: "PLANNED_INPUT_GROUNDING_INVALID",
  PLANNED_INPUT_SOURCE_BOUND_GENERATED_NOT_EMPTY: "PLANNED_INPUT_SOURCE_BOUND_GENERATED_NOT_EMPTY",
  PLANNED_INPUT_GENERATOR_INPUT_INVALID: "PLANNED_INPUT_GENERATOR_INPUT_INVALID",
  PLANNED_INPUT_GENERATOR_INPUT_KIND_MISMATCH: "PLANNED_INPUT_GENERATOR_INPUT_KIND_MISMATCH",
  PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID: "PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID",
  PLANNED_INPUT_LEARNER_LEVEL_MISMATCH: "PLANNED_INPUT_LEARNER_LEVEL_MISMATCH",
  PLANNED_INPUT_VOCABULARY_CAPACITY_EXCEEDED: "PLANNED_INPUT_VOCABULARY_CAPACITY_EXCEEDED",
  PLANNED_INPUT_PLANNING_METADATA_INVALID: "PLANNED_INPUT_PLANNING_METADATA_INVALID",
  PLANNED_INPUT_REQUESTED_SELECTED_FORMAT_MISMATCH: "PLANNED_INPUT_REQUESTED_SELECTED_FORMAT_MISMATCH",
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

// learnerLevel and learnerScope are mutually exclusive. `required` demands one of
// them; otherwise both may be absent. A scope is bounded text, never a level.
function hasValidLevelOrScope(generatorInput, required) {
  const hasLevel = generatorInput.learnerLevel !== undefined;
  const hasScope = generatorInput.learnerScope !== undefined;
  if (hasLevel && hasScope) {
    return false;
  }
  if (hasScope) {
    return isNonEmptyString(generatorInput.learnerScope)
      && generatorInput.learnerScope.length <= BRIEF_LEARNER_SCOPE_MAX_CHARS;
  }
  if (hasLevel) {
    return LEARNER_LEVEL_SET.has(generatorInput.learnerLevel);
  }
  return !required;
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
    case PRACTICE_FORMAT_IDS.OWN_TEXT_MEMORIZATION: {
      if (!isNonEmptyString(generatorInput.topic)
        || !isPlainObject(generatorInput.ownTextConfirmation)
        || !isPlainObject(generatorInput.episode)) {
        return fieldInvalid;
      }
      return { ok: true };
    }
    case PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE: {
      if (!isNonEmptyString(generatorInput.topic)) {
        return fieldInvalid;
      }
      if (!isNonEmptyString(generatorInput.grammarFocus)) {
        return fieldInvalid;
      }
      if (
        generatorInput.communicativeObjective !== undefined &&
        generatorInput.communicativeObjective !== null &&
        !isNonEmptyString(generatorInput.communicativeObjective)
      ) {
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
    case PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL: {
      if (
        !isNonEmptyString(generatorInput.topic)
        || !isNonEmptyString(generatorInput.grammarFocus)
        || !isNonEmptyString(generatorInput.learnerBoundaryText)
      ) {
        return fieldInvalid;
      }
      if (!Array.isArray(generatorInput.bannedConcepts) || !isArrayOfNonEmptyStrings(generatorInput.bannedConcepts)) {
        return fieldInvalid;
      }
      // Optional explicit Mixed Review intent: it must resolve against the catalog.
      if (Object.prototype.hasOwnProperty.call(generatorInput, "mixedReview")
        && !resolveMixedReviewSelection(generatorInput.mixedReview).ok) {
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
      // Exactly one learner-level fact: the settings level OR the learner's stated scope.
      if (!hasValidLevelOrScope(generatorInput, true)) {
        return fieldInvalid;
      }
      if (!isArrayOfNonEmptyStrings(generatorInput.topicPreferences)) {
        return fieldInvalid;
      }
      return { ok: true };
    }
    case PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON: {
      if (!isNonEmptyString(generatorInput.topic)) {
        return fieldInvalid;
      }
      if (!isNonEmptyString(generatorInput.grammarFocus)) {
        return fieldInvalid;
      }
      if (!hasValidLevelOrScope(generatorInput, false)) {
        return fieldInvalid;
      }
      for (const field of ["sourceMaterial", "learnerBoundaryText"]) {
        if (
          generatorInput[field] !== undefined
          && generatorInput[field] !== null
          && !isNonEmptyString(generatorInput[field])
        ) {
          return fieldInvalid;
        }
      }
      if (!Array.isArray(generatorInput.bannedConcepts) || !isArrayOfNonEmptyStrings(generatorInput.bannedConcepts)) {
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
      // vocabularyItemOrigin is REQUIRED and explicit. It records the item
      // provenance the drill will actually use (supplied_source /
      // generated_supporting / free_topic). A missing or unknown origin fails
      // closed here; origin is never inferred from term presence or modes.
      const origin = generatorInput.vocabularyItemOrigin;
      if (!VOCABULARY_ITEM_ORIGIN_SET.has(origin)) {
        return fieldInvalid;
      }
      if (contentSource === VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST) {
        // A manual list is either planner-supplied source items or generated
        // supporting vocabulary; free_topic origin cannot carry a manual list.
        if (
          origin !== VOCABULARY_ITEM_ORIGINS.SUPPLIED_SOURCE
          && origin !== VOCABULARY_ITEM_ORIGINS.GENERATED_SUPPORTING
        ) {
          return fieldInvalid;
        }
      } else if (origin !== VOCABULARY_ITEM_ORIGINS.FREE_TOPIC) {
        // free_topic content must declare free_topic origin.
        return fieldInvalid;
      }
      if (typeof generatorInput.vocabularyTerms !== "string") {
        return fieldInvalid;
      }
      const hasModes = Object.prototype.hasOwnProperty.call(generatorInput, "vocabularyItemModes");
      const modes = generatorInput.vocabularyItemModes;
      if (contentSource === VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST) {
        if (generatorInput.vocabularyTerms.trim().length === 0) {
          return fieldInvalid;
        }
        // vocabularyItemModes is REQUIRED for a manual vocabulary list. It must be
        // an array of explicit per-item modes aligned 1:1 with the non-empty
        // supplied term lines (the same count parseManualVocabularyList yields),
        // and every entry must be exactly "exact_term" or "requested_concept".
        // A missing, short, long, or unknown-valued modes array fails closed so
        // requested_concept metadata can never be lost or silently defaulted.
        if (!hasModes || !Array.isArray(modes)) {
          return fieldInvalid;
        }
        const lineCount = parseManualVocabularyList(generatorInput.vocabularyTerms).length;
        if (modes.length !== lineCount) {
          return fieldInvalid;
        }
        if (!modes.every((mode) => VOCABULARY_ITEM_MODE_SET.has(mode))) {
          return fieldInvalid;
        }
      } else {
        // free_topic must carry an empty vocabularyTerms string and must not
        // carry any per-item mode metadata. The only accepted representation is
        // an absent field or an explicitly empty array; any non-empty modes
        // array is rejected.
        if (generatorInput.vocabularyTerms.length !== 0) {
          return fieldInvalid;
        }
        if (hasModes) {
          if (!Array.isArray(modes) || modes.length !== 0) {
            return fieldInvalid;
          }
        }
      }
      return { ok: true };
    }
    case PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL: {
      if (!isNonEmptyString(generatorInput.topic)) {
        return fieldInvalid;
      }
      // Reuse the universal request's strict normalized-image validator so the
      // same MIME, data-URL-prefix, and base64 rules apply here.
      if (!Array.isArray(generatorInput.images) || !generatorInput.images.every(isStructurallyValidNormalizedImage)) {
        return fieldInvalid;
      }
      if (!isNonEmptyString(generatorInput.optionalInstruction)) {
        return fieldInvalid;
      }
      if (generatorInput.requiresAnalysis !== true) {
        return fieldInvalid;
      }
      const hasPatterns = Object.prototype.hasOwnProperty.call(generatorInput, "transformationPatterns");
      const hasExamplesPerPattern = Object.prototype.hasOwnProperty.call(generatorInput, "examplesPerPattern");
      const hasRequiredItemCount = Object.prototype.hasOwnProperty.call(generatorInput, "requiredItemCount");
      if (hasPatterns || hasExamplesPerPattern || hasRequiredItemCount) {
        if (!hasPatterns || !hasExamplesPerPattern || !hasRequiredItemCount
          || !Array.isArray(generatorInput.transformationPatterns)
          || generatorInput.transformationPatterns.length === 0
          || !generatorInput.transformationPatterns.every((pattern) => isPlainObject(pattern)
            && hasOnlyAllowedKeys(pattern, new Set(["sourceForm", "targetForm"]))
            && Object.keys(pattern).length === 2
            && isNonEmptyString(pattern.sourceForm)
            && isNonEmptyString(pattern.targetForm))
          || !Number.isInteger(generatorInput.examplesPerPattern)
          || generatorInput.examplesPerPattern < 1
          || !Number.isInteger(generatorInput.requiredItemCount)
          || generatorInput.requiredItemCount !== generatorInput.transformationPatterns.length * generatorInput.examplesPerPattern
          || generatorInput.requiredItemCount > 100) {
          return fieldInvalid;
        }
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

  if (!isValidPracticeLength(input.practiceLength)) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_PRACTICE_LENGTH_INVALID,
      "Planned generation input practiceLength must be one of \"short\", \"normal\", or \"long\"."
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

  // Cross-field invariant: the embedded settings duration must agree with the
  // top-level targetDurationSec.
  if (input.settings.targetDurationSec !== input.targetDurationSec) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_DURATION_MISMATCH,
      "Planned generation input settings.targetDurationSec must equal targetDurationSec."
    );
  }

  // Cross-field invariant: the embedded settings content-volume mode must agree
  // with the top-level practiceLength.
  if (input.settings.practiceLength !== input.practiceLength) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_PRACTICE_LENGTH_MISMATCH,
      "Planned generation input settings.practiceLength must equal practiceLength."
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

  // Cross-field invariant: source_bound grounding may not carry any generated
  // supporting material; every generatedSupportingMaterial array must be empty.
  if (grounding.mode === GROUNDING_MODES.SOURCE_BOUND) {
    const hasGeneratedContent = MATERIAL_KEYS.some(
      (key) => Array.isArray(grounding.generatedSupportingMaterial[key])
        && grounding.generatedSupportingMaterial[key].length > 0
    );
    if (hasGeneratedContent) {
      return fail(
        PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_SOURCE_BOUND_GENERATED_NOT_EMPTY,
        "Planned generation input with source_bound grounding must not include generated supporting material."
      );
    }
  }

  // generatorInput: discriminated by kind === selectedPracticeFormat.
  const generatorInputResult = validateGeneratorInput(input.generatorInput, selectedPracticeFormat);
  if (!generatorInputResult.ok) {
    const userMessage = generatorInputResult.errorCode === PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_KIND_MISMATCH
      ? "Planned generation input generatorInput.kind must equal selectedPracticeFormat."
      : "Planned generation input generatorInput is missing or has invalid fields.";
    return fail(generatorInputResult.errorCode, userMessage);
  }

  // Cross-field invariant: the learner-level-bearing formats must keep
  // generatorInput.learnerLevel aligned with settings.learnerLevel.
  if (
    (selectedPracticeFormat === PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL
      || selectedPracticeFormat === PRACTICE_FORMAT_IDS.VOCABULARY_DRILL)
    // A stated scope replaces the level, so there is no level to align.
    && input.generatorInput.learnerScope === undefined
    && input.generatorInput.learnerLevel !== input.settings.learnerLevel
  ) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_LEARNER_LEVEL_MISMATCH,
      "Planned generation input generatorInput.learnerLevel must equal settings.learnerLevel."
    );
  }

  // Cross-field invariant: a manual vocabulary list must parse into at least one
  // entry. A manual list is the user's authoritative term set, so it is NOT
  // rejected against the per-duration capacity table (4/7/10); only an absurd /
  // unsafe list size is rejected, matching the finalized vocabulary generator's
  // absolute cap. Parsing here mirrors the generator's parseManualVocabularyList
  // (newline-delimited), so a single supplied string holding many
  // newline-separated terms is counted as many entries rather than one.
  if (
    selectedPracticeFormat === PRACTICE_FORMAT_IDS.VOCABULARY_DRILL
    && input.generatorInput.contentSource === VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST
  ) {
    const parsedEntries = parseManualVocabularyList(input.generatorInput.vocabularyTerms);
    if (parsedEntries.length < 1) {
      return fail(
        PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID,
        "Planned generation input manual vocabulary list must contain at least one entry."
      );
    }
    if (parsedEntries.length > MANUAL_VOCABULARY_MAX_TERMS) {
      return fail(
        PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_VOCABULARY_CAPACITY_EXCEEDED,
        "Planned generation input manual vocabulary list exceeds the maximum supported list size."
      );
    }
  }

  // planningMetadata: strict { requestedPracticeFormat, selectionReason,
  // confidence, interpretedGoal, optional titleRu } carried directly from the validated plan.
  const planningMetadata = input.planningMetadata;
  if (!isPlainObject(planningMetadata) || !hasOnlyAllowedKeys(planningMetadata, ALLOWED_PLANNING_METADATA_KEYS)) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_PLANNING_METADATA_INVALID,
      "Planned generation input planningMetadata has an invalid shape."
    );
  }
  const requestedPracticeFormat = planningMetadata.requestedPracticeFormat;
  if (requestedPracticeFormat !== AUTO_PRACTICE_FORMAT) {
    // An explicit requested format must be a known, currently enabled format,
    // not merely a recognized one.
    if (!isKnownPracticeFormat(requestedPracticeFormat) || !isEnabledPracticeFormat(requestedPracticeFormat)) {
      return fail(
        PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_PLANNING_METADATA_INVALID,
        "Planned generation input planningMetadata.requestedPracticeFormat is invalid."
      );
    }
    // Cross-field invariant: an explicit requested format must equal the format
    // that was ultimately selected.
    if (requestedPracticeFormat !== selectedPracticeFormat) {
      return fail(
        PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_REQUESTED_SELECTED_FORMAT_MISMATCH,
        "Planned generation input planningMetadata.requestedPracticeFormat must equal selectedPracticeFormat when not auto."
      );
    }
  }
  if (!isNonEmptyString(planningMetadata.selectionReason)) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_PLANNING_METADATA_INVALID,
      "Planned generation input planningMetadata.selectionReason must be a non-empty string."
    );
  }
  if (
    typeof planningMetadata.confidence !== "number"
    || !Number.isFinite(planningMetadata.confidence)
    || planningMetadata.confidence < 0
    || planningMetadata.confidence > 1
  ) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_PLANNING_METADATA_INVALID,
      "Planned generation input planningMetadata.confidence must be a number between 0 and 1."
    );
  }
  if (!isNonEmptyString(planningMetadata.interpretedGoal)) {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_PLANNING_METADATA_INVALID,
      "Planned generation input planningMetadata.interpretedGoal must be a non-empty string."
    );
  }
  if (Object.prototype.hasOwnProperty.call(planningMetadata, "titleRu") && typeof planningMetadata.titleRu !== "string") {
    return fail(
      PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_PLANNING_METADATA_INVALID,
      "Planned generation input planningMetadata.titleRu must be a string when present."
    );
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
