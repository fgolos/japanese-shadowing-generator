"use strict";

const HYPHEN_VARIANTS_RE = /[‐‑‒–—―−﹘﹣－]/g;
const FULL_WIDTH_PLUS_RE = /[＋]/g;
const FULL_WIDTH_PERIOD_RE = /[．]/g;
const FULL_WIDTH_UNDERSCORE_RE = /[＿]/g;
const FULL_WIDTH_AMPERSAND_RE = /[＆]/g;
const FULL_WIDTH_SLASH_RE = /[／]/g;

// Grammar for Latin/alphanumeric pronunciation segments:
// Allows: Latin letters, digits, hyphen, period (ASCII . and full-width ．), plus, ampersand, slash, underscore
// Supports both ASCII and full-width variants (normalized during matching)
// Note: Japanese 。 is explicitly excluded (sentence terminal, not token character)
// Must contain at least one Latin letter
const LATIN_SEGMENT_RE = /[A-Za-zＡ-Ｚａ-ｚ0-9０-９.．＿_\-‐‑‒–—―−﹘﹣－+＋&＆/／]+/g;

function normalizeHyphens(text) {
  return String(text || "").replace(HYPHEN_VARIANTS_RE, "-");
}

function normalizeFullWidthToAscii(text) {
  return String(text || "")
    .replace(/[Ａ-Ｚａ-ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(FULL_WIDTH_PLUS_RE, "+")
    .replace(FULL_WIDTH_PERIOD_RE, ".")
    .replace(FULL_WIDTH_UNDERSCORE_RE, "_")
    .replace(FULL_WIDTH_AMPERSAND_RE, "&")
    .replace(FULL_WIDTH_SLASH_RE, "/")
    .replace(HYPHEN_VARIANTS_RE, "-");
}

function normalizeSegmentForMatching(surface) {
  return normalizeFullWidthToAscii(String(surface || "").normalize("NFKC")).toLowerCase();
}

function containsLatinLetters(text) {
  return /[A-Za-zＡ-Ｚａ-ｚ]/.test(String(text || ""));
}

function isLatinPronunciationSegment(text) {
  const normalized = normalizeSegmentForMatching(String(text || ""));
  
  // Must not be empty
  if (!normalized) {
    return false;
  }
  
  // Must contain at least one Latin letter
  if (!/[a-z]/.test(normalized)) {
    return false;
  }
  
  // Must only contain allowed characters: letters, digits, hyphen, period, plus, ampersand, slash, underscore
  if (!/^[a-z0-9\-\.+&/_]+$/.test(normalized)) {
    return false;
  }
  
  return true;
}

function extractLatinSegmentsFromText(text) {
  const source = String(text || "");
  const matches = source.match(LATIN_SEGMENT_RE) || [];
  return matches
    .filter((surface) => isLatinPronunciationSegment(surface))
    .map((surface) => ({
      surface,
      key: normalizeSegmentForMatching(surface)
    }));
}

function extractDistinctLatinSegmentsFromVocabularyItem(item) {
  const source = item && typeof item === "object" ? item : {};
  const texts = [source.wordJa, source.collocationJa, source.exampleJa];
  const distinct = [];
  const seen = new Set();

  for (const text of texts) {
    const segments = extractLatinSegmentsFromText(text);
    for (const segment of segments) {
      if (!segment.key || seen.has(segment.key)) {
        continue;
      }
      seen.add(segment.key);
      distinct.push(segment);
    }
  }

  return distinct;
}

module.exports = {
  // genericity-check: allow -- infrastructure literal per genericity policy
  containsLatinLetters,
  // genericity-check: allow -- infrastructure literal per genericity policy
  isLatinPronunciationSegment,
  // genericity-check: allow -- infrastructure literal per genericity policy
  extractDistinctLatinSegmentsFromVocabularyItem,
  extractLatinSegmentsFromText,
  // genericity-check: allow -- infrastructure literal per genericity policy
  normalizeHyphens: normalizeFullWidthToAscii,
  // genericity-check: allow -- infrastructure literal per genericity policy
  normalizeSegmentForMatching
};
