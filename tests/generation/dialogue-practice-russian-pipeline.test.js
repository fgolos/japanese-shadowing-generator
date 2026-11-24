"use strict";

// Issue #17: Dialogue Practice with Russian meaning cues, one-step Russian
// boundaries and +20% repeat pauses. Everything runs offline: providers are
// injected fakes and speech is never synthesized, so no call is paid.

const test = require("node:test");
const assert = require("node:assert/strict");

const { buildPass2Episode } = require("../../server/generation/podcastDrillPass2Assembler");
const {
  calculateGuidedPauseMs,
  INTRO_TEXT_RU,
  OUTRO_TEXT_RU,
  MAX_GUIDED_PAUSE_MS,
  REPEAT_SYNTHESIS_SPEED
} = require("../../server/generation/dialoguePracticeEpisodeBuilder");
const { synthesizeMockSpeechWav } = require("../../server/generation/mockSpeechSynthesizer");
const { assembleLosslessEpisodeWav } = require("../../server/generation/episodeAudioAssembler");
const { buildEpisodeTimingMap } = require("../../server/generation/episodeTimingMapBuilder");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const { composeEpisodeScaffolding } = require("../../server/generation/episodeScaffoldingComposer");
const { createGenerateLessonService } = require("../../server/generation/generateLessonService");
const { createPodcastDrillPass1Generator } = require("../../server/generation/podcastDrillPass1Generator");
const { buildMockDialogueReviewAllValid } = require("../../server/generation/dialoguePracticeLinguisticReviewer");
const { exportEpisodeScript } = require("../../server/generation/episodeScriptExporter");
const { EPISODE_PREVIEW_SYNTHESIS_OPTIONS } = require("../../server/index");

const PAIRS = [
  ["はい。", "Да."],
  ["今週末、何か予定がありますか。", "У вас есть планы на эти выходные?"],
  ["晴れたら、公園へ行きます。", "Если будет солнечно, пойду в парк."],
  ["雨が降ったら、どうしますか。", "Что вы будете делать, если пойдёт дождь?"],
  ["雨でも、友だちに会います。", "Даже если пойдёт дождь, я встречусь с другом."],
  ["どこで会いますか。", "Где вы встретитесь?"],
  ["十時に駅の改札口の前で友だちと会う約束をしています。", "Я договорился встретиться с другом в десять у турникетов станции."],
  ["いいですね、私もぜひ行きたいです。", "Здорово, я тоже очень хочу пойти."]
];

function lines() {
  return PAIRS.map(([japaneseText, russianMeaning], index) => ({
    speaker: index % 2 === 0 ? "A" : "B",
    japaneseText,
    russianMeaning
  }));
}

function buildEpisode() {
  return buildPass2Episode({
    topic: "weekend plans",
    scenarioRu: "разговор о планах на выходные",
    lines: lines(),
    diagnostics: [],
    warnings: []
  }, 300);
}

function allSteps(episode) {
  return episode.sections.flatMap((section) => section.steps);
}

const isJapanese = (text) => /[\u3040-\u30FF\u4E00-\u9FFF]/.test(text);

// ---------------------------------------------------------------------------
// Structure: three stages kept, boundaries compact, Russian everywhere
// ---------------------------------------------------------------------------

test("the assembled episode keeps its five sections and uses no English anywhere", () => {
  const episode = buildEpisode();
  assert.deepEqual(episode.sections.map((section) => section.type), [
    "brief_intro", "natural_dialogue_first", "guided_dialogue", "natural_dialogue_final", "brief_outro"
  ]);
  assert.equal(validateEpisodeV1(episode).valid, true, validateEpisodeV1(episode).diagnostics.join(" | "));

  const steps = allSteps(episode);
  assert.equal(steps.some((step) => step.role === "narrator_en"), false);
  assert.equal(steps.filter((step) => step.role === "narrator_ru").length, PAIRS.length + 2);
  assert.equal(steps.some((step) => /[A-Za-z]/.test(step.text)), false, "no Latin text is spoken");
  assert.equal(episode.speakerMap.narrator_ru, null);

  // Section sizes: 1 + 8 + 24 + 8 + 1 = 42 steps (the old episode had 44).
  assert.deepEqual(episode.sections.map((section) => section.steps.length), [1, 8, 24, 8, 1]);
});

