const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildPass2Episode,
  assemblePass2Episode,
  normalizePass1Result
} = require("../../server/generation/podcastDrillPass2Assembler");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const { INTRO_TEXT_RU, OUTRO_TEXT_RU } = require("../../server/generation/dialoguePracticeEpisodeBuilder");
const { composeEpisodeScaffolding } = require("../../server/generation/episodeScaffoldingComposer");

function buildPass1(overrides) {
  return Object.assign(
    {
      topic: "weekend plans",
      scenarioRu: "разговор о планах на выходные",
      lines: [
        { speaker: "A", russianMeaning: "У вас есть планы на эти выходные?", japaneseText: "今週末、何か予定ある？" },
        { speaker: "B", russianMeaning: "Утром я встречаюсь с другом.", japaneseText: "朝は友だちに会う予定だよ。" },
        { speaker: "A", russianMeaning: "А как насчёт второй половины дня?", japaneseText: "午後はどうするの？" },
        { speaker: "B", russianMeaning: "Может, схожу в кафе.", japaneseText: "カフェに行こうかな。" }
      ],
      diagnostics: ["diag-1"],
      warnings: ["warn-1"]
    },
    overrides || {}
  );
}

test("Pass 2 assembler normalizes structured lines", () => {
  const normalized = normalizePass1Result(buildPass1({
    topic: "  weekend plans  ",
    lines: [
      { speaker: "A", russianMeaning: "  Планы на выходные?  ", japaneseText: "  今週末、何か予定ある？  " },
      { speaker: "B", russianMeaning: "  Встречаюсь с другом.  ", japaneseText: "  朝は友だちに会う予定だよ。  " },
      { speaker: "A", russianMeaning: "  А днём?  ", japaneseText: "  午後はどうするの？  " },
      { speaker: "B", russianMeaning: "  Может, кафе.  ", japaneseText: "  カフェに行こうかな。  " }
    ]
  }));

  assert.equal(normalized.topic, "weekend plans");
  assert.equal(normalized.scenarioRu, "разговор о планах на выходные");
  assert.equal(normalized.lines.length, 4);
  assert.equal(normalized.lines[0].russianMeaning, "Планы на выходные?");
  assert.equal("englishMeaning" in normalized.lines[0], false);
  assert.equal(normalized.lines[0].japaneseText, "今週末、何か予定ある？");
});

test("Pass 2 episode has canonical metadata and finalized five sections", () => {
  const episode = buildPass2Episode(buildPass1({ lines: Array.from({ length: 8 }).map((_, i) => ({
    speaker: i % 2 === 0 ? "A" : "B",
    russianMeaning: `Фраза ${i + 1}`,
    japaneseText: `サンプル${i + 1}です。`
  })) }), 300);

  assert.equal(episode.formatVersion, "episode_v1");
  assert.equal(episode.format, "podcast_drill");
  assert.equal(episode.episode_type, "dialogue_practice");
  assert.deepEqual(episode.sections.map((sec) => sec.type), [
    "brief_intro",
    "natural_dialogue_first",
    "guided_dialogue",
    "natural_dialogue_final",
    "brief_outro"
  ]);
});

test("first/final natural dialogue are identical in text, order, and roles", () => {
  const episode = buildPass2Episode(buildPass1({ lines: Array.from({ length: 8 }).map((_, i) => ({
    speaker: i % 2 === 0 ? "A" : "B",
    russianMeaning: `Фраза ${i + 1}`,
    japaneseText: `会話${i + 1}です。`
  })) }), 300);
  const first = episode.sections[1].steps;
  // Step 0 of the final pass is the Russian stage announcement (#73).
  const final = episode.sections[3].steps.slice(1);

  assert.equal(first.length, final.length);
  for (let i = 0; i < first.length; i += 1) {
    assert.equal(first[i].text, final[i].text);
    assert.equal(first[i].role, final[i].role);
    assert.equal(first[i].interaction, "listen");
    assert.equal(final[i].interaction, "listen");
    assert.equal(first[i].pauseAfterMs, 0);
    assert.equal(final[i].pauseAfterMs, 0);
  }
});

