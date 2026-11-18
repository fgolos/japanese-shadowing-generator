const test = require("node:test");
const assert = require("node:assert/strict");

const { createGenerateLessonService } = require("../../server/generation/generateLessonService");
const { buildMockReviewAllValid } = require("../../server/generation/transformationDrillLinguisticReviewer");

function buildImage(dataUrl, mimeType) {
  return {
    mimeType,
    dataUrl
  };
}

function buildMockAnalysis() {
  const items = [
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
      },
      {
        id: "item-3",
        englishMeaning: "He goes to school early.",
        sourcePromptJa: "彼は早く学校へ行きます。",
        answerJa: "彼は早く学校へ行く。"
      },
      {
        id: "item-4",
        englishMeaning: "I did not go yesterday.",
        sourcePromptJa: "私は昨日行きませんでした。",
        answerJa: "私は昨日行かなかった。"
      },
      {
        id: "item-5",
        englishMeaning: "The teacher is kind.",
        sourcePromptJa: "先生は親切です。",
        answerJa: "先生は親切だ。"
      },
      {
        id: "item-6",
        englishMeaning: "It was quiet.",
        sourcePromptJa: "この部屋は静かでした。",
        answerJa: "この部屋は静かだった。"
      },
      {
        id: "item-7",
        englishMeaning: "This station is near.",
        sourcePromptJa: "この駅は近いです。",
        answerJa: "この駅は近い。"
      },
      {
        id: "item-8",
        englishMeaning: "That shop was not close.",
        sourcePromptJa: "あの店は近くありませんでした。",
        answerJa: "あの店は近くなかった。"
      }
  ];
  const objective = {
    description: "Convert polite to plain",
    fromForm: "polite",
    toForm: "plain",
    mustPreserve: ["tense", "polarity"]
  };
  return {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.92,
    objective,
    sections: [{ id: "section-1", objective }],
    items: items.map((item, index) => Object.assign({}, item, {
      sectionId: "section-1",
      sourceIndex: index + 1
    })),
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
              },
              {
                id: "item-3",
                englishMeaning: "He goes to school early.",
                sourcePromptJa: "彼は早く学校へ行きます。",
                answerJa: "彼は早く学校へ行く。"
              },
              {
                id: "item-4",
                englishMeaning: "I did not go yesterday.",
                sourcePromptJa: "私は昨日行きませんでした。",
                answerJa: "私は昨日行かなかった。"
              },
              {
                id: "item-5",
                englishMeaning: "The teacher is kind.",
                sourcePromptJa: "先生は親切です。",
                answerJa: "先生は親切だ。"
              },
              {
                id: "item-6",
                englishMeaning: "It was quiet.",
                sourcePromptJa: "この部屋は静かでした。",
                answerJa: "この部屋は静かだった。"
              },
              {
                id: "item-7",
                englishMeaning: "This station is near.",
                sourcePromptJa: "この駅は近いです。",
                answerJa: "この駅は近い。"
              },
              {
                id: "item-8",
                englishMeaning: "That shop was not close.",
                sourcePromptJa: "あの店は近くありませんでした。",
                answerJa: "あの店は近くなかった。"
              }
            ]
          })
        }),
        reviewTransformationDrill: async (input) => ({
          rawOutput: JSON.stringify(buildMockReviewAllValid(input.items || []))
        })
      }
    }
  );

  const res = await service.generateLesson({
    topic: "textbook exercise",
    image: buildImage("data:image/png;base64,AAAA", "image/png"),
    canonicalEpisodeType: "transformation_drill",
    optionalInstruction: "Focus on polite-to-plain conversion",
    settings: {
      targetDurationSec: 180
    }
  });

  assert.equal(res.status, "ok", `Generation should succeed, got: ${res.status}`);
  assert.equal(res.generationResult.kind, "episode_v1_podcast_drill_real");
  assert.ok(res.generationResult.episode, "Episode should be present");
  assert.equal(res.generationResult.episode.episode_type, "transformation_drill");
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
                sourcePromptJa: "待合室で待ちます。",
                answerJa: "待合室で待つ。"
              },
              {
                id: "item-3",
                englishMeaning: "The doctor is in consultation now.",
                sourcePromptJa: "医者は今診察中です。",
                answerJa: "医者は今診察中だ。"
              },
              {
                id: "item-4",
                englishMeaning: "I did not bring my insurance card.",
                sourcePromptJa: "保険証を持ってきませんでした。",
                answerJa: "保険証を持ってこなかった。"
              },
              {
                id: "item-5",
                englishMeaning: "This medicine is effective.",
                sourcePromptJa: "この薬は効果的です。",
                answerJa: "この薬は効果的だ。"
              },
              {
                id: "item-6",
                englishMeaning: "The waiting room was quiet.",
                sourcePromptJa: "待合室は静かでした。",
                answerJa: "待合室は静かだった。"
              },
              {
                id: "item-7",
                englishMeaning: "The pharmacy is near.",
                sourcePromptJa: "薬局は近いです。",
                answerJa: "薬局は近い。"
              },
              {
                id: "item-8",
                englishMeaning: "The emergency entrance was not close.",
                sourcePromptJa: "救急入口は近くありませんでした。",
                answerJa: "救急入口は近くなかった。"
              }
            ]
          })
        }),
        reviewTransformationDrill: async (input) => ({
          rawOutput: JSON.stringify(buildMockReviewAllValid(input.items || []))
        })
      }
    }
  );

  const learnerInstruction = "let's practice common phrases used at a hospital";
  const res = await service.generateLesson({
    topic: "",
    canonicalEpisodeType: "transformation_drill",
    optionalInstruction: learnerInstruction,
    settings: {
      targetDurationSec: 180
    }
  });

  assert.equal(res.status, "ok", `Generation should succeed, got: ${res.status}`);
  assert.equal(res.generationResult.episode.title, "Transformation Drill: let's practice common phrases used at a hospital");
  assert.equal(res.generationResult.episode.topic, "Transformation Drill: let's practice common phrases used at a hospital");
  const practiceSection = res.generationResult.episode.sections.find((section) => section.type === "transformation_practice");
  assert.ok(practiceSection, "Practice section should exist");
  assert.equal(practiceSection.steps.some((step) => step.interaction === "answer"), true);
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
    canonicalEpisodeType: "transformation_drill",
    settings: {
      targetDurationSec: 180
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
    canonicalEpisodeType: "transformation_drill",
    settings: {
      targetDurationSec: 180
    }
  });

  assert.equal(res.status, "error");
  assert.ok(res.errorCodes && res.errorCodes.some((e) => e === "TEXTBOOK_ANALYSIS_LOW_CONFIDENCE"));
});

