const test = require("node:test");
const assert = require("node:assert/strict");

const {
  SECTION_ORDER,
  buildPodcastDrillEpisode,
  normalizePodcastDrillInput
} = require("../../server/generation/podcastDrillEpisodeBuilder");
const { buildPass2Episode } = require("../../server/generation/podcastDrillPass2Assembler");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const { normalizeDialoguePracticeEpisodeInput } = require("../../server/generation/dialoguePracticeEpisodeBuilder");
const { validateDialoguePracticeStructuredData } = require("../../server/generation/dialoguePracticeStructuredValidator");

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
  assert.equal(normalized.scenarioRu, "разговор о планах на неделю");
  assert.equal(Array.isArray(normalized.lines), true);
  assert.equal(normalized.lines.length, 9);
});

test("default mock seed lines are atomic one-sentence pairs", () => {
  const normalized = normalizePodcastDrillInput({ topic: "weekend plans" });

  for (const line of normalized.lines) {
    const validation = validateDialoguePracticeStructuredData({
      topic: "weekend plans",
      scenarioRu: "разговор о планах на неделю",
      lines: [
        line,
        { speaker: line.speaker === "A" ? "B" : "A", russianMeaning: "Хорошо.", japaneseText: "わかりました。" }
      ]
    });
    assert.equal(validation.valid, true, `Expected atomic seed line to pass validation: ${line.japaneseText}`);
  }

  const combined = validateDialoguePracticeStructuredData({
    topic: "weekend plans",
    scenarioRu: "разговор о планах на неделю",
    lines: normalized.lines
  });
  assert.equal(combined.valid, true);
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

  // Each later stage opens with one Russian announcement step (issue #73).
  assert.equal(guided.length, 1 + first.length * 3);
  assert.equal(final.length, 1 + first.length);
  assert.equal(guided[0].role, "narrator_ru");
  assert.equal(final[0].role, "narrator_ru");

  for (let i = 0; i < first.length; i += 1) {
    const cue = guided[1 + i * 3];
    const clear = guided[1 + i * 3 + 1];
    const natural = guided[1 + i * 3 + 2];

    assert.equal(cue.role, "narrator_ru");
    assert.equal(clear.text, natural.text);
    assert.equal(clear.role, natural.role);
    assert.equal(clear.text, first[i].text);
    assert.equal(natural.text, final[1 + i].text);
    assert.equal(clear.role, first[i].role);
    assert.equal(natural.role, final[1 + i].role);
  }
});

test("builder output passes episode_v1 contract validation", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans", grammarFocus: "ta-form" });
  const validation = validateEpisodeV1(episode);
  assert.equal(validation.valid, true, validation.diagnostics.join(" | "));
});

test("intro and outro are the same short Russian lines whatever the scenario", () => {
  const hotel = buildPodcastDrillEpisode({ topic: "hotel check-in", scenarioRu: "заселение в гостиницу" });
  const free = buildPodcastDrillEpisode({ topic: "free topic input" });

  assert.equal(hotel.sections[0].steps.length, 1);
  assert.equal(hotel.sections[4].steps.length, 1);
  assert.deepEqual(hotel.sections[0], free.sections[0]);
  assert.deepEqual(hotel.sections[4], free.sections[4]);
  assert.equal(JSON.stringify(hotel.sections[0]).includes("гостиниц"), false);
});
test("shared validator parity: pass1 and direct builder reject the same invalid structured data", () => {
  const invalid = {
    topic: "hotel",
    scenarioRu: "заселение в гостиницу",
    lines: [
      { speaker: "A", russianMeaning: "Вот ваш ключ. Завтрак начинается в семь.", japaneseText: "こちらが鍵です。" },
      { speaker: "B", russianMeaning: "Спасибо.", japaneseText: "ありがとうございます。" }
    ]
  };

  const validation = validateDialoguePracticeStructuredData(invalid, {});
  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_MULTI_SENTENCE_RUSSIAN_MEANING");

  assert.throws(
    () => normalizeDialoguePracticeEpisodeInput(invalid),
    (error) => error && error.code === "PODCAST_DRILL_PASS1_MULTI_SENTENCE_RUSSIAN_MEANING"
  );
});

test("direct builder input rejects multi-sentence japanese lines and duplicate japanese lines", () => {
  assert.throws(
    () => normalizeDialoguePracticeEpisodeInput({
      topic: "hotel",
      scenarioRu: "заселение в гостиницу",
      lines: [
        { speaker: "A", russianMeaning: "Вот ваш ключ.", japaneseText: "こちらが鍵です。朝食は七時です。" },
        { speaker: "B", russianMeaning: "Спасибо.", japaneseText: "ありがとうございます。" }
      ]
    }),
    (error) => error && error.code === "PODCAST_DRILL_PASS1_MULTI_SENTENCE_JAPANESE_TEXT"
  );

  assert.throws(
    () => normalizeDialoguePracticeEpisodeInput({
      topic: "hotel",
      scenarioRu: "заселение в гостиницу",
      lines: [
        { speaker: "A", russianMeaning: "Вот ваш ключ.", japaneseText: "こちらが鍵です。" },
        { speaker: "B", russianMeaning: "Спасибо.", japaneseText: "こちらが鍵です。" }
      ]
    }),
    (error) => error && error.code === "PODCAST_DRILL_PASS1_DUPLICATE_DIALOGUE_LINE"
  );
});

test("mock and real paths share the same dialogue episode builder", () => {
  const lines = [
    { speaker: "A", russianMeaning: "У вас есть бронь?", japaneseText: "予約していますか。" },
    { speaker: "B", russianMeaning: "Да, на имя Сато.", japaneseText: "はい、佐藤で予約しています。" },
    { speaker: "A", russianMeaning: "Можно ваш паспорт?", japaneseText: "パスポートを見せていただけますか。" },
    { speaker: "B", russianMeaning: "Конечно, пожалуйста.", japaneseText: "はい、どうぞ。" },
    { speaker: "A", russianMeaning: "Завтрак начинается в семь.", japaneseText: "朝食は七時からです。" },
    { speaker: "B", russianMeaning: "Спасибо.", japaneseText: "ありがとうございます。" },
    { speaker: "A", russianMeaning: "Ваш номер на пятом этаже.", japaneseText: "お部屋は五階です。" },
    { speaker: "B", russianMeaning: "Отлично.", japaneseText: "助かります。" }
  ];

  const mockBuilt = buildPodcastDrillEpisode({
    topic: "hotel check-in",
    scenarioRu: "заселение в гостиницу",
    lines
  });

  const realBuilt = buildPass2Episode({
    topic: "hotel check-in",
    scenarioRu: "заселение в гостиницу",
    lines,
    diagnostics: [],
    warnings: []
  }, 300);

  assert.deepEqual(
    mockBuilt.sections.map((section) => section.type),
    realBuilt.sections.map((section) => section.type)
  );
  assert.equal(mockBuilt.sections[0].steps[0].text, realBuilt.sections[0].steps[0].text);
  assert.equal(mockBuilt.sections[4].steps[0].text, realBuilt.sections[4].steps[0].text);
});
