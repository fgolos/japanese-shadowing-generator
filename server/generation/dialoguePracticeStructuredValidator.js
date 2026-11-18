"use strict";

const { detectJapaneseMetaLanguage } = require("./progressiveSentencePolicy");

function splitJapaneseSentences(text) {
  const value = String(text || "").trim();
  if (!value) {
    return [];
  }

  const sentenceRegex = /[^。！？!?]+[。！？!?]?/gu;
  const parts = [];
  for (const match of value.matchAll(sentenceRegex)) {
    const part = String(match[0] || "").trim();
    if (part) {
      parts.push(part);
    }
  }
  return parts.length > 0 ? parts : [value];
}

function endsWithQuestion(text) {
  const value = String(text || "").trim();
  if (!value) {
    return false;
  }
  return /[?？]$/.test(value) || /か。$/.test(value) || /か$/.test(value);
}

function containsJapaneseCharacters(text) {
  return /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(String(text || ""));
}

function containsLatinLetters(text) {
  return /[A-Za-z]/.test(String(text || ""));
}

function containsCyrillicLetters(text) {
  return /[\u0400-\u04FF]/.test(String(text || ""));
}

// English inside a Russian meaning. A name or established term in Latin letters
// (Wi-Fi, IKEA, iPhone, Apple Store) is legitimate, an English clause is not.
// Lexical heuristic, deliberately narrow in both directions:
// - any common English function or content word is English ("Да, I'll come");
// - four or more Latin words are a phrase, not a name;
// - a Latin word written entirely in lowercase is not a name ("maybe"), while
//   names and brands carry a capital ("IKEA", "Wi-Fi", "iPhone").
// A rare three-word English phrase of unfamiliar capitalised words can slip
// through; the line reviewer (russianMeaningAligned) is the semantic backstop.
const ESTABLISHED_LATIN_TERMS = new Set(["wi-fi", "wifi", "e-mail", "email", "ok", "pdf", "sms", "usb", "tv", "dvd", "dj", "vip", "id", "gps"]);
const ENGLISH_WORDS = new Set([
  "i", "i'm", "i'll", "i'd", "i've", "you", "you're", "you'll", "he", "she", "it", "it's", "we", "they", "me", "my", "your", "our",
  "the", "an", "is", "are", "was", "were", "be", "been", "will", "would", "can", "could", "should", "shall", "may", "might", "must",
  "to", "of", "in", "on", "at", "for", "with", "from", "by", "and", "but", "or", "not", "no", "yes", "if", "so", "do", "don't", "does", "did",
  "have", "has", "had", "this", "that", "these", "those", "what", "where", "when", "why", "how", "who",
  "come", "go", "see", "tomorrow", "today", "tonight", "yesterday", "now", "later", "maybe", "sure", "okay", "thanks", "thank", "please",
  "sorry", "hello", "hi", "bye", "good", "great", "nice", "want", "need", "like", "love", "know", "think", "meet", "wait"
]);

