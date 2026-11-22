const test = require("node:test");
const assert = require("node:assert/strict");

const {
  EPISODE_PLAN_SCHEMA_VERSION,
  GROUNDING_MODES,
  EPISODE_PLAN_ERROR_CODES,
  EPISODE_PLAN_BRIEF_REASON_CODES,
  validateEpisodePlan
} = require("../../server/generation/episodePlanContract");
const { PRACTICE_FORMAT_IDS } = require("../../server/generation/episodePracticeFormatRegistry");

function buildBrief(format) {
  switch (format) {
    case PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL:
      return {
        kind: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
        learningTarget: "te-form",
        transformationDimension: "tense",
        sourceMaterialSummary: "supplied sentences",
        generationConstraints: ["keep it natural"]
      };
    case PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE:
      return {
        kind: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
        scenario: "ordering coffee",
        communicativeObjective: "make a request",
        targetLanguageOrMaterial: "polite requests",
        generationConstraints: ["two speakers"]
      };
    case PRACTICE_FORMAT_IDS.VOCABULARY_DRILL:
      return {
        kind: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
        vocabularySelectionObjective: "review supplied terms",
        suppliedVocabularyItems: [{ value: "term-a", mode: "exact_term" }],
        topicOrSourceScope: "fruit",
        generationConstraints: ["use each term"]
      };
    case PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL:
    default:
      return {
        kind: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
        targetStructureOrGoal: "build sentences",
        progressionObjective: "increase length",
        sourceMaterialSummary: "supplied grammar point",
        generationConstraints: ["one structure"]
      };
  }
}

function emptyMaterial() {
  return { grammarPoints: [], vocabulary: [], examples: [], instructions: [] };
}

function buildValidPlan(overrides) {
  const selectedPracticeFormat = (overrides && overrides.selectedPracticeFormat)
    || PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL;
  const base = {
    schemaVersion: EPISODE_PLAN_SCHEMA_VERSION,
    requestedPracticeFormat: "auto",
    selectedPracticeFormat,
    selectionReason: "Selected because it fits the interpreted goal.",
    confidence: 0.9,
    interpretedGoal: "Practise the target structure.",
    groundingMode: GROUNDING_MODES.SOURCE_PLUS_GENERATED,
    observedMaterial: emptyMaterial(),
    generatedSupportingMaterial: emptyMaterial(),
    generationBrief: buildBrief(selectedPracticeFormat)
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
  test(`one genuinely valid brief for ${format}`, () => {
    const result = validateEpisodePlan(buildValidPlan({ selectedPracticeFormat: format }));
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.plan.selectedPracticeFormat, format);
    assert.equal(result.plan.generationBrief.kind, format);
  });
}

test("non-object plan is rejected", () => {
  const result = validateEpisodePlan(null);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_NOT_OBJECT]);
});

test("invalid schema version is rejected", () => {
  const result = validateEpisodePlan(buildValidPlan({ schemaVersion: "episode_plan_v0" }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_SCHEMA_VERSION_INVALID]);
});

test("confidence above 1 is rejected", () => {
  const result = validateEpisodePlan(buildValidPlan({ confidence: 1.5 }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_CONFIDENCE_INVALID]);
});

test("confidence below 0 is rejected", () => {
  const result = validateEpisodePlan(buildValidPlan({ confidence: -0.1 }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_CONFIDENCE_INVALID]);
});

test("non-numeric confidence is rejected", () => {
  const result = validateEpisodePlan(buildValidPlan({ confidence: "high" }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_CONFIDENCE_INVALID]);
});

test("missing interpretedGoal is rejected", () => {
  const result = validateEpisodePlan(buildValidPlan({ interpretedGoal: "   " }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_INTERPRETED_GOAL_EMPTY]);
});

test("titleRu is optional and cosmetic: any value is accepted, an unusable one falls back later", () => {
  for (const titleRu of ["Встретимся в выходные?", null, "", 42]) {
    assert.equal(validateEpisodePlan(buildValidPlan({ titleRu })).ok, true, String(titleRu));
  }
});

