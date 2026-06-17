const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildProgressiveGrammarDrillEpisode,
  buildJapaneseGrammarCue,
  calculateProgressivePauseMs,
  MIN_PAUSE_MS,
  MAX_PAUSE_MS
} = require("../../server/generation/progressiveGrammarDrillEpisodeBuilder");
const { composeEpisodeScaffolding } = require("../../server/generation/episodeScaffoldingComposer");

function buildRoleOptions() {
  return {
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
}

test("builder emits progressive_grammar_drill canonical metadata", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16"
  });

  assert.equal(episode.formatVersion, "episode_v1");
  assert.equal(episode.format, "podcast_drill");
  assert.equal(episode.episode_type, "progressive_grammar_drill");
  assert.deepEqual(episode.sections.map((section) => section.type), ["brief_setup", "progressive_sentences"]);
  assert.equal(episode.learnerBoundary.grammarFocus, "〜たり〜たりする");
});

test("playback event order for first progressive sentence is EN then JA x2", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16"
  });

  const composed = composeEpisodeScaffolding(episode, buildRoleOptions());
  const firstSix = composed.playbackInstances.slice(0, 6);

  assert.deepEqual(
    firstSix.map((item) => item.instanceId),
    [
      "bs-step-1__1",
      "bs-step-2__1",
      "bs-step-3__1",
      "ps-step-1-en__1",
      "ps-step-1-ja__1",
      "ps-step-1-ja__2"
    ]
  );
});

test("same Japanese speaker is reused for both repetitions", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16"
  });

  const composed = composeEpisodeScaffolding(episode, buildRoleOptions());
  const sentenceInstances = composed.playbackInstances.filter((item) => item.sourceStepId === "ps-step-1-ja");

  assert.equal(sentenceInstances.length, 2);
  assert.equal(sentenceInstances[0].role, sentenceInstances[1].role);
  assert.equal(sentenceInstances[0].text, sentenceInstances[1].text);
});

test("pause calculation is deterministic and bounded", () => {
  const shortSentence = "本を読みます。";
  const longSentence = "時間がある日は、例文を作ったり、録音して確認したりします。";

  const shortPauseA = calculateProgressivePauseMs(shortSentence, null);
  const shortPauseB = calculateProgressivePauseMs(shortSentence, null);
  const longPause = calculateProgressivePauseMs(longSentence, null);

  assert.equal(shortPauseA, shortPauseB);
  assert.ok(shortPauseA >= MIN_PAUSE_MS && shortPauseA <= MAX_PAUSE_MS);
  assert.ok(longPause >= MIN_PAUSE_MS && longPause <= MAX_PAUSE_MS);
  assert.ok(longPause > shortPauseA);
});

test("regression: provider pair is preserved as meaning + natural grammar sentence", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "～たり～たりする",
    learnerLevel: "genki_16",
    sentencePairs: [
      {
        englishMeaning: "On weekends, I watch movies and read books.",
        japaneseSentence: "週末は映画を見たり、本を読んだりします。",
        estimatedJapaneseSpeechDurationMs: 2600
      }
    ]
  });

  const steps = episode.sections[1].steps;
  const firstEn = steps[0];
  const firstJa = steps[1];

  assert.equal(firstEn.role, "narrator_en");
  assert.equal(/[\u3040-\u30FF\u4E00-\u9FFF]/.test(firstEn.text), false);
  assert.equal(/let'?s start|i will add|now connect|use the same pattern|final line/i.test(firstEn.text), false);

  assert.equal(firstJa.role === "speaker_male_ja" || firstJa.role === "speaker_female_ja", true);
  assert.equal(firstJa.text.includes("たり"), true);
  assert.equal(firstJa.repeatCount, 2);
  assert.ok(firstJa.pauseAfterMs > 0);
  assert.equal(firstJa.text.includes("について、短く話します"), false);
  assert.equal(firstJa.text.includes("例文"), false);
  assert.equal(firstJa.text.includes("パターン"), false);
  assert.equal(firstJa.text.includes("練習"), false);
});

test("fallback seed for ～たり～たりする produces natural たり sentences", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "～たり～たりする",
    learnerLevel: "genki_16"
  });

  const japaneseLines = episode.sections[1].steps
    .filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja")
    .map((step) => step.text);

  assert.ok(japaneseLines.length > 0);
  for (const line of japaneseLines) {
    assert.equal(line.includes("たり"), true);
    assert.equal(line.includes("文型"), false);
    assert.equal(line.includes("練習"), false);
    assert.equal(line.includes("パターン"), false);
  }
});

