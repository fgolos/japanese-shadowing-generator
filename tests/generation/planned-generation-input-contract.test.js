const test = require("node:test");
const assert = require("node:assert/strict");

const {
  PLANNED_GENERATION_INPUT_SCHEMA_VERSION,
  FORMAT_TO_CANONICAL_EPISODE_TYPE,
  VOCABULARY_CONTENT_SOURCES,
  PLANNED_GENERATION_INPUT_ERROR_CODES,
  validatePlannedGenerationInput
} = require("../../server/generation/plannedGenerationInputContract");
const { PRACTICE_FORMAT_IDS } = require("../../server/generation/episodePracticeFormatRegistry");
const { GROUNDING_MODES, VOCABULARY_ITEM_ORIGINS } = require("../../server/generation/episodePlanContract");
const { DEFAULT_GENERATION_SETTINGS } = require("../../server/generation/generationSettings");

function normalizedSettings() {
  return Object.assign({}, DEFAULT_GENERATION_SETTINGS);
}

function emptyMaterial() {
  return { grammarPoints: [], vocabulary: [], examples: [], instructions: [] };
}

function buildGeneratorInput(format) {
  switch (format) {
    case PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE:
      return {
        kind: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
        topic: "ordering coffee",
        grammarFocus: "polite requests",
        learnerBoundaryText: "Make a polite request.",
        bannedConcepts: []
      };
    case PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL:
      return {
        kind: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
        topic: "daily routine",
        grammarTarget: "te-form",
        learnerLevel: DEFAULT_GENERATION_SETTINGS.learnerLevel,
        topicPreferences: ["Progression objective: increase length"]
      };
    case PRACTICE_FORMAT_IDS.VOCABULARY_DRILL:
      return {
        kind: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
        topic: "fruit",
        learnerLevel: DEFAULT_GENERATION_SETTINGS.learnerLevel,
        contentSource: VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST,
        vocabularyTerms: "term-a\nterm-b",
        vocabularyItemModes: ["exact_term", "exact_term"],
        vocabularyItemOrigin: VOCABULARY_ITEM_ORIGINS.SUPPLIED_SOURCE
      };
    case PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL:
    default:
      return {
        kind: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
        topic: "tense shift",
        images: [{ mimeType: "image/jpeg", dataUrl: "data:image/jpeg;base64,AAAA" }],
        optionalInstruction: "Transform each sentence.",
        requiresAnalysis: true
      };
  }
}

function buildValidPlannedInput(format, overrides) {
  const base = {
    schemaVersion: PLANNED_GENERATION_INPUT_SCHEMA_VERSION,
    selectedPracticeFormat: format,
    canonicalEpisodeType: FORMAT_TO_CANONICAL_EPISODE_TYPE[format],
    targetDurationSec: 300,
    practiceLength: DEFAULT_GENERATION_SETTINGS.practiceLength,
    settings: normalizedSettings(),
    grounding: {
      mode: GROUNDING_MODES.SOURCE_PLUS_GENERATED,
      observedMaterial: emptyMaterial(),
      generatedSupportingMaterial: emptyMaterial()
    },
    generatorInput: buildGeneratorInput(format),
    planningMetadata: {
      requestedPracticeFormat: "auto",
      selectionReason: "Selected because it fits the interpreted goal.",
      confidence: 0.9,
      interpretedGoal: "Practise the target structure."
    },
    adaptationDiagnostics: {
      appliedPlanFields: [],
      unappliedPlanFields: [],
      warnings: []
    }
  };
  return Object.assign(base, overrides || {});
}

const FINALIZED_FORMATS = [
  PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
  PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
  PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
  PRACTICE_FORMAT_IDS.VOCABULARY_DRILL
];

for (const format of FINALIZED_FORMATS) {
  test(`one genuinely valid planned input for ${format}`, () => {
    const result = validatePlannedGenerationInput(buildValidPlannedInput(format));
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.plannedGenerationInput.selectedPracticeFormat, format);
    assert.equal(result.plannedGenerationInput.generatorInput.kind, format);
  });
}

