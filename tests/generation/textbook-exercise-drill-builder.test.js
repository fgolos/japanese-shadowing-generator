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
  assert.deepEqual(resolveItemProfile(180), { practice: 8 });
  assert.deepEqual(resolveItemProfile(300), { practice: 12 });
  assert.deepEqual(resolveItemProfile(420), { practice: 16 });
});

test("textbook drill practice section uses unified 3-step transformation pattern with repeatCount", () => {
  const episode = buildTextbookExerciseDrillEpisode({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 300
  });

  const section = episode.sections[1];
  assert.equal(section.type, "practice");
  assert.equal(section.steps.length % 3, 0);
  for (let index = 0; index < section.steps.length; index += 3) {
    assert.equal(section.steps[index].role, "narrator_en");
    assert.match(section.steps[index + 1].role, /^speaker_(male|female)_ja$/);
    assert.match(section.steps[index + 2].role, /^speaker_(male|female)_ja$/);
    assert.equal(section.steps[index + 2].interaction, "repeat");
    assert.equal(section.steps[index + 2].repeatCount, 2);
    assert.equal(section.steps[index + 2].pauseAfterMs > 0, true);
  }
});

test("textbook drill setup uses student-friendly instruction", () => {
  const episode = buildTextbookExerciseDrillEpisode({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 300
  });

  assert.equal(
    episode.sections[0].steps[0].text,
    "Today we will practise changing polite forms into casual forms. Repeat during the pauses."
  );
});

test("textbook drill title is descriptive and mixed EN/JA", () => {
  const episode = buildTextbookExerciseDrillEpisode({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 300
  });

  assert.equal(
    episode.title,
    "Form Transformation: polite -> casual (丁寧形 -> 普通形)"
  );
});

test("textbook drill title remains analysis-driven even when learner note is present", () => {
  const episode = buildTextbookExerciseDrillEpisode({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 300,
    optionalInstruction: "Please make the examples feel like kabuki scenes."
  });

  assert.equal(
    episode.title,
    "Form Transformation: polite -> casual (丁寧形 -> 普通形)"
  );
  assert.equal(episode.topic, episode.title);
});

test("textbook drill title uses explicit user topic when preferUserTopic is enabled", () => {
  const userTopic = "let's practice common phrases used at a hospital";
  const episode = buildTextbookExerciseDrillEpisode({
    analysis: buildAnalysis(),
    topic: userTopic,
    targetDurationSec: 300,
    preferUserTopic: true
  });

  assert.equal(episode.title, "Hospital Common Phrases");
  assert.equal(episode.topic, "Hospital Common Phrases");
});

test("textbook drill with generic instruction-only objective uses usage-style pattern", () => {
  const analysis = buildAnalysis();
  analysis.objective.description = "let's practice common phrases used at a hospital";
  analysis.objective.fromForm = "learner-provided context";
  analysis.objective.toForm = "natural conversational Japanese";

  const episode = buildTextbookExerciseDrillEpisode({
    analysis,
    topic: "let's practice common phrases used at a hospital",
    targetDurationSec: 300,
    optionalInstruction: "let's practice common phrases used at a hospital",
    preferUserTopic: true
  });

  const practice = episode.sections[1];
  assert.equal(practice.type, "practice");
  assert.equal(practice.steps.length % 2, 0);
  assert.equal(practice.steps.some((step) => step.id.endsWith("-prompt-ja")), false);
  assert.equal(episode.title, "Hospital Common Phrases");
  assert.equal(episode.topic, "Hospital Common Phrases");
});

test("textbook drill concise user topic clamps overly long instruction text", () => {
  const veryLongTopic = "Please practice common phrases used at a hospital and emergency reception desk while also covering follow-up appointments, billing, insurance, and pharmacy pickup conversations in one lesson.";
  const episode = buildTextbookExerciseDrillEpisode({
    analysis: buildAnalysis(),
    topic: veryLongTopic,
    targetDurationSec: 300,
    preferUserTopic: true
  });

  assert.equal(episode.title.length <= 72, true);
  assert.equal(episode.topic.length <= 72, true);
});

test("textbook drill has Intro, Practice, Outro with bilingual intro/outro order", () => {
  const episode = buildTextbookExerciseDrillEpisode({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 300
  });

  assert.deepEqual(episode.sections.map((section) => section.type), ["intro", "practice", "outro"]);
  assert.equal(episode.sections[0].steps.length, 2);
  assert.equal(episode.sections[0].steps[0].role, "narrator_en");
  assert.match(episode.sections[0].steps[1].role, /^speaker_(male|female)_ja$/);
  assert.equal(episode.sections[2].steps.length, 2);
  assert.equal(episode.sections[2].steps[0].role, "narrator_en");
  assert.match(episode.sections[2].steps[1].role, /^speaker_(male|female)_ja$/);
});

