"use strict";

const { isLatinPronunciationSegment } = require("./latinPronunciationSegments");

function containsKanji(text) {
  return /[\u4E00-\u9FFF]/.test(String(text || ""));
}

function containsKana(text) {
  return /[\u3040-\u309F\u30A0-\u30FF]/.test(String(text || ""));
}

function containsJapaneseCharacters(text) {
  return containsKanji(text) || containsKana(text);
}

function containsLatinLetters(text) {
  return /[A-Za-zＡ-Ｚａ-ｚ]/.test(String(text || ""));
}

function normalizeLatinJapaneseTerm(value) {
  return String(value || "")
    .trim()
    .replace(/[‐‑‒–—―]/g, "-")
    .replace(/\s+/g, "")
    .replace(/-/g, "")
    .toUpperCase();
}

function normalizeVocabularyTermForComparison(value) {
  return String(value || "")
    .trim()
    .replace(/[‐‑‒–—―]/g, "-")
    .replace(/\s+/g, "")
    .replace(/[A-Za-z][A-Za-z0-9-]*/g, (segment) => normalizeLatinJapaneseTerm(segment));
}

function getLatinSegments(value) {
  return String(value || "").match(/[A-Za-z][A-Za-z0-9‐‑‒–—―-]*/g) || [];
}

function isSupportedLatinJapaneseTerm(value) {
  const term = String(value || "").trim();
  if (!term || containsJapaneseCharacters(term) || !containsLatinLetters(term)) {
    return false;
  }
  // Pure Latin is supported if it matches the unified Latin pronunciation segment grammar.
  // This allows arbitrary tokens like ChatGPT, 3D, C++, Node.js, .NET, etc. when they have
  // complete pronunciation coverage (checked separately by validator).
  return isLatinPronunciationSegment(term);
}

function isAllowedVocabularyWordJa(value) {
  const text = String(value || "").trim();
  if (!text) {
    return false;
  }
  if (!containsLatinLetters(text)) {
    return containsJapaneseCharacters(text);
  }

  if (!containsJapaneseCharacters(text)) {
    return isSupportedLatinJapaneseTerm(text);
  }

  // Mixed terms (Latin + Japanese) are allowed generically.
  // Pronunciation coverage and linguistic review remain mandatory.
  return true;
}

function isValidReadingKana(value) {
  const text = String(value || "").trim();
  if (!text) {
    return false;
  }
  if (!containsKana(text) || containsKanji(text) || containsLatinLetters(text)) {
    return false;
  }
  return /^[\u3041-\u3096\u309D-\u309F\u30A1-\u30FA\u30FD-\u30FFー・･\s'’\-]+$/.test(text);
}
function isAllowedManualVocabularyWordJa(value) {
  const text = String(value || "").trim();
  if (!text) {
    return false;
  }
  // Manual entry must be pure Japanese or known technical/brand terms
  if (!containsLatinLetters(text)) {
    return containsJapaneseCharacters(text);
  }

  if (!containsJapaneseCharacters(text)) {
    // For pure Latin terms in manual entry, only accept known technical terms
    // (not arbitrary lowercase words like "hello" or "garden")
    // Accept only: all-uppercase acronyms or terms with special chars (hyphen, period, plus, etc.)
    const term = text.trim();
    return /^[A-Z]{2,}$/.test(term)  // All-uppercase: AI, SNS, USB, etc.
      || /[.\-+&/_]/.test(term);    // Contains special chars: Wi-Fi, USB-C, Node.js, C++, .NET, etc.
  }

  // Mixed terms (Latin + Japanese) are allowed for manual entry too
  return true;
}
module.exports = {
  containsKanji,
  containsKana,
  containsJapaneseCharacters,
  containsLatinLetters,
  normalizeLatinJapaneseTerm,
  normalizeVocabularyTermForComparison,
  getLatinSegments,
  isSupportedLatinJapaneseTerm,
  isAllowedVocabularyWordJa,
  isAllowedManualVocabularyWordJa,
  isValidReadingKana
};