test("non-object planned input is rejected", () => {
  const result = validatePlannedGenerationInput(null);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_NOT_OBJECT]);
});

test("unknown top-level field is rejected", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, { extra: true });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_UNKNOWN_FIELD]);
});

test("invalid schema version is rejected", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, { schemaVersion: "v0" });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_SCHEMA_VERSION_INVALID]);
});

test("wrong canonical episode type mapping is rejected", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL, {
    canonicalEpisodeType: "progressive_sentence_drill"
  });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_CANONICAL_TYPE_INVALID]);
});

test("progressive maps to progressive_grammar_drill canonical type", () => {
  assert.equal(
    FORMAT_TO_CANONICAL_EPISODE_TYPE[PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL],
    "progressive_grammar_drill"
  );
});

test("invalid target duration is rejected", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, { targetDurationSec: 240 });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_TARGET_DURATION_INVALID]);
});

test("numeric-string target duration is rejected", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, { targetDurationSec: "300" });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_TARGET_DURATION_INVALID]);
});

test("malformed settings (extra key) is rejected", () => {
  const settings = Object.assign(normalizedSettings(), { unexpected: true });
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, { settings });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_SETTINGS_INVALID]);
});

test("partially-filled settings is rejected (no silent normalization)", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    settings: { targetDurationSec: 300 }
  });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_SETTINGS_INVALID]);
});

test("malformed grounding (extra key) is rejected", () => {
  const grounding = {
    mode: GROUNDING_MODES.SOURCE_PLUS_GENERATED,
    observedMaterial: emptyMaterial(),
    generatedSupportingMaterial: emptyMaterial(),
    extra: true
  };
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, { grounding });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GROUNDING_INVALID]);
});

test("invalid grounding mode is rejected", () => {
  const grounding = {
    mode: "invented_mode",
    observedMaterial: emptyMaterial(),
    generatedSupportingMaterial: emptyMaterial()
  };
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, { grounding });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GROUNDING_INVALID]);
});

test("generatorInput.kind mismatch is rejected", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
  generatorInput.kind = PRACTICE_FORMAT_IDS.VOCABULARY_DRILL;
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, { generatorInput });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_KIND_MISMATCH]);
});

test("generatorInput unknown field is rejected", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
  generatorInput.surprise = "no";
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, { generatorInput });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);
});

test("vocabulary manual list requires non-empty terms", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  generatorInput.vocabularyTerms = "   ";
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { generatorInput });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);
});

test("vocabulary free_topic requires empty terms", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  generatorInput.contentSource = VOCABULARY_CONTENT_SOURCES.FREE_TOPIC;
  generatorInput.vocabularyItemOrigin = VOCABULARY_ITEM_ORIGINS.FREE_TOPIC;
  generatorInput.vocabularyTerms = "leftover";
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { generatorInput });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);
});

test("vocabulary free_topic with empty terms is accepted", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  generatorInput.contentSource = VOCABULARY_CONTENT_SOURCES.FREE_TOPIC;
  generatorInput.vocabularyItemOrigin = VOCABULARY_ITEM_ORIGINS.FREE_TOPIC;
  generatorInput.vocabularyTerms = "";
  // free_topic carries no per-item mode metadata.
  delete generatorInput.vocabularyItemModes;
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { generatorInput });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, true, JSON.stringify(result));
});

// Part 1, test 3: a manual list with no vocabularyItemModes is rejected. The
// modes array is required for a manual list and may never be absent.
test("vocabulary manual list without vocabularyItemModes is rejected", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  delete generatorInput.vocabularyItemModes;
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { generatorInput });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);
});