test("textbook drill supports usage-style practice pattern without transformation input step", () => {
  const analysis = buildAnalysis();
  analysis.exerciseKind = "usage_practice";
  analysis.objective.description = "Practise typical usage in context.";

  const episode = buildTextbookExerciseDrillEpisode({
    analysis,
    topic: "Textbook exercise",
    targetDurationSec: 300
  });

  const practice = episode.sections[1];
  assert.equal(practice.type, "practice");
  assert.equal(practice.steps.length % 2, 0);
  for (let index = 0; index < practice.steps.length; index += 2) {
    assert.equal(practice.steps[index].role, "narrator_en");
    assert.match(practice.steps[index + 1].role, /^speaker_(male|female)_ja$/);
    assert.equal(practice.steps[index + 1].repeatCount, 2);
    assert.equal(practice.steps[index + 1].interaction, "repeat");
  }
});

test("textbook drill setup remains English when objective forms are Japanese labels", () => {
  const analysis = buildAnalysis();
  analysis.objective.fromForm = "丁寧形";
  analysis.objective.toForm = "普通形";

  const episode = buildTextbookExerciseDrillEpisode({
    analysis,
    topic: "Textbook exercise",
    targetDurationSec: 300
  });

  assert.equal(
    episode.sections[0].steps[0].text,
    "Today we will practise changing polite forms into casual forms. Repeat during the pauses."
  );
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
  let capturedPrompt = "";
  let capturedInput = null;
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async (request) => {
          capturedPrompt = String(request && request.prompt || "");
          capturedInput = request && request.input ? request.input : null;
          return {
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
          };
        }
      }
    }
  );

  const result = await generator.generate({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 300,
    optionalInstruction: "Please make the examples feel like kabuki scenes."
  });

  assert.equal(result.ok, true);
  assert.equal(result.episode.episode_type, "textbook_exercise_drill");
  assert.equal(result.diagnostics.includes("REAL_TEXTBOOK_DRILL"), true);
  assert.ok(capturedPrompt.includes("Learner note: Please make the examples feel like kabuki scenes."));
  assert.ok(capturedPrompt.includes("Treat the learner note as freeform natural language"));
  assert.ok(capturedPrompt.includes("Interpret the learner note semantically"));
  assert.equal(capturedInput.optionalInstruction, "Please make the examples feel like kabuki scenes.");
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
  assert.ok(Array.isArray(result.diagnostics));
  assert.ok(result.diagnostics.some((line) => String(line).includes("shape invalid")));
  assert.ok(result.diagnostics.some((line) => String(line).includes("items[0]")));
});

test("textbook drill generator reports provider JSON parse failure details", async () => {
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => ({
          rawOutput: "Sorry, I cannot comply with that format."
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
  assert.ok(Array.isArray(result.diagnostics));
  assert.ok(result.diagnostics.some((line) => String(line).includes("provider drill generation failed")));
  assert.ok(result.diagnostics.some((line) => String(line).includes("non-json provider response")));
});

test("textbook drill generator accepts sourceJapanese/answerJapanese aliases", async () => {
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            type: "japanese_transformation_drill",
            target_duration_seconds: 300,
            items: [
              {
                id: "item-1",
                englishMeaning: "I drink coffee every morning.",
                sourceJapanese: "毎朝、コーヒーを飲みます。",
                answerJapanese: "毎朝、コーヒーを飲む。"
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
});

test("textbook drill generator accepts wrapped drill.items array", async () => {
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            drill: {
              items: [
                {
                  id: "item-1",
                  meaningEnglish: "She studies Japanese.",
                  sourceJa: "彼女は日本語を勉強します。",
                  targetJa: "彼女は日本語を勉強する。"
                }
              ]
            }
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
});

test("textbook drill generator falls back to analyzer sentence items when provider collapses to bare verb fragments", async () => {
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            items: [
              {
                id: "item-1",
                englishMeaning: "to eat",
                sourcePromptJa: "食べます",
                answerJa: "食べる"
              },
              {
                id: "item-2",
                englishMeaning: "to drink",
                sourcePromptJa: "飲みません",
                answerJa: "飲まない"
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
  const practiceSteps = result.episode.sections[1].steps;
  assert.ok(practiceSteps.some((step) => String(step.text).includes("週末は映画を見ます")));
  assert.ok(practiceSteps.some((step) => String(step.text).includes("今朝はコーヒーを飲みませんでした")));
});