test("guided dialogue uses RU/JA clear/JA natural triplets", () => {
  const episode = buildPass2Episode(buildPass1({ lines: Array.from({ length: 8 }).map((_, i) => ({
    speaker: i % 2 === 0 ? "A" : "B",
    russianMeaning: `Фраза ${i + 1}`,
    japaneseText: `文${i + 1}を話します。`
  })) }), 300);
  const guided = episode.sections[2].steps;

  // The stage announcement opens the section (#73); the triplets follow it.
  assert.equal(guided[0].role, "narrator_ru");
  assert.equal(guided[0].pauseAfterMs, 0);
  const triplets = guided.slice(1);

  assert.equal(triplets.length % 3, 0);
  for (let i = 0; i < triplets.length; i += 3) {
    const cue = triplets[i];
    const clear = triplets[i + 1];
    const natural = triplets[i + 2];

    assert.equal(cue.role, "narrator_ru");
    assert.equal(cue.text, `Фраза ${i / 3 + 1}`);
    assert.equal(cue.interaction, "listen");
    assert.equal(cue.expectsLearnerResponse, false);
    assert.equal(cue.pauseAfterMs, 0);

    assert.equal(clear.interaction, "repeat");
    assert.equal(natural.interaction, "shadow");
    assert.equal(clear.text, natural.text);
    assert.equal(clear.role, natural.role);
    assert.equal(clear.expectsLearnerResponse, true);
    assert.equal(natural.expectsLearnerResponse, true);
    assert.ok(clear.pauseAfterMs > 0);
    assert.ok(natural.pauseAfterMs > 0);
    assert.ok(clear.synthesisSpeed < 1);
    assert.ok(natural.synthesisSpeed >= 1);
  }
});

test("Pass 2 output passes episode contract validation", () => {
  const episode = buildPass2Episode(buildPass1({ lines: Array.from({ length: 8 }).map((_, i) => ({
    speaker: i % 2 === 0 ? "A" : "B",
    russianMeaning: `Фраза ${i + 1}`,
    japaneseText: `会話の文${i + 1}です。`
  })) }), 300);
  const validation = validateEpisodeV1(episode);
  assert.equal(validation.valid, true, validation.diagnostics.join(" | "));
});

test("assemblePass2Episode returns error for invalid lines", () => {
  const result = assemblePass2Episode(buildPass1({ lines: [] }), { targetDurationSec: 300 });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PODCAST_DRILL_PASS2_INPUT_INVALID");
});

