const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildProgressiveGrammarDrillEpisode,
  calculateProgressivePauseMs,
  calculateProgressiveRepeatPauseMs,
  INTRO_TEXT_RU,
  OUTRO_TEXT_RU,
  MIN_PAUSE_MS,
  MAX_PAUSE_MS,
  REPEAT_PAUSE_SCALE,
  MAX_REPEAT_PAUSE_MS
} = require("../../server/generation/progressiveGrammarDrillEpisodeBuilder");
const { composeEpisodeScaffolding } = require("../../server/generation/episodeScaffoldingComposer");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const { createGenerateLessonService } = require("../../server/generation/generateLessonService");

function buildRoleOptions() {
  return {
    defaults: {
      locale: "ja-JP",
      outputFormat: "riff-24khz-16bit-mono-pcm",
      synthesisSettingsVersion: 1
    },
    roleVoiceMap: {
      narrator_ru: { voice: "ru-RU-SvetlanaNeural", locale: "ru-RU" },
      speaker_male_ja: { voice: "ja-JP-KeitaNeural" },
      speaker_female_ja: { voice: "ja-JP-NanamiNeural" }
    }
  };
}

function buildManyPairs(count) {
  const pairs = [];
  for (let i = 0; i < count; i += 1) {
    pairs.push({
      russianMeaning: `Значение ${i + 1}`,
      japaneseSentence: `毎日勉強したり、復習したり、記録したりします${"あ".repeat(i)}。`,
      targetEvidenceSpansJa: ["たり"],
      estimatedJapaneseSpeechDurationMs: 2300 + (i * 80)
    });
  }
  return pairs;
}

const MEANING_PAIR = {
  russianMeaning: "По выходным я смотрю фильмы и читаю книги.",
  japaneseSentence: "週末は映画を見たり、本を読んだりします。",
  targetEvidenceSpansJa: ["たり"],
  estimatedJapaneseSpeechDurationMs: 2600
};

test("builder emits finalized progressive sentence drill section order", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16",
    sentencePairs: [MEANING_PAIR]
  });

  assert.equal(episode.episode_type, "progressive_grammar_drill");
  assert.deepEqual(episode.sections.map((section) => section.type), ["brief_intro", "progressive_sentences", "brief_outro"]);
  assert.equal(episode.sections[0].steps.length, 1);
  assert.equal(episode.sections[2].steps.length, 1);
  assert.equal(validateEpisodeV1(episode).valid, true);
});

test("first practice item order is RU cue then JA clear then same JA natural", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16",
    sentencePairs: [MEANING_PAIR]
  });

  const steps = episode.sections[1].steps;
  assert.equal(steps.length, 3);
  assert.equal(steps[0].role, "narrator_ru");
  assert.equal(steps[0].text, MEANING_PAIR.russianMeaning);
  assert.equal(steps[1].interaction, "repeat");
  assert.equal(steps[2].interaction, "shadow");
  assert.equal(steps[1].text, steps[2].text);
  assert.equal(steps[1].role, steps[2].role);
  assert.ok(steps[1].pauseAfterMs > 0);
  assert.ok(steps[2].pauseAfterMs > 0);
  assert.ok(steps[1].synthesisSpeed < 1);
  assert.ok(steps[2].synthesisSpeed >= 1);
});

test("no step of a progressive episode uses the English narrator", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16",
    sentencePairs: buildManyPairs(8)
  });

  const roles = new Set(episode.sections.flatMap((section) => section.steps.map((step) => step.role)));
  assert.equal(roles.has("narrator_en"), false);
  assert.ok(roles.has("narrator_ru"));
  assert.ok(roles.has("speaker_female_ja") && roles.has("speaker_male_ja"));
  assert.equal(episode.speakerMap.narrator_ru, null);
  assert.equal(validateEpisodeV1(episode).valid, true);
});

