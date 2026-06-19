const test = require("node:test");
const assert = require("node:assert/strict");

const { createGenerateLessonService } = require("../../server/generation/generateLessonService");

function buildImage(dataUrl, mimeType) {
  return {
    mimeType,
    dataUrl
  };
}

function buildMockAnalysis() {
  return {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.92,
    objective: {
      description: "Convert polite to plain",
      fromForm: "polite",
      toForm: "plain",
      mustPreserve: ["tense", "polarity"]
    },
    items: [
      {
        id: "item-1",
        englishMeaning: "I eat sushi every Friday.",
        sourcePromptJa: "毎週金曜日は寿司を食べます。",
        answerJa: "毎週金曜日は寿司を食べる。"
      },
      {
        id: "item-2",
        englishMeaning: "She does not study here.",
        sourcePromptJa: "彼女はここで勉強しません。",
        answerJa: "彼女はここで勉強しない。"
      }
    ],
    ambiguities: [],
    diagnostics: []
  };
}

const EPISODE_PREVIEW_SYNTHESIS_OPTIONS = {
  defaults: {
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm",
    synthesisSettingsVersion: 1
  },
  roleVoiceMap: {
    narrator_en: {
      voice: "en-US-JennyNeural",
      locale: "en-US"
    },
    speaker_male_ja: {
      voice: "ja-JP-KeitaNeural"
    },
    speaker_female_ja: {
      voice: "ja-JP-NanamiNeural"
    }
  }
};

test("textbook drill real mode transcript-only generation succeeds with mock analyzer and pass1", async () => {
  const service = createGenerateLessonService(
    {
      GENERATION_MODE: "real",
      TEXTBOOK_ANALYSIS_MIN_CONFIDENCE: 0.65,
      TEXTBOOK_IMAGE_MAX_BYTES: 4 * 1024 * 1024
    },
    {
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS,
      adapter: {
        mode: "real",
        generateTextbookExerciseAnalysis: async () => ({
          rawOutput: JSON.stringify(buildMockAnalysis())
        }),
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            items: [
              {
                id: "item-1",
                englishMeaning: "I eat sushi every Friday.",
                sourcePromptJa: "毎週金曜日は寿司を食べます。",
                answerJa: "毎週金曜日は寿司を食べる。"
              },
              {
                id: "item-2",
                englishMeaning: "She does not study here.",
                sourcePromptJa: "彼女はここで勉強しません。",
                answerJa: "彼女はここで勉強しない。"
              }
            ]
          })
        })
      }
    }
  );

  const res = await service.generateLesson({
    topic: "textbook exercise",
    image: buildImage("data:image/png;base64,AAAA", "image/png"),
    canonicalEpisodeType: "textbook_exercise_drill",
    optionalInstruction: "Focus on polite-to-plain conversion",
    settings: {
      targetDurationSec: 300
    }
  });

  assert.equal(res.status, "ok", `Generation should succeed, got: ${res.status}`);
  assert.equal(res.generationResult.kind, "episode_v1_podcast_drill_real");
  assert.ok(res.generationResult.episode, "Episode should be present");
  assert.equal(res.generationResult.episode.episode_type, "textbook_exercise_drill");
  assert.ok(res.generationResult.playbackSteps, "Playback steps should be present");
  assert.ok(res.generationResult.playbackInstances, "Playback instances should be present");
  assert.ok(res.generationResult.synthesisPlan, "Synthesis plan should be present");
  assert.ok(!res.audio, "Audio should not be present when no generator provided");
});

test("textbook drill real mode instruction-only uses learner instruction as topic/title", async () => {
  const service = createGenerateLessonService(
    {
      GENERATION_MODE: "real",
      TEXTBOOK_ANALYSIS_MIN_CONFIDENCE: 0.65,
      TEXTBOOK_IMAGE_MAX_BYTES: 4 * 1024 * 1024
    },
    {
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS,
      adapter: {
        mode: "real",
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            items: [
              {
                id: "item-1",
                englishMeaning: "I checked in at the hospital reception.",
                sourcePromptJa: "病院の受付で手続きをしました。",
                answerJa: "病院の受付で手続きをした。"
              },
              {
                id: "item-2",
                englishMeaning: "Please wait in the waiting room.",
                sourcePromptJa: "待合室でお待ちください。",
                answerJa: "待合室で待ってください。"
              }
            ]
          })
        })
      }
    }
  );

  const learnerInstruction = "let's practice common phrases used at a hospital";
  const res = await service.generateLesson({
    topic: "",
    canonicalEpisodeType: "textbook_exercise_drill",
    optionalInstruction: learnerInstruction,
    settings: {
      targetDurationSec: 300
    }
  });

  assert.equal(res.status, "ok", `Generation should succeed, got: ${res.status}`);
  assert.equal(res.generationResult.episode.title, "Hospital Common Phrases");
  assert.equal(res.generationResult.episode.topic, "Hospital Common Phrases");
  assert.equal(res.generationResult.episode.title.includes("Form Transformation: polite -> casual"), false);
  const practiceSection = res.generationResult.episode.sections.find((section) => section.type === "practice");
  assert.ok(practiceSection, "Practice section should exist");
  assert.equal(practiceSection.steps.some((step) => step.id.endsWith("-prompt-ja")), false);
});

