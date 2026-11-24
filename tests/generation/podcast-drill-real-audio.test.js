const test = require("node:test");
const assert = require("node:assert/strict");

const { createGenerateLessonService } = require("../../server/generation/generateLessonService");

test("podcast-drill real transcript-only generation works when no audio generator provided", async () => {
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
      narrator_ru: {
        voice: "ru-RU-SvetlanaNeural",
        locale: "ru-RU"
      },
      speaker_male_ja: {
        voice: "ja-JP-KeitaNeural"
      },
      speaker_female_ja: {
        voice: "ja-JP-NanamiNeural"
      }
    }
  };

  const service = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS
    }
  );

  const res = await service.generateLesson({
    topic: "weekend plans",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real"
  });

  assert.equal(res.status, "ok", "Generation should succeed");
  assert.equal(res.generationResult.kind, "episode_v1_podcast_drill_real");
  assert(!res.audio, "Audio should not be present when no generator provided");
  assert(!res.sync, "Sync should not be present when no generator provided");
  assert(!res.script, "Script should not be present when no generator provided");
});

test("service progressive real flow accepts the stable core pair count and budgets playback", async () => {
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
      narrator_ru: {
        voice: "ru-RU-SvetlanaNeural",
        locale: "ru-RU"
      },
      speaker_male_ja: {
        voice: "ja-JP-KeitaNeural"
      },
      speaker_female_ja: {
        voice: "ja-JP-NanamiNeural"
      }
    }
  };

  const wishPredicates = [
    "電車が時間どおりに来る",
    "会議が予定どおりに終わる",
    "天気が晴れる",
    "資料が今日中に完成する",
    "予約が取れる",
    "荷物が明日届く",
    "試験の結果がいい",
    "店がまだ開いている",
    "バスがすぐ来る",
    "静かな席に座れる",
    "発表がうまくいく",
    "渋滞が少ない",
    "友だちが参加できる",
    "体調が早く良くなる",
    "予算内で買える",
    "操作が簡単に終わる",
    "連絡が早く来る"
  ];

  const sentencePairs = wishPredicates.slice(0, 8).map((predicate, index) => ({
    russianMeaning: `Надеюсь, пункт ${index + 1} пройдёт хорошо.`,
    japaneseSentence: `${predicate}といいですね。`,
    targetEvidenceSpansJa: ["といい"],
    estimatedJapaneseSpeechDurationMs: 2500 + index
  }));

  const adapter = {
    mode: "real",
    generatePass1: async () => ({
      rawOutput: JSON.stringify({
        sentencePairs,
        diagnostics: ["provider_ok"],
        warnings: []
      })
    }),
    reviewProgressiveGrammarDrill: async ({ items }) => ({
      rawOutput: JSON.stringify(items.map((item) => ({
        id: item.id,
        valid: true,
        checks: {
          requestedGrammarUsedCorrectly: true,
          evidenceSpansAccurate: true,
          requestedVariantOrNuancePreserved: true,
          naturalJapanese: true,
          russianMeaningAligned: true,
          learnerLevelAppropriate: true
        },
        reason: null
      })))
    })
  };

  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter,
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS
    }
  );

  const res = await service.generateLesson({
    topic: "週末",
    canonicalEpisodeType: "progressive_grammar_drill",
    grammarTarget: "～といいですね",
    learnerLevel: "genki_16",
    targetDurationSec: 420,
    // The adapter fixture returns the normal (8-pair) core; the default is long (#82).
    practiceLength: "normal",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real"
  });

  assert.equal(res.status, "ok", "Generation should succeed");
  assert.equal(res.generationResult.kind, "episode_v1_podcast_drill_real");
  assert.equal(res.generationResult.episode.episode_type, "progressive_grammar_drill");

  const jaSteps = res.generationResult.episode.sections[1].steps
    .filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja");

  // Stage 4: the unique core set is exactly 8 pairs regardless of duration. The
  // deterministic budgeter scales playback by replaying the whole practice set in
  // additional passes, so the Japanese step count is a positive multiple of the
  // 16 base Japanese steps (8 items x 2 passes each).
  const distinctJaSentences = new Set(jaSteps.map((step) => step.text));
  assert.equal(distinctJaSentences.size, 8, "Exactly 8 unique Japanese sentences are practised");
  assert.ok(jaSteps.length >= 16, "At least one full practice pass is rendered");
  assert.equal(jaSteps.length % 16, 0, "Japanese steps are whole practice passes of the 8-item core");
});