test("intro and outro are one short Russian-only step each", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16",
    sentencePairs: [MEANING_PAIR]
  });
  const [intro, , outro] = episode.sections;

  for (const section of [intro, outro]) {
    assert.equal(section.steps.length, 1);
    const [step] = section.steps;
    assert.equal(step.role, "narrator_ru");
    assert.match(step.text, /[А-Яа-яЁё]/);
    assert.equal(/[A-Za-z]/.test(step.text), false, "no Latin text");
    assert.equal(/[\u3040-\u30FF\u4E00-\u9FFF]/.test(step.text), false, "no Japanese text");
    assert.equal(step.expectsLearnerResponse, false);
    assert.equal(step.pauseAfterMs, 0);
  }
  assert.equal(intro.steps[0].text, INTRO_TEXT_RU);
  assert.equal(outro.steps[0].text, OUTRO_TEXT_RU);

  // Intro is a single sentence of modest length; the outro is a few words.
  assert.equal((INTRO_TEXT_RU.match(/[.!?]/g) || []).length, 1);
  assert.ok(INTRO_TEXT_RU.length <= 120, `intro is ${INTRO_TEXT_RU.length} chars`);
  assert.ok(OUTRO_TEXT_RU.split(/\s+/).length <= 5);
  // The old bilingual boundaries were 262 + 228 characters.
  assert.ok(INTRO_TEXT_RU.length + OUTRO_TEXT_RU.length < 490 / 3);
});

test("playback instances preserve progressive item transcript order", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16",
    sentencePairs: [MEANING_PAIR]
  });

  const composed = composeEpisodeScaffolding(episode, buildRoleOptions());
  assert.deepEqual(
    composed.playbackInstances.slice(0, 5).map((item) => item.instanceId),
    [
      "bi-step-1-ru__1",
      "ps-step-1-ru__1",
      "ps-step-1-ja-clear__1",
      "ps-step-1-ja-natural__1",
      "bo-step-1-ru__1"
    ]
  );
});

test("every Russian step is synthesised with the Russian Azure voice and locale", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16",
    sentencePairs: buildManyPairs(8)
  });

  const composed = composeEpisodeScaffolding(episode, buildRoleOptions());
  const requests = composed.synthesisPlan.synthesisRequests;
  const russian = requests.filter((request) => /[А-Яа-яЁё]/.test(request.text));
  assert.ok(russian.length >= 10, "intro, outro and eight cues");
  for (const request of russian) {
    assert.equal(request.role, "narrator_ru");
    assert.equal(request.voice, "ru-RU-SvetlanaNeural");
    assert.equal(request.locale, "ru-RU");
  }
  for (const request of requests.filter((entry) => entry.role !== "narrator_ru")) {
    assert.match(request.role, /^speaker_(male|female)_ja$/);
    assert.equal(request.locale, "ja-JP");
  }
});

test("the real service routes progressive Russian cues to narrator_ru with the production voice map", async () => {
  const sentences = [
    ["Утром я читаю книгу.", "朝に本を読みます。"],
    ["Днём я читаю книгу.", "昼に静かな場所で本を読みます。"],
    ["Вечером я читаю книгу.", "夜は家でゆっくり本を読みます。"],
    ["Сегодня я читаю книгу.", "今日は友だちに借りた本を読みます。"],
    ["Завтра я читаю книгу.", "明日は図書館で友だちと本を読みます。"],
    ["В выходные я читаю книгу.", "週末は天気がいい日に公園で本を読みます。"],
    ["Летом я читаю книгу.", "夏休みには海の近くのカフェで本を読みます。"],
    ["Зимой я читаю книгу.", "冬は雪が降る日に暖かい部屋で本を読みます。"]
  ];
  const adapter = {
    mode: "real",
    generatePass1: async () => ({
      rawOutput: JSON.stringify({
        sentencePairs: sentences.map(([russianMeaning, japaneseSentence], index) => ({
          russianMeaning,
          japaneseSentence,
          targetEvidenceSpansJa: ["本を読み"],
          estimatedJapaneseSpeechDurationMs: 2000 + (index * 200)
        }))
      })
    }),
    reviewProgressiveGrammarDrill: async ({ items }) => ({
      rawOutput: JSON.stringify(items.map((item) => ({
        id: item.id,
        valid: true,
        checks: Object.fromEntries([
          "requestedGrammarUsedCorrectly", "evidenceSpansAccurate", "requestedVariantOrNuancePreserved",
          "naturalJapanese", "russianMeaningAligned", "learnerLevelAppropriate"
        ].map((name) => [name, true])),
        reason: null
      })))
    })
  };

  const service = createGenerateLessonService(
    { GENERATION_MODE: "real", SPEECH_MODE: "mock" },
    { adapter, episodeMode: "podcast_drill_real", episodeSynthesisOptions: buildRoleOptions() }
  );
  const res = await service.generateLesson({
    topic: "読書",
    canonicalEpisodeType: "progressive_grammar_drill",
    grammarTarget: "～を読み",
    learnerLevel: "genki_16",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    // The injected adapter returns the normal (8-pair) set; the default is long (#82).
    practiceLength: "normal",
    settings: { learnerLevel: "genki_16" }
  });

  assert.equal(res.status, "ok", JSON.stringify(res.diagnostics));
  const episode = res.generationResult.episode;
  const stepRoles = episode.sections.flatMap((section) => section.steps.map((step) => step.role));
  assert.equal(stepRoles.includes("narrator_en"), false);
  const cues = episode.sections[1].steps.filter((step) => step.interaction === "listen");
  assert.deepEqual(cues.map((step) => step.text), sentences.map(([russian]) => russian));
  for (const request of res.generationResult.synthesisPlan.synthesisRequests.filter((entry) => entry.role === "narrator_ru")) {
    assert.equal(request.voice, "ru-RU-SvetlanaNeural");
    assert.equal(request.locale, "ru-RU");
  }
});

