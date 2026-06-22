const test = require("node:test");
const assert = require("node:assert/strict");

const {
  DEFAULT_AUTO_FORMAT,
  MOCK_PLAN_ERROR_CODES,
  createMockEpisodePlanner
} = require("../../server/generation/mockEpisodePlanner");
const {
  EPISODE_PLAN_SCHEMA_VERSION,
  GROUNDING_MODES,
  validateEpisodePlan
} = require("../../server/generation/episodePlanContract");
const { PRACTICE_FORMAT_IDS } = require("../../server/generation/episodePracticeFormatRegistry");

function normalized(overrides) {
  return Object.assign(
    {
      input: { text: "ignored content", images: [] },
      practiceFormat: "auto",
      targetDurationSec: 300
    },
    overrides || {}
  );
}

test("auto request uses the configured neutral default format", () => {
  const planner = createMockEpisodePlanner();
  const result = planner.planEpisode(normalized({ practiceFormat: "auto" }));

  assert.equal(result.ok, true);
  assert.equal(result.plan.selectedPracticeFormat, DEFAULT_AUTO_FORMAT);
  assert.equal(validateEpisodePlan(result.plan).ok, true);
});

test("configured default format is honored for auto", () => {
  const planner = createMockEpisodePlanner({ defaultPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE });
  const result = planner.planEpisode(normalized({ practiceFormat: "auto" }));

  assert.equal(result.ok, true);
  assert.equal(result.plan.selectedPracticeFormat, PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
  assert.equal(result.plan.generationBrief.kind, PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
});

test("explicit enabled format is honored", () => {
  const planner = createMockEpisodePlanner();
  const result = planner.planEpisode(normalized({ practiceFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL }));

  assert.equal(result.ok, true);
  assert.equal(result.plan.requestedPracticeFormat, PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  assert.equal(result.plan.selectedPracticeFormat, PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  assert.equal(validateEpisodePlan(result.plan).ok, true);
});

test("disabled default format is rejected", () => {
  const planner = createMockEpisodePlanner({ defaultPracticeFormat: "reserved_future_format" });
  const result = planner.planEpisode(normalized({ practiceFormat: "auto" }));

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [MOCK_PLAN_ERROR_CODES.MOCK_PLAN_DEFAULT_FORMAT_DISABLED]);
});

test("supplied valid fixture plan is returned after validation", () => {
  const fixturePlan = {
    schemaVersion: EPISODE_PLAN_SCHEMA_VERSION,
    requestedPracticeFormat: "auto",
    selectedPracticeFormat: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
    selectionReason: "Fixture-provided plan.",
    confidence: 0.7,
    interpretedGoal: "Fixture interpreted goal.",
    groundingMode: GROUNDING_MODES.SOURCE_BOUND,
    observedMaterial: { grammarPoints: [], vocabulary: [], examples: [], instructions: [] },
    generatedSupportingMaterial: { grammarPoints: [], vocabulary: [], examples: [], instructions: [] },
    generationBrief: {
      kind: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
      learningTarget: "Fixture learning target.",
      transformationDimension: "Fixture dimension.",
      sourceMaterialSummary: "Fixture summary.",
      generationConstraints: ["Fixture constraint."]
    }
  };
  const planner = createMockEpisodePlanner({ fixturePlan });
  const result = planner.planEpisode(normalized());

  assert.equal(result.ok, true);
  assert.equal(result.plan.selectedPracticeFormat, PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL);
});

test("structurally invalid fixture plan is rejected", () => {
  const planner = createMockEpisodePlanner({ fixturePlan: { schemaVersion: "episode_plan_v1" } });
  const result = planner.planEpisode(normalized());

  assert.equal(result.ok, false);
  assert.equal(result.errorCodes[0], MOCK_PLAN_ERROR_CODES.MOCK_PLAN_FIXTURE_INVALID);
});

test("mock planner performs no lexical classification of input", () => {
  const planner = createMockEpisodePlanner();
  const inputs = [
    "",
    "a",
    "これは日本語のテキストです。",
    "one\ntwo\nthree\nfour\nfive\nsix\nseven",
    "VOCABULARY list: apple banana cherry date elderberry",
    "Dialogue: A: hello. B: hi. A: bye.",
    "Transform these verbs into the past tense form.",
    "1234567890 !@#$%^&*() symbols and numbers only"
  ];

  const baseline = planner.planEpisode(normalized({ input: { text: inputs[0], images: [] } }));
  assert.equal(baseline.ok, true);

  for (const text of inputs) {
    const result = planner.planEpisode(normalized({ input: { text, images: [] } }));
    assert.equal(result.ok, true);
    assert.equal(
      result.plan.selectedPracticeFormat,
      baseline.plan.selectedPracticeFormat,
      `selection must not depend on input text: ${JSON.stringify(text)}`
    );
    assert.equal(result.plan.generationBrief.kind, baseline.plan.generationBrief.kind);
    assert.equal(validateEpisodePlan(result.plan).ok, true);
  }
});