// Part 1, test 4: a manual list whose modes are short, long, or carry an unknown
// value is rejected (each fails closed).
test("vocabulary manual list with short, long, or unknown modes is rejected", () => {
  const shortModes = buildGeneratorInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  shortModes.vocabularyItemModes = ["exact_term"]; // 1 mode for 2 terms
  const shortResult = validatePlannedGenerationInput(
    buildValidPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { generatorInput: shortModes })
  );
  assert.equal(shortResult.ok, false);
  assert.deepEqual(shortResult.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);

  const longModes = buildGeneratorInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  longModes.vocabularyItemModes = ["exact_term", "exact_term", "exact_term"]; // 3 for 2 terms
  const longResult = validatePlannedGenerationInput(
    buildValidPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { generatorInput: longModes })
  );
  assert.equal(longResult.ok, false);
  assert.deepEqual(longResult.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);

  const unknownModes = buildGeneratorInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  unknownModes.vocabularyItemModes = ["exact_term", "not_a_mode"];
  const unknownResult = validatePlannedGenerationInput(
    buildValidPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { generatorInput: unknownModes })
  );
  assert.equal(unknownResult.ok, false);
  assert.deepEqual(unknownResult.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);
});

// Part 1, test 5: a free_topic input that carries a non-empty modes array is
// rejected; free_topic must never carry per-item mode metadata.
test("vocabulary free_topic with non-empty vocabularyItemModes is rejected", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  generatorInput.contentSource = VOCABULARY_CONTENT_SOURCES.FREE_TOPIC;
  generatorInput.vocabularyItemOrigin = VOCABULARY_ITEM_ORIGINS.FREE_TOPIC;
  generatorInput.vocabularyTerms = "";
  generatorInput.vocabularyItemModes = ["exact_term"];
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { generatorInput });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);
});

// Vocabulary provenance origin: a missing or unknown origin fails the planned
// input contract (test 8). The origin is required and explicit; it is never
// inferred from term presence or modes.
test("vocabulary generatorInput with a missing vocabularyItemOrigin is rejected", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  delete generatorInput.vocabularyItemOrigin;
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { generatorInput });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);
});

test("vocabulary generatorInput with an unknown vocabularyItemOrigin is rejected", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  generatorInput.vocabularyItemOrigin = "mystery_origin";
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { generatorInput });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);
});

test("vocabulary manual list with free_topic origin is rejected", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  // Manual list content cannot declare a free_topic origin.
  generatorInput.vocabularyItemOrigin = VOCABULARY_ITEM_ORIGINS.FREE_TOPIC;
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { generatorInput });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);
});

test("vocabulary manual list accepts generated_supporting origin", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  generatorInput.vocabularyItemOrigin = VOCABULARY_ITEM_ORIGINS.GENERATED_SUPPORTING;
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { generatorInput });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, true, JSON.stringify(result));
});

test("transformation images must remain an array of normalized images", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL);
  generatorInput.images = { mimeType: "image/jpeg", dataUrl: "data:image/jpeg;base64,AAAA" };
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL, { generatorInput });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);
});

test("transformation with zero images is accepted", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL);
  generatorInput.images = [];
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL, { generatorInput });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, true, JSON.stringify(result));
});

test("transformation requiresAnalysis must be exactly true", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL);
  generatorInput.requiresAnalysis = false;
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL, { generatorInput });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);
});

test("malformed adaptationDiagnostics (non-array field) is rejected", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    adaptationDiagnostics: { appliedPlanFields: [], unappliedPlanFields: "no", warnings: [] }
  });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_DIAGNOSTICS_INVALID]);
});

// --- planningMetadata ---

test("missing planningMetadata is rejected", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
  delete input.planningMetadata;
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_PLANNING_METADATA_INVALID]);
});

test("planningMetadata with an extra key is rejected", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    planningMetadata: {
      requestedPracticeFormat: "auto",
      selectionReason: "reason",
      confidence: 0.5,
      interpretedGoal: "goal",
      extra: true
    }
  });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_PLANNING_METADATA_INVALID]);
});

test("planningMetadata with an invalid requestedPracticeFormat is rejected", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    planningMetadata: {
      requestedPracticeFormat: "not_a_format",
      selectionReason: "reason",
      confidence: 0.5,
      interpretedGoal: "goal"
    }
  });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_PLANNING_METADATA_INVALID]);
});

