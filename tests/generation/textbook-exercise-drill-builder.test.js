const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildTextbookExerciseDrillEpisode,
  resolveItemProfile,
  SECTION_ORDER
} = require("../../server/generation/textbookExerciseDrillEpisodeBuilder");
const { createTextbookExerciseDrillGenerator } = require("../../server/generation/textbookExerciseDrillGenerator");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");

function buildAnalysis() {
  return {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.96,
    objective: {
      description: "Convert polite to plain while preserving tense and polarity.",
      fromForm: "polite",
      toForm: "plain",
      mustPreserve: ["tense", "polarity"]
    },
    items: [
      {
        id: "item-1",
        englishMeaning: "I watch movies on weekends.",
        sourcePromptJa: "週末は映画を見ます。",
        answerJa: "週末は映画を見る。"
      },
      {
        id: "item-2",
        englishMeaning: "I did not drink coffee this morning.",
        sourcePromptJa: "今朝はコーヒーを飲みませんでした。",
        answerJa: "今朝はコーヒーを飲まなかった。"
      },
      {
        id: "item-3",
        englishMeaning: "Tomorrow I will study Japanese.",
        sourcePromptJa: "明日は日本語を勉強します。",
        answerJa: "明日は日本語を勉強する。"
      }
    ],
    ambiguities: [],
    diagnostics: []
  };
}

test("textbook drill builder emits canonical section order", () => {
  const episode = buildTextbookExerciseDrillEpisode({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 300
  });

  assert.equal(episode.episode_type, "textbook_exercise_drill");
  assert.deepEqual(episode.sections.map((section) => section.type), SECTION_ORDER);
});

test("textbook drill profile scales by target duration", () => {
  assert.deepEqual(resolveItemProfile(180), { guided: 2, main: 4, final: 2 });
  assert.deepEqual(resolveItemProfile(300), { guided: 3, main: 6, final: 3 });
  assert.deepEqual(resolveItemProfile(420), { guided: 4, main: 8, final: 4 });
});

test("textbook drill guided/main/final sections follow 7-step pedagogical pattern", () => {
  const episode = buildTextbookExerciseDrillEpisode({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 300
  });

  const targetSections = [episode.sections[1], episode.sections[2], episode.sections[4]];
  for (const section of targetSections) {
    assert.equal(section.steps.length % 7, 0);
    for (let index = 0; index < section.steps.length; index += 7) {
      assert.equal(section.steps[index].role, "narrator_en");
      assert.match(section.steps[index + 1].role, /^speaker_(male|female)_ja$/);
      assert.match(section.steps[index + 3].role, /^speaker_(male|female)_ja$/);
      assert.match(section.steps[index + 5].role, /^speaker_(male|female)_ja$/);
      assert.equal(section.steps[index + 3].text, section.steps[index + 5].text);
      assert.equal(section.steps[index + 3].pauseAfterMs > 0, true);
      assert.equal(section.steps[index + 5].pauseAfterMs > 0, true);
    }
  }
});

test("textbook drill episode passes episode_v1 contract", () => {
  const episode = buildTextbookExerciseDrillEpisode({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 300
  });

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, true, result.diagnostics.join(" | "));
});

test("textbook drill generator in mock mode uses deterministic analysis", async () => {
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 300
  });

  assert.equal(result.ok, true);
  assert.equal(result.episode.episode_type, "textbook_exercise_drill");
  assert.equal(result.diagnostics.includes("MOCK_TEXTBOOK_DRILL"), true);
});

test("textbook drill generator in real mode calls provider and uses pass1 result", async () => {
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            items: [
              {
                id: "item-a",
                englishMeaning: "She reads books every day.",
                sourcePromptJa: "彼女は毎日本を読みます。",
                answerJa: "彼女は毎日本を読む。"
              },
              {
                id: "item-b",
                englishMeaning: "We did not finish the project.",
                sourcePromptJa: "私たちはプロジェクトを終わりませんでした。",
                answerJa: "私たちはプロジェクトを終わらなかった。"
              }
            ]
          })
        })
      }
    }
  );

  const result = await generator.generate({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 300
  });

  assert.equal(result.ok, true);
  assert.equal(result.episode.episode_type, "textbook_exercise_drill");
  assert.equal(result.diagnostics.includes("REAL_TEXTBOOK_DRILL"), true);
  assert.ok(result.episode.sections.length > 0);
  const contractResult = validateEpisodeV1(result.episode);
  assert.equal(contractResult.valid, true, contractResult.diagnostics.join(" | "));
});

test("textbook drill generator rejects invalid provider output shape", async () => {
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            items: [
              {
                englishMeaning: "Missing required fields"
              }
            ]
          })
        })
      }
    }
  );

  const result = await generator.generate({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 300
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_DRILL_GENERATION_INVALID");
});
