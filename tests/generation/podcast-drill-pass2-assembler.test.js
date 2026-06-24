const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildPass2Episode,
  assemblePass2Episode,
  normalizePass1Result
} = require("../../server/generation/podcastDrillPass2Assembler");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const { composeEpisodeScaffolding } = require("../../server/generation/episodeScaffoldingComposer");

function buildPass1(overrides) {
  return Object.assign(
    {
      topic: "weekend plans",
      scenarioEn: "talking about weekend plans",
      scenarioJa: "週末の予定について話す会話",
      lines: [
        { speaker: "A", englishMeaning: "Do you have plans for this weekend?", japaneseText: "今週末、何か予定ある？" },
        { speaker: "B", englishMeaning: "I am meeting a friend in the morning.", japaneseText: "朝は友だちに会う予定だよ。" },
        { speaker: "A", englishMeaning: "What about the afternoon?", japaneseText: "午後はどうするの？" },
        { speaker: "B", englishMeaning: "I might go to a cafe.", japaneseText: "カフェに行こうかな。" }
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
      { speaker: "A", englishMeaning: "  Weekend plans?  ", japaneseText: "  今週末、何か予定ある？  " },
      { speaker: "B", englishMeaning: "  Meeting a friend.  ", japaneseText: "  朝は友だちに会う予定だよ。  " },
      { speaker: "A", englishMeaning: "  Afternoon?  ", japaneseText: "  午後はどうするの？  " },
      { speaker: "B", englishMeaning: "  Cafe maybe.  ", japaneseText: "  カフェに行こうかな。  " }
    ]
  }));

  assert.equal(normalized.topic, "weekend plans");
  assert.equal(normalized.scenarioEn, "talking about weekend plans");
  assert.equal(normalized.scenarioJa, "週末の予定について話す会話");
  assert.equal(normalized.lines.length, 4);
  assert.equal(normalized.lines[0].englishMeaning, "Weekend plans?");
  assert.equal(normalized.lines[0].japaneseText, "今週末、何か予定ある？");
});

test("Pass 2 episode has canonical metadata and finalized five sections", () => {
  const episode = buildPass2Episode(buildPass1({ lines: Array.from({ length: 8 }).map((_, i) => ({
    speaker: i % 2 === 0 ? "A" : "B",
    englishMeaning: `Line ${i + 1}`,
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
    englishMeaning: `Line ${i + 1}`,
    japaneseText: `会話${i + 1}です。`
  })) }), 300);
  const first = episode.sections[1].steps;
  const final = episode.sections[3].steps;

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

test("guided dialogue uses EN/JA clear/JA natural triplets", () => {
  const episode = buildPass2Episode(buildPass1({ lines: Array.from({ length: 8 }).map((_, i) => ({
    speaker: i % 2 === 0 ? "A" : "B",
    englishMeaning: `Line ${i + 1}`,
    japaneseText: `文${i + 1}を話します。`
  })) }), 300);
  const guided = episode.sections[2].steps;

  assert.equal(guided.length % 3, 0);
  for (let i = 0; i < guided.length; i += 3) {
    const en = guided[i];
    const clear = guided[i + 1];
    const natural = guided[i + 2];

    assert.equal(en.role, "narrator_en");
    assert.equal(en.interaction, "listen");
    assert.equal(en.expectsLearnerResponse, false);
    assert.equal(en.pauseAfterMs, 0);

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
    englishMeaning: `Line ${i + 1}`,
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

test("bilingual intro and outro explicitly include scenario in both languages", () => {
  const episode = buildPass2Episode(buildPass1({ lines: Array.from({ length: 8 }).map((_, i) => ({
    speaker: i % 2 === 0 ? "A" : "B",
    englishMeaning: `Line ${i + 1}`,
    japaneseText: `文${i + 1}です。`
  })) }), 300);

  const introEn = episode.sections[0].steps[0].text;
  const introJa = episode.sections[0].steps[1].text;
  const outroEn = episode.sections[4].steps[0].text;
  const outroJa = episode.sections[4].steps[1].text;

  assert.ok(introEn.includes("talking about weekend plans"));
  assert.ok(introJa.includes("週末の予定について話す会話"));
  assert.equal(introJa.includes("一行ずつ"), false);
  assert.ok(introJa.includes("セリフを一つずつ"));
  assert.ok(outroEn.includes("talking about weekend plans"));
  assert.ok(outroJa.includes("週末の予定について話す会話"));
});

test("stable line-count limits reject insufficient/excessive counts independent of duration", () => {
  const lines = [
    { speaker: "A", englishMeaning: "1", japaneseText: "一" },
    { speaker: "B", englishMeaning: "2", japaneseText: "二" },
    { speaker: "A", englishMeaning: "3", japaneseText: "三" },
    { speaker: "B", englishMeaning: "4", japaneseText: "四" }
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
    englishMeaning: `line ${i + 1}`,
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
    { speaker: "A", englishMeaning: "Yes.", japaneseText: "はい。" },
    { speaker: "B", englishMeaning: "I can come after work.", japaneseText: "仕事のあとなら行けます。" },
    { speaker: "A", englishMeaning: "Could we move the reservation to tomorrow afternoon after we confirm transport and check-in times?", japaneseText: "移動時間とチェックインの時刻を確認したうえで、予約を明日の午後に変更できますか。" },
    { speaker: "B", englishMeaning: "Sure.", japaneseText: "もちろん。" },
    { speaker: "A", englishMeaning: "Thanks.", japaneseText: "ありがとう。" },
    { speaker: "B", englishMeaning: "See you then.", japaneseText: "では、そのときに。" },
    { speaker: "A", englishMeaning: "Okay.", japaneseText: "そうですね。" },
    { speaker: "B", englishMeaning: "Great.", japaneseText: "助かります。" }
  ];

  const episode = buildPass2Episode(buildPass1({ lines: variableLines }), 300);
  const guided = episode.sections[2].steps;

  const shortClear = guided[1].pauseAfterMs;
  const shortShadow = guided[2].pauseAfterMs;
  const mediumClear = guided[4].pauseAfterMs;
  const longClear = guided[7].pauseAfterMs;

  assert.ok(shortClear >= 900);
  assert.ok(shortClear < 2000);
  assert.ok(shortShadow < shortClear);
  assert.ok(mediumClear > shortClear);
  assert.ok(longClear > mediumClear);
});

test("playback instance ids are stable for transcript synchronization and seek mapping", () => {
  const episode = buildPass2Episode(buildPass1({ lines: Array.from({ length: 8 }).map((_, i) => ({
    speaker: i % 2 === 0 ? "A" : "B",
    englishMeaning: `Line ${i + 1}`,
    japaneseText: `会話の文${i + 1}です。`
  })) }), 300);
  const composed = composeEpisodeScaffolding(episode, {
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
  });

  const ids = composed.playbackInstances.map((item) => item.instanceId);
  assert.ok(ids.includes("gd-step-1-en__1"));
  assert.ok(ids.includes("gd-step-1-ja-clear__1"));
  assert.ok(ids.includes("gd-step-1-ja-natural__1"));
});