test("textbook drill real mode fails closed when source-bound reviewer is unavailable", async () => {
  // Source-bound image worksheets never call the creative pass1 generator. The
  // analyzed items are used verbatim, but the linguistic reviewer must still be
  // available to validate them. With no reviewer in real mode the generator must
  // fail closed rather than emit unreviewed source content.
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
        })
        // No reviewTransformationDrill method -> reviewer unavailable.
      }
    }
  );

  const res = await service.generateLesson({
    topic: "textbook exercise",
    image: buildImage("data:image/png;base64,AAAA", "image/png"),
    canonicalEpisodeType: "transformation_drill",
    settings: {
      targetDurationSec: 180
    }
  });

  assert.equal(res.status, "error");
  assert.ok(res.errorCodes && res.errorCodes.some((e) => e === "TRANSFORMATION_REVIEWER_UNAVAILABLE"));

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
              },
              {
                id: "item-2",
                englishMeaning: "I do not eat.",
                sourcePromptJa: "食べません。",
                answerJa: "食べない。"
              },
              {
                id: "item-3",
                englishMeaning: "I go.",
                sourcePromptJa: "行きます。",
                answerJa: "行く。"
              },
              {
                id: "item-4",
                englishMeaning: "I did not go.",
                sourcePromptJa: "行きませんでした。",
                answerJa: "行かなかった。"
              },
              {
                id: "item-5",
                englishMeaning: "It is quiet.",
                sourcePromptJa: "静かです。",
                answerJa: "静かだ。"
              },
              {
                id: "item-6",
                englishMeaning: "It was quiet.",
                sourcePromptJa: "静かでした。",
                answerJa: "静かだった。"
              },
              {
                id: "item-7",
                englishMeaning: "It is near.",
                sourcePromptJa: "近いです。",
                answerJa: "近い。"
              },
              {
                id: "item-8",
                englishMeaning: "It was not near.",
                sourcePromptJa: "近くありませんでした。",
                answerJa: "近くなかった。"
              }
            ]
          })
        }),
        reviewTransformationDrill: async (input) => ({
          rawOutput: JSON.stringify(buildMockReviewAllValid(input.items || []))
        })
      }
    }
  );

  const res = await service.generateLesson(
    {
      topic: "textbook exercise",
      image: buildImage("data:image/png;base64,AAAA", "image/png"),
      canonicalEpisodeType: "transformation_drill",
      settings: {
        targetDurationSec: 180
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

test("textbook drill real mode builds one episode from a worksheet spread over several images", async () => {
  const analysisRequests = [];
  const twoPageAnalysis = buildMockAnalysis();
  // The first five items were read from the first image, the rest from the second.
  twoPageAnalysis.items = twoPageAnalysis.items.map((item, index) => Object.assign({}, item, {
    sourceImageIndex: index < 5 ? 1 : 2
  }));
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
        generateTextbookExerciseAnalysis: async (request) => {
          analysisRequests.push(request);
          return { rawOutput: JSON.stringify(twoPageAnalysis) };
        },
        reviewTransformationDrill: async (input) => ({
          rawOutput: JSON.stringify(buildMockReviewAllValid(input.items || []))
        })
      }
    }
  );
  const pageOne = buildImage("data:image/png;base64,AAAA", "image/png");
  const pageTwo = buildImage("data:image/jpeg;base64,BBBB", "image/jpeg");

  const res = await service.generateLesson({
    topic: "textbook exercise",
    images: [pageOne, pageTwo],
    canonicalEpisodeType: "transformation_drill",
    settings: {
      targetDurationSec: 180
    }
  });

  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes));
  // Both pages go to the analysis provider together, in order.
  assert.equal(analysisRequests.length, 1);
  assert.deepEqual(analysisRequests[0].images, [pageOne, pageTwo]);
  // Every item from both pages is practised, verbatim and in source order.
  const practiceSection = res.generationResult.episode.sections.find((section) => section.type === "transformation_practice");
  assert.deepEqual(
    practiceSection.steps.filter((step) => step.interaction === "answer").map((step) => step.text),
    twoPageAnalysis.items.map((item) => item.sourcePromptJa)
  );
});