test("uses sentencePair estimated duration when computing pauseAfterMs", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "短文",
    grammarTarget: "～たり～たりする",
    learnerLevel: "genki_16",
    sentencePairs: [
      {
        englishMeaning: "Unique meaning for pause estimate test.",
        japaneseSentence: "短い文です。",
        estimatedJapaneseSpeechDurationMs: 4500
      },
      {
        englishMeaning: "Second pair.",
        japaneseSentence: "二つ目です。",
        estimatedJapaneseSpeechDurationMs: 2500
      },
      {
        englishMeaning: "Third pair.",
        japaneseSentence: "三つ目です。",
        estimatedJapaneseSpeechDurationMs: 2500
      },
      {
        englishMeaning: "Fourth pair.",
        japaneseSentence: "四つ目です。",
        estimatedJapaneseSpeechDurationMs: 2500
      }
    ]
  });

  const firstJapaneseStep = episode.sections[1].steps[1];
  assert.equal(firstJapaneseStep.text, "短い文です。");
  assert.equal(firstJapaneseStep.pauseAfterMs, 10000);
  assert.ok(firstJapaneseStep.pauseAfterMs > calculateProgressivePauseMs("短い文です。", 4500));
});

test("7-minute target keeps provider-first sentence count without builder fabrication", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "～たり～たりする",
    learnerLevel: "genki_16",
    targetDurationSec: 420,
    sentencePairs: [
      {
        englishMeaning: "First pair.",
        japaneseSentence: "一つ目です。",
        estimatedJapaneseSpeechDurationMs: 2400
      },
      {
        englishMeaning: "Second pair.",
        japaneseSentence: "二つ目です。",
        estimatedJapaneseSpeechDurationMs: 2400
      },
      {
        englishMeaning: "Third pair.",
        japaneseSentence: "三つ目です。",
        estimatedJapaneseSpeechDurationMs: 2400
      },
      {
        englishMeaning: "Fourth pair.",
        japaneseSentence: "四つ目です。",
        estimatedJapaneseSpeechDurationMs: 2400
      }
    ]
  });

  const progressiveSteps = episode.sections[1].steps;
  const japaneseSteps = progressiveSteps.filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja");

  assert.equal(japaneseSteps.length, 4);
  assert.ok(japaneseSteps[0].pauseAfterMs >= 9000 && japaneseSteps[0].pauseAfterMs <= 10000);
  assert.ok(japaneseSteps[3].pauseAfterMs >= 9000 && japaneseSteps[3].pauseAfterMs <= 10000);
});

test("duration buckets calibrate pause scaling for 3, 5, and 7 minutes", () => {
  const baseInput = {
    topic: "週末",
    grammarTarget: "～たり～たりする",
    learnerLevel: "genki_16",
    sentencePairs: [
      { englishMeaning: "A.", japaneseSentence: "一つ目です。", estimatedJapaneseSpeechDurationMs: 2400 },
      { englishMeaning: "B.", japaneseSentence: "二つ目です。", estimatedJapaneseSpeechDurationMs: 2400 },
      { englishMeaning: "C.", japaneseSentence: "三つ目です。", estimatedJapaneseSpeechDurationMs: 2400 },
      { englishMeaning: "D.", japaneseSentence: "四つ目です。", estimatedJapaneseSpeechDurationMs: 2400 }
    ]
  };

  const episode3 = buildProgressiveGrammarDrillEpisode({ ...baseInput, targetDurationSec: 180 });
  const episode5 = buildProgressiveGrammarDrillEpisode({ ...baseInput, targetDurationSec: 300 });
  const episode7 = buildProgressiveGrammarDrillEpisode({ ...baseInput, targetDurationSec: 420 });

  const firstJaPause = (episode) => episode.sections[1].steps
    .filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja")[0]
    .pauseAfterMs;

  assert.ok(firstJaPause(episode3) > 0);
  assert.ok(firstJaPause(episode5) >= firstJaPause(episode3));
  assert.ok(firstJaPause(episode7) >= firstJaPause(episode5));
});

test("provider progressive sentences remain unique in Japanese text", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "～たり～たりする",
    learnerLevel: "genki_16",
    targetDurationSec: 420,
    sentencePairs: [
      {
        englishMeaning: "On weekends, I watch movies and read books.",
        japaneseSentence: "週末は映画を見たり、本を読んだりします。",
        estimatedJapaneseSpeechDurationMs: 2600
      },
      {
        englishMeaning: "In the morning, I do homework and listen to audio.",
        japaneseSentence: "朝は宿題をしたり、音声を聞いたりします。",
        estimatedJapaneseSpeechDurationMs: 2500
      },
      {
        englishMeaning: "At night, I cook and write my diary.",
        japaneseSentence: "夜は料理をしたり、日記を書いたりします。",
        estimatedJapaneseSpeechDurationMs: 2500
      },
      {
        englishMeaning: "On holidays, I walk in the park and take photos.",
        japaneseSentence: "休みの日は公園を歩いたり、写真を撮ったりします。",
        estimatedJapaneseSpeechDurationMs: 2800
      }
    ]
  });

  const japaneseLines = episode.sections[1].steps
    .filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja")
    .map((step) => step.text);

  const unique = new Set(japaneseLines);
  assert.equal(japaneseLines.length, 4);
  assert.equal(unique.size, japaneseLines.length);
});

