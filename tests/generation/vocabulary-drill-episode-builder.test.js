const test = require("node:test");
const assert = require("node:assert/strict");

const { buildVocabularyDrillEpisode } = require("../../server/generation/vocabularyDrillEpisodeBuilder");

function getPracticeSteps(episode) {
  const section = (episode.sections || []).find((s) => s.type === "vocabulary_practice");
  return section ? section.steps : [];
}

test("isolated word uses exact reviewed readingKana", () => {
  const episode = buildVocabularyDrillEpisode({
    items: [
      {
        id: "item-1",
        wordJa: "SNS広告",
        readingKana: "えすえぬえすこうこく",
        pronunciations: [{ surface: "SNS", readingKana: "えすえぬえす" }],
        meaningEn: "social media advertising",
        collocationJa: "SNS広告を見る。",
        collocationMeaningEn: "view social media ads.",
        exampleJa: "毎朝SNS広告を確認します。",
        exampleEn: "I check social media ads every morning."
      }
    ]
  });

  const steps = getPracticeSteps(episode);
  assert.equal(steps.find((s) => s.id.endsWith("word-clear")).pronunciation_kana, "えすえぬえすこうこく");
  assert.equal(steps.find((s) => s.id.endsWith("word-natural")).pronunciation_kana, "えすえぬえすこうこく");
});

test("collocation and example speechText replace only reviewed Latin segments", () => {
  const episode = buildVocabularyDrillEpisode({
    items: [
      {
        id: "item-1",
        wordJa: "SNS広告",
        readingKana: "えすえぬえすこうこく",
        pronunciations: [{ surface: "SNS", readingKana: "えすえぬえす" }],
        meaningEn: "social media advertising",
        collocationJa: "SNS広告を見る。",
        collocationMeaningEn: "view social media ads.",
        exampleJa: "毎朝SNS広告を確認します。",
        exampleEn: "I check social media ads every morning."
      }
    ]
  });

  const steps = getPracticeSteps(episode);
  assert.equal(steps.find((s) => s.id.endsWith("collocation-clear")).speechText, "えすえぬえす広告を見る。");
  assert.equal(steps.find((s) => s.id.endsWith("example-clear")).speechText, "毎朝えすえぬえす広告を確認します。");
});

test("longest surfaces are replaced first and display text is unchanged", () => {
  const episode = buildVocabularyDrillEpisode({
    items: [
      {
        id: "item-1",
        wordJa: "ChatGPT活用法",
        readingKana: "ちゃっとじーぴーてぃーかつようほう",
        pronunciations: [
          { surface: "ChatGPT", readingKana: "ちゃっとじーぴーてぃー" },
          { surface: "GPT", readingKana: "じーぴーてぃー" }
        ],
        meaningEn: "ChatGPT usage methods",
        collocationJa: "ChatGPT活用法を学ぶ。",
        collocationMeaningEn: "learn ChatGPT usage methods.",
        exampleJa: "ChatGPT活用法を授業で試した。",
        exampleEn: "I tried ChatGPT usage methods in class."
      }
    ]
  });

  const steps = getPracticeSteps(episode);
  assert.equal(steps.find((s) => s.id.endsWith("collocation-clear")).text, "ChatGPT活用法を学ぶ。");
  assert.equal(steps.find((s) => s.id.endsWith("collocation-clear")).speechText, "ちゃっとじーぴーてぃー活用法を学ぶ。");
});

test("unresolved larger Latin tokens fail instead of partial replacement", () => {
  assert.throws(() => {
    buildVocabularyDrillEpisode({
      items: [
        {
          id: "item-1",
          wordJa: "AI",
          readingKana: "えーあい",
          pronunciations: [{ surface: "AI", readingKana: "えーあい" }],
          meaningEn: "artificial intelligence",
          collocationJa: "KAIとAIXとAI2を確認する。",
          collocationMeaningEn: "check KAI, AIX, and AI2.",
          exampleJa: "KAIとAIXとAI2を区別します。",
          exampleEn: "I distinguish KAI, AIX, and AI2."
        }
      ]
    });
  }, /unresolved Latin segment/);
});

test("fails when pronunciation coverage is missing for sentence Latin segments", () => {
  assert.throws(() => {
    buildVocabularyDrillEpisode({
      items: [
        {
          id: "item-1",
          wordJa: "宣伝",
          readingKana: "せんでん",
          pronunciations: [],
          meaningEn: "promotion",
          collocationJa: "宣伝をする。",
          collocationMeaningEn: "do promotion.",
          exampleJa: "会社はSNSで宣伝しています。",
          exampleEn: "The company promotes on SNS."
        }
      ]
    });
  }, /missing pronunciation plan|unresolved Latin segment/);
});
