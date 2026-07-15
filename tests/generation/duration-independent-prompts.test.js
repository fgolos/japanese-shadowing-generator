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
const { resolveDrillContentCount } = require("../../server/generation/drillCoreProfiles");

// Content-volume guarantee (replaces the retired exact-minute-duration model):
// the amount of UNIQUE generated content is chosen by practiceLength
// (short/normal/long). A longer practice length requests strictly more unique
// items; a shorter one requests strictly fewer. Episode runtime is only an
// observational consequence of that content volume, so the content-generation
// prompts never mention a minute/second target — they only carry item counts.

const LENGTHS = ["short", "normal", "long"];
const LEGACY_DURATION_VALUES = [180, 300, 420];

function countOccurrences(haystack, needle) {
  return String(haystack).split(needle).length - 1;
}

function assertNoDurationLeak(label, prompt) {
  assert.ok(!/\bseconds?\b/i.test(prompt), `${label}: prompt must not mention seconds`);
  assert.ok(!/\bminutes?\b/i.test(prompt), `${label}: prompt must not mention minutes`);
  for (const sec of LEGACY_DURATION_VALUES) {
    assert.ok(
      !prompt.includes(String(sec)),
      `${label}: prompt must not contain the legacy minute-duration value ${sec}`
    );
  }
}

function progressivePromptFor(length) {
  return buildProgressiveGrammarDrillPass1Prompt({
    topic: "週末",
    grammarTarget: "any invented grammar marker",
    learnerLevel: "genki_16",
    topicPreferences: ["weekend routine"],
    practiceLength: length,
    requestedPairCount: resolveDrillContentCount("progressive", length)
  });
}

function vocabularyPromptFor(length) {
  return buildVocabularyGenerationPrompt({
    source: "free_topic",
    topic: "weekend routine",
    learnerLevel: "intermediate",
    requiredItemCount: resolveDrillContentCount("vocabulary", length)
  });
}

function dialoguePromptFor(length) {
  return buildPodcastDrillPass1Prompt(
    "weekend plans",
    "～たり～たりする",
    "keep it polite",
    ["slang"],
    [],
    resolveDrillContentCount("dialogue", length)
  );
}

function transformationPromptFor(length) {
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
  return buildTextbookExerciseDrillPrompt({
    analysis,
    optionalInstruction: "make it about a train station",
    requiredItemCount: resolveDrillContentCount("transformation", length)
  });
}

test("short normal and long modes request different unique content counts", () => {
  const builders = {
    progressive: progressivePromptFor,
    vocabulary: vocabularyPromptFor,
    dialogue: dialoguePromptFor,
    transformation: transformationPromptFor
  };

  for (const [drillType, promptFor] of Object.entries(builders)) {
    const shortCount = resolveDrillContentCount(drillType, "short");
    const normalCount = resolveDrillContentCount(drillType, "normal");
    const longCount = resolveDrillContentCount(drillType, "long");

    // The three content-volume modes must be strictly ordered so long produces
    // the most unique content and short the least.
    assert.ok(shortCount < normalCount, `${drillType}: short count must be < normal count`);
    assert.ok(normalCount < longCount, `${drillType}: normal count must be < long count`);

    const prompts = LENGTHS.map((length) => promptFor(length));

    // Each mode's prompt must request its own distinct unique-item count.
    assert.notEqual(prompts[0], prompts[1], `${drillType}: short and normal prompts must differ`);
    assert.notEqual(prompts[1], prompts[2], `${drillType}: normal and long prompts must differ`);

    // The requested count string appears in the corresponding prompt.
    assert.ok(
      countOccurrences(prompts[0], String(shortCount)) >= 1,
      `${drillType}: short prompt must request ${shortCount} items`
    );
    assert.ok(
      countOccurrences(prompts[2], String(longCount)) >= 1,
      `${drillType}: long prompt must request ${longCount} items`
    );

    for (const prompt of prompts) {
      assertNoDurationLeak(drillType, prompt);
    }
  }
});

test("content prompts never leak a minute or second duration target", () => {
  assertNoDurationLeak("progressive", progressivePromptFor("normal"));
  assertNoDurationLeak("vocabulary", vocabularyPromptFor("normal"));
  assertNoDurationLeak("dialogue", dialoguePromptFor("normal"));
  assertNoDurationLeak("transformation", transformationPromptFor("normal"));
});
