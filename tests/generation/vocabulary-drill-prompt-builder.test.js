const test = require("node:test");
const assert = require("node:assert/strict");

const { buildVocabularyGenerationPrompt } = require("../../server/generation/vocabularyDrillPromptBuilder");

test("vocabulary prompt contract requests items payload without metadata fields", () => {
  const prompt = buildVocabularyGenerationPrompt({
    source: "free_topic",
    topic: "weekend routine",
    learnerLevel: "intermediate",
    targetDurationSec: 300,
    requiredItemCount: 7
  });

  assert.ok(prompt.includes('"items": ['));
  assert.ok(prompt.includes('"pronunciations": ['));
  assert.ok(prompt.includes('exactly one entry for every distinct Latin/alphanumeric segment'));
  assert.equal(prompt.includes('"title"'), false);
  assert.equal(prompt.includes('"focusEn"'), false);
  assert.equal(prompt.includes('"focusJa"'), false);
});
