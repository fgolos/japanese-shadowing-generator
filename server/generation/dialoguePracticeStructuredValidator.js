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

const SCENARIO_MAX_CHARS = 80;
const SCENARIO_MAX_WORDS = 12;
const JAPANESE_RUN_RE = /[\u3000-\u303F\u3040-\u30FF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uFF00-\uFFEF]+/g;
const JAPANESE_BRACKET_RE = /[(\uFF08\[][^()\uFF08\uFF09\[\]]*[\u3040-\u30FF\u4E00-\u9FFF][^()\uFF08\uFF09\[\]]*[)\uFF09\]]/g;
// A cut label must not end on a word that needs a continuation.
const DANGLING_WORDS = new Set([
  "и", "а", "но", "или", "в", "во", "на", "с", "со", "о", "об", "по", "для", "к", "ко", "у", "из", "за", "от", "при", "про", "над", "под", "до", "без", "чтобы", "что", "если"
]);

// The scenario is a technical label that is never spoken, so a model that wrote it too long, over several
// sentences or with a Japanese dish name in it should not cost a whole dialogue. This reduces such a label
// to one short Russian phrase by deleting text only: Japanese script, text after the first sentence and
// the words over the limits. Nothing is invented or reworded. Returns null when no usable Russian is left.
function repairScenarioRu(raw) {
  let text = String(raw || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(JAPANESE_BRACKET_RE, " ")
    .replace(JAPANESE_RUN_RE, " ");
  text = text
    .replace(/(\u00AB|"|\u201C)\s*(\u00BB|"|\u201D)/g, " ")
    .replace(/\s+([,.;:!?\u2026\u00BB)])/g, "$1")
    .replace(/(\u00AB|\()\s+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  text = text.split(/(?<=[.!?\u2026])\s+(?=[\u0410-\u042F\u0401A-Z\u00AB"(])/u)[0] || "";
  text = text.replace(/^[\s,;:\-\u2013\u2014]+|[\s,.;:!?\u2026\-\u2013\u2014]+$/gu, "");

  let words = text.split(/\s+/).filter(Boolean).slice(0, SCENARIO_MAX_WORDS);
  while (words.length > 1 && words.join(" ").length > SCENARIO_MAX_CHARS) {
    words.pop();
  }
  while (words.length > 1 && DANGLING_WORDS.has(words[words.length - 1].toLowerCase().replace(/[^\u0400-\u04FF]/g, ""))) {
    words.pop();
  }
  text = words.join(" ").replace(/[\s,;:\-\u2013\u2014]+$/gu, "");

  const cyrillicCount = (text.match(/[\u0400-\u04FF]/g) || []).length;
  if (cyrillicCount < 3 || containsJapaneseCharacters(text) || !isConciseScenarioPhrase(text)) {
    return null;
  }
  return text;
}

// Why a scenario was refused, in terms the owner can act on. The code stays PODCAST_DRILL_PASS1_INVALID_SCENARIO_RU.
function describeScenarioProblem(scenarioRu) {
  if (!containsCyrillicLetters(scenarioRu)) {
    return "scenario_not_russian";
  }
  if (containsJapaneseCharacters(scenarioRu)) {
    return "scenario_has_japanese";
  }
  return "scenario_not_one_short_phrase";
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

  let scenarioRu = String(source.scenarioRu || "").trim();
  if (!scenarioRu) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_MISSING_SCENARIO_RU" };
  }
  let scenarioRepaired = false;
  const scenarioUsable = containsCyrillicLetters(scenarioRu)
    && !containsJapaneseCharacters(scenarioRu)
    && isConciseScenarioPhrase(scenarioRu);
  if (!scenarioUsable) {
    const repaired = repairScenarioRu(scenarioRu);
    if (!repaired) {
      return {
        valid: false,
        errorCode: "PODCAST_DRILL_PASS1_INVALID_SCENARIO_RU",
        reason: describeScenarioProblem(scenarioRu)
      };
    }
    scenarioRu = repaired;
    scenarioRepaired = true;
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
      diagnostics: [
        ...(Array.isArray(source.diagnostics) ? source.diagnostics.map((d) => String(d || "")).filter((d) => d) : []),
        ...(scenarioRepaired ? ["scenario_ru_repaired"] : [])
      ],
      warnings: Array.isArray(source.warnings) ? source.warnings.map((w) => String(w || "")).filter((w) => w) : []
    }
  };
}

module.exports = {
  validateDialoguePracticeStructuredData,
  repairScenarioRu,
  detectRussianStudyInstruction,
  detectEnglishInRussian,
  countRussianSentences
};
