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

test("regression: ～たり～たりする first pair is meaning + natural grammar sentence", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "～たり～たりする",
    learnerLevel: "genki_16"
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
  assert.equal(firstJapaneseStep.pauseAfterMs, calculateProgressivePauseMs("短い文です。", 4500));
  assert.equal(firstJapaneseStep.pauseAfterMs, 7200);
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