test("empty selectionReason is rejected", () => {
  const result = validateEpisodePlan(buildValidPlan({ selectionReason: "" }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_SELECTION_REASON_EMPTY]);
});

test("invalid grounding mode is rejected", () => {
  const result = validateEpisodePlan(buildValidPlan({ groundingMode: "freeform" }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GROUNDING_MODE_INVALID]);
});

test("all three grounding modes are accepted", () => {
  for (const mode of [GROUNDING_MODES.SOURCE_BOUND, GROUNDING_MODES.SOURCE_PLUS_GENERATED, GROUNDING_MODES.TOPIC_INSPIRED]) {
    const result = validateEpisodePlan(buildValidPlan({ groundingMode: mode }));
    assert.equal(result.ok, true, `grounding mode ${mode} should be accepted`);
  }
});

test("selected unknown format is rejected", () => {
  const result = validateEpisodePlan(buildValidPlan({ selectedPracticeFormat: "not_a_format" }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_SELECTED_FORMAT_UNKNOWN]);
});

test("selected disabled format is rejected", () => {
  const result = validateEpisodePlan(buildValidPlan({ selectedPracticeFormat: "reserved_future_format" }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_SELECTED_FORMAT_DISABLED]);
});

test("observedMaterial missing an array field is rejected", () => {
  const plan = buildValidPlan();
  delete plan.observedMaterial.examples;
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_OBSERVED_MATERIAL_INVALID]);
});

test("missing generatedSupportingMaterial is rejected", () => {
  const plan = buildValidPlan();
  delete plan.generatedSupportingMaterial;
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATED_MATERIAL_INVALID]);
});

test("supplied and generated provenance are preserved", () => {
  const plan = buildValidPlan({
    groundingMode: GROUNDING_MODES.SOURCE_PLUS_GENERATED,
    observedMaterial: {
      grammarPoints: ["supplied grammar"],
      vocabulary: ["supplied vocab"],
      examples: ["supplied example"],
      instructions: ["supplied instruction"]
    },
    generatedSupportingMaterial: {
      grammarPoints: [],
      vocabulary: ["generated vocab"],
      examples: ["generated example"],
      instructions: []
    }
  });
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, true);
  assert.deepEqual(result.plan.observedMaterial.grammarPoints, ["supplied grammar"]);
  assert.deepEqual(result.plan.generatedSupportingMaterial.vocabulary, ["generated vocab"]);
});

test("empty generationBrief is rejected", () => {
  const result = validateEpisodePlan(buildValidPlan({ generationBrief: {} }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_KIND_MISMATCH]);
});

test("non-object generationBrief is rejected", () => {
  const result = validateEpisodePlan(buildValidPlan({ generationBrief: "brief" }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_INVALID]);
});

test("wrong brief kind is rejected", () => {
  const plan = buildValidPlan({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL });
  plan.generationBrief = buildBrief(PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL);
  plan.generationBrief.kind = PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE;
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_KIND_MISMATCH]);
});

test("dialogue-shaped brief with selected vocabulary format is rejected", () => {
  const plan = buildValidPlan({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL });
  const dialogueBrief = buildBrief(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
  dialogueBrief.kind = PRACTICE_FORMAT_IDS.VOCABULARY_DRILL; // discriminator matches, shape does not
  plan.generationBrief = dialogueBrief;
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID]);
});

test("missing required brief field is rejected", () => {
  const plan = buildValidPlan({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL });
  delete plan.generationBrief.transformationDimension;
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID]);
});

test("brief generationConstraints with non-string entry is rejected", () => {
  const plan = buildValidPlan({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE });
  plan.generationBrief.generationConstraints = ["ok", ""];
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID]);
});

// --- optional transformation coverage keys ---

function transformationPlan(briefChanges) {
  const plan = buildValidPlan({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL });
  Object.assign(plan.generationBrief, briefChanges);
  return plan;
}

const ONE_PATTERN = [{ sourceForm: "polite", targetForm: "plain" }];

test("transformation patterns and their count are accepted together", () => {
  const result = validateEpisodePlan(transformationPlan({ transformationPatterns: ONE_PATTERN, examplesPerPattern: 3 }));
  assert.equal(result.ok, true, JSON.stringify(result));
});