function detectEnglishInRussian(text) {
  const tokens = (String(text || "").match(/[A-Za-z][A-Za-z'\u2019-]*/g) || [])
    .map((token) => token.replace(/\u2019/g, "'"))
    .filter((token) => !ESTABLISHED_LATIN_TERMS.has(token.toLowerCase()));
  if (tokens.length === 0) {
    return false;
  }
  if (tokens.length >= 4) {
    return true;
  }
  return tokens.some((token) => ENGLISH_WORDS.has(token.toLowerCase()) || /^[a-z'-]{2,}$/.test(token));
}

// A Russian meaning is one sentence. A sentence boundary is a terminator followed
// by a capital letter, so "Ну... хорошо." and "Да." are single sentences.
function countRussianSentences(text) {
  const value = String(text || "").trim();
  if (!value) {
    return 0;
  }
  return value.split(/(?<=[.!?\u2026])\s+(?=[\u0410-\u042F\u0401A-Z\u00AB"(])/u).filter((part) => part.trim()).length;
}

// Study-instruction phrases that are narration about the exercise, not a
// translation of what a speaker says. Deliberately narrow: ordinary requests such
// as "Повторите, пожалуйста." are legitimate dialogue. This is a lexical guard
// only; whether the Russian faithfully translates the Japanese is the reviewer's
// job (russianMeaningAligned).
const RUSSIAN_STUDY_INSTRUCTION_RE = new RegExp(
  [
    "повторя(й|йте)\\s+(за|вслед)",
    "повтор(и|ите)\\s+(за\\s+мной|вслед|фразу|реплику|предложение)",
    "теперь\\s+(послушай|послушайте|повтори|повторите|скажи|скажите)",
    "сначала\\s+послушай",
    "послушай(те)?\\s+(и\\s+повтор|диалог|ещё\\s+раз\\s+весь)",
    "в\\s+этом\\s+(упражнении|диалоге|уроке)",
    "это\\s+(упражнение|грамматическ)",
    "(грамматическ\\p{L}+|шаблон|образец)\\s+(конструкци|форм|модел)"
  ].join("|"),
  "iu"
);

function detectRussianStudyInstruction(text) {
  return RUSSIAN_STUDY_INSTRUCTION_RE.test(String(text || ""));
}

// The scenario is a short Russian label used for reviewer context and the trace,
// never spoken.
function isConciseScenarioPhrase(text) {
  const value = String(text || "").trim();
  if (!value || countRussianSentences(value) !== 1) {
    return false;
  }
  if (/[\r\n]/.test(value) || value.length > 80) {
    return false;
  }
  return value.split(/\s+/).filter(Boolean).length <= 12;
}

function validateDialoguePracticeStructuredData(input, options) {
  const source = input && typeof input === "object" ? input : {};
  const opts = options || {};

  const topicCandidate = String(source.topic || "").trim();
  const requiredTopic = String(opts.requiredTopic || "").trim();
  const topic = topicCandidate || requiredTopic;
  if (!topic) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_MISSING_TOPIC" };
  }

  if (!Array.isArray(source.lines) || source.lines.length < 1) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_MISSING_DIALOGUE_LINES" };
  }

  if (source.lines.length > 50) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_TOO_MANY_DIALOGUE_LINES" };
  }

  const scenarioRu = String(source.scenarioRu || "").trim();
  if (!scenarioRu) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_MISSING_SCENARIO_RU" };
  }
  if (!containsCyrillicLetters(scenarioRu) || containsJapaneseCharacters(scenarioRu)) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_SCENARIO_RU" };
  }
  if (!isConciseScenarioPhrase(scenarioRu)) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_SCENARIO_RU" };
  }

  const seenJapanese = new Set();
  const normalizedLines = [];
  for (const line of source.lines) {
    if (!line || typeof line !== "object") {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_LINE" };
    }

    const speaker = String(line.speaker || "").trim();
    const russianMeaning = String(line.russianMeaning || "").trim();
    const japaneseText = String(line.japaneseText || "").trim();
    const estimated = Number(line.estimatedJapaneseSpeechDurationMs);

    if ((speaker !== "A" && speaker !== "B") || !russianMeaning || !japaneseText) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_LINE" };
    }
    if (!containsCyrillicLetters(russianMeaning) || containsJapaneseCharacters(russianMeaning)) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_RUSSIAN_MEANING" };
    }
    if (detectEnglishInRussian(russianMeaning)) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_RUSSIAN_MEANING" };
    }
    if (detectRussianStudyInstruction(russianMeaning)) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INSTRUCTION_AS_MEANING" };
    }
    if (!containsJapaneseCharacters(japaneseText) || containsLatinLetters(japaneseText)) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_JAPANESE_TEXT" };
    }

    if (countRussianSentences(russianMeaning) !== 1) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_MULTI_SENTENCE_RUSSIAN_MEANING" };
    }
    if (splitJapaneseSentences(japaneseText).length !== 1) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_MULTI_SENTENCE_JAPANESE_TEXT" };
    }

    if (detectJapaneseMetaLanguage(japaneseText)) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_META_LANGUAGE" };
    }
    if (seenJapanese.has(japaneseText)) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_DUPLICATE_DIALOGUE_LINE" };
    }

    seenJapanese.add(japaneseText);
    normalizedLines.push({
      speaker,
      russianMeaning,
      japaneseText,
      estimatedJapaneseSpeechDurationMs: Number.isFinite(estimated) && estimated > 0 ? Math.round(estimated) : null
    });
  }

  let hasSpeakerSwitch = false;
  for (let index = 1; index < normalizedLines.length; index += 1) {
    if (normalizedLines[index - 1].speaker !== normalizedLines[index].speaker) {
      hasSpeakerSwitch = true;
      break;
    }
  }

  if (!hasSpeakerSwitch) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_NO_SPEAKER_SWITCH" };
  }

  const finalLine = normalizedLines[normalizedLines.length - 1];
  if (endsWithQuestion(finalLine && finalLine.japaneseText)) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_UNANSWERED_FINAL_QUESTION" };
  }

  return {
    valid: true,
    parsed: {
      topic,
      title: typeof source.title === "string" ? source.title.trim() || null : null,
      scenarioRu,
      lines: normalizedLines,
      diagnostics: Array.isArray(source.diagnostics) ? source.diagnostics.map((d) => String(d || "")).filter((d) => d) : [],
      warnings: Array.isArray(source.warnings) ? source.warnings.map((w) => String(w || "")).filter((w) => w) : []
    }
  };
}

module.exports = {
  validateDialoguePracticeStructuredData,
  detectRussianStudyInstruction,
  detectEnglishInRussian,
  countRussianSentences
};
