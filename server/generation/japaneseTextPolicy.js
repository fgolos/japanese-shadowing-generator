"use strict";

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
  // Generic rule for likely Japanese loanword/technical Latin terms:
  // acronyms (AI, SNS), hyphenated/product terms (Wi-Fi, GPT-4o), or alnum brands.
  return /^[A-Z]{2,}$/.test(term)
    || /^[A-Za-z][A-Za-z0-9]*(?:[\-‐‑‒–—―−﹘﹣－][A-Za-z0-9]+)+$/.test(term)
    || /[0-9]/.test(term);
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

  const latinSegments = getLatinSegments(text);
  if (latinSegments.length === 0) {
    return containsJapaneseCharacters(text);
  }

  // Mixed terms are allowed generically as long as they contain both Japanese and Latin content.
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
  isValidReadingKana
};