// The repeat pause before this change was clamp(base * 1.1). The shadow pause is clamp(base * 0.95).
function previousRepeatPauseMs(sentence, estimatedMs) {
  const base = Math.max(MIN_PAUSE_MS, Math.min(MAX_PAUSE_MS, calculateProgressivePauseMs(sentence, estimatedMs)));
  return Math.max(MIN_PAUSE_MS, Math.min(MAX_PAUSE_MS, Math.round(base * 1.1)));
}

test("repeat pauses are about 20% longer than before and keep sentence-length scaling", () => {
  const cases = [
    { sentence: "本を読みます。", estimated: 1800 },
    { sentence: "週末は映画を見たり、本を読んだりします。", estimated: 2600 },
    { sentence: "仕事が早く終わったら、駅の近くの本屋に寄って、新しい本を買いたいです。", estimated: 3300 }
  ];
  const pauses = cases.map(({ sentence, estimated }) => {
    const repeat = calculateProgressiveRepeatPauseMs(sentence, estimated);
    const previous = previousRepeatPauseMs(sentence, estimated);
    assert.ok(Math.abs(repeat / previous - 1.2) < 0.01, `${sentence}: ${previous} -> ${repeat}`);
    return repeat;
  });
  assert.ok(pauses[0] < pauses[1] && pauses[1] < pauses[2], "longer sentences keep longer pauses");
});

test("repeat pauses keep a floor, a raised cap, and never grow unboundedly", () => {
  // Floor: a very short sentence still gets at least the old floor plus the increase.
  const shortest = calculateProgressiveRepeatPauseMs("はい。", 300);
  assert.ok(shortest >= Math.round(MIN_PAUSE_MS * 1.2), `floor was ${shortest}`);
  assert.ok(shortest <= MAX_REPEAT_PAUSE_MS);

  // Cap: even an absurdly long estimate is bounded, by exactly +20% over the old cap.
  const longest = calculateProgressiveRepeatPauseMs("あ".repeat(200), 60000);
  assert.equal(longest, MAX_REPEAT_PAUSE_MS);
  assert.equal(MAX_REPEAT_PAUSE_MS, MAX_PAUSE_MS * 1.2);
  assert.equal(REPEAT_PAUSE_SCALE, 1.1 * 1.2);
});