test("planningMetadata with out-of-range confidence is rejected", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    planningMetadata: {
      requestedPracticeFormat: "auto",
      selectionReason: "reason",
      confidence: 1.5,
      interpretedGoal: "goal"
    }
  });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_PLANNING_METADATA_INVALID]);
});

test("planningMetadata with empty interpretedGoal is rejected", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    planningMetadata: {
      requestedPracticeFormat: "auto",
      selectionReason: "reason",
      confidence: 0.5,
      interpretedGoal: "   "
    }
  });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_PLANNING_METADATA_INVALID]);
});

test("planningMetadata accepts an explicit known requestedPracticeFormat", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    planningMetadata: {
      requestedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
      selectionReason: "reason",
      confidence: 0.5,
      interpretedGoal: "goal"
    }
  });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, true, JSON.stringify(result));
});

// --- cross-field invariants ---

test("settings.targetDurationSec must equal targetDurationSec", () => {
  const settings = Object.assign(normalizedSettings(), { targetDurationSec: 180 });
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    targetDurationSec: 300,
    settings
  });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_DURATION_MISMATCH]);
});

test("progressive generatorInput.learnerLevel must equal settings.learnerLevel", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL);
  generatorInput.learnerLevel = "beginner_review";
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL, { generatorInput });
  assert.notEqual(generatorInput.learnerLevel, DEFAULT_GENERATION_SETTINGS.learnerLevel);
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_LEARNER_LEVEL_MISMATCH]);
});

test("vocabulary generatorInput.learnerLevel must equal settings.learnerLevel", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  generatorInput.learnerLevel = "beginner_review";
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { generatorInput });
  assert.notEqual(generatorInput.learnerLevel, DEFAULT_GENERATION_SETTINGS.learnerLevel);
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_LEARNER_LEVEL_MISMATCH]);
});

test("source_bound grounding with non-empty generated material is rejected", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    grounding: {
      mode: GROUNDING_MODES.SOURCE_BOUND,
      observedMaterial: emptyMaterial(),
      generatedSupportingMaterial: Object.assign(emptyMaterial(), { vocabulary: ["leaked"] })
    }
  });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_SOURCE_BOUND_GENERATED_NOT_EMPTY]);
});

test("source_bound grounding with empty generated material is accepted", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    grounding: {
      mode: GROUNDING_MODES.SOURCE_BOUND,
      observedMaterial: emptyMaterial(),
      generatedSupportingMaterial: emptyMaterial()
    }
  });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, true, JSON.stringify(result));
});

// --- transformation image validation (shared strict validator) ---

function transformationWithImages(images) {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL);
  generatorInput.images = images;
  return buildValidPlannedInput(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL, { generatorInput });
}

test("transformation rejects an unsupported image MIME type", () => {
  const result = validatePlannedGenerationInput(
    transformationWithImages([{ mimeType: "image/gif", dataUrl: "data:image/gif;base64,AAAA" }])
  );
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);
});

test("transformation rejects a MIME/data-URL prefix mismatch", () => {
  const result = validatePlannedGenerationInput(
    transformationWithImages([{ mimeType: "image/png", dataUrl: "data:image/jpeg;base64,AAAA" }])
  );
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);
});

test("transformation rejects invalid base64 payloads", () => {
  const result = validatePlannedGenerationInput(
    transformationWithImages([{ mimeType: "image/png", dataUrl: "data:image/png;base64,@@@@" }])
  );
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);
});

test("transformation accepts valid png, jpeg, and webp images", () => {
  for (const mimeType of ["image/png", "image/jpeg", "image/webp"]) {
    const result = validatePlannedGenerationInput(
      transformationWithImages([{ mimeType, dataUrl: `data:${mimeType};base64,AAAA` }])
    );
    assert.equal(result.ok, true, `${mimeType} should be accepted: ${JSON.stringify(result)}`);
  }
});

