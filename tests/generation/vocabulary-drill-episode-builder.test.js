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

test("broad substring replacement is not performed", () => {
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

  assert.equal(collocationClear.speechText, "AI化を進める。");
  assert.equal(exampleClear.speechText, "会社でAI化を進めています。");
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
