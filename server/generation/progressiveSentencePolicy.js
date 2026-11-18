"use strict";

const META_LANGUAGE_PATTERNS = [
  { code: "meta_phrase_about_brief_talk", re: /について、?短く話します/u },
  { code: "meta_example_sentence", re: /例文/u },
  { code: "meta_grammar_label", re: /(?:文法|文型|パターン)/u },
  { code: "meta_teaching_intent", re: /(?:この|その|次の)?(?:文|表現|言い方)(?:を|は)?(?:練習|説明|解説|確認|復習|勉強)/u },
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

// Russian spoken meaning cues must be a direct translation, never narration about
// the drill. These mirror the instruction phrases the prompt forbids.
const RUSSIAN_INSTRUCTION_RE = /(начн[её]м|теперь добавим|теперь соедини|используй ту же|последняя фраза)/iu;
const CYRILLIC_RE = /[\u0400-\u04FF]/u;
const JAPANESE_RE = /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/u;

// Returns a problem code for a Russian meaning cue, or null when it is acceptable.
// Structural only: whether it translates the sentence faithfully is the reviewer's job.
function detectRussianMeaningProblem(value) {
  const text = normalizeSentence(value);
  if (!CYRILLIC_RE.test(text)) {
    return "meaning_not_russian";
  }
  if (JAPANESE_RE.test(text)) {
    return "meaning_contains_japanese";
  }
  if (RUSSIAN_INSTRUCTION_RE.test(text)) {
    return "meaning_is_instruction";
  }
  return null;
}

module.exports = {
  detectJapaneseMetaLanguage,
  detectRussianMeaningProblem
};
