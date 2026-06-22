"use strict";

const HYPHEN_VARIANTS_RE = /[‐‑‒–—―−﹘﹣－]/g;
const LATIN_SEGMENT_RE = /[A-Za-zＡ-Ｚａ-ｚ](?:[A-Za-zＡ-Ｚａ-ｚ0-9０-９]*)(?:[-‐‑‒–—―−﹘﹣－][A-Za-zＡ-Ｚａ-ｚ0-9０-９]+)*/g;

function normalizeHyphens(text) {
  return String(text || "").replace(HYPHEN_VARIANTS_RE, "-");
}

function normalizeSegmentForMatching(surface) {
  return normalizeHyphens(String(surface || "").normalize("NFKC")).toLowerCase();
}

function containsLatinLetters(text) {
  return /[A-Za-zＡ-Ｚａ-ｚ]/.test(String(text || ""));
}

function extractLatinSegmentsFromText(text) {
  const source = String(text || "");
  const matches = source.match(LATIN_SEGMENT_RE) || [];
  return matches.map((surface) => ({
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
  containsLatinLetters,
  extractDistinctLatinSegmentsFromVocabularyItem,
  extractLatinSegmentsFromText,
  normalizeHyphens,
  normalizeSegmentForMatching
};