test("textbook drill real mode fails early when image analysis fails", async () => {
  const service = createGenerateLessonService(
    {
      GENERATION_MODE: "real",
      TEXTBOOK_ANALYSIS_MIN_CONFIDENCE: 0.65,
      TEXTBOOK_IMAGE_MAX_BYTES: 4 * 1024 * 1024
    },
    {
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS,
      adapter: {
        mode: "real",
        generateTextbookExerciseAnalysis: async () => {
          throw new Error("Vision API timeout");
        }
      }
    }
  );

  const res = await service.generateLesson({
    topic: "textbook exercise",
    image: buildImage("data:image/png;base64,AAAA", "image/png"),
    canonicalEpisodeType: "textbook_exercise_drill",
    settings: {
      targetDurationSec: 300
    }
  });

  assert.equal(res.status, "error");
  assert.ok(res.errorCodes && res.errorCodes.length > 0);
  assert.equal(res.errorCodes[0], "TEXTBOOK_ANALYSIS_PROVIDER_ERROR");
});

test("textbook drill real mode fails when analysis returns low confidence", async () => {
  const service = createGenerateLessonService(
    {
      GENERATION_MODE: "real",
      TEXTBOOK_ANALYSIS_MIN_CONFIDENCE: 0.8,
      TEXTBOOK_IMAGE_MAX_BYTES: 4 * 1024 * 1024
    },
    {
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS,
      adapter: {
        mode: "real",
        generateTextbookExerciseAnalysis: async () => ({
          rawOutput: JSON.stringify({
            schemaVersion: "textbook_exercise_analysis_v1",
            exerciseKind: "form_transformation",
            confidence: 0.6,
            objective: {
              description: "Convert polite to plain",
              fromForm: "polite",
              toForm: "plain",
              mustPreserve: ["tense", "polarity"]
            },
            items: [
              {
                id: "item-1",
                englishMeaning: "sample",
                sourcePromptJa: "食べます",
                answerJa: "食べる"
              }
            ],
            ambiguities: [],
            diagnostics: []
          })
        })
      }
    }
  );

  const res = await service.generateLesson({
    topic: "textbook exercise",
    image: buildImage("data:image/png;base64,AAAA", "image/png"),
    canonicalEpisodeType: "textbook_exercise_drill",
    settings: {
      targetDurationSec: 300
    }
  });

  assert.equal(res.status, "error");
  assert.ok(res.errorCodes && res.errorCodes.some((e) => e === "TEXTBOOK_ANALYSIS_LOW_CONFIDENCE"));
});

test("textbook drill real mode fails when pass1 generation fails", async () => {
  const service = createGenerateLessonService(
    {
      GENERATION_MODE: "real",
      TEXTBOOK_ANALYSIS_MIN_CONFIDENCE: 0.65,
      TEXTBOOK_IMAGE_MAX_BYTES: 4 * 1024 * 1024
    },
    {
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS,
      adapter: {
        mode: "real",
        generateTextbookExerciseAnalysis: async () => ({
          rawOutput: JSON.stringify(buildMockAnalysis())
        }),
        generatePass1: async () => {
          throw new Error("LLM timeout");
        }
      }
    }
  );

  const res = await service.generateLesson({
    topic: "textbook exercise",
    image: buildImage("data:image/png;base64,AAAA", "image/png"),
    canonicalEpisodeType: "textbook_exercise_drill",
    settings: {
      targetDurationSec: 300
    }
  });

  assert.equal(res.status, "error");
  assert.ok(res.errorCodes && res.errorCodes.some((e) => e === "TEXTBOOK_DRILL_GENERATION_INVALID"));
  assert.ok(String(res.userMessage || "").includes("Textbook drill script generation failed"));
  assert.ok(
    res.validationMeta
    && Array.isArray(res.validationMeta.diagnostics)
    && res.validationMeta.diagnostics.some((line) => String(line).includes("provider drill generation failed"))
  );
});

test("textbook drill real mode tracks generation stages", async () => {
  const stages = [];
  const service = createGenerateLessonService(
    {
      GENERATION_MODE: "real",
      TEXTBOOK_ANALYSIS_MIN_CONFIDENCE: 0.65,
      TEXTBOOK_IMAGE_MAX_BYTES: 4 * 1024 * 1024
    },
    {
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS,
      adapter: {
        mode: "real",
        generateTextbookExerciseAnalysis: async () => ({
          rawOutput: JSON.stringify(buildMockAnalysis())
        }),
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            items: [
              {
                id: "item-1",
                englishMeaning: "I eat.",
                sourcePromptJa: "食べます。",
                answerJa: "食べる。"
              }
            ]
          })
        })
      }
    }
  );

  const res = await service.generateLesson(
    {
      topic: "textbook exercise",
      image: buildImage("data:image/png;base64,AAAA", "image/png"),
      canonicalEpisodeType: "textbook_exercise_drill",
      settings: {
        targetDurationSec: 300
      }
    },
    {
      onProgress: (entry) => {
        stages.push(entry.stage);
      }
    }
  );

  assert.equal(res.status, "ok");
  assert.ok(stages.includes("analyzing_textbook_exercise"));
  assert.ok(stages.includes("textbook_analyzed"));
  assert.ok(stages.includes("generating_script"));
  assert.ok(stages.includes("script_generated"));
  assert.ok(stages.includes("composing_episode"));
  assert.ok(stages.includes("episode_composed"));
});