test("～といい target keeps provider Japanese lines grammar-consistent and unique", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "～といいですね・～といいね・～といいんですが・～といいんだけど",
    grammarTarget: "～といいですね・～といいね・～といいんですが・～といいんだけど",
    learnerLevel: "genki_16",
    targetDurationSec: 420,
    sentencePairs: [
      { englishMeaning: "I hope the weather is nice this weekend.", japaneseSentence: "週末は天気がいいといいですね。", estimatedJapaneseSpeechDurationMs: 2600 },
      { englishMeaning: "I hope you can come tomorrow.", japaneseSentence: "明日来られるといいね。", estimatedJapaneseSpeechDurationMs: 2400 },
      { englishMeaning: "I hope the train is not crowded.", japaneseSentence: "電車が混んでいないといいんですが。", estimatedJapaneseSpeechDurationMs: 2600 },
      { englishMeaning: "I hope we can finish the work today.", japaneseSentence: "今日中に仕事が終わるといいんだけど。", estimatedJapaneseSpeechDurationMs: 2800 },
      { englishMeaning: "I hope the restaurant is open.", japaneseSentence: "その店が開いているといいですね。", estimatedJapaneseSpeechDurationMs: 2400 },
      { englishMeaning: "I hope I can sleep well tonight.", japaneseSentence: "今夜はよく眠れるといいんですが。", estimatedJapaneseSpeechDurationMs: 2500 }
    ]
  });

  const japaneseLines = episode.sections[1].steps
    .filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja")
    .map((step) => step.text);

  assert.equal(japaneseLines.length, 6);
  assert.equal(new Set(japaneseLines).size, 6);
  for (const line of japaneseLines) {
    assert.ok(line.includes("といい"));
  }
});

test("～といい expansion avoids duplicate wish predicates", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "～といいですね・～といいね・～といいんですが・～といいんだけど",
    grammarTarget: "～といいですね・～といいね・～といいんですが・～といいんだけど",
    learnerLevel: "genki_16",
    targetDurationSec: 420,
    sentencePairs: [
      { englishMeaning: "I hope the weather is nice this weekend.", japaneseSentence: "今週末は天気がいいといいですね。", estimatedJapaneseSpeechDurationMs: 2600 },
      { englishMeaning: "I hope you can come tomorrow.", japaneseSentence: "明日来られるといいね。", estimatedJapaneseSpeechDurationMs: 2400 },
      { englishMeaning: "I hope the train is not crowded.", japaneseSentence: "電車が混んんでいないといいんですが。", estimatedJapaneseSpeechDurationMs: 2600 },
      { englishMeaning: "I hope the store is still open.", japaneseSentence: "お店がまだ開いているといいんだけど。", estimatedJapaneseSpeechDurationMs: 2600 },
      { englishMeaning: "I hope we can finish work early today.", japaneseSentence: "今日は仕事が早く終わるといいですね。", estimatedJapaneseSpeechDurationMs: 2600 },
      { englishMeaning: "I hope the game starts on time.", japaneseSentence: "試合が時間どおりに始まるといいね。", estimatedJapaneseSpeechDurationMs: 2600 }
    ]
  });

  const signature = (line) => {
    const cleaned = String(line || "").trim().replace(/[。！？.!?]+$/u, "");
    const toIiIndex = cleaned.indexOf("といい");
    const head = toIiIndex >= 0 ? cleaned.slice(0, toIiIndex) : cleaned;
    const withoutSubject = head.replace(/^[^はがをにでへも]*[はがをにでへも]/u, "").trim();
    return (withoutSubject || head).replace(/\s+/g, "");
  };

  const japaneseLines = episode.sections[1].steps
    .filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja")
    .map((step) => step.text);

  const signatures = japaneseLines.map(signature).filter(Boolean);
  const crowdedSignatureCount = signatures.filter((s) => s.includes("混んでいない") || s.includes("混んんでいない")).length;
  assert.equal(new Set(signatures).size, signatures.length);
  assert.equal(crowdedSignatureCount, 1);
});

test("mixed-language grammarTarget is sanitized for Japanese setup cue and still composes", () => {
  assert.equal(buildJapaneseGrammarCue("V ～た form", "食べた。"), "～た");

  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "V ～た form",
    grammarTarget: "V ～た form",
    learnerLevel: "genki_16"
  });

  assert.equal(episode.sections[0].steps[1].role, "speaker_female_ja");
  assert.equal(episode.sections[0].steps[1].text, "～た");
  assert.equal(/[A-Za-z]/.test(episode.sections[0].steps[1].text), false);

  const composed = composeEpisodeScaffolding(episode, buildRoleOptions());
  assert.equal(composed.episode.episode_type, "progressive_grammar_drill");
});
