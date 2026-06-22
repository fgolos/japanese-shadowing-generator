const test = require("node:test");
const assert = require("node:assert/strict");

const { createMockEpisodePlanner, MOCK_PLAN_ERROR_CODES } = require("../../server/generation/mockEpisodePlanner");
const { validateEpisodePlan } = require("../../server/generation/episodePlanContract");
const { PRACTICE_FORMAT_IDS } = require("../../server/generation/episodePracticeFormatRegistry");

test("mock planner produces a valid plan for auto using configured default", () => {
  const planner = createMockEpisodePlanner({ defaultPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE });
  const result = planner.planEpisode({ input: { text: "x", images: [] }, practiceFormat: "auto" });

  assert.equal(result.ok, true);
  assert.equal(result.plan.selectedPracticeFormat, PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
  assert.equal(validateEpisodePlan(result.plan).ok, true);
});

test("mock planner honors an explicit enabled format", () => {
  const planner = createMockEpisodePlanner({});
  const result = planner.planEpisode({
    input: { text: "x", images: [] },
    practiceFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL
  });

  assert.equal(result.ok, true);
  assert.equal(result.plan.selectedPracticeFormat, PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  assert.equal(result.plan.requestedPracticeFormat, PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
});

test("mock planner returns a supplied fixture plan after validation", () => {
  const fixturePlan = {
    schemaVersion: "episode_plan_v1",
    requestedPracticeFormat: "auto",
    selectedPracticeFormat: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
    selectionReason: "fixture",
    confidence: 0.42,
    interpretedGoal: "fixture goal",
    groundingMode: "source_bound",
    observedMaterial: { grammarPoints: [], vocabulary: [], examples: [], instructions: [] },
    generationBrief: {}
  };
  const planner = createMockEpisodePlanner({ fixturePlan });
  const result = planner.planEpisode({ input: { text: "ignored", images: [] }, practiceFormat: "auto" });

  assert.equal(result.ok, true);
  assert.equal(result.plan.selectedPracticeFormat, PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL);
  assert.equal(result.plan.confidence, 0.42);
});

test("mock planner rejects a structurally invalid fixture plan", () => {
  const planner = createMockEpisodePlanner({ fixturePlan: { schemaVersion: "wrong" } });
  const result = planner.planEpisode({ input: { text: "x", images: [] }, practiceFormat: "auto" });

  assert.equal(result.ok, false);
  assert.ok(result.errorCodes.includes(MOCK_PLAN_ERROR_CODES.MOCK_PLAN_FIXTURE_INVALID));
});

test("mock planner performs no lexical classification of input text", () => {
  const planner = createMockEpisodePlanner({ defaultPracticeFormat: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL });

  // Drastically different inputs must produce the same selection, proving the
  // mock does not classify text by keywords, script, length, or line counts.
  const inputs = [
    "vocabulary list: apple, banana, cherry",
    "Please make me a dialogue about ordering coffee",
    "verb conjugation past tense practice",
    "",
    "line one\nline two\nline three\nline four",
    "12345 67890"
  ];

  const selections = inputs.map((text) => {
    const result = planner.planEpisode({
      input: { text, images: text ? [] : [{ mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }] },
      practiceFormat: "auto"
    });
    assert.equal(result.ok, true);
    return result.plan.selectedPracticeFormat;
  });

  const unique = new Set(selections);
  assert.equal(unique.size, 1);
  assert.equal(selections[0], PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL);
});
