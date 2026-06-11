const test = require("node:test");
const assert = require("node:assert/strict");

const { buildRepairPrompt } = require("../../server/generation/repairPromptBuilder");

test("repair prompt includes normalized settings and target duration band", () => {
  const prompt = buildRepairPrompt(
    "週末の予定",
    ["DURATION_HARD"],
    "{\"bad\":true}",
    { durationAction: "shorten", estimatedDurationSec: 530 },
    {
      targetDurationSec: 420,
      learnerLevel: "lower_intermediate",
      lessonFocus: "vocabulary_reuse",
      repetitionIntensity: "light",
      pauseStyle: "short"
    }
  );

  assert.ok(prompt.includes("normalizedSettings:"));
  assert.ok(prompt.includes("\"targetDurationSec\":420"));
  assert.ok(prompt.includes("\"learnerLevel\":\"lower_intermediate\""));
  assert.ok(prompt.includes("targetDurationSecRange: 380..470"));
  assert.ok(prompt.includes("Duration fix: lesson is too long"));
});
