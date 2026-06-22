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
const { GROUNDING_MODES } = require("../../server/generation/episodePlanContract");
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
        vocabularyTerms: "term-a\nterm-b"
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
    settings: normalizedSettings(),
    grounding: {
      mode: GROUNDING_MODES.SOURCE_PLUS_GENERATED,
      observedMaterial: emptyMaterial(),
      generatedSupportingMaterial: emptyMaterial()
    },
    generatorInput: buildGeneratorInput(format),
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
  generatorInput.vocabularyTerms = "leftover";
  const input = buildValidPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { generatorInput });
  const result = validatePlannedGenerationInput(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [PLANNED_GENERATION_INPUT_ERROR_CODES.PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID]);
});

test("vocabulary free_topic with empty terms is accepted", () => {
  const generatorInput = buildGeneratorInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  generatorInput.contentSource = VOCABULARY_CONTENT_SOURCES.FREE_TOPIC;
  generatorInput.vocabularyTerms = "";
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