test("a transformation pattern list without a count, or a count without a list, says which key is missing", () => {
  const { PAIRED_FIELDS_INCOMPLETE } = EPISODE_PLAN_BRIEF_REASON_CODES;

  const patternsOnly = validateEpisodePlan(transformationPlan({ transformationPatterns: ONE_PATTERN }));
  assert.equal(patternsOnly.ok, false);
  assert.deepEqual(patternsOnly.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID]);
  assert.deepEqual(patternsOnly.reasonCodes, [PAIRED_FIELDS_INCOMPLETE]);
  assert.equal(patternsOnly.problems.length, 1);
  assert.match(patternsOnly.problems[0], /only transformationPatterns was sent/);

  const countOnly = validateEpisodePlan(transformationPlan({ examplesPerPattern: 3 }));
  assert.equal(countOnly.ok, false);
  assert.deepEqual(countOnly.reasonCodes, [PAIRED_FIELDS_INCOMPLETE]);
  assert.match(countOnly.problems[0], /only examplesPerPattern was sent/);
});

test("placeholder values for optional brief keys are rejected with the key named", () => {
  const { OPTIONAL_FIELD_INVALID } = EPISODE_PLAN_BRIEF_REASON_CODES;
  const cases = [
    [{ transformationPatterns: [], examplesPerPattern: 3 }, /generationBrief\.transformationPatterns is optional/],
    [{ transformationPatterns: ONE_PATTERN, examplesPerPattern: null }, /generationBrief\.examplesPerPattern is optional/],
    [{ transformationPatterns: ONE_PATTERN, examplesPerPattern: "optional integer" }, /an integer from 1 to 20/],
    [{ transformationPatterns: ONE_PATTERN, examplesPerPattern: 21 }, /an integer from 1 to 20/],
    [{ transformationPatterns: [{ sourceForm: "polite" }], examplesPerPattern: 3 }, /exactly the keys \{ sourceForm, targetForm \}/]
  ];
  for (const [briefChanges, expected] of cases) {
    const result = validateEpisodePlan(transformationPlan(briefChanges));
    assert.equal(result.ok, false, JSON.stringify(briefChanges));
    assert.deepEqual(result.reasonCodes, [OPTIONAL_FIELD_INVALID], JSON.stringify(briefChanges));
    assert.match(result.problems.join("\n"), expected);
  }
});

test("transformation coverage above one hundred items is rejected", () => {
  const patterns = Array.from({ length: 6 }, (_unused, index) => ({ sourceForm: `a${index}`, targetForm: `b${index}` }));
  const result = validateEpisodePlan(transformationPlan({ transformationPatterns: patterns, examplesPerPattern: 20 }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.reasonCodes, [EPISODE_PLAN_BRIEF_REASON_CODES.COVERAGE_TOO_LARGE]);
});

test("every problem in a brief is reported at once, and a key the model wrote is repeated only if it is a plain identifier", () => {
  const plan = transformationPlan({ transformationPatterns: ONE_PATTERN, extraNote: "x" });
  plan.generationBrief["not a\nplain key"] = "x";
  delete plan.generationBrief.learningTarget;
  plan.generationBrief.generationConstraints = "keep it natural";

  const result = validateEpisodePlan(plan);

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID]);
  assert.deepEqual(result.reasonCodes, [
    EPISODE_PLAN_BRIEF_REASON_CODES.UNKNOWN_FIELD,
    EPISODE_PLAN_BRIEF_REASON_CODES.REQUIRED_FIELD_INVALID,
    EPISODE_PLAN_BRIEF_REASON_CODES.PAIRED_FIELDS_INCOMPLETE
  ]);
  assert.equal(result.problems.length, 4);
  assert.match(result.problems[0], /unsupported key\(s\): "extraNote", \(a key that is not a plain identifier\)/);
  assert.match(result.problems[1], /generationBrief\.learningTarget is required/);
  assert.match(result.problems[2], /must be sent together/);
  assert.match(result.problems[3], /generationBrief\.generationConstraints is required/);
  assert.ok(!result.problems.join("\n").includes("plain key"));
});