test("the intro is one short Russian sentence and the outro one short Russian line", () => {
  const episode = buildEpisode();
  const [introStep] = episode.sections[0].steps;
  const [outroStep] = episode.sections[4].steps;

  assert.equal(introStep.text, INTRO_TEXT_RU);
  assert.equal(outroStep.text, OUTRO_TEXT_RU);
  for (const step of [introStep, outroStep]) {
    assert.equal(step.role, "narrator_ru");
    assert.equal(step.interaction, "listen");
    assert.equal(step.expectsLearnerResponse, false);
    assert.equal(step.pauseAfterMs, 0);
    assert.equal(isJapanese(step.text), false);
  }
  assert.equal((INTRO_TEXT_RU.match(/[.!?]/g) || []).length, 1);
  assert.ok(INTRO_TEXT_RU.length <= 100, `intro is ${INTRO_TEXT_RU.length} characters`);
  assert.ok(OUTRO_TEXT_RU.split(/\s+/).length <= 4);
  // The old boundaries spoke 303 characters in four steps for a typical scenario.
  assert.ok(INTRO_TEXT_RU.length + OUTRO_TEXT_RU.length < 303 / 2);
});

test("guided cues are each line's Russian meaning, one per line, and nothing is said between lines", () => {
  const episode = buildEpisode();
  const guided = episode.sections[2].steps;
  assert.equal(guided.length, PAIRS.length * 3);

  PAIRS.forEach(([japanese, russian], index) => {
    const [cue, clear, natural] = guided.slice(index * 3, index * 3 + 3);
    assert.equal(cue.role, "narrator_ru");
    assert.equal(cue.text, russian);
    assert.equal(cue.id, `gd-step-${index + 1}-ru`);
    assert.equal(clear.text, japanese);
    assert.equal(natural.text, japanese);
    assert.equal(clear.interaction, "repeat");
    assert.equal(natural.interaction, "shadow");
  });

  // Narrator steps exist only as the intro, the outro and one cue per line.
  const narrators = allSteps(episode).filter((step) => step.role === "narrator_ru");
  assert.equal(narrators.length, PAIRS.length + 2);
  for (const section of [episode.sections[1], episode.sections[3]]) {
    assert.equal(section.steps.some((step) => step.role === "narrator_ru"), false);
  }
});

test("Japanese A and B keep their voices through all three stages, and the two natural passes are identical", () => {
  const episode = buildEpisode();
  const [, first, guided, final] = episode.sections;

  first.steps.forEach((step, index) => {
    const expected = index % 2 === 0 ? "speaker_female_ja" : "speaker_male_ja";
    assert.equal(step.role, expected, `first pass line ${index + 1}`);
    assert.equal(final.steps[index].role, expected, `final pass line ${index + 1}`);
    assert.equal(guided.steps[index * 3 + 1].role, expected, `guided clear ${index + 1}`);
    assert.equal(guided.steps[index * 3 + 2].role, expected, `guided natural ${index + 1}`);
  });

  assert.deepEqual(
    first.steps.map((step) => [step.text, step.role]),
    final.steps.map((step) => [step.text, step.role])
  );
  for (const step of [...first.steps, ...final.steps]) {
    assert.equal(step.pauseAfterMs, 0, "no pause between lines of a natural pass");
    assert.equal(step.interaction, "listen");
  }
});

// ---------------------------------------------------------------------------
// Timing: one learner window per model line, scaled with its spoken length
// ---------------------------------------------------------------------------

const SHORT_LINE = "はい。";
const MEDIUM_LINE = "今週末、何か予定がありますか。";
const LONG_LINE = "十時に駅の改札口の前で友だちと会う約束をしています。";

test("a long line gets time to repeat in full, a short one stays short", () => {
  const window = (japanese) => calculateGuidedPauseMs(japanese, null);

  // The long line is 36 speech units, 4.9 s at natural speed; the learner gets that
  // and a half again, plus a reaction gap.
  assert.ok(window(LONG_LINE) >= 7500, `long line window ${window(LONG_LINE)} ms`);
  assert.ok(window(LONG_LINE) > 36 * 135);
  assert.ok(window(SHORT_LINE) <= 1500, `short reply window ${window(SHORT_LINE)} ms`);
  assert.ok(window(SHORT_LINE) < window(MEDIUM_LINE) && window(MEDIUM_LINE) < window(LONG_LINE), "windows grow with the line");
});

