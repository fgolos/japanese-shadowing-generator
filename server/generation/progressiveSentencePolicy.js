"use strict";

const META_LANGUAGE_PATTERNS = [
  { code: "meta_phrase_about_brief_talk", re: /について、?短く話します/u },
  { code: "meta_example_sentence", re: /例文/u },
  { code: "meta_grammar_label", re: /(?:文法|文型|パターン)/u },
  { code: "meta_teaching_intent", re: /(?:この|その|次の)?(?:文|表現|言い方)(?:を|は)?(?:練習|説明|解説|確認|復習|勉強)/u },
  { code: "meta_instructional_invite", re: /(?:練習|復習|確認)しましょう/u }
];

const REPAIR_RULES = [
  { re: /例文/gu, to: "会話" },
  { re: /文法/gu, to: "言い方" },
  { re: /文型/gu, to: "言い方" },
  { re: /パターン/gu, to: "言い方" },
  { re: /について、?短く話します/gu, to: "について話します" },
  { re: /(?:この|その|次の)(?:文|表現|言い方)を?(?:練習|説明|解説|確認|復習|勉強)(?:します|しましょう)?/gu, to: "自然に話します" },
  { re: /練習/gu, to: "実践" },
  { re: /復習/gu, to: "見直し" },
  { re: /確認/gu, to: "見直し" }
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

function applyRepairRules(value) {
  let current = normalizeSentence(value);
  for (const rule of REPAIR_RULES) {
    current = current.replace(rule.re, rule.to);
  }
  return normalizeSentence(current);
}

function repairJapanesePracticeSentence(value, options) {
  const maxPasses = Number.isInteger(options && options.maxPasses) ? Math.max(1, options.maxPasses) : 3;
  let current = normalizeSentence(value);
  const beforeCode = detectJapaneseMetaLanguage(current);
  let pass = 0;

  while (pass < maxPasses && detectJapaneseMetaLanguage(current)) {
    current = applyRepairRules(current);
    pass += 1;
  }

  const afterCode = detectJapaneseMetaLanguage(current);
  return {
    sentence: current,
    beforeCode,
    afterCode,
    repaired: Boolean(beforeCode) && !afterCode,
    attempts: pass
  };
}

module.exports = {
  detectJapaneseMetaLanguage,
  repairJapanesePracticeSentence
};