test("assembled episode: repeat pauses rise by ~20% while shadow pauses are unchanged", () => {
  const estimates = [1000, 1800, 1800, 1800, 2200, 2200, 3300, 3200];
  const pairs = estimates.map((estimated, index) => ({
    russianMeaning: `Значение ${index + 1}`,
    japaneseSentence: `毎日勉強したり、復習したり${"あ".repeat(index)}します。`,
    targetEvidenceSpansJa: ["たり"],
    estimatedJapaneseSpeechDurationMs: estimated
  }));
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "勉強", grammarTarget: "〜たり", learnerLevel: "genki_16", sentencePairs: pairs
  });
  const steps = episode.sections[1].steps;
  const repeat = steps.filter((step) => step.interaction === "repeat");
  const shadow = steps.filter((step) => step.interaction === "shadow");

  repeat.forEach((step, index) => {
    const base = Math.max(MIN_PAUSE_MS, Math.min(MAX_PAUSE_MS, calculateProgressivePauseMs(pairs[index].japaneseSentence, estimates[index])));
    assert.equal(step.pauseAfterMs, calculateProgressiveRepeatPauseMs(pairs[index].japaneseSentence, estimates[index]));
    assert.equal(shadow[index].pauseAfterMs, Math.max(MIN_PAUSE_MS, Math.round(base * 0.95)));
  });
  const repeatTotal = repeat.reduce((sum, step) => sum + step.pauseAfterMs, 0);
  const previousTotal = pairs.reduce((sum, pair, index) => sum + previousRepeatPauseMs(pair.japaneseSentence, estimates[index]), 0);
  assert.ok(repeatTotal / previousTotal > 1.18 && repeatTotal / previousTotal < 1.22, `${previousTotal} -> ${repeatTotal}`);
  for (const step of repeat) {
    assert.ok(step.pauseAfterMs >= shadow[repeat.indexOf(step)].pauseAfterMs);
  }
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
  // The builder's default volume is long (12 pairs, issue #82).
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

  assert.equal(countItems(episode3), 12);
  assert.equal(countItems(episode5), 12);
  assert.equal(countItems(episode7), 12);

  // An explicit old volume still selects its historical count.
  const explicitNormal = buildProgressiveGrammarDrillEpisode({ ...base, practiceLength: "normal" });
  assert.equal(countItems(explicitNormal), 8);
});

test("duplicate provider pairs are removed", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16",
    sentencePairs: [
      {
        russianMeaning: "По выходным я смотрю фильмы и читаю книги.",
        japaneseSentence: "週末は映画を見たり、本を読んだりします。",
        estimatedJapaneseSpeechDurationMs: 2600
      },
      {
        russianMeaning: "По выходным я смотрю фильмы и читаю книги.",
        japaneseSentence: "週末は映画を見たり、本を読んだりします。",
        estimatedJapaneseSpeechDurationMs: 2600
      }
    ]
  });

  assert.equal(episode.sections[1].steps.length, 3);
});

test("the spoken boundaries never depend on the grammar target text", () => {
  const build = (grammarTarget) => buildProgressiveGrammarDrillEpisode({
    topic: grammarTarget,
    grammarTarget,
    learnerLevel: "genki_16",
    sentencePairs: [{ ...MEANING_PAIR, targetEvidenceSpansJa: ["た"] }]
  });
  const mixed = build("V 〜た form");
  const plain = build("～ながら");
  assert.deepEqual(mixed.sections[0], plain.sections[0]);
  assert.deepEqual(mixed.sections[2], plain.sections[2]);
});

test("English cues, an English role and bilingual boundaries fail the progressive contract", () => {
  const episode = buildProgressiveGrammarDrillEpisode({
    topic: "週末", grammarTarget: "〜たり〜たりする", learnerLevel: "genki_16", sentencePairs: [MEANING_PAIR]
  });
  assert.equal(validateEpisodeV1(episode).valid, true);

  const english = JSON.parse(JSON.stringify(episode));
  english.sections[1].steps[0].text = "On weekends I watch movies.";
  assert.ok(validateEpisodeV1(english).diagnostics.some((d) => d.includes("must be Russian meaning text")));

  const englishRole = JSON.parse(JSON.stringify(episode));
  englishRole.sections[1].steps[0].role = "narrator_en";
  assert.ok(validateEpisodeV1(englishRole).diagnostics.some((d) => d.includes("role must be narrator_ru")));

  const bilingualIntro = JSON.parse(JSON.stringify(episode));
  bilingualIntro.sections[0].steps.push({ ...bilingualIntro.sections[0].steps[0], id: "bi-step-1-ja", role: "speaker_female_ja", text: "今日は練習します。" });
  assert.ok(validateEpisodeV1(bilingualIntro).diagnostics.some((d) => d.includes("exactly 1 Russian narrator step")));

  const englishOutro = JSON.parse(JSON.stringify(episode));
  englishOutro.sections[2].steps[0].text = "Great work.";
  assert.ok(validateEpisodeV1(englishOutro).diagnostics.some((d) => d.includes("Russian narrator text only")));
});