test("an explicit speech estimate overrides the text estimate; the cap holds", () => {
  assert.ok(MAX_GUIDED_PAUSE_MS <= 10000, "within the episode schema limit");
  assert.equal(calculateGuidedPauseMs("あ".repeat(80), null), MAX_GUIDED_PAUSE_MS);

  assert.equal(calculateGuidedPauseMs("はい。", 100), 1000 + 150, "a tiny estimate still leaves the reaction gap");
  assert.ok(calculateGuidedPauseMs(SHORT_LINE, 4000) > calculateGuidedPauseMs(SHORT_LINE, null));
});

test("the slow and the natural sample of a line get the same window; the natural passes stay silent", () => {
  const episode = buildEpisode();
  assert.equal(validateEpisodeV1(episode).valid, true, validateEpisodeV1(episode).diagnostics.join(" | "));

  const guided = episode.sections[2].steps;
  const repeat = guided.filter((step) => step.interaction === "repeat");
  const shadow = guided.filter((step) => step.interaction === "shadow");

  PAIRS.forEach(([japanese], index) => {
    assert.equal(repeat[index].pauseAfterMs, calculateGuidedPauseMs(japanese, null));
    assert.equal(shadow[index].pauseAfterMs, repeat[index].pauseAfterMs);
  });
  assert.equal(repeat[0].synthesisSpeed, REPEAT_SYNTHESIS_SPEED);
  assert.equal(shadow[0].synthesisSpeed, 1);

  for (const section of [episode.sections[1], episode.sections[3]]) {
    assert.ok(section.steps.every((step) => step.pauseAfterMs === 0 && step.expectsLearnerResponse === false));
  }
});

test("the new windows are real silence in the audio and the timing map stays contiguous", () => {
  const episode = buildEpisode();
  const composed = composeEpisodeScaffolding(episode, EPISODE_PREVIEW_SYNTHESIS_OPTIONS);
  const { playbackInstances, synthesisPlan } = composed;

  const synthesizedByKey = {};
  for (const request of synthesisPlan.synthesisRequests) {
    synthesizedByKey[request.synthesisKey] = synthesizeMockSpeechWav(request);
  }
  const assembled = assembleLosslessEpisodeWav({
    playbackInstances,
    instanceToSynthesis: synthesisPlan.instanceToSynthesis,
    synthesizedByKey
  });
  const map = buildEpisodeTimingMap(episode, playbackInstances, assembled.timingRecords, assembled.totalDurationMs);

  let previousEndMs = 0;
  for (const instance of map.instances) {
    assert.equal(instance.startMs, previousEndMs, `${instance.instanceId} starts where the previous one ended`);
    assert.ok(instance.speechEndMs <= instance.endMs);
    assert.ok(Math.abs(instance.actualPauseAfterMs - instance.requestedPauseAfterMs) <= 1, `${instance.instanceId} pause`);
    previousEndMs = instance.endMs;
  }
  assert.equal(previousEndMs, assembled.totalDurationMs);

  const learnerWindows = map.instances.filter((instance) => instance.requestedPauseAfterMs > 0);
  assert.equal(learnerWindows.length, PAIRS.length * 2);
});

// ---------------------------------------------------------------------------
// Speech: Russian reaches the Russian Azure voice (production voice map)
// ---------------------------------------------------------------------------

test("every Russian step is synthesized with the production Russian voice and locale", () => {
  const composed = composeEpisodeScaffolding(buildEpisode(), EPISODE_PREVIEW_SYNTHESIS_OPTIONS);
  const requests = composed.synthesisPlan.synthesisRequests;

  const russian = requests.filter((request) => /[\u0400-\u04FF]/.test(request.text));
  assert.equal(russian.length, PAIRS.length + 2);
  for (const request of russian) {
    assert.equal(request.role, "narrator_ru");
    assert.equal(request.voice, "ru-RU-SvetlanaNeural");
    assert.equal(request.locale, "ru-RU");
  }

  const japanese = requests.filter((request) => isJapanese(request.text));
  assert.ok(japanese.length > 0);
  for (const request of japanese) {
    assert.match(request.voice, /^ja-JP-(Keita|Nanami)Neural$/);
    assert.equal(request.locale, "ja-JP");
  }
  assert.equal(requests.some((request) => request.role === "narrator_en" || request.voice.startsWith("en-")), false);
});

