const test = require("node:test");
const assert = require("node:assert/strict");

const { validateVocabularyDrillItems } = require("../../server/generation/vocabularyDrillStructuredValidator");

function buildBaseItem(overrides) {
  return {
    id: "item-1",
    wordJa: "週末",
    readingKana: "しゅうまつ",
    pronunciations: [],
    meaningEn: "weekend",
    collocationJa: "週末を過ごす。",
    collocationMeaningEn: "spend the weekend.",
    exampleJa: "週末は家でゆっくり過ごします。",
    exampleEn: "I spend the weekend relaxing at home.",
    ...(overrides || {})
  };
}

test("arbitrary English wordJa is rejected", () => {
  const result = validateVocabularyDrillItems([
    buildBaseItem({ wordJa: "garden", readingKana: "がーでん" })
  ]);
  assert.equal(result.valid, false);
  // garden is now structurally eligible but fails due to missing pronunciation coverage
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("pronunciation")));
});

test("supported Latin-script Japanese terms are accepted", () => {
  const result = validateVocabularyDrillItems([
    buildBaseItem({ id: "item-1", wordJa: "AI", readingKana: "えーあい", pronunciations: [{ surface: "AI", readingKana: "えーあい" }], collocationJa: "AIを使う。", exampleJa: "仕事でAIを使います。" }),
    buildBaseItem({ id: "item-2", wordJa: "SNS", readingKana: "えすえぬえす", pronunciations: [{ surface: "SNS", readingKana: "えすえぬえす" }], collocationJa: "SNSを見る。", exampleJa: "毎晩SNSを見ます。" }),
    buildBaseItem({ id: "item-3", wordJa: "Wi-Fi", readingKana: "わいふぁい", pronunciations: [{ surface: "Wi-Fi", readingKana: "わいふぁい" }], collocationJa: "Wi-Fiに接続する。", exampleJa: "カフェでWi-Fiに接続します。" }),
    buildBaseItem({ id: "item-4", wordJa: "Tシャツ", readingKana: "てぃーしゃつ", pronunciations: [{ surface: "T", readingKana: "てぃー" }], collocationJa: "Tシャツを着る。", exampleJa: "夏は白いTシャツを着ます。" })
  ]);
  assert.equal(result.valid, true, JSON.stringify(result, null, 2));
});

test("missing pronunciation coverage for Latin segment is rejected", () => {
  const result = validateVocabularyDrillItems([
    buildBaseItem({
      wordJa: "SNS広告",
      readingKana: "えすえぬえすこうこく",
      pronunciations: [],
      collocationJa: "SNS広告を見る。",
      exampleJa: "毎朝SNS広告を確認します。"
    })
  ]);
  assert.equal(result.valid, false);
  assert.ok((result.diagnostics || [])[0].includes("vocabulary_pronunciation_missing"));
});

test("extra pronunciation surfaces absent from text are rejected", () => {
  const result = validateVocabularyDrillItems([
    buildBaseItem({
      wordJa: "宣伝",
      readingKana: "せんでん",
      pronunciations: [{ surface: "SNS", readingKana: "えすえぬえす" }]
    })
  ]);
  assert.equal(result.valid, false);
  assert.ok((result.diagnostics || [])[0].includes("vocabulary_pronunciation_surface_absent"));
});

test("readingKana validation is strict", () => {
  const noKana = validateVocabularyDrillItems([
    buildBaseItem({ readingKana: "weekend" })
  ]);
  assert.equal(noKana.valid, false);

  const hasKanji = validateVocabularyDrillItems([
    buildBaseItem({ readingKana: "週まつ" })
  ]);
  assert.equal(hasKanji.valid, false);

  const validKana = validateVocabularyDrillItems([
    buildBaseItem({ readingKana: "わい・ふぁい" })
  ]);
  assert.equal(validKana.valid, true, JSON.stringify(validKana, null, 2));
});

test("duplicate examples are rejected", () => {
  const sameExample = "週末は公園をゆっくり歩いて気分転換をします。";
  const result = validateVocabularyDrillItems([
    buildBaseItem({ id: "item-1", wordJa: "週末", exampleJa: sameExample }),
    buildBaseItem({ id: "item-2", wordJa: "散歩", readingKana: "さんぽ", exampleJa: sameExample })
  ]);

  assert.equal(result.valid, false);
  assert.ok((result.diagnostics || [])[0].includes("vocabulary_example_duplicate"));
});

test("Japanese meta-language and multi-sentence examples are rejected", () => {
  const metaResult = validateVocabularyDrillItems([
    buildBaseItem({ exampleJa: "次の例文を練習します。" })
  ]);
  assert.equal(metaResult.valid, false);

  const multiResult = validateVocabularyDrillItems([
    buildBaseItem({ exampleJa: "週末は休みます。散歩もします。" })
  ]);
  assert.equal(multiResult.valid, false);
  assert.ok((multiResult.diagnostics || [])[0].includes("vocabulary_example_not_single_sentence"));
});