test("service progressive real flow fails when provider returns 16 pairs for 7-minute target", async () => {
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
      narrator_ru: {
        voice: "ru-RU-SvetlanaNeural",
        locale: "ru-RU"
      },
      speaker_male_ja: {
        voice: "ja-JP-KeitaNeural"
      },
      speaker_female_ja: {
        voice: "ja-JP-NanamiNeural"
      }
    }
  };

  const wishPredicates = [
    "電車が時間どおりに来る",
    "会議が予定どおりに終わる",
    "天気が晴れる",
    "資料が今日中に完成する",
    "予約が取れる",
    "荷物が明日届く",
    "試験の結果がいい",
    "店がまだ開いている",
    "バスがすぐ来る",
    "静かな席に座れる",
    "発表がうまくいく",
    "渋滞が少ない",
    "友だちが参加できる",
    "体調が早く良くなる",
    "予算内で買える",
    "操作が簡単に終わる"
  ];

  const sentencePairs = wishPredicates.map((predicate, index) => ({
    russianMeaning: `Надеюсь, пункт ${index + 1} пройдёт хорошо.`,
    japaneseSentence: `${predicate}といいですね。`,
    targetEvidenceSpansJa: ["といい"],
    estimatedJapaneseSpeechDurationMs: 2500 + index
  }));

  const adapter = {
    mode: "real",
    generatePass1: async () => ({
      rawOutput: JSON.stringify({
        sentencePairs,
        diagnostics: ["provider_ok"],
        warnings: []
      })
    }),
    reviewProgressiveGrammarDrill: async ({ items }) => ({
      rawOutput: JSON.stringify(items.map((item) => ({
        id: item.id,
        valid: true,
        checks: {
          requestedGrammarUsedCorrectly: true,
          evidenceSpansAccurate: true,
          requestedVariantOrNuancePreserved: true,
          naturalJapanese: true,
          russianMeaningAligned: true,
          learnerLevelAppropriate: true
        },
        reason: null
      })))
    })
  };

  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter,
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS
    }
  );

  const res = await service.generateLesson({
    topic: "週末",
    canonicalEpisodeType: "progressive_grammar_drill",
    grammarTarget: "～といいですね",
    learnerLevel: "genki_16",
    targetDurationSec: 420,
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real"
  });

  assert.equal(res.status, "error", "Generation should fail for mismatched pair count");
  assert.ok(Array.isArray(res.errorCodes));
  assert.equal(res.errorCodes.includes("PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_PAIR_COUNT"), true);
  assert.equal(res.generationResult.kind, "episode_v1_podcast_drill_real");
  assert.equal(res.generationResult.diagnostics.stage, "progressive_pass1_generation");
  assert.equal(res.generationResult.diagnostics.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_PAIR_COUNT");
});

test("podcast drill service resolves targetDurationSec from settings for pass1 and pass2", async () => {
  let seenPass1TargetDurationSec = null;
  let seenPass2TargetDurationSec = null;

  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      episodeMode: "podcast_drill_real",
      podcastDrillPass1Generator: {
        generatePass1: async (input) => {
          seenPass1TargetDurationSec = input && input.targetDurationSec;
          return {
            ok: true,
            pass1Result: {
              diagnostics: [],
              warnings: []
            }
          };
        }
      },
      podcastDrillPass2Assembler: {
        assemblePass2Episode: (_pass1Result, options) => {
          seenPass2TargetDurationSec = options && options.targetDurationSec;
          return {
            ok: false,
            errorCode: "PODCAST_DRILL_PASS2_TEST_STOP",
            diagnostics: ["intentional_stop_after_target_duration_assert"]
          };
        }
      }
    }
  );

  const res = await service.generateLesson({
    topic: "weekend plans",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    settings: {
      targetDurationSec: 420,
      learnerLevel: "genki_16"
    }
  });

  assert.equal(seenPass1TargetDurationSec, 420);
  assert.equal(seenPass2TargetDurationSec, 420);
  assert.equal(res.status, "error");
  assert.equal(res.generationResult.diagnostics.stage, "pass2_assembly");
});

test("a legacy top-level targetDurationSec keeps its historical content volume in the direct service path (issue #82)", async () => {
  const EPISODE_PREVIEW_SYNTHESIS_OPTIONS = {
    defaults: {
      locale: "ja-JP",
      outputFormat: "riff-24khz-16bit-mono-pcm",
      synthesisSettingsVersion: 1
    },
    roleVoiceMap: {
      narrator_en: { voice: "en-US-JennyNeural", locale: "en-US" },
      narrator_ru: { voice: "ru-RU-SvetlanaNeural", locale: "ru-RU" },
      speaker_male_ja: { voice: "ja-JP-KeitaNeural" },
      speaker_female_ja: { voice: "ja-JP-NanamiNeural" }
    }
  };

  // Without an explicit practiceLength, 300 must map to the normal (8-pair)
  // volume rather than silently becoming a long episode now that long is the
  // default. The injected provider returns exactly the normal set, so the run
  // only succeeds when the mapping is honored.
  const sentencePairs = Array.from({ length: 8 }).map((_unused, index) => ({
    russianMeaning: `Надеюсь, пункт ${index + 1} пройдёт хорошо.`,
    japaneseSentence: `予定${index + 1}がうまくいくといいですね。`,
    targetEvidenceSpansJa: ["といい"],
    estimatedJapaneseSpeechDurationMs: 2500 + index
  }));
  const adapter = {
    mode: "real",
    generatePass1: async () => ({
      rawOutput: JSON.stringify({ sentencePairs, diagnostics: [], warnings: [] })
    }),
    reviewProgressiveGrammarDrill: async ({ items }) => ({
      rawOutput: JSON.stringify(items.map((item) => ({
        id: item.id,
        valid: true,
        checks: {
          requestedGrammarUsedCorrectly: true,
          evidenceSpansAccurate: true,
          requestedVariantOrNuancePreserved: true,
          naturalJapanese: true,
          russianMeaningAligned: true,
          learnerLevelAppropriate: true
        },
        reason: null
      })))
    })
  };

  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    { adapter, episodeMode: "podcast_drill_real", episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS }
  );
  const res = await service.generateLesson({
    topic: "週末",
    canonicalEpisodeType: "progressive_grammar_drill",
    grammarTarget: "～といいですね",
    learnerLevel: "genki_16",
    targetDurationSec: 300,
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real"
  });

  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res.diagnostics));
  const jaTexts = new Set(res.generationResult.episode.sections[1].steps
    .filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja")
    .map((step) => step.text));
  assert.equal(jaTexts.size, 8, "the legacy 300 duration selects the normal 8-pair volume");
  assert.equal(res.validationMeta.durationReview.practiceLength, "normal");
});

module.exports = {};

