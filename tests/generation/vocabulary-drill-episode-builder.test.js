const test = require("node:test");
const assert = require("node:assert/strict");

const { buildVocabularyDrillEpisode } = require("../../server/generation/vocabularyDrillEpisodeBuilder");

function getPracticeSteps(episode) {
  const section = (episode.sections || []).find((s) => s.type === "vocabulary_practice");
  return section ? section.steps : [];
}

test("Latin-script terms keep display text and use reading for isolated-word synthesis", () => {
  const episode = buildVocabularyDrillEpisode({
    topic: "technology",
    title: "Vocabulary Drill: technology",
    focusEn: "Learn and practise useful vocabulary for technology.",
    focusJa: "このテーマに関する語彙を練習します。",
    items: [
      {
        id: "item-1",
        wordJa: "AI",
        readingKana: "えーあい",
        meaningEn: "artificial intelligence",
        collocationJa: "AIを使う。",
        collocationMeaningEn: "use AI.",
        exampleJa: "仕事でAIを使います。",
        exampleEn: "I use AI at work."
      }
    ]
  });

  const steps = getPracticeSteps(episode);
  const wordClear = steps.find((s) => s.id.endsWith("word-clear"));
  const wordNatural = steps.find((s) => s.id.endsWith("word-natural"));

  assert.equal(wordClear.text, "AI");
  assert.equal(wordNatural.text, "AI");
  assert.equal(wordClear.pronunciation_kana, "えーあい");
  assert.equal(wordNatural.pronunciation_kana, "えーあい");
});

test("Latin-script terms set speechText for collocation and example with exact replacement", () => {
  const episode = buildVocabularyDrillEpisode({
    items: [
      {
        id: "item-1",
        wordJa: "Wi-Fi",
        readingKana: "わいふぁい",
        meaningEn: "wireless network",
        collocationJa: "Wi-Fiに接続する。",
        collocationMeaningEn: "connect to Wi-Fi.",
        exampleJa: "カフェでWi-Fiに接続して勉強します。",
        exampleEn: "I connect to Wi-Fi at a cafe and study."
      }
    ]
  });

  const steps = getPracticeSteps(episode);
  const collocationClear = steps.find((s) => s.id.endsWith("collocation-clear"));
  const exampleClear = steps.find((s) => s.id.endsWith("example-clear"));

  assert.equal(collocationClear.text, "Wi-Fiに接続する。");
  assert.equal(collocationClear.speechText, "わいふぁいに接続する。");
  assert.equal(exampleClear.text, "カフェでWi-Fiに接続して勉強します。");
  assert.equal(exampleClear.speechText, "カフェでわいふぁいに接続して勉強します。");
});

test("compound replacements handle AI化 AI技術 SNS広告 and Wi-Fi環境", () => {
  const episode = buildVocabularyDrillEpisode({
    items: [
      {
        id: "item-1",
        wordJa: "AI",
        readingKana: "えーあい",
        meaningEn: "artificial intelligence",
        collocationJa: "AI化を進める。",
        collocationMeaningEn: "promote AI transformation.",
        exampleJa: "AI技術を学ぶ。",
        exampleEn: "study AI technology."
      },
      {
        id: "item-2",
        wordJa: "SNS",
        readingKana: "えすえぬえす",
        meaningEn: "social media",
        collocationJa: "SNS広告を見る。",
        collocationMeaningEn: "view SNS ads.",
        exampleJa: "SNS広告を毎日確認します。",
        exampleEn: "I check SNS ads every day."
      },
      {
        id: "item-3",
        wordJa: "Wi-Fi",
        readingKana: "わいふぁい",
        meaningEn: "wireless network",
        collocationJa: "Wi-Fi環境を確認する。",
        collocationMeaningEn: "check the Wi-Fi environment.",
        exampleJa: "Wi-Fi環境を先に確認します。",
        exampleEn: "I check the Wi-Fi environment first."
      }
    ]
  });

  const steps = getPracticeSteps(episode);
  assert.equal(steps.find((s) => s.id === "vp-item-1-collocation-clear").speechText, "えーあい化を進める。");
  assert.equal(steps.find((s) => s.id === "vp-item-1-example-clear").speechText, "えーあい技術を学ぶ。");
  assert.equal(steps.find((s) => s.id === "vp-item-2-collocation-clear").speechText, "えすえぬえす広告を見る。");
  assert.equal(steps.find((s) => s.id === "vp-item-3-collocation-clear").speechText, "わいふぁい環境を確認する。");
});

test("Latin replacement still applies to Japanese compounds like AI化", () => {
  const episode = buildVocabularyDrillEpisode({
    items: [
      {
        id: "item-1",
        wordJa: "AI",
        readingKana: "えーあい",
        meaningEn: "artificial intelligence",
        collocationJa: "AI化を進める。",
        collocationMeaningEn: "promote AI transformation.",
        exampleJa: "会社でAI化を進めています。",
        exampleEn: "We are promoting AI transformation at the company."
      }
    ]
  });

  const steps = getPracticeSteps(episode);
  const collocationClear = steps.find((s) => s.id.endsWith("collocation-clear"));
  const exampleClear = steps.find((s) => s.id.endsWith("example-clear"));

  assert.equal(collocationClear.speechText, "えーあい化を進める。");
  assert.equal(exampleClear.speechText, "会社でえーあい化を進めています。");
});

test("embedded Latin sequences inside larger Latin tokens are not replaced", () => {
  const episode = buildVocabularyDrillEpisode({
    items: [
      {
        id: "item-1",
        wordJa: "AI",
        readingKana: "えーあい",
        meaningEn: "artificial intelligence",
        collocationJa: "KAIとAIXとAI2を確認する。",
        collocationMeaningEn: "check KAI, AIX, and AI2.",
        exampleJa: "KAIとAIXとAI2を区別します。",
        exampleEn: "I distinguish KAI, AIX, and AI2."
      }
    ]
  });

  const steps = getPracticeSteps(episode);
  assert.equal(steps.find((s) => s.id.endsWith("collocation-clear")).speechText, "KAIとAIXとAI2を確認する。");
  assert.equal(steps.find((s) => s.id.endsWith("example-clear")).speechText, "KAIとAIXとAI2を区別します。");
});

test("ordinary Japanese terms are not altered", () => {
  const episode = buildVocabularyDrillEpisode({
    items: [
      {
        id: "item-1",
        wordJa: "散歩",
        readingKana: "さんぽ",
        meaningEn: "walk",
        collocationJa: "公園を散歩する。",
        collocationMeaningEn: "take a walk in the park.",
        exampleJa: "午後に公園を散歩します。",
        exampleEn: "I take a walk in the park in the afternoon."
      }
    ]
  });

  const steps = getPracticeSteps(episode);
  const collocationClear = steps.find((s) => s.id.endsWith("collocation-clear"));
  const exampleClear = steps.find((s) => s.id.endsWith("example-clear"));

  assert.equal(collocationClear.speechText, null);
  assert.equal(exampleClear.speechText, null);
});
