const test = require("node:test");
const assert = require("node:assert/strict");

const {
  PRACTICE_FORMAT_IDS,
  listLearnerPracticeFormats,
  isLearnerPracticeFormat,
  isRetiredPracticeFormat,
  isEnabledPracticeFormat
} = require("../../server/generation/episodePracticeFormatRegistry");
const {
  normalizeEpisodeInputRequest,
  EPISODE_INPUT_ERROR_CODES
} = require("../../server/generation/episodeInputContract");
const { buildEpisodePlannerPrompt } = require("../../server/generation/episodePlannerPromptBuilder");
const {
  createPlannedEpisodeGenerationOrchestrator,
  PLANNED_ORCHESTRATION_ERROR_CODES
} = require("../../server/generation/plannedEpisodeGenerationOrchestrator");
const { createMockEpisodePlanner } = require("../../server/generation/mockEpisodePlanner");

const ACCEPTED = [
  "active_production_drill",
  "dialogue_practice",
  "guided_grammar_lesson",
  "progressive_sentence_drill"
];
const RETIRED = ["transformation_drill", "vocabulary_drill"];

test("exactly the four accepted formats are offered to the learner", () => {
  assert.deepEqual(listLearnerPracticeFormats().map((entry) => entry.id).sort(), ACCEPTED);
  for (const id of ACCEPTED) {
    assert.equal(isLearnerPracticeFormat(id), true, id);
    assert.equal(isRetiredPracticeFormat(id), false, id);
  }
});

test("retired formats keep their generator code but are not learner formats", () => {
  for (const id of RETIRED) {
    assert.equal(isRetiredPracticeFormat(id), true, id);
    assert.equal(isLearnerPracticeFormat(id), false, id);
    // The registry entry (and with it the generator wiring) still exists.
    assert.equal(isEnabledPracticeFormat(id), true, id);
  }
});

test("an explicit request for a retired format is refused, never swapped for another format", () => {
  for (const id of RETIRED) {
    const result = normalizeEpisodeInputRequest({ input: { text: "study" }, practiceFormat: id });
    assert.equal(result.ok, false, id);
    assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_PRACTICE_FORMAT_DISABLED]);
    assert.equal(result.normalizedRequest, undefined);
  }
});

test("the Auto planner prompt offers only accepted formats and no retired-format instructions", () => {
  const prompt = buildEpisodePlannerPrompt({ practiceFormat: "auto", input: { text: "Practise ～たら." } });
  for (const id of ACCEPTED) assert.ok(prompt.systemPrompt.includes(id), id);
  for (const id of RETIRED) assert.ok(!prompt.systemPrompt.includes(id), id);
});

test("a plan that selects a retired format under Auto is stopped before any generation", async () => {
  const retiredPlan = createMockEpisodePlanner({ defaultPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL });
  let executed = false;
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: retiredPlan,
    executor: { async execute() { executed = true; return { ok: true }; } }
  });

  const result = await orchestrator.generate({ input: { text: "Practise ～たら." }, practiceFormat: "auto" });

  assert.equal(result.ok, false);
  assert.equal(result.stage, "plan_validation");
  assert.ok(result.errorCodes.includes(PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLAN_INVALID));
  assert.equal(executed, false);
});

test("Mixed Review remains tied to Active Production Drill", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "review" },
    practiceFormat: "progressive_sentence_drill",
    mixedReview: { currentTopicIds: ["mn-25-tara"], reviewTopicIds: ["mn-23-toki"] }
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_MIXED_REVIEW_INVALID]);
});
