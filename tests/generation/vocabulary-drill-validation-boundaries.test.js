"use strict";

const test = require("node:test");
const assert = require("node:assert");

const {
  validateVocabularyDrillItems
} = require("../../server/generation/vocabularyDrillStructuredValidator");

// Helper to create a minimal valid item
function createValidItem(overrides = {}) {
  return {
    id: "item-1",
    wordJa: "漢字",
    readingKana: "かんじ",
    meaningEn: "kanji",
    collocationJa: "漢字を学ぶ。",
    collocationMeaningEn: "learn kanji",
    exampleJa: "漢字を学ぶことは大切です。",
    exampleEn: "Learning kanji is important.",
    pronunciations: [],
    ...overrides
  };
}

test("Japanese terminal punctuation validation", async (t) => {
  await t.test("Node.jsを学ぶ。 must pass with proper terminal punctuation", () => {
    const item = createValidItem({
      collocationJa: "Node.jsを学ぶ。",
      exampleJa: "Node.jsを学ぶことは重要です。",
      pronunciations: [
        { surface: "Node.js", readingKana: "ノードじーえす" }
      ]
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, true, "Node.js collocation should pass");
  });

  await t.test("GPT-4.1を使います。 must pass with proper terminal punctuation", () => {
    const item = createValidItem({
      collocationJa: "GPT-4.1を使います。",
      exampleJa: "GPT-4.1を使うことで作業が効率的になります。",
      pronunciations: [
        { surface: "GPT-4.1", readingKana: "ジーピーティーよんてんいち" }
      ]
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, true, "GPT-4.1 collocation should pass");
  });

  await t.test(".NETについて調べます。 must pass with proper terminal punctuation", () => {
    const item = createValidItem({
      collocationJa: ".NETについて調べます。",
      exampleJa: ".NETについて調べることで理解が深まります。",
      pronunciations: [
        { surface: ".NET", readingKana: "ドットネット" }
      ]
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, true, ".NET collocation should pass");
  });

  await t.test("Missing Japanese terminal punctuation must fail", () => {
    const item = createValidItem({
      collocationJa: "Node.jsを学ぶ",  // Missing 。
      exampleJa: "Node.jsを学ぶことは重要です。",
      pronunciations: [
        { surface: "Node.js", readingKana: "ノードじーえす" }
      ]
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, false, "Missing terminal punctuation should fail");
    assert.match(result.diagnostics[0], /vocabulary_(collocation|example)_not_single_sentence/);
  });

  await t.test("collocationJa with missing terminal punctuation must fail", () => {
    const item = createValidItem({
      collocationJa: "コンピュータを使う",  // Missing 。
      exampleJa: "コンピュータを使うことが大切です。",
      pronunciations: []
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, false, "collocationJa without terminal punctuation should fail");
    assert.match(result.diagnostics[0], /vocabulary_collocation_not_single_sentence/);
  });

  await t.test("exampleJa with missing terminal punctuation must fail", () => {
    const item = createValidItem({
      collocationJa: "コンピュータを使う。",
      exampleJa: "コンピュータを使うことが非常に大切です",  // Missing 。
      pronunciations: []
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, false, "exampleJa without terminal punctuation should fail");
    assert.match(result.diagnostics[0], /vocabulary_example_not_single_sentence/);
  });

  await t.test("Alternative Japanese terminal punctuation ！ must pass", () => {
    const item = createValidItem({
      collocationJa: "すごい！",
      exampleJa: "このプロジェクトはすごく大切です！",
      pronunciations: []
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, true, "Exclamation mark should pass");
  });

  await t.test("Alternative Japanese terminal punctuation ？ must pass", () => {
    const item = createValidItem({
      collocationJa: "本当ですか？",
      exampleJa: "このアプリケーションを使いますか？",
      pronunciations: []
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, true, "Question mark should pass");
  });
});

test("Manual vocabulary term acceptance", async (t) => {
  await t.test("Manual ChatGPT must reach generation (no capital restriction)", () => {
    // This test verifies that lowercase 'chatgpt' is accepted at validation level
    // (it will still be rejected during linguistic review if not appropriate)
    const item = createValidItem({
      wordJa: "chatgpt",
      readingKana: "ちゃっとじーぴーてぃ",
      collocationJa: "ChatGPTを使う。",
      exampleJa: "ChatGPTを使うことで効率が上がります。",
      pronunciations: [
        { surface: "chatgpt", readingKana: "ちゃっとじーぴーてぃ" }
      ]
    });
    const result = validateVocabularyDrillItems([item]);
    // Should pass structural validation - unified policy allows lowercase Latin terms
    assert.strictEqual(result.valid, true, "lowercase chatgpt should pass structural validation");
  });

  await t.test("Manual Spotify must reach generation", () => {
    const item = createValidItem({
      wordJa: "Spotify",
      readingKana: "スポティファイ",
      collocationJa: "Spotifyで音楽を聞く。",
      exampleJa: "Spotifyで好きな音楽を聞くことができます。",
      pronunciations: [
        { surface: "Spotify", readingKana: "スポティファイ" }
      ]
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, true, "Spotify should pass structural validation");
  });

  await t.test("Manual OpenAI must reach generation", () => {
    const item = createValidItem({
      wordJa: "OpenAI",
      readingKana: "オープンエーアイ",
      collocationJa: "OpenAIの技術を学ぶ。",
      exampleJa: "OpenAIの技術を学ぶことは価値があります。",
      pronunciations: [
        { surface: "OpenAI", readingKana: "オープンエーアイ" }
      ]
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, true, "OpenAI should pass structural validation");
  });

  await t.test("Manual YouTube must reach generation", () => {
    const item = createValidItem({
      wordJa: "YouTube",
      readingKana: "ユーチューブ",
      collocationJa: "YouTubeで動画を見る。",
      exampleJa: "YouTubeで教育的な動画を見ることができます。",
      pronunciations: [
        { surface: "YouTube", readingKana: "ユーチューブ" }
      ]
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, true, "YouTube should pass structural validation");
  });

  await t.test("Manual Instagram must reach generation", () => {
    const item = createValidItem({
      wordJa: "Instagram",
      readingKana: "インスタグラム",
      collocationJa: "Instagramで写真を共有する。",
      exampleJa: "Instagramで美しい写真を共有することができます。",
      pronunciations: [
        { surface: "Instagram", readingKana: "インスタグラム" }
      ]
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, true, "Instagram should pass structural validation");
  });

  await t.test("Manual GitHub must reach generation", () => {
    const item = createValidItem({
      wordJa: "GitHub",
      readingKana: "ギットハブ",
      collocationJa: "GitHubでコードを管理する。",
      exampleJa: "GitHubでプロジェクトを管理することが一般的です。",
      pronunciations: [
        { surface: "GitHub", readingKana: "ギットハブ" }
      ]
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, true, "GitHub should pass structural validation");
  });
});

test("Repeated token pronunciation coverage", async (t) => {
  await t.test("Missing repeated SNS coverage fails rather than being repaired", () => {
    // Create two items where SNS appears in item 0 with pronunciation, but item 1 has SNS without pronunciation
    const item0 = createValidItem({
      id: "item-0",
      collocationJa: "SNS広告を見る。",
      exampleJa: "SNS広告は毎日見ることができます。",
      pronunciations: [
        { surface: "SNS", readingKana: "えすえぬえす" }
      ]
    });

    const item1 = createValidItem({
      id: "item-1",
      collocationJa: "SNSで情報を共有する。",
      exampleJa: "SNSで多くの情報を共有することができます。",
      pronunciations: []  // Missing SNS pronunciation
    });

    const result = validateVocabularyDrillItems([item0, item1]);
    // Should fail because item1 has SNS but no pronunciation for it
    assert.strictEqual(result.valid, false, "item1 with unresolved SNS should fail");
    assert.match(result.diagnostics[0], /vocabulary_pronunciation_missing/);
  });
});

test("Conflicting pronunciation plans", async (t) => {
  await t.test("Same normalized surface with different readings within item must fail", () => {
    const item = createValidItem({
      collocationJa: "GPT-4.1を使う。",
      exampleJa: "GPT-4.1を使うことが大切です。",
      pronunciations: [
        { surface: "GPT-4.1", readingKana: "ジーピーティーよんてんいち" },
        { surface: "gpt-4.1", readingKana: "ぎぴてぃふぉーぽいんとわん" }  // Different reading, same normalized surface
      ]
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, false, "Conflicting readings should fail");
    assert.match(result.diagnostics[0], /vocabulary_pronunciation_conflict/);
  });

  await t.test("Full-width and ASCII variants with same reading should pass", () => {
    // ＧＰＴ−４．１ (full-width) and GPT-4.1 (ASCII) normalize to the same key with the same reading
    const item = createValidItem({
      collocationJa: "ＧＰＴ−４．１を使う。",
      exampleJa: "ＧＰＴ−４．１を使うことが大切です。",
      pronunciations: [
        { surface: "GPT-4.1", readingKana: "ジーピーティーよんてんいち" }
      ]
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, true, "Same reading for full-width and ASCII variants should pass");
  });

  await t.test("Same surface with different readings within single item must fail", () => {
    // Cross-item validation is independent; conflicts must be within an item to be detected
    const item = createValidItem({
      id: "item-0",
      collocationJa: "SNSを使う。",
      exampleJa: "SNSを毎日使うことができます。",
      pronunciations: [
        { surface: "SNS", readingKana: "えすえぬえす" },
        { surface: "sns", readingKana: "そーしゃるねっとわーく" }  // Different reading, same normalized surface
      ]
    });

    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, false, "Conflicting readings for same normalized surface within item should fail");
  });
});

test("Period handling in Latin tokens", async (t) => {
  await t.test("ASCII period in .NET token should not interfere with sentence validation", () => {
    const item = createValidItem({
      collocationJa: ".NETで開発する。",  // Period is part of token, not sentence terminator
      exampleJa: ".NETで複雑なアプリケーションを開発することができます。",
      pronunciations: [
        { surface: ".NET", readingKana: "ドットネット" }
      ]
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, true, "Period in .NET should not count as sentence terminator");
  });

  await t.test("Full-width period in token should not interfere with sentence validation", () => {
    const item = createValidItem({
      collocationJa: "Version４．１を使う。",  // Full-width period in token
      exampleJa: "Version４．１を使うことでバグが修正されます。",
      pronunciations: [
        { surface: "Version4.1", readingKana: "ばーじょんよんてんいち" }
      ]
    });
    const result = validateVocabularyDrillItems([item]);
    assert.strictEqual(result.valid, true, "Full-width period in token should not count as sentence terminator");
  });

  await t.test("Japanese period 。 should never appear in Latin tokens", () => {
    // This is a structural test - Japanese 。 should not be part of token extraction
    const item = createValidItem({
      collocationJa: "Test。を使う。",  // Invalid: 。 inside supposed token
      exampleJa: "Test。を使うことが大切です。",
      pronunciations: [
        { surface: "Test", readingKana: "てすと" }  // Only "Test" is the token, not "Test。"
      ]
    });
    const result = validateVocabularyDrillItems([item]);
    // The item has "Test。を使う。" which has two 。marks
    // Sentence validator should fail because there are 2 Japanese terminators
    assert.strictEqual(result.valid, false, "Item with two 。 marks should fail");
  });
});
