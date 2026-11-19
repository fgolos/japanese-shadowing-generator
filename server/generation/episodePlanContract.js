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
  isEnabledPracticeFormat,
  isAutoSelectableFormat
} = require("./episodePracticeFormatRegistry");

const EPISODE_PLAN_SCHEMA_VERSION = "episode_plan_v1";

const GROUNDING_MODES = Object.freeze({
  SOURCE_BOUND: "source_bound",
  SOURCE_PLUS_GENERATED: "source_plus_generated",
  TOPIC_INSPIRED: "topic_inspired"
});

const GROUNDING_MODE_SET = new Set(Object.values(GROUNDING_MODES));

// Ordered per-item vocabulary request modes. The planner classifies every
// supplied vocabulary item explicitly; the application never infers language or
// intent. exact_term means the supplied Japanese lexical form is preserved
// byte-identically; requested_concept means the generator produces one Japanese
// lexical item realizing the supplied (possibly non-Japanese) concept.
const VOCABULARY_ITEM_MODES = Object.freeze({
  EXACT_TERM: "exact_term",
  REQUESTED_CONCEPT: "requested_concept"
});

const VOCABULARY_ITEM_MODE_SET = new Set(Object.values(VOCABULARY_ITEM_MODES));

// Explicit provenance origin for the vocabulary a drill will actually use. The
// origin is authored deterministically by the adapter from planner-supplied
// structure; the application NEVER infers it from item modes, from whether the
// term list happens to be non-empty, or by inspecting item language/content.
// - supplied_source:      planner-supplied generationBrief.suppliedVocabularyItems.
// - generated_supporting: plan generatedSupportingMaterial.vocabulary.
// - free_topic:           genuine free-topic generation with no seed items.
const VOCABULARY_ITEM_ORIGINS = Object.freeze({
  SUPPLIED_SOURCE: "supplied_source",
  GENERATED_SUPPORTING: "generated_supporting",
  FREE_TOPIC: "free_topic"
});

const VOCABULARY_ITEM_ORIGIN_SET = new Set(Object.values(VOCABULARY_ITEM_ORIGINS));

// The complete set of allowed top-level keys in an episode_plan_v1 object. The
// plan schema is strict: any other top-level property is rejected.
const ALLOWED_PLAN_KEYS = new Set([
  "schemaVersion",
  "requestedPracticeFormat",
  "selectedPracticeFormat",
  "selectionReason",
  "confidence",
  "interpretedGoal",
  "groundingMode",
  "observedMaterial",
  "generatedSupportingMaterial",
  "generationBrief"
]);

// Material provenance keys. The plan explicitly distinguishes supplied material
// (observedMaterial) from generated supporting material
// (generatedSupportingMaterial). Both use the same array fields.
const MATERIAL_KEYS = Object.freeze([
  "grammarPoints",
  "vocabulary",
  "examples",
  "instructions"
]);

// Backwards-compatible alias for the supplied-material keys.
const OBSERVED_MATERIAL_KEYS = MATERIAL_KEYS;

// Discriminated, format-specific generation-brief contracts. Each brief carries
// a `kind` discriminator equal to the selected practice format. These contracts
// are validated structurally; they never judge Japanese linguistic correctness.
//
// - requiredStringFields: must be present and non-empty strings.
// - requiredArrayFields: must be present and arrays (contents unconstrained).
// - generationConstraints is always required as an array of non-empty strings.
// - fieldsRequiredTogether: groups of optional keys that are only meaningful as
//   a set, so a brief must carry all keys of a group or none of them.
//
// The planner prompt renders its brief schemas from this object. Every rule the
// validator enforces on a brief must therefore be expressed here (or in the
// constants below), never only in validator code, or the model is asked to
// satisfy a rule it was never told about.
const BRIEF_OPTIONAL_INTEGER_MIN = 1;
const BRIEF_OPTIONAL_INTEGER_MAX = 20;
const TRANSFORMATION_COVERAGE_MAX_ITEMS = 100;
// The learner's own stated course/lesson scope (optional brief field). It is carried
// as text; it is never parsed or mapped onto a level.
const BRIEF_LEARNER_SCOPE_MAX_CHARS = 600;