test("the exported script labels Russian narration and keeps the Japanese", () => {
  const { text } = exportEpisodeScript(buildEpisode());
  assert.ok(text.includes(`[RU] ${INTRO_TEXT_RU}`));
  assert.ok(text.includes("[RU] Да."));
  assert.equal(text.includes("[EN]"), false);
  assert.ok(text.includes("どこで会いますか。"));
});

// ---------------------------------------------------------------------------
// The whole pipeline offline: generation, both reviews, assembly, speech plan
// ---------------------------------------------------------------------------

const CONVERSATION_OK = {
  valid: true,
  checks: {
    openingNatural: true,
    turnSequenceCoherent: true,
    noUnexplainedTopicJump: true,
    speakerRolesConsistent: true,
    registerConsistentAcrossDialogue: true,
    communicativeObjectiveAchieved: true,
    endingResolved: true,
    overallNaturalConversation: true
  },
  reasonCode: null
};

const GENERATED = [
  ["今週末、何か予定がありますか。", "У вас есть планы на эти выходные?"],
  ["晴れたら、公園へ行きます。", "Если будет солнечно, пойду в парк."],
  ["雨が降ったら、どうしますか。", "Что вы будете делать, если пойдёт дождь?"],
  ["雨でも、友だちに会います。", "Даже если пойдёт дождь, я встречусь с другом."],
  ["どこで会いますか。", "Где вы встретитесь?"],
  ["十時に駅で会います。", "В десять на станции."],
  ["いいですね。", "Здорово."],
  ["あなたもぜひ来てください。", "Пожалуйста, приходите и вы."]
];

test("mock mode produces a Russian dialogue that assembles into a valid episode", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, true);
  assert.equal(typeof result.pass1Result.scenarioRu, "string");
  for (const line of result.pass1Result.lines) {
    assert.match(line.russianMeaning, /[\u0400-\u04FF]/);
    assert.equal("englishMeaning" in line, false);
  }
  const episode = buildPass2Episode(result.pass1Result, 300);
  assert.equal(validateEpisodeV1(episode).valid, true);
});

test("the real-mode service path, driven by injected providers, speaks Russian cues with the Russian voice", async () => {
  const reviewPrompts = [];
  const adapter = {
    mode: "real",
    generatePass1: async () => ({
      rawOutput: JSON.stringify({
        topic: "weekend plans",
        scenarioRu: "разговор о планах на выходные",
        lines: GENERATED.map(([japaneseText, russianMeaning], index) => ({
          speaker: index % 2 === 0 ? "A" : "B", japaneseText, russianMeaning
        }))
      })
    }),
    reviewDialoguePractice: async ({ items, prompt }) => {
      reviewPrompts.push(prompt);
      return { rawOutput: JSON.stringify(buildMockDialogueReviewAllValid(items)) };
    },
    reviewDialogueConversation: async () => ({ rawOutput: JSON.stringify(CONVERSATION_OK) })
  };

  const service = createGenerateLessonService(
    { GENERATION_MODE: "real", SPEECH_MODE: "mock" },
    { adapter, episodeMode: "podcast_drill_real", episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS }
  );
  const res = await service.generateLesson({
    topic: "weekend plans",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real"
  });

  assert.equal(res.status, "ok", JSON.stringify(res.diagnostics || res.errorCodes));
  const episode = res.generationResult.episode;
  assert.equal(episode.episode_type, "dialogue_practice");
  const cues = episode.sections[2].steps.filter((step) => step.interaction === "listen");
  assert.deepEqual(cues.map((step) => step.text), GENERATED.map(([, russian]) => russian));
  assert.equal(allSteps(episode).some((step) => step.role === "narrator_en"), false);

  // The reviewer was asked about the Russian, not English.
  assert.ok(reviewPrompts[0].includes("Russian meaning: У вас есть планы на эти выходные?"));
  assert.ok(reviewPrompts[0].includes("russianMeaningAligned"));
  assert.equal(/englishMeaning|English meaning/.test(reviewPrompts[0]), false);

  for (const request of res.generationResult.synthesisPlan.synthesisRequests.filter((entry) => entry.role === "narrator_ru")) {
    assert.equal(request.voice, "ru-RU-SvetlanaNeural");
    assert.equal(request.locale, "ru-RU");
  }
});
