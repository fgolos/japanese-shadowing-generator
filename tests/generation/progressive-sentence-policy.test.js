const test = require("node:test");
const assert = require("node:assert/strict");

const {
  detectJapaneseMetaLanguage,
  repairJapanesePracticeSentence
} = require("../../server/generation/progressiveSentencePolicy");

test("detectJapaneseMetaLanguage catches meta-language intent phrases", () => {
  assert.equal(detectJapaneseMetaLanguage("この文法について、短く話します。"), "meta_phrase_about_brief_talk");
  assert.equal(detectJapaneseMetaLanguage("次の例文を練習しましょう。"), "meta_example_sentence");
  assert.equal(detectJapaneseMetaLanguage("この表現を説明します。"), "meta_teaching_intent");
});

test("detectJapaneseMetaLanguage ignores natural non-meta sentence usage", () => {
  assert.equal(detectJapaneseMetaLanguage("週末は映画を見たり、本を読んだりします。"), null);
  assert.equal(detectJapaneseMetaLanguage("駅で友だちを待ったり、カフェで話したりします。"), null);
});

test("repairJapanesePracticeSentence rewrites common meta terms", () => {
  const repaired = repairJapanesePracticeSentence("次の例文を使って練習します。", { maxPasses: 3 });
  assert.equal(repaired.afterCode, null);
  assert.equal(repaired.repaired, true);
  assert.ok(!repaired.sentence.includes("例文"));
  assert.ok(!repaired.sentence.includes("練習"));
});