const GENERATION_BRIEF_CONTRACTS = Object.freeze({
  transformation_drill: Object.freeze({
    requiredStringFields: Object.freeze([
      "learningTarget",
      "transformationDimension",
      "sourceMaterialSummary"
    ]),
    requiredArrayFields: Object.freeze([]),
    optionalItemArrayFields: Object.freeze({
      transformationPatterns: Object.freeze({
        itemSchemaHint: Object.freeze({
          sourceForm: "exact learner-supplied source form",
          targetForm: "exact learner-supplied target form"
        }),
        validateItem: validateTransformationPattern
      })
    }),
    optionalIntegerFields: Object.freeze(["examplesPerPattern"]),
    fieldsRequiredTogether: Object.freeze([
      Object.freeze(["transformationPatterns", "examplesPerPattern"])
    ])
  }),
  progressive_sentence_drill: Object.freeze({
    requiredStringFields: Object.freeze([
      "targetStructureOrGoal",
      "progressionObjective",
      "sourceMaterialSummary"
    ]),
    requiredArrayFields: Object.freeze([]),
    optionalStringFields: Object.freeze(["learnerScope"])
  }),
  dialogue_practice: Object.freeze({
    requiredStringFields: Object.freeze([
      "scenario",
      "communicativeObjective",
      "targetLanguageOrMaterial"
    ]),
    requiredArrayFields: Object.freeze([])
  }),
  active_production_drill: Object.freeze({
    // productionObjective: what the learner should be able to say after the drill.
    // targetLanguageOrMaterial: the grammar or vocabulary to practice.
    // learnerScope: the learner level and the grammar already known, so the model
    // sentences stay within it; the generator never assumes a level of its own.
    requiredStringFields: Object.freeze([
      "productionObjective",
      "targetLanguageOrMaterial",
      "learnerScope"
    ]),
    requiredArrayFields: Object.freeze([])
  }),
  guided_grammar_lesson: Object.freeze({
    // Only the grammar focus is fundamentally required. The scope summary is the
    // planner's interpretation of how much of that focus fits one lesson; the
    // analyzer may still narrow it further and report the narrowing.
    requiredStringFields: Object.freeze([
      "grammarFocus",
      "lessonScopeSummary"
    ]),
    requiredArrayFields: Object.freeze([]),
    optionalArrayFields: Object.freeze(["sourceMaterialNotes"]),
    optionalStringFields: Object.freeze(["learnerScope"])
  }),
  vocabulary_drill: Object.freeze({
    requiredStringFields: Object.freeze([
      "vocabularySelectionObjective",
      "topicOrSourceScope"
    ]),
    requiredArrayFields: Object.freeze([]),
    // Single ordered, per-item vocabulary request. Each entry is
    // { value, mode } where mode is exact_term or requested_concept. Item count,
    // item order, and the interleaving of exact terms and concepts are all
    // authoritative — the planner must not group all terms before all concepts.
    // An empty array means no supplied items (auto / free-topic selection).
    itemArrayFields: Object.freeze({
      suppliedVocabularyItems: Object.freeze({
        itemSchemaHint: Object.freeze({
          value: "non-empty Japanese term or non-Japanese concept",
          mode: "exact_term | requested_concept"
        }),
        validateItem: validateSuppliedVocabularyItem
      })
    })
  })
});

const EPISODE_PLAN_ERROR_CODES = Object.freeze({
  EPISODE_PLAN_NOT_OBJECT: "EPISODE_PLAN_NOT_OBJECT",
  EPISODE_PLAN_UNKNOWN_FIELD: "EPISODE_PLAN_UNKNOWN_FIELD",
  EPISODE_PLAN_REQUESTED_FORMAT_UNAVAILABLE_FORBIDDEN: "EPISODE_PLAN_REQUESTED_FORMAT_UNAVAILABLE_FORBIDDEN",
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
  EPISODE_PLAN_GENERATED_MATERIAL_INVALID: "EPISODE_PLAN_GENERATED_MATERIAL_INVALID",
  EPISODE_PLAN_SOURCE_BOUND_GENERATED_NOT_EMPTY: "EPISODE_PLAN_SOURCE_BOUND_GENERATED_NOT_EMPTY",
  EPISODE_PLAN_GENERATION_BRIEF_INVALID: "EPISODE_PLAN_GENERATION_BRIEF_INVALID",
  EPISODE_PLAN_GENERATION_BRIEF_KIND_MISMATCH: "EPISODE_PLAN_GENERATION_BRIEF_KIND_MISMATCH",
  EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID: "EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID"
});