test("explicit requested format mismatch is always rejected", () => {
  const result = validateEpisodePlan(buildValidPlan({
    requestedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
    selectedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL
  }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_FORMAT_MISMATCH]);
});

test("explicit requested format honored is accepted", () => {
  const result = validateEpisodePlan(buildValidPlan({
    requestedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
    selectedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE
  }));
  assert.equal(result.ok, true);
});

test("requestedFormatUnavailable is explicitly forbidden", () => {
  const result = validateEpisodePlan(buildValidPlan({
    requestedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
    selectedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
    requestedFormatUnavailable: true
  }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_REQUESTED_FORMAT_UNAVAILABLE_FORBIDDEN]);
});

test("requestedFormatUnavailable is forbidden even when set to false", () => {
  const result = validateEpisodePlan(buildValidPlan({ requestedFormatUnavailable: false }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_REQUESTED_FORMAT_UNAVAILABLE_FORBIDDEN]);
});

test("unknown top-level plan field is rejected", () => {
  const result = validateEpisodePlan(buildValidPlan({ unexpectedField: "nope" }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_UNKNOWN_FIELD]);
});

test("extra key in observedMaterial is rejected", () => {
  const plan = buildValidPlan();
  plan.observedMaterial.notAllowed = [];
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_OBSERVED_MATERIAL_INVALID]);
});

test("extra key in generatedSupportingMaterial is rejected", () => {
  const plan = buildValidPlan();
  plan.generatedSupportingMaterial.notAllowed = [];
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATED_MATERIAL_INVALID]);
});

test("source_bound plan with empty generated material is accepted", () => {
  const result = validateEpisodePlan(buildValidPlan({
    groundingMode: GROUNDING_MODES.SOURCE_BOUND,
    generatedSupportingMaterial: emptyMaterial()
  }));
  assert.equal(result.ok, true);
});

test("source_bound plan with generated content is rejected", () => {
  const result = validateEpisodePlan(buildValidPlan({
    groundingMode: GROUNDING_MODES.SOURCE_BOUND,
    generatedSupportingMaterial: {
      grammarPoints: [],
      vocabulary: ["invented term"],
      examples: [],
      instructions: []
    }
  }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_SOURCE_BOUND_GENERATED_NOT_EMPTY]);
});

test("source_plus_generated and topic_inspired allow generated content", () => {
  for (const mode of [GROUNDING_MODES.SOURCE_PLUS_GENERATED, GROUNDING_MODES.TOPIC_INSPIRED]) {
    const result = validateEpisodePlan(buildValidPlan({
      groundingMode: mode,
      generatedSupportingMaterial: {
        grammarPoints: [],
        vocabulary: ["supporting term"],
        examples: [],
        instructions: []
      }
    }));
    assert.equal(result.ok, true, `mode ${mode} should permit generated content`);
  }
});

test("validator does not mutate caller input", () => {
  const plan = buildValidPlan({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL });
  const snapshot = JSON.parse(JSON.stringify(plan));
  validateEpisodePlan(plan);
  assert.deepEqual(plan, snapshot);
});

// --- untrusted material-array element validation (provider output hardening) ---

const MATERIAL_CONTAINER_FIELDS = ["grammarPoints", "vocabulary", "examples", "instructions"];

test("empty material arrays are accepted", () => {
  const result = validateEpisodePlan(buildValidPlan({
    observedMaterial: emptyMaterial(),
    generatedSupportingMaterial: emptyMaterial()
  }));
  assert.equal(result.ok, true, JSON.stringify(result));
});

test("material arrays of non-empty strings are accepted", () => {
  const result = validateEpisodePlan(buildValidPlan({
    groundingMode: GROUNDING_MODES.SOURCE_PLUS_GENERATED,
    observedMaterial: {
      grammarPoints: ["は particle", "です/ます"],
      vocabulary: ["コーヒー"],
      examples: ["コーヒーをください。"],
      instructions: ["Order politely."]
    },
    generatedSupportingMaterial: {
      grammarPoints: ["ませんか invitation"],
      vocabulary: ["お願いします"],
      examples: [],
      instructions: []
    }
  }));
  assert.equal(result.ok, true, JSON.stringify(result));
});

