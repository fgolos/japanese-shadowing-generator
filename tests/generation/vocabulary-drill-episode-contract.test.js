const test = require("node:test");
const assert = require("node:assert/strict");

const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const { buildVocabularyDrillEpisode } = require("../../server/generation/vocabularyDrillEpisodeBuilder");

function buildLatinItem(overrides) {
  return {
    id: "item-1",
    wordJa: "AI",
    readingKana: "えーあい",
    pronunciations: [{ surface: "AI", readingKana: "えーあい" }],
    meaningEn: "artificial intelligence",
    collocationJa: "AI技術を学ぶ。",
    collocationMeaningEn: "study AI technology.",
    exampleJa: "会社でAIを使います。",
    exampleEn: "I use AI at work.",
    ...(overrides || {})
  };
}

function buildEpisode(item) {
  return buildVocabularyDrillEpisode({
    topic: "technology",
    title: "Vocabulary Drill: technology",
    focusEn: "Learn and practise useful vocabulary for technology.",
    focusJa: "このテーマに関する語彙を練習します。",
    items: [item]
  });
}

test("AI Vocabulary Drill episode passes validateEpisodeV1", () => {
  const result = validateEpisodeV1(buildEpisode(buildLatinItem()));
  assert.equal(result.valid, true, result.diagnostics.join(" | "));
});

test("Wi-Fi Vocabulary Drill episode passes validateEpisodeV1", () => {
  const result = validateEpisodeV1(buildEpisode(buildLatinItem({
    wordJa: "Wi-Fi",
    readingKana: "わいふぁい",
    pronunciations: [{ surface: "Wi-Fi", readingKana: "わいふぁい" }],
    meaningEn: "wireless network",
    collocationJa: "Wi-Fi環境を確認する。",
    collocationMeaningEn: "check the Wi-Fi environment.",
    exampleJa: "会議の前にWi-Fi環境を確認します。",
    exampleEn: "I check the Wi-Fi environment before the meeting."
  })));
  assert.equal(result.valid, true, result.diagnostics.join(" | "));
});

test("Tシャツ Vocabulary Drill episode passes validateEpisodeV1", () => {
  const result = validateEpisodeV1(buildEpisode(buildLatinItem({
    wordJa: "Tシャツ",
    readingKana: "てぃーしゃつ",
    pronunciations: [{ surface: "T", readingKana: "てぃー" }],
    meaningEn: "T-shirt",
    collocationJa: "Tシャツを着る。",
    collocationMeaningEn: "wear a T-shirt.",
    exampleJa: "夏は白いTシャツを着ます。",
    exampleEn: "I wear a white T-shirt in summer."
  })));
  assert.equal(result.valid, true, result.diagnostics.join(" | "));
});

test("Latin display text without pronunciation override fails", () => {
  const episode = buildEpisode(buildLatinItem());
  const practice = episode.sections[1].steps;
  practice[1].pronunciation_kana = null;
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("pronunciation_kana")));
});

test("collocation or example with unresolved Latin speechText fails", () => {
  const episode = buildEpisode(buildLatinItem());
  const practice = episode.sections[1].steps;
  practice[4].speechText = "AI技術を学ぶ。";
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("unresolved Latin letters")));
});

test("clear and natural speechText mismatch fails", () => {
  const episode = buildEpisode(buildLatinItem());
  const practice = episode.sections[1].steps;
  practice[5].speechText = "えーあいを学ぶ。";
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("speechText must match")));
});
