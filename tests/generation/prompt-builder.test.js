const test = require("node:test");
const assert = require("node:assert/strict");

const { buildGeneratePrompt, buildPromptTopicLine } = require("../../server/generation/promptBuilder");

test("generation prompt includes complete Milestone 2 constraints", () => {
  const prompt = buildGeneratePrompt("～たり～たりする", {
    targetDurationSec: 420,
    learnerLevel: "lower_intermediate",
    lessonFocus: "conversation_flow",
    repetitionIntensity: "heavy",
    pauseStyle: "long"
  });

  assert.ok(prompt.includes("STRICT JSON"));
  assert.ok(prompt.includes("Return JSON only"));
  assert.ok(prompt.includes("targetDurationSec: 420"));
  assert.ok(prompt.includes("targetDurationBandSec: 380..470"));
  assert.ok(prompt.includes("learnerLevel: lower_intermediate"));
  assert.ok(prompt.includes("lessonFocus: conversation_flow"));
  assert.ok(prompt.includes("repetitionIntensity: heavy"));
  assert.ok(prompt.includes("pauseStyle: long"));
  assert.ok(prompt.includes("section order"));
  assert.ok(prompt.includes("introduction"));
  assert.ok(prompt.includes("short_practice"));
  assert.ok(prompt.includes("expanded_practice"));
  assert.ok(prompt.includes("repeat_after"));
  assert.ok(prompt.includes("shadowing"));
  assert.ok(prompt.includes("natural_speed"));
  assert.ok(prompt.includes("requestedTopic"));
  assert.ok(prompt.includes("do not replace, reinterpret, or broaden it"));
  assert.ok(prompt.includes("Build the complete lesson around requestedTopic"));
  assert.ok(prompt.includes("one coherent everyday context"));
  assert.ok(prompt.includes("VOCABULARY REUSE TARGETS"));
  assert.ok(prompt.includes("COMPACT GOOD PROGRESSION EXAMPLE"));
  assert.ok(prompt.includes("本を読んだり、映画を見たりします"));
  assert.ok(prompt.includes("repeatCount"));
  assert.ok(prompt.includes("pauseAfterMs"));
  assert.ok(prompt.includes("synthesisSpeed"));
  assert.ok(prompt.includes("practiceMode"));
  assert.ok(prompt.includes("Do not include visibleLabel"));
  assert.ok(prompt.includes("Do not include estimatedDurationSec"));
  assert.ok(prompt.includes("Japanese only"));
  assert.ok(prompt.includes("Repeat requestedTopic for strict alignment"));
  assert.ok(prompt.includes("requestedSettings:"));
});

test("Unicode ～ input survives prompt construction", () => {
  const requested = "～たり～たりする";
  const line = buildPromptTopicLine(requested);
  const prompt = buildGeneratePrompt(requested);

  assert.equal(line, "requestedTopic: ～たり～たりする");
  assert.ok(prompt.includes("requestedTopic: ～たり～たりする"));
});