test("intro and outro are one short Russian-only step each and never speak the scenario", () => {
  const episode = buildPass2Episode(buildPass1({ lines: Array.from({ length: 8 }).map((_, i) => ({
    speaker: i % 2 === 0 ? "A" : "B",
    russianMeaning: `Фраза ${i + 1}`,
    japaneseText: `文${i + 1}です。`
  })) }), 300);

  for (const section of [episode.sections[0], episode.sections[4]]) {
    assert.equal(section.steps.length, 1);
    const [step] = section.steps;
    assert.equal(step.role, "narrator_ru");
    assert.equal(/[A-Za-z]/.test(step.text), false);
    assert.equal(/[\u3040-\u30FF\u4E00-\u9FFF]/.test(step.text), false);
  }
  assert.equal(episode.sections[0].steps[0].text, INTRO_TEXT_RU);
  assert.equal(episode.sections[4].steps[0].text, OUTRO_TEXT_RU);
  assert.equal(JSON.stringify(episode).includes("разговор о планах на выходные"), false);
});
test("stable line-count limits reject insufficient/excessive counts independent of duration", () => {
  const lines = [
    { speaker: "A", russianMeaning: "Один", japaneseText: "一" },
    { speaker: "B", russianMeaning: "Два", japaneseText: "二" },
    { speaker: "A", russianMeaning: "Три", japaneseText: "三" },
    { speaker: "B", russianMeaning: "Четыре", japaneseText: "四" }
  ];

  // 4 lines is below the shared stable minimum at EVERY duration.
  for (const targetDurationSec of [180, 300, 420]) {
    assert.throws(
      () => buildPass2Episode(buildPass1({ lines }), targetDurationSec),
      (error) => error && error.code === "PODCAST_DRILL_PASS2_LINE_COUNT_TOO_SHORT"
    );
  }

  const tooManyLines = Array.from({ length: 13 }).map((_, i) => ({
    speaker: i % 2 === 0 ? "A" : "B",
    russianMeaning: `Фраза ${i + 1}`,
    japaneseText: `文${i + 1}です。`
  }));
  // 13 lines is above the shared stable maximum at EVERY duration.
  for (const targetDurationSec of [180, 300, 420]) {
    assert.throws(
      () => buildPass2Episode(buildPass1({ lines: tooManyLines }), targetDurationSec),
      (error) => error && error.code === "PODCAST_DRILL_PASS2_LINE_COUNT_TOO_LONG"
    );
  }
});

test("guided pauses scale with short, medium, and long Japanese lines", () => {
  const variableLines = [
    { speaker: "A", russianMeaning: "Да.", japaneseText: "はい。" },
    { speaker: "B", russianMeaning: "Я могу прийти после работы.", japaneseText: "仕事のあとなら行けます。" },
    { speaker: "A", russianMeaning: "Можно ли перенести бронь на завтра после обеда, когда мы уточним транспорт и время заселения?", japaneseText: "移動時間とチェックインの時刻を確認したうえで、予約を明日の午後に変更できますか。" },
    { speaker: "B", russianMeaning: "Конечно.", japaneseText: "もちろん。" },
    { speaker: "A", russianMeaning: "Спасибо.", japaneseText: "ありがとう。" },
    { speaker: "B", russianMeaning: "Тогда до встречи.", japaneseText: "では、そのときに。" },
    { speaker: "A", russianMeaning: "Хорошо.", japaneseText: "そうですね。" },
    { speaker: "B", russianMeaning: "Отлично.", japaneseText: "助かります。" }
  ];

  const episode = buildPass2Episode(buildPass1({ lines: variableLines }), 300);
  const guided = episode.sections[2].steps;

  // Step 0 is the stage announcement; triplets start at 1.
  const shortClear = guided[2].pauseAfterMs;
  const shortShadow = guided[3].pauseAfterMs;
  const mediumClear = guided[5].pauseAfterMs;
  const longClear = guided[8].pauseAfterMs;

  assert.ok(shortClear >= 900);
  assert.ok(shortClear < 2500);
  assert.ok(shortShadow === shortClear);
  assert.ok(mediumClear > shortClear);
  assert.ok(longClear > mediumClear);
});

test("playback instance ids are stable for transcript synchronization and seek mapping", () => {
  const episode = buildPass2Episode(buildPass1({ lines: Array.from({ length: 8 }).map((_, i) => ({
    speaker: i % 2 === 0 ? "A" : "B",
    russianMeaning: `Фраза ${i + 1}`,
    japaneseText: `会話の文${i + 1}です。`
  })) }), 300);
  const composed = composeEpisodeScaffolding(episode, {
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
  });

  const ids = composed.playbackInstances.map((item) => item.instanceId);
  assert.ok(ids.includes("bi-step-1-ru__1"));
  assert.ok(ids.includes("gd-step-1-ru__1"));
  assert.ok(ids.includes("bo-step-1-ru__1"));
  assert.ok(ids.includes("gd-step-1-ja-clear__1"));
  assert.ok(ids.includes("gd-step-1-ja-natural__1"));
});
