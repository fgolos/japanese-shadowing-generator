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
  assert.equal(normalized.lines.length, 4);
  assert.equal(normalized.lines[0].englishMeaning, "Weekend plans?");
  assert.equal(normalized.lines[0].japaneseText, "今週末、何か予定ある？");
});

test("Pass 2 episode has canonical metadata and finalized five sections", () => {
  const episode = buildPass2Episode(buildPass1(), 300);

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
  const episode = buildPass2Episode(buildPass1(), 300);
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
  const episode = buildPass2Episode(buildPass1(), 300);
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
  const episode = buildPass2Episode(buildPass1(), 300);
  const validation = validateEpisodeV1(episode);
  assert.equal(validation.valid, true, validation.diagnostics.join(" | "));
});

test("assemblePass2Episode returns error for invalid lines", () => {
  const result = assemblePass2Episode(buildPass1({ lines: [] }), { targetDurationSec: 300 });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PODCAST_DRILL_PASS2_INPUT_INVALID");
});

test("duration buckets target 3, 5, and 7 minute line counts", () => {
  const lines = [
    { speaker: "A", englishMeaning: "1", japaneseText: "一" },
    { speaker: "B", englishMeaning: "2", japaneseText: "二" },
    { speaker: "A", englishMeaning: "3", japaneseText: "三" },
    { speaker: "B", englishMeaning: "4", japaneseText: "四" }
  ];

  const ep3 = buildPass2Episode(buildPass1({ lines }), 180);
  const ep5 = buildPass2Episode(buildPass1({ lines }), 300);
  const ep7 = buildPass2Episode(buildPass1({ lines }), 420);

  assert.equal(ep3.sections[1].steps.length, 6);
  assert.equal(ep5.sections[1].steps.length, 8);
  assert.equal(ep7.sections[1].steps.length, 10);
});

test("playback instance ids are stable for transcript synchronization and seek mapping", () => {
  const episode = buildPass2Episode(buildPass1(), 300);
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