// Why a generation brief was rejected. EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID
// covers many different mistakes; these say which kind it was without echoing
// anything the model wrote.
const EPISODE_PLAN_BRIEF_REASON_CODES = Object.freeze({
  UNKNOWN_FIELD: "EPISODE_PLAN_BRIEF_UNKNOWN_FIELD",
  REQUIRED_FIELD_INVALID: "EPISODE_PLAN_BRIEF_REQUIRED_FIELD_INVALID",
  OPTIONAL_FIELD_INVALID: "EPISODE_PLAN_BRIEF_OPTIONAL_FIELD_INVALID",
  PAIRED_FIELDS_INCOMPLETE: "EPISODE_PLAN_BRIEF_PAIRED_FIELDS_INCOMPLETE",
  COVERAGE_TOO_LARGE: "EPISODE_PLAN_BRIEF_COVERAGE_TOO_LARGE"
});

// Field names written by the model are untrusted. A name is quoted back only
// when it is a plain identifier; anything else is described, not repeated.
const SAFE_FIELD_NAME_PATTERN = /^[A-Za-z0-9_]{1,60}$/;

function describeFieldName(name) {
  return typeof name === "string" && SAFE_FIELD_NAME_PATTERN.test(name)
    ? `"${name}"`
    : "(a key that is not a plain identifier)";
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isArrayOfNonEmptyStrings(value) {
  return Array.isArray(value) && value.every((item) => isNonEmptyString(item));
}

// Structurally validate a single ordered vocabulary request item. Each item must
// be exactly { value, mode }, where value is a non-empty single-line string and
// mode is a recognized vocabulary item mode. The single-line rule keeps the
// downstream newline-delimited generator input aligned 1:1 with the mode list.
function validateSuppliedVocabularyItem(item) {
  if (!isPlainObject(item)) {
    return false;
  }
  const keys = Object.keys(item);
  if (keys.length !== 2 || !keys.includes("value") || !keys.includes("mode")) {
    return false;
  }
  if (!isNonEmptyString(item.value) || /[\r\n]/.test(item.value)) {
    return false;
  }
  return VOCABULARY_ITEM_MODE_SET.has(item.mode);
}

function validateTransformationPattern(item) {
  if (!isPlainObject(item)) {
    return false;
  }
  const keys = Object.keys(item);
  return keys.length === 2
    && keys.includes("sourceForm")
    && keys.includes("targetForm")
    && isNonEmptyString(item.sourceForm)
    && isNonEmptyString(item.targetForm);
}

function validateMaterialContainer(container) {
  if (!isPlainObject(container)) {
    return false;
  }
  // Strict: only the documented material keys are allowed, and each must be an
  // array of non-empty strings. Any extra property, non-array value, or
  // non-empty-string entry makes the container invalid. Empty arrays remain
  // valid. Provider output is untrusted, so blank strings, numbers, objects,
  // and nested arrays are all rejected here structurally.
  for (const key of Object.keys(container)) {
    if (!MATERIAL_KEYS.includes(key)) {
      return false;
    }
  }
  return MATERIAL_KEYS.every((key) => isArrayOfNonEmptyStrings(container[key]));
}

// Validate a discriminated, format-specific generation brief.
function validateGenerationBrief(brief, selectedPracticeFormat) {
  if (!isPlainObject(brief)) {
    return { ok: false, errorCode: EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_INVALID };
  }

  if (brief.kind !== selectedPracticeFormat) {
    return { ok: false, errorCode: EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_KIND_MISMATCH };
  }

  const contract = GENERATION_BRIEF_CONTRACTS[selectedPracticeFormat];
  if (!contract) {
    return { ok: false, errorCode: EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_INVALID };
  }

  const optionalArrayFields = Array.isArray(contract.optionalArrayFields)
    ? contract.optionalArrayFields
    : [];
  const itemArrayFields = isPlainObject(contract.itemArrayFields) ? contract.itemArrayFields : {};
  const itemArrayFieldNames = Object.keys(itemArrayFields);
  const optionalItemArrayFields = isPlainObject(contract.optionalItemArrayFields)
    ? contract.optionalItemArrayFields
    : {};
  const optionalItemArrayFieldNames = Object.keys(optionalItemArrayFields);
  const optionalIntegerFields = Array.isArray(contract.optionalIntegerFields)
    ? contract.optionalIntegerFields
    : [];
  const optionalStringFields = Array.isArray(contract.optionalStringFields)
    ? contract.optionalStringFields
    : [];
  const allowedKeys = new Set([
    "kind",
    "generationConstraints",
    ...contract.requiredStringFields,
    ...contract.requiredArrayFields,
    ...optionalArrayFields,
    ...itemArrayFieldNames,
    ...optionalItemArrayFieldNames,
    ...optionalIntegerFields,
    ...optionalStringFields
  ]);
  // Every problem is collected rather than stopping at the first, so a rejected
  // brief can be corrected in one pass. Messages name contract fields only.
  const problems = [];
  const report = (code, message) => problems.push({ code, message });
  const has = (field) => Object.prototype.hasOwnProperty.call(brief, field);
  const describeItemShape = (spec) => `{ ${Object.keys((spec && spec.itemSchemaHint) || {}).join(", ")} }`;
  const REASON = EPISODE_PLAN_BRIEF_REASON_CODES;

  const unknownKeys = Object.keys(brief).filter((key) => !allowedKeys.has(key));
  if (unknownKeys.length > 0) {
    report(
      REASON.UNKNOWN_FIELD,
      `generationBrief has unsupported key(s): ${unknownKeys.map(describeFieldName).join(", ")}. `
        + `A ${selectedPracticeFormat} brief may contain only: ${Array.from(allowedKeys).join(", ")}.`
    );
  }

  for (const field of contract.requiredStringFields) {
    if (!isNonEmptyString(brief[field])) {
      report(REASON.REQUIRED_FIELD_INVALID, `generationBrief.${field} is required and must be a non-empty string.`);
    }
  }

  // Required brief arrays must contain only non-empty strings. Empty arrays
  // remain valid. Provider output is untrusted, so malformed entries are
  // rejected structurally.
  for (const field of contract.requiredArrayFields) {
    if (!isArrayOfNonEmptyStrings(brief[field])) {
      report(
        REASON.REQUIRED_FIELD_INVALID,
        `generationBrief.${field} is required and must be an array of non-empty strings.`
      );
    }
  }

  // Optional brief arrays remain valid when absent, but when present must contain
  // only non-empty strings.
  for (const field of optionalArrayFields) {
    if (has(field) && !isArrayOfNonEmptyStrings(brief[field])) {
      report(
        REASON.OPTIONAL_FIELD_INVALID,
        `generationBrief.${field} is optional. When present it must be an array of non-empty strings; `
          + "leave the key out instead of sending null."
      );
    }
  }

  // Ordered item-array fields (vocabulary suppliedVocabularyItems) must be present
  // and an array; every element must satisfy the field's item validator. An empty
  // array is valid (no supplied items). Order is preserved and never reordered.
  for (const field of itemArrayFieldNames) {
    const value = brief[field];
    const validateItem = itemArrayFields[field] && itemArrayFields[field].validateItem;
    if (!Array.isArray(value)) {
      report(REASON.REQUIRED_FIELD_INVALID, `generationBrief.${field} is required and must be an array (it may be empty).`);
    } else if (typeof validateItem === "function" && !value.every((element) => validateItem(element))) {
      report(
        REASON.REQUIRED_FIELD_INVALID,
        `Every element of generationBrief.${field} must be an object with exactly the keys `
          + `${describeItemShape(itemArrayFields[field])} and valid values.`
      );
    }
  }

  for (const field of optionalItemArrayFieldNames) {
    if (!has(field)) {
      continue;
    }
    const value = brief[field];
    const validateItem = optionalItemArrayFields[field] && optionalItemArrayFields[field].validateItem;
    if (!Array.isArray(value) || value.length === 0) {
      report(
        REASON.OPTIONAL_FIELD_INVALID,
        `generationBrief.${field} is optional. When present it must be a non-empty array; `
          + "leave the key out instead of sending null or an empty list."
      );
    } else if (typeof validateItem === "function" && !value.every((element) => validateItem(element))) {
      report(
        REASON.OPTIONAL_FIELD_INVALID,
        `Every element of generationBrief.${field} must be an object with exactly the keys `
          + `${describeItemShape(optionalItemArrayFields[field])} and non-empty string values.`
      );
    }
  }

  for (const field of optionalStringFields) {
    if (has(field)
      && (!isNonEmptyString(brief[field]) || brief[field].length > BRIEF_LEARNER_SCOPE_MAX_CHARS)) {
      report(
        REASON.OPTIONAL_FIELD_INVALID,
        `generationBrief.${field} is optional. When present it must be a non-empty string of at most `
          + `${BRIEF_LEARNER_SCOPE_MAX_CHARS} characters; leave the key out instead of sending null or an empty string.`
      );
    }
  }

  for (const field of optionalIntegerFields) {
    if (has(field)
      && (!Number.isInteger(brief[field])
        || brief[field] < BRIEF_OPTIONAL_INTEGER_MIN
        || brief[field] > BRIEF_OPTIONAL_INTEGER_MAX)) {
      report(
        REASON.OPTIONAL_FIELD_INVALID,
        `generationBrief.${field} is optional. When present it must be an integer from `
          + `${BRIEF_OPTIONAL_INTEGER_MIN} to ${BRIEF_OPTIONAL_INTEGER_MAX}; `
          + "leave the key out instead of sending null or text."
      );
    }
  }

  for (const group of contract.fieldsRequiredTogether || []) {
    const present = group.filter(has);
    if (present.length > 0 && present.length < group.length) {
      report(
        REASON.PAIRED_FIELDS_INCOMPLETE,
        `generationBrief keys ${group.join(" and ")} must be sent together or all left out; `
          + `only ${present.join(", ")} was sent. Leave them all out unless the rules for these keys are fully met.`
      );
    }
  }

  if (selectedPracticeFormat === "transformation_drill"
    && Array.isArray(brief.transformationPatterns)
    && Number.isInteger(brief.examplesPerPattern)
    && brief.transformationPatterns.length * brief.examplesPerPattern > TRANSFORMATION_COVERAGE_MAX_ITEMS) {
    report(
      REASON.COVERAGE_TOO_LARGE,
      "generationBrief.transformationPatterns count multiplied by generationBrief.examplesPerPattern "
        + `must not exceed ${TRANSFORMATION_COVERAGE_MAX_ITEMS}.`
    );
  }

  if (!isArrayOfNonEmptyStrings(brief.generationConstraints)) {
    report(
      REASON.REQUIRED_FIELD_INVALID,
      "generationBrief.generationConstraints is required and must be an array of non-empty strings."
    );
  }

  if (problems.length > 0) {
    return {
      ok: false,
      errorCode: EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID,
      problems
    };
  }

  return { ok: true };
}

// Validate an episode_plan_v1 object structurally.
//
// Returns:
//   { ok: true, plan }
//   { ok: false, errorCodes: [...], userMessage }
// A rejected generation brief also carries `reasonCodes` (which kinds of
// mistake) and `problems` (one sentence per mistake, naming contract fields).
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

  // The discontinued requestedFormatUnavailable escape hatch is explicitly
  // forbidden. An explicitly requested format can never successfully fall back.
  if (Object.prototype.hasOwnProperty.call(plan, "requestedFormatUnavailable")) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_REQUESTED_FORMAT_UNAVAILABLE_FORBIDDEN],
      userMessage: "Episode plan must not include requestedFormatUnavailable."
    };
  }

  // Strict schema: reject any unknown top-level property.
  for (const key of Object.keys(plan)) {
    if (!ALLOWED_PLAN_KEYS.has(key)) {
      return {
        ok: false,
        errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_UNKNOWN_FIELD],
        userMessage: `Episode plan has an unsupported top-level field: ${describeFieldName(key)}.`
      };
    }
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

  // Auto may select ONLY one of the four learner-approved formats. Explicit
  // legacy format IDs remain supported by the developer-facing API.
  if (requestedPracticeFormat === AUTO_PRACTICE_FORMAT
    && !isAutoSelectableFormat(selectedPracticeFormat)) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_SELECTED_FORMAT_DISABLED],
      userMessage: "Automatic planner selected a retired format."
    };
  }

  // An explicitly requested format must always remain selected. There is no
  // successful fallback to a different format; an explicit format that cannot be
  // planned must be surfaced later as a planner failure after bounded retries.
  if (
    requestedPracticeFormat !== AUTO_PRACTICE_FORMAT
    && selectedPracticeFormat !== requestedPracticeFormat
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
  if (!validateMaterialContainer(observedMaterial)) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_OBSERVED_MATERIAL_INVALID],
      userMessage: "Episode plan observedMaterial must be an object with array fields."
    };
  }

  const generatedSupportingMaterial = plan.generatedSupportingMaterial;
  if (!validateMaterialContainer(generatedSupportingMaterial)) {
    return {
      ok: false,
      errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATED_MATERIAL_INVALID],
      userMessage: "Episode plan generatedSupportingMaterial must be an object with array fields."
    };
  }

  // Grounding semantics: source_bound output must stay strictly within supplied
  // material, so every generatedSupportingMaterial array must be empty. The
  // source_plus_generated and topic_inspired modes remain structurally
  // permissive here.
  if (plan.groundingMode === GROUNDING_MODES.SOURCE_BOUND) {
    const hasGeneratedContent = MATERIAL_KEYS.some(
      (key) => Array.isArray(generatedSupportingMaterial[key]) && generatedSupportingMaterial[key].length > 0
    );
    if (hasGeneratedContent) {
      return {
        ok: false,
        errorCodes: [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_SOURCE_BOUND_GENERATED_NOT_EMPTY],
        userMessage: "Episode plan with source_bound grounding must not include generated supporting material."
      };
    }
  }

  const briefResult = validateGenerationBrief(plan.generationBrief, selectedPracticeFormat);
  if (!briefResult.ok) {
    const userMessage = briefResult.errorCode === EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_KIND_MISMATCH
      ? "Episode plan generationBrief.kind must equal selectedPracticeFormat."
      : briefResult.errorCode === EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID
        ? "Episode plan generationBrief is missing or has invalid required fields."
        : "Episode plan generationBrief must be a format-specific object.";
    return Object.assign({
      ok: false,
      errorCodes: [briefResult.errorCode],
      userMessage
    }, Array.isArray(briefResult.problems)
      ? {
        reasonCodes: Array.from(new Set(briefResult.problems.map((problem) => problem.code))),
        problems: briefResult.problems.map((problem) => problem.message)
      }
      : {});
  }

  return { ok: true, plan };
}

module.exports = {
  EPISODE_PLAN_SCHEMA_VERSION,
  GROUNDING_MODES,
  VOCABULARY_ITEM_MODES,
  VOCABULARY_ITEM_ORIGINS,
  VOCABULARY_ITEM_ORIGIN_SET,
  MATERIAL_KEYS,
  OBSERVED_MATERIAL_KEYS,
  GENERATION_BRIEF_CONTRACTS,
  BRIEF_LEARNER_SCOPE_MAX_CHARS,
  BRIEF_OPTIONAL_INTEGER_MIN,
  BRIEF_OPTIONAL_INTEGER_MAX,
  TRANSFORMATION_COVERAGE_MAX_ITEMS,
  EPISODE_PLAN_ERROR_CODES,
  EPISODE_PLAN_BRIEF_REASON_CODES,
  validateGenerationBrief,
  validateEpisodePlan
};
