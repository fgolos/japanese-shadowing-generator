"use strict";

const { detectJapaneseMetaLanguage } = require("./progressiveSentencePolicy");

function splitSentences(text, language) {
  const value = String(text || "").trim();
  if (!value) {
    return [];
  }

  const sentenceRegex = language === "ja"
    ? /[^\u3002\uFF01\uFF1F!?]+[\u3002\uFF01\uFF1F!?]?/gu
    : /[^.!?]+[.!?]?/g;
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
  return /(?:[?\uFF1F]|か(?:[。.!?\u3002\uFF01\uFF1F])?)$/.test(value);
}

function containsJapaneseCharacters(text) {
  return /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(String(text || ""));
}

function containsLatinLetters(text) {
  return /[A-Za-z]/.test(String(text || ""));
}

function isConciseScenarioPhrase(text, language) {
  const value = String(text || "").trim();
  if (!value) {
    return false;
  }

  const sentenceCount = splitSentences(value, language).length;
  if (sentenceCount !== 1) {
    return false;
  }

  if (language === "en") {
    if (/[\r\n]/.test(value) || value.length > 80) {
      return false;
    }
    const words = value.split(/\s+/).filter(Boolean);
    return words.length <= 12;
  }

  return !(/[\r\n]/.test(value) || value.length > 50);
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

  const scenarioEn = String(source.scenarioEn || "").trim();
  if (!scenarioEn) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_MISSING_SCENARIO_EN" };
  }
  if (!containsLatinLetters(scenarioEn) || containsJapaneseCharacters(scenarioEn)) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_SCENARIO_EN" };
  }
  if (!isConciseScenarioPhrase(scenarioEn, "en")) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_SCENARIO_EN" };
  }

  const scenarioJa = String(source.scenarioJa || "").trim();
  if (!scenarioJa) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_MISSING_SCENARIO_JA" };
  }
  if (!containsJapaneseCharacters(scenarioJa) || containsLatinLetters(scenarioJa)) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_SCENARIO_JA" };
  }
  if (detectJapaneseMetaLanguage(scenarioJa)) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_META_LANGUAGE" };
  }
  if (!isConciseScenarioPhrase(scenarioJa, "ja")) {
    return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_SCENARIO_JA" };
  }

  const seenJapanese = new Set();
  const normalizedLines = [];
  for (const line of source.lines) {
    if (!line || typeof line !== "object") {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_LINE" };
    }

    const speaker = String(line.speaker || "").trim();
    const englishMeaning = String(line.englishMeaning || "").trim();
    const japaneseText = String(line.japaneseText || "").trim();
    const estimated = Number(line.estimatedJapaneseSpeechDurationMs);

    if ((speaker !== "A" && speaker !== "B") || !englishMeaning || !japaneseText) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_LINE" };
    }
    if (!containsLatinLetters(englishMeaning) || containsJapaneseCharacters(englishMeaning)) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_ENGLISH_MEANING" };
    }
    if (!containsJapaneseCharacters(japaneseText) || containsLatinLetters(japaneseText)) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_JAPANESE_TEXT" };
    }

    if (splitSentences(englishMeaning, "en").length !== 1) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_MULTI_SENTENCE_ENGLISH_MEANING" };
    }
    if (splitSentences(japaneseText, "ja").length !== 1) {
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
      englishMeaning,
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
      scenarioEn,
      scenarioJa,
      lines: normalizedLines,
      diagnostics: Array.isArray(source.diagnostics) ? source.diagnostics.map((d) => String(d || "")).filter((d) => d) : [],
      warnings: Array.isArray(source.warnings) ? source.warnings.map((w) => String(w || "")).filter((w) => w) : []
    }
  };
}

module.exports = {
  validateDialoguePracticeStructuredData
};
