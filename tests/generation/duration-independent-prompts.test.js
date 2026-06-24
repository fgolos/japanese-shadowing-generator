const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildProgressiveGrammarDrillPass1Prompt
} = require("../../server/generation/progressiveGrammarDrillPass1PromptBuilder");
const {
  buildVocabularyGenerationPrompt
} = require("../../server/generation/vocabularyDrillPromptBuilder");
const {
  buildPodcastDrillPass1Prompt
} = require("../../server/generation/podcastDrillPass1PromptBuilder");
const {
  buildTextbookExerciseDrillPrompt
} = require("../../server/generation/textbookExerciseDrillPromptBuilder");

// Stage 4 guarantee: content-generation prompts are duration-independent. For
// each format, generating the prompt at 180s, 300s and 420s with all other
// inputs held constant must produce a byte-identical string, and the prompt must
// never contain the duration value or a duration phrase. Duration only changes
// HOW the fixed content is practised during playback budgeting, never the
// generated content itself.

const DURATIONS = [180, 300, 420];

function assertDurationIndependent(label, promptForDuration) {
  const prompts = DURATIONS.map((sec) => promptForDuration(sec));
  for (let index = 1; index < prompts.length; index += 1) {
    assert.equal(
      prompts[index],
      prompts[0],
      `${label}: prompt at ${DURATIONS[index]}s must be byte-identical to prompt at ${DURATIONS[0]}s`
    );
  }
  // The duration value and duration phrasing must not leak into the content prompt.
  const prompt = prompts[0];
  assert.ok(!/\bseconds?\b/i.test(prompt), `${label}: prompt must not mention seconds`);
  for (const sec of DURATIONS) {
    assert.ok(
      !prompt.includes(String(sec)),
      `${label}: prompt must not contain the duration value ${sec}`
    );
  }
}

test("progressive grammar drill prompt is byte-identical across 180/300/420 seconds", () => {
  assertDurationIndependent("progressive", (targetDurationSec) =>
    buildProgressiveGrammarDrillPass1Prompt({
      topic: "週末",
      grammarTarget: "any invented grammar marker",
      learnerLevel: "genki_16",
      topicPreferences: ["weekend routine"],
      targetDurationSec
    })
  );
});

test("vocabulary drill prompt is byte-identical across 180/300/420 seconds (no 4/10 fallback)", () => {
  // requiredItemCount intentionally omitted so the duration-driven fallback would
  // have changed the item count (4 at 180s, 10 at 420s) before this fix.
  assertDurationIndependent("vocabulary", (targetDurationSec) =>
    buildVocabularyGenerationPrompt({
      source: "free_topic",
      topic: "weekend routine",
      learnerLevel: "intermediate",
      targetDurationSec
    })
  );
});

test("dialogue practice prompt is byte-identical across 180/300/420 seconds", () => {
  assertDurationIndependent("dialogue", (targetDurationSec) =>
    buildPodcastDrillPass1Prompt("weekend plans", "～たり～たりする", "keep it polite", ["slang"], targetDurationSec)
  );
});

test("instruction-only transformation prompt is byte-identical across 180/300/420 seconds (uses shared core fallback)", () => {
  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    objective: {
      description: "Convert polite to plain while preserving tense and polarity.",
      fromForm: "polite",
      toForm: "plain",
      mustPreserve: ["tense", "polarity", "meaning"]
    }
  };
  // requiredItemCount intentionally omitted so the fallback (shared transformation
  // core, not a duration-derived number) is exercised.
  assertDurationIndependent("transformation", (targetDurationSec) =>
    buildTextbookExerciseDrillPrompt({
      analysis,
      optionalInstruction: "make it about a train station",
      targetDurationSec
    })
  );
});
