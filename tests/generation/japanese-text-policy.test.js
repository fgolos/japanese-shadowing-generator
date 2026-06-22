const test = require("node:test");
const assert = require("node:assert/strict");

const {
  isAllowedVocabularyWordJa,
  normalizeVocabularyTermForComparison
} = require("../../server/generation/japaneseTextPolicy");

test("supported mixed Japanese Latin terms pass", () => {
  assert.equal(isAllowedVocabularyWordJa("AI技術"), true);
  assert.equal(isAllowedVocabularyWordJa("SNS広告"), true);
  assert.equal(isAllowedVocabularyWordJa("Wi-Fi環境"), true);
  assert.equal(isAllowedVocabularyWordJa("Tシャツ"), true);
});

test("mixed Japanese Latin terms are allowed generically without allowlist", () => {
  assert.equal(isAllowedVocabularyWordJa("hello猫"), true);
  assert.equal(isAllowedVocabularyWordJa("database語彙"), true);
  assert.equal(isAllowedVocabularyWordJa("ChatGPT活用法"), true);
});

test("unicode hyphen variants normalize consistently", () => {
  assert.equal(normalizeVocabularyTermForComparison("Wi‑Fi"), normalizeVocabularyTermForComparison("Wi-Fi"));
  assert.equal(normalizeVocabularyTermForComparison("wi–fi"), normalizeVocabularyTermForComparison("WIFI"));
});
