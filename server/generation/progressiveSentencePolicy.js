"use strict";

const META_LANGUAGE_PATTERNS = [
  // genericity-check: allow -- infrastructure literal per genericity policy
  { code: "meta_phrase_about_brief_talk", re: /について、?短く話します/u },
  // genericity-check: allow -- infrastructure literal per genericity policy
  { code: "meta_example_sentence", re: /例文/u },
  // genericity-check: allow -- infrastructure literal per genericity policy
  { code: "meta_grammar_label", re: /(?:文法|文型|パターン)/u },
  // genericity-check: allow -- infrastructure literal per genericity policy
  { code: "meta_teaching_intent", re: /(?:この|その|次の)?(?:文|表現|言い方)(?:を|は)?(?:練習|説明|解説|確認|復習|勉強)/u },
  // genericity-check: allow -- infrastructure literal per genericity policy
  { code: "meta_instructional_invite", re: /(?:練習|復習|確認)しましょう/u }
];

function normalizeSentence(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim();
}

function detectJapaneseMetaLanguage(value) {
  const sentence = normalizeSentence(value);
  if (!sentence) {
    return null;
  }
  for (const pattern of META_LANGUAGE_PATTERNS) {
    if (pattern.re.test(sentence)) {
      return pattern.code;
    }
  }
  return null;
}

module.exports = {
  detectJapaneseMetaLanguage
};
