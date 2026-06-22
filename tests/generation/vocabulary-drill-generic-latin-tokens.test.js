const test = require("node:test");
const assert = require("node:assert/strict");

const { validateVocabularyDrillItems } = require("../../server/generation/vocabularyDrillStructuredValidator");
const { buildVocabularyDrillEpisode } = require("../../server/generation/vocabularyDrillEpisodeBuilder");
const { createVocabularyDrillGenerator } = require("../../server/generation/vocabularyDrillGenerator");

const ACCEPTED_TOKEN_CASES = [
  { token: "ChatGPT", kana: "ちゃっとじーぴーてぃー" },
  { token: "OpenAI", kana: "おーぷんえーあい" },
  { token: "YouTube", kana: "ゆーちゅーぶ" },
  { token: "Spotify", kana: "すぽてぃふぁい" },
  { token: "Instagram", kana: "いんすたぐらむ" },
  { token: "GitHub", kana: "ぎっとはぶ" },
  { token: "SNS", kana: "えすえぬえす" },
  { token: "USB-C", kana: "ゆーえすびーしー" },
  { token: "GPT-4o", kana: "じーぴーてぃーふぉーおー" },
  { token: "3D", kana: "すりーでぃー" },
  { token: "C++", kana: "しーぷらすぷらす" },
  { token: "Node.js", kana: "のーどじぇいえす" },
  { token: ".NET", kana: "どっとねっと" },
  { token: "AT&T", kana: "えーてぃーあんどてぃー" },
  { token: "GPT-4.1", kana: "じーぴーてぃーふぉーてんいち" }
];

function buildItem(id, token, kana, overrides) {
  const hasDot = /\./.test(String(token || ""));
  const collocationJa = hasDot ? `${token}を学ぶ` : `${token}を学ぶ。`;
  const exampleJa = hasDot ? `毎日${token}を使って練習します` : `毎日${token}を使って練習します。`;

  return {
    id,
    wordJa: token,
    readingKana: kana,
    pronunciations: [{ surface: token, readingKana: kana }],
    meaningEn: "technology term",
    collocationJa,
    collocationMeaningEn: "learn this term.",
    exampleJa,
    exampleEn: "I practice with this term every day.",
    ...(overrides || {})
  };
}

function buildReview(items, forceRejectFirst) {
  return items.map((item, index) => ({
    id: item.id,
    valid: !(forceRejectFirst && index === 0),
    checks: {
      fullReadingCorrect: true,
      latinPronunciationsCorrect: true,
      pronunciationsConsistent: true,
      meaningAccurate: true,
      collocationNatural: true,
      exampleUsesIntendedSense: true,
      exampleMeaningAligned: true,
      naturalJapanese: true,
      learnerLevelAppropriate: true,
      topicRelevant: true
    },
    reason: forceRejectFirst && index === 0 ? "review rejected this token" : null
  }));
}

test("all accepted generic Latin tokens are structurally valid with pronunciation coverage", () => {
  const items = ACCEPTED_TOKEN_CASES.map((entry, index) => (
    buildItem(`item-${index + 1}`, entry.token, entry.kana)
  ));

  const result = validateVocabularyDrillItems(items);
  assert.equal(result.valid, true, JSON.stringify(result, null, 2));
});

test("token substitution leaves no unresolved Latin text in Japanese speech steps", () => {
  const items = ACCEPTED_TOKEN_CASES.map((entry, index) => (
    buildItem(`item-${index + 1}`, entry.token, entry.kana)
  ));

  const validation = validateVocabularyDrillItems(items);
  assert.equal(validation.valid, true, JSON.stringify(validation, null, 2));

  const episode = buildVocabularyDrillEpisode({ items: validation.items });
  const practiceSection = (episode.sections || []).find((section) => section.type === "vocabulary_practice");
  const practiceSteps = practiceSection ? practiceSection.steps : [];

  for (const step of practiceSteps) {
    if (!step.speechText) {
      continue;
    }
    assert.equal(/[A-Za-zＡ-Ｚａ-ｚ0-9０-９]/.test(step.speechText), false, `unresolved token in ${step.id}`);
  }
});

test("lowercase English wordJa is valid only with complete pronunciation coverage", () => {
  const validResult = validateVocabularyDrillItems([
    buildItem("item-1", "garden", "がーでん", {
      collocationJa: "gardenを整える。",
      exampleJa: "毎朝gardenを整えて水をやります。"
    })
  ]);
  assert.equal(validResult.valid, true, JSON.stringify(validResult, null, 2));

  const invalidResult = validateVocabularyDrillItems([
    buildItem("item-1", "garden", "がーでん", {
      pronunciations: [],
      collocationJa: "gardenを整える。",
      exampleJa: "毎朝gardenを整えて水をやります。"
    })
  ]);
  assert.equal(invalidResult.valid, false);
  assert.ok((invalidResult.diagnostics || []).some((entry) => String(entry).includes("missing pronunciation")));
});

test("NFKC-equivalent token surfaces bind to one pronunciation plan", () => {
  const item = buildItem("item-1", "GPT-4.1", "じーぴーてぃーふぉーてんいち", {
    pronunciations: [{ surface: "GPT-4.1", readingKana: "じーぴーてぃーふぉーてんいち" }],
    collocationJa: "ＧＰＴ−４．１を確認する。",
    exampleJa: "今日はＧＰＴ−４．１で練習します。"
  });

  const validation = validateVocabularyDrillItems([item]);
  assert.equal(validation.valid, true, JSON.stringify(validation, null, 2));

  const episode = buildVocabularyDrillEpisode({ items: validation.items });
  const practiceSection = (episode.sections || []).find((section) => section.type === "vocabulary_practice");
  const practiceSteps = practiceSection ? practiceSection.steps : [];

  for (const step of practiceSteps) {
    if (!step.speechText) {
      continue;
    }
    assert.equal(/[A-Za-zＡ-Ｚａ-ｚ0-9０-９]/.test(step.speechText), false, `unresolved token in ${step.id}`);
  }
});

test("reviewer rejection still blocks episode construction for generic tokens", async () => {
  const items = ACCEPTED_TOKEN_CASES.slice(0, 7).map((entry, index) => (
    buildItem(`item-${index + 1}`, entry.token, entry.kana)
  ));

  const adapter = {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items }) };
    },
    async reviewVocabularyDrill(request) {
      return { rawOutput: JSON.stringify(buildReview(request.items, true)) };
    }
  };

  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "technology",
    contentSource: "free_topic",
    learnerLevel: "intermediate",
    targetDurationSec: 300
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  assert.ok((result.diagnostics || []).length > 0, JSON.stringify(result, null, 2));
});
