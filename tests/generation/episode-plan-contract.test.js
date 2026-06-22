const test = require("node:test");
const assert = require("node:assert/strict");

const {
  EPISODE_PLAN_SCHEMA_VERSION,
  GROUNDING_MODES,
  EPISODE_PLAN_ERROR_CODES,
  validateEpisodePlan
} = require("../../server/generation/episodePlanContract");
const { PRACTICE_FORMAT_IDS } = require("../../server/generation/episodePracticeFormatRegistry");

function buildValidPlan(overrides) {
  const base = {
    schemaVersion: EPISODE_PLAN_SCHEMA_VERSION,
    requestedPracticeFormat: "auto",
    selectedPracticeFormat: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
    selectionReason: "Selected because it fits the interpreted goal.",
    confidence: 0.9,
    interpretedGoal: "Practise the target structure.",
    groundingMode: GROUNDING_MODES.SOURCE_PLUS_GENERATED,
    observedMaterial: {
      grammarPoints: [],
      vocabulary: [],
      examples: [],
      instructions: []
    },
    generationBrief: { note: "format-specific brief" }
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
  test(`valid planner output for ${format}`, () => {
    const result = validateEpisodePlan(buildValidPlan({ selectedPracticeFormat: format }));
    assert.equal(result.ok, true);
    assert.equal(result.plan.selectedPracticeFormat, format);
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

test("non-object generationBrief is rejected", () => {
  const result = validateEpisodePlan(buildValidPlan({ generationBrief: "brief" }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_GENERATION_BRIEF_INVALID]);
});

test("explicit requested format mismatch is rejected by default", () => {
  const result = validateEpisodePlan(buildValidPlan({
    requestedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
    selectedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL
  }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLAN_ERROR_CODES.EPISODE_PLAN_FORMAT_MISMATCH]);
});

test("explicit requested format mismatch is allowed when planner reports inability", () => {
  const result = validateEpisodePlan(buildValidPlan({
    requestedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
    selectedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
    requestedFormatUnavailable: true
  }));
  assert.equal(result.ok, true);
});

test("explicit requested format honored is accepted", () => {
  const result = validateEpisodePlan(buildValidPlan({
    requestedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
    selectedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE
  }));
  assert.equal(result.ok, true);
});
