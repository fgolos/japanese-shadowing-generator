"use strict";

const SUPPORTED_LATIN_JAPANESE_TERMS = new Set([
  "AI",
  "SNS",
  "WI-FI",
  "WIFI"
]);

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
  return /[A-Za-z]/.test(String(text || ""));
}

function normalizeLatinJapaneseTerm(value) {
  return String(value || "")
    .trim()
    .replace(/[‐‑‒–—―]/g, "-")
    .replace(/\s+/g, "")
    .toUpperCase();
}

function isSupportedLatinJapaneseTerm(value) {
  const term = String(value || "").trim();
  if (!term || containsJapaneseCharacters(term) || !containsLatinLetters(term)) {
    return false;
  }
  return SUPPORTED_LATIN_JAPANESE_TERMS.has(normalizeLatinJapaneseTerm(term));
}

function isAllowedVocabularyWordJa(value) {
  const text = String(value || "").trim();
  if (!text) {
    return false;
  }
  if (containsJapaneseCharacters(text)) {
    return true;
  }
  return isSupportedLatinJapaneseTerm(text);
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

module.exports = {
  containsKanji,
  containsKana,
  containsJapaneseCharacters,
  containsLatinLetters,
  isSupportedLatinJapaneseTerm,
  isAllowedVocabularyWordJa,
  isValidReadingKana
};