for (const field of MATERIAL_CONTAINER_FIELDS) {
  test(`observedMaterial.${field} with a blank string is rejected`, () => {
    const plan = buildValidPlan();
    plan.observedMaterial[field] = ["valid", "   "];
    const result = validateEpisodePlan(plan);
    assert.equal(result.ok, false);
    assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_OBSERVED_MATERIAL_INVALID]);
  });

  test(`observedMaterial.${field} with a number is rejected`, () => {
    const plan = buildValidPlan();
    plan.observedMaterial[field] = [42];
    const result = validateEpisodePlan(plan);
    assert.equal(result.ok, false);
    assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_OBSERVED_MATERIAL_INVALID]);
  });

  test(`observedMaterial.${field} with an object is rejected`, () => {
    const plan = buildValidPlan();
    plan.observedMaterial[field] = [{ text: "nested" }];
    const result = validateEpisodePlan(plan);
    assert.equal(result.ok, false);
    assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_OBSERVED_MATERIAL_INVALID]);
  });

  test(`observedMaterial.${field} with a nested array is rejected`, () => {
    const plan = buildValidPlan();
    plan.observedMaterial[field] = [["nested"]];
    const result = validateEpisodePlan(plan);
    assert.equal(result.ok, false);
    assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_OBSERVED_MATERIAL_INVALID]);
  });
}

test("generatedSupportingMaterial with a blank string is rejected", () => {
  const plan = buildValidPlan({ groundingMode: GROUNDING_MODES.SOURCE_PLUS_GENERATED });
  plan.generatedSupportingMaterial.vocabulary = [""];
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATED_MATERIAL_INVALID]);
});

test("generatedSupportingMaterial with a number is rejected", () => {
  const plan = buildValidPlan({ groundingMode: GROUNDING_MODES.SOURCE_PLUS_GENERATED });
  plan.generatedSupportingMaterial.examples = [7];
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATED_MATERIAL_INVALID]);
});

test("vocabulary brief suppliedVocabularyItems with a blank value is rejected", () => {
  const plan = buildValidPlan({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL });
  plan.generationBrief.suppliedVocabularyItems = [
    { value: "ok", mode: "exact_term" },
    { value: "  ", mode: "exact_term" }
  ];
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID]);
});

test("vocabulary brief suppliedVocabularyItems with a multiline value is rejected", () => {
  const plan = buildValidPlan({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL });
  plan.generationBrief.suppliedVocabularyItems = [{ value: "line-a\nline-b", mode: "exact_term" }];
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID]);
});

test("vocabulary brief suppliedVocabularyItems with an unknown mode is rejected", () => {
  const plan = buildValidPlan({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL });
  plan.generationBrief.suppliedVocabularyItems = [{ value: "ok", mode: "freeform" }];
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID]);
});

test("vocabulary brief suppliedVocabularyItems with a missing mode is rejected", () => {
  const plan = buildValidPlan({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL });
  plan.generationBrief.suppliedVocabularyItems = [{ value: "ok" }];
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID]);
});

test("vocabulary brief suppliedVocabularyItems with an extra key is rejected", () => {
  const plan = buildValidPlan({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL });
  plan.generationBrief.suppliedVocabularyItems = [{ value: "ok", mode: "exact_term", extra: 1 }];
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID]);
});

test("vocabulary brief suppliedVocabularyItems preserves interleaved exact/concept modes as valid", () => {
  const plan = buildValidPlan({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL });
  plan.generationBrief.suppliedVocabularyItems = [
    { value: "猫", mode: "exact_term" },
    { value: "happiness", mode: "requested_concept" },
    { value: "犬", mode: "exact_term" }
  ];
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, true, JSON.stringify(result));
});

test("vocabulary brief with an empty suppliedVocabularyItems array remains valid", () => {
  const plan = buildValidPlan({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL });
  plan.generationBrief.suppliedVocabularyItems = [];
  const result = validateEpisodePlan(plan);
  assert.equal(result.ok, true, JSON.stringify(result));
});