test("transformation accepts zero, one, and multiple valid images", () => {
  const one = [{ mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
  const many = [
    { mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" },
    { mimeType: "image/jpeg", dataUrl: "data:image/jpeg;base64,BBBB" }
  ];
  for (const images of [[], one, many]) {
    const result = validatePlannedGenerationInput(transformationWithImages(images));
    assert.equal(result.ok, true, `images length ${images.length} should be accepted: ${JSON.stringify(result)}`);
  }
});

// --- planningMetadata requested/selected consistency ---

test("planningMetadata explicit requested format must equal selectedPracticeFormat", () => {
  // Dialogue was selected, but the planner claims an explicit (enabled, known)
  // vocabulary request. This must be rejected as a requested/selected mismatch.
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    planningMetadata: {
      requestedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
      selectionReason: "reason",
      confidence: 0.5,
      interpretedGoal: "goal"
    }
  });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.errorCodes,
    [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_REQUESTED_SELECTED_FORMAT_MISMATCH]
  );
});

test("planningMetadata explicit disabled requested format is rejected", () => {
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    planningMetadata: {
      requestedPracticeFormat: "reserved_future_format",
      selectionReason: "reason",
      confidence: 0.5,
      interpretedGoal: "goal"
    }
  });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_PLANNING_METADATA_INVALID]);
});

// --- standalone vocabulary capacity (parsed manual list) ---

function vocabularyWithManualList(vocabularyTerms, durationSec) {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  generatorInput.contentSource = VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST;
  generatorInput.vocabularyTerms = vocabularyTerms;
  // Align an exact_term mode per non-empty supplied line so the required, 1:1
  // modes contract is satisfied for these capacity-focused cases.
  const lineCount = vocabularyTerms.split("\n").filter((line) => line.trim().length > 0).length;
  generatorInput.vocabularyItemModes = Array.from({ length: lineCount }, () => "exact_term");
  const settings = Object.assign(normalizedSettings(), { targetDurationSec: durationSec });
  return buildValidPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    targetDurationSec: durationSec,
    settings,
    generatorInput
  });
}

function manualListWithEntries(count) {
  const lines = [];
  for (let i = 0; i < count; i += 1) {
    lines.push(`用語${i}`);
  }
  return lines.join("\n");
}

const VOCAB_CAPACITY_BY_DURATION = { 180: 4, 300: 7, 420: 10 };

for (const [duration, capacity] of Object.entries(VOCAB_CAPACITY_BY_DURATION)) {
  const durationSec = Number(duration);

  test(`standalone vocabulary at the old capacity (${capacity}) for ${durationSec}s is accepted`, () => {
    const result = validatePlannedGenerationInput(
      vocabularyWithManualList(manualListWithEntries(capacity), durationSec)
    );
    assert.equal(result.ok, true, JSON.stringify(result));
  });

  test(`standalone vocabulary above the old capacity (${capacity + 1}) for ${durationSec}s is now accepted`, () => {
    // OLD CONTRACT (now corrected): a manual list exceeding the per-duration
    // capacity table was rejected here. A manual list is authoritative, so it is
    // accepted regardless of that table; only an absurd size is rejected below.
    const result = validatePlannedGenerationInput(
      vocabularyWithManualList(manualListWithEntries(capacity + 1), durationSec)
    );
    assert.equal(result.ok, true, JSON.stringify(result));
  });
}

test("standalone vocabulary accepts a single multiline string of many entries", () => {
  // OLD CONTRACT (now corrected): eight newline-separated entries in one string
  // exceeded the 300-second capacity of seven and were rejected. The parser still
  // counts them as eight entries, but the authoritative manual list is accepted.
  const eightInOneString = ["a", "b", "c", "d", "e", "f", "g", "h"].join("\n");
  const result = validatePlannedGenerationInput(vocabularyWithManualList(eightInOneString, 300));
  assert.equal(result.ok, true, JSON.stringify(result));
});

test("standalone vocabulary rejects a manual list beyond the absolute safety cap", () => {
  const fiftyOne = manualListWithEntries(51);
  const result = validatePlannedGenerationInput(vocabularyWithManualList(fiftyOne, 300));
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.errorCodes,
    [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_VOCABULARY_CAPACITY_EXCEEDED]
  );
});

