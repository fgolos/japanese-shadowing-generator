"use strict";

const { normalizeVocabularyTermForComparison } = require("./japaneseTextPolicy");

/**
 * Manual Vocabulary List Parser
 * 
 * Parses manual vocabulary entries in formats:
 * - Japanese term
 * - Japanese term = English meaning
 * - Japanese term<TAB>English meaning
 * 
 * Returns normalized entries: { requestedTermJa, providedMeaningEn }
 */

function parseVocabularyListEntry(line) {
  const trimmed = String(line || "").trim();
  if (!trimmed) {
    return null;
  }

  // Try tab separator first
  const tabMatch = trimmed.match(/^([^\t]+)\t+(.+)$/);
  if (tabMatch) {
    const term = trimmed.split("\t")[0].trim();
    const meaning = trimmed.split("\t").slice(1).join("\t").trim();
    return {
      requestedTermJa: term,
      providedMeaningEn: meaning || null
    };
  }

  // Try equals separator
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (trimmed.includes("=")) {
    const [term, meaning] = trimmed.split("=").map((s) => s.trim());
    if (term) {
      return {
        requestedTermJa: term,
        providedMeaningEn: meaning || null
      };
    }
  }

  // Just a term
  return {
    requestedTermJa: trimmed,
    providedMeaningEn: null
  };
}

function parseManualVocabularyList(input) {
  const text = String(input || "").trim();
  if (!text) {
    return [];
  }

  const lines = text.split("\n");
  const entries = [];
  const seenTerms = new Set();

  for (const line of lines) {
    const entry = parseVocabularyListEntry(line);
    if (!entry) {
      continue;
    }

    const normalized = entry.requestedTermJa.trim();
    if (!normalized) {
      continue;
    }

    // Track duplicates but allow them through for now (caller will handle deduplication)
    seenTerms.add(normalized);
    entries.push(entry);
  }

  return entries;
}

function getNormalizedTerms(entries) {
  return Array.isArray(entries)
    ? entries.map((e) => normalizeVocabularyTermForComparison(e && e.requestedTermJa)).filter((t) => t)
    : [];
}

function findDuplicateTerms(entries) {
  const terms = getNormalizedTerms(entries);
  const seen = new Set();
  const duplicates = [];

  for (const term of terms) {
    if (seen.has(term)) {
      if (!duplicates.includes(term)) {
        duplicates.push(term);
      }
    }
    seen.add(term);
  }

  return duplicates;
}

module.exports = {
  parseVocabularyListEntry,
  parseManualVocabularyList,
  getNormalizedTerms,
  findDuplicateTerms
};
