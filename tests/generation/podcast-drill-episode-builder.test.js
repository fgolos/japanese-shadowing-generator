const test = require("node:test");
const assert = require("node:assert/strict");

const {
  SECTION_ORDER,
  buildPodcastDrillEpisode,
  normalizePodcastDrillInput
} = require("../../server/generation/podcastDrillEpisodeBuilder");
const { buildPass2Episode } = require("../../server/generation/podcastDrillPass2Assembler");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");

test("input normalization trims and deduplicates", () => {
  const normalized = normalizePodcastDrillInput({
    topic: "  weekend plans  ",
    grammarFocus: "  ta-form  ",
    learnerBoundaryText: " polite only ",
    bannedConcepts: [" slang ", "slang", "  "]
  });

  assert.equal(normalized.topic, "weekend plans");
  assert.equal(normalized.grammarFocus, "ta-form");
  assert.equal(normalized.learnerBoundaryText, "polite only");
  assert.deepEqual(normalized.bannedConcepts, ["slang"]);
  assert.equal(normalized.scenarioEn, "weekend plans");
  assert.equal(normalized.scenarioJa, "日常の会話");
  assert.equal(Array.isArray(normalized.lines), true);
  assert.equal(normalized.lines.length, 8);
});

test("builder emits canonical dialogue_practice metadata", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });

  assert.equal(episode.formatVersion, "episode_v1");
  assert.equal(episode.format, "podcast_drill");
  assert.equal(episode.episode_type, "dialogue_practice");
  assert.deepEqual(episode.sections.map((s) => s.type), SECTION_ORDER);
});

test("guided triplets preserve text identity and role identity", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const first = episode.sections[1].steps;
  const guided = episode.sections[2].steps;
  const final = episode.sections[3].steps;

  assert.equal(guided.length, first.length * 3);
  assert.equal(final.length, first.length);

  for (let i = 0; i < first.length; i += 1) {
    const en = guided[i * 3];
    const clear = guided[i * 3 + 1];
    const natural = guided[i * 3 + 2];

    assert.equal(en.role, "narrator_en");
    assert.equal(clear.text, natural.text);
    assert.equal(clear.role, natural.role);
    assert.equal(clear.text, first[i].text);
    assert.equal(natural.text, final[i].text);
    assert.equal(clear.role, first[i].role);
    assert.equal(natural.role, final[i].role);
  }
});

test("builder output passes episode_v1 contract validation", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans", grammarFocus: "ta-form" });
  const validation = validateEpisodeV1(episode);
  assert.equal(validation.valid, true, validation.diagnostics.join(" | "));
});

test("intro and outro are scenario-aware in both languages", () => {
  const episode = buildPodcastDrillEpisode({
    topic: "hotel check-in",
    scenarioEn: "checking into a hotel",
    scenarioJa: "ホテルでチェックインする会話"
  });

  const introEn = episode.sections[0].steps[0].text;
  const introJa = episode.sections[0].steps[1].text;
  const outroEn = episode.sections[4].steps[0].text;
  const outroJa = episode.sections[4].steps[1].text;

  assert.ok(introEn.includes("checking into a hotel"));
  assert.ok(introJa.includes("ホテルでチェックインする会話"));
  assert.ok(outroEn.includes("checking into a hotel"));
  assert.ok(outroJa.includes("ホテルでチェックインする会話"));
});

test("mock and real paths share the same dialogue episode builder", () => {
  const lines = [
    { speaker: "A", englishMeaning: "Do you have a reservation?", japaneseText: "予約していますか。" },
    { speaker: "B", englishMeaning: "Yes, under Sato.", japaneseText: "はい、佐藤で予約しています。" },
    { speaker: "A", englishMeaning: "May I see your passport?", japaneseText: "パスポートを見せていただけますか。" },
    { speaker: "B", englishMeaning: "Sure, here you are.", japaneseText: "はい、どうぞ。" },
    { speaker: "A", englishMeaning: "Breakfast starts at seven.", japaneseText: "朝食は七時からです。" },
    { speaker: "B", englishMeaning: "Thank you.", japaneseText: "ありがとうございます。" },
    { speaker: "A", englishMeaning: "Your room is on the fifth floor.", japaneseText: "お部屋は五階です。" },
    { speaker: "B", englishMeaning: "Great.", japaneseText: "助かります。" }
  ];

  const mockBuilt = buildPodcastDrillEpisode({
    topic: "hotel check-in",
    scenarioEn: "checking into a hotel",
    scenarioJa: "ホテルでチェックインする会話",
    lines
  });

  const realBuilt = buildPass2Episode({
    topic: "hotel check-in",
    scenarioEn: "checking into a hotel",
    scenarioJa: "ホテルでチェックインする会話",
    lines,
    diagnostics: [],
    warnings: []
  }, 300);

  assert.deepEqual(
    mockBuilt.sections.map((section) => section.type),
    realBuilt.sections.map((section) => section.type)
  );
  assert.equal(mockBuilt.sections[0].steps[0].text, realBuilt.sections[0].steps[0].text);
  assert.equal(mockBuilt.sections[4].steps[1].text, realBuilt.sections[4].steps[1].text);
});
