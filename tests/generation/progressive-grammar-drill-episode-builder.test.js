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
      narrator_en: { voice: "en-US-JennyNeural", locale: "en-US" },
      speaker_male_ja: { voice: "ja-JP-KeitaNeural" },
      speaker_female_ja: { voice: "ja-JP-NanamiNeural" }
    }
  };
}

function buildManyPairs(count) {
  const pairs = [];
  for (let i = 0; i < count; i += 1) {
    pairs.push({
      englishMeaning: `Meaning ${i + 1}`,
      japaneseSentence: `毎日勉強したり、復習したり、記録したりします${"あ".repeat(i)}。`,
      estimatedJapaneseSpeechDurationMs: 2300 + (i * 80)
    });
  }
  return pairs;
}

test("builder emits finalized progressive sentence drill section order", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16"
  });

  assert.equal(episode.episode_type, "progressive_grammar_drill");
  assert.deepEqual(episode.sections.map((section) => section.type), ["brief_intro", "progressive_sentences", "brief_outro"]);
  assert.equal(episode.sections[0].steps.length, 2);
  assert.equal(episode.sections[2].steps.length, 2);
});

test("first practice item order is EN cue then JA clear then same JA natural", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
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
  assert.equal(steps.length, 3);
  assert.equal(steps[0].role, "narrator_en");
  assert.equal(steps[1].interaction, "repeat");
  assert.equal(steps[2].interaction, "shadow");
  assert.equal(steps[1].text, steps[2].text);
  assert.equal(steps[1].role, steps[2].role);
  assert.ok(steps[1].pauseAfterMs > 0);
  assert.ok(steps[2].pauseAfterMs > 0);
  assert.ok(steps[1].synthesisSpeed < 1);
  assert.ok(steps[2].synthesisSpeed >= 1);
});

test("playback instances preserve progressive item transcript order", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16",
    sentencePairs: [
      {
        englishMeaning: "On weekends, I watch movies and read books.",
        japaneseSentence: "週末は映画を見たり、本を読んだりします。",
        targetEvidenceSpansJa: ["たり"],
        estimatedJapaneseSpeechDurationMs: 2600
      }
    ]
  });

  const composed = composeEpisodeScaffolding(episode, buildRoleOptions());
  assert.deepEqual(
    composed.playbackInstances.slice(0, 7).map((item) => item.instanceId),
    [
      "bi-step-1-en__1",
      "bi-step-1-ja__1",
      "ps-step-1-en__1",
      "ps-step-1-ja-clear__1",
      "ps-step-1-ja-natural__1",
      "bo-step-1-en__1",
      "bo-step-1-ja__1"
    ]
  );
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

test("unique sentence count is a stable core independent of target duration", () => {
  // Stage 4: targetDurationSec no longer changes how many unique sentences the
  // builder renders. Playback duration is scaled downstream by the budgeter.
  const base = {
    topic: "勉強",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16",
    sentencePairs: buildManyPairs(20)
  };

  const episode3 = buildProgressiveGrammarDrillEpisode({ ...base, targetDurationSec: 180 });
  const episode5 = buildProgressiveGrammarDrillEpisode({ ...base, targetDurationSec: 300 });
  const episode7 = buildProgressiveGrammarDrillEpisode({ ...base, targetDurationSec: 420 });

  const countItems = (episode) => Math.floor(episode.sections[1].steps.length / 3);

  assert.equal(countItems(episode3), 8);
  assert.equal(countItems(episode5), 8);
  assert.equal(countItems(episode7), 8);
});

test("duplicate provider pairs are removed", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16",
    sentencePairs: [
      {
        englishMeaning: "On weekends, I watch movies and read books.",
        japaneseSentence: "週末は映画を見たり、本を読んだりします。",
        estimatedJapaneseSpeechDurationMs: 2600
      },
      {
        englishMeaning: "On weekends, I watch movies and read books.",
        japaneseSentence: "週末は映画を見たり、本を読んだりします。",
        estimatedJapaneseSpeechDurationMs: 2600
      }
    ]
  });

  assert.equal(episode.sections[1].steps.length, 3);
});

test("mixed-language grammarTarget never leaks into the Japanese intro line", () => {
  // The cue is derived only from reviewed evidence spans. With no reviewed span
  // available, it falls back to a neutral safe cue and never extracts any
  // fragment from the (possibly mixed-language) grammar target.
  assert.equal(buildJapaneseGrammarCue("V 〜た form", "食べた。"), "この文型");

  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "V 〜た form",
    grammarTarget: "V 〜た form",
    learnerLevel: "genki_16",
    sentencePairs: [
      {
        englishMeaning: "I ate breakfast this morning.",
        japaneseSentence: "今朝ごはんを食べた。",
        targetEvidenceSpansJa: ["た"],
        estimatedJapaneseSpeechDurationMs: 2000
      }
    ]
  });

  const introJa = episode.sections[0].steps[1].text;
  assert.equal(/[A-Za-z]/.test(introJa), false);
});
