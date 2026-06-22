"use strict";

const { detectJapaneseMetaLanguage } = require("./progressiveSentencePolicy");
const {
  containsJapaneseCharacters,
  isAllowedVocabularyWordJa,
  isValidReadingKana,
  normalizeVocabularyTermForComparison
} = require("./japaneseTextPolicy");
const {
  containsLatinLetters,
  extractDistinctLatinSegmentsFromVocabularyItem,
  normalizeSegmentForMatching
} = require("./latinPronunciationSegments");

/**
 * Vocabulary Drill Structured Validator
 * 
 * Validates vocabulary items from provider output.
 * 
 * Expected structure for each item:
 * {
 *   "id": "...",
 *   "wordJa": "...",
 *   "readingKana": "...",
 *   "meaningEn": "...",
 *   "collocationJa": "...",
 *   "collocationMeaningEn": "...",
 *   "exampleJa": "...",
 *   "exampleEn": "..."
 * }
 */

function isEnglishOnlyText(text) {
  const normalized = String(text || "").trim();
  if (!normalized) {
    return false;
  }
  // Allow letters, numbers, common punctuation, spaces
  return /^[A-Za-z0-9\s\-',.:;!?()\/&]+$/.test(normalized);
}

function countSentences(text) {
  const normalized = String(text || "").trim();
  if (!normalized) {
    return 0;
  }
  // Count terminal punctuation: Japanese (гЂ‚пјЃпјџ) and English (.!?)
  const matches = normalized.match(/[\u3002\uFF01\uFF1F.!?]/g);
  return (matches && matches.length) || 0;
}

function countJapaneseSentenceTerminators(text) {
  const normalized = String(text || "").trim();
  if (!normalized) {
    return 0;
  }
  // Count only Japanese terminal punctuation (гЂ‚пјЃпјџ)
  // Exclude periods inside Latin tokens, e.g., Node.js or GPT-4.1
  const matches = normalized.match(/[\u3002\uFF01\uFF1F]/g);
  return (matches && matches.length) || 0;
}

function isValidJapaneseSentence(text) {
  // Must be Japanese text with exactly one Japanese sentence terminator (гЂ‚пјЃпјџ)
  // Periods inside Latin tokens (e.g., Node.js) are not counted as terminators
  const normalized = String(text || "").trim();
  if (!normalized) {
    return false;
  }
  if (!containsJapaneseCharacters(normalized)) {
    return false;
  }
  // Exactly one terminal punctuation from Japanese set
  const terminators = countJapaneseSentenceTerminators(normalized);
  return terminators === 1;
}

function isSingleSentenceText(text) {
  return countSentences(text) === 1;
}

function validateVocabularyItem(item, index) {
  if (!item || typeof item !== "object") {
    return {
      valid: false,
      reason: `items[${index}] must be an object`
    };
  }

  // Check required fields
  const requiredFields = ["id", "wordJa", "readingKana", "meaningEn", "collocationJa", "collocationMeaningEn", "exampleJa", "exampleEn"];
  for (const field of requiredFields) {
    const value = String(item[field] || "").trim();
    if (!value) {
      return {
        valid: false,
        reason: `items[${index}] missing or empty required field: ${field}`
      };
    }
  }

  // Validate wordJa: Japanese text or explicitly supported Latin-script Japanese term only.
  const wordJa = String(item.wordJa || "").trim();
  if (!isAllowedVocabularyWordJa(wordJa)) {
    return {
      valid: false,
      reason: `items[${index}] wordJa must be Japanese text or a supported Latin-script Japanese term`
    };
  }

  // Validate readingKana: must contain kana, not kanji
  if (!isValidReadingKana(item.readingKana)) {
    return {
      valid: false,
      reason: `items[${index}] readingKana must contain kana only, no kanji`
    };
  }

  const pronunciations = Array.isArray(item.pronunciations) ? item.pronunciations : [];
  const extractedSegments = extractDistinctLatinSegmentsFromVocabularyItem(item);
  const extractedMap = new Map(extractedSegments.map((seg) => [seg.key, seg.surface]));
  const seenPronunciationSurfaces = new Set();
  const surfaceReadingMap = new Map();

  for (let pIdx = 0; pIdx < pronunciations.length; pIdx += 1) {
    const plan = pronunciations[pIdx];
    if (!plan || typeof plan !== "object") {
      return {
        valid: false,
        reason: `items[${index}] pronunciations[${pIdx}] must be an object`
      };
    }

    const surface = String(plan.surface || "").trim();
    const reading = String(plan.readingKana || "").trim();
    if (!surface || !reading) {
      return {
        valid: false,
        reason: `items[${index}] pronunciations[${pIdx}] must include non-empty surface and readingKana`
      };
    }
    if (!containsLatinLetters(surface)) {
      return {
        valid: false,
        reason: `items[${index}] pronunciations[${pIdx}] surface must contain Latin letters`
      };
    }
    if (!isValidReadingKana(reading)) {
      return {
        valid: false,
        reason: `items[${index}] pronunciations[${pIdx}] readingKana must contain kana only`
      };
    }

    const key = normalizeSegmentForMatching(surface);
    if (!key) {
      return {
        valid: false,
        reason: `items[${index}] pronunciations[${pIdx}] surface normalization failed`
      };
    }

    // Check for conflicting readings: same normalized surface with different reading
    if (surfaceReadingMap.has(key)) {
      const existingReading = surfaceReadingMap.get(key);
      if (existingReading !== reading) {
        return {
          valid: false,
          reason: `items[${index}] conflicting readings for surface "${surface}": "${existingReading}" vs "${reading}"`
        };
      }
    } else {
      surfaceReadingMap.set(key, reading);
    }

    if (seenPronunciationSurfaces.has(key)) {
      return {
        valid: false,
        reason: `items[${index}] duplicate pronunciation surface: ${surface}`
      };
    }
    seenPronunciationSurfaces.add(key);

    if (!extractedMap.has(key)) {
      return {
        valid: false,
        reason: `items[${index}] pronunciation surface absent from item text: ${surface}`
      };
    }
  }

  for (const segment of extractedSegments) {
    if (!seenPronunciationSurfaces.has(segment.key)) {
      return {
        valid: false,
        reason: `items[${index}] missing pronunciation for Latin segment: ${segment.surface}`
      };
    }
  }

  // Validate meaningEn: must be English-only
  if (!isEnglishOnlyText(item.meaningEn)) {
    return {
      valid: false,
      reason: `items[${index}] meaningEn must be English only`
    };
  }

  // Validate collocationJa: must be Japanese, single sentence with proper terminal punctuation
  if (!containsJapaneseCharacters(item.collocationJa)) {
    return {
      valid: false,
      reason: `items[${index}] collocationJa must contain Japanese characters`
    };
  }
  if (!isValidJapaneseSentence(item.collocationJa)) {
    return {
      valid: false,
      reason: `items[${index}] collocationJa must be a single sentence with proper Japanese terminal punctuation (гЂ‚пјЃпјџ)`
    };
  }
  if (detectJapaneseMetaLanguage(item.collocationJa)) {
    return {
      valid: false,
      reason: `items[${index}] collocationJa contains teaching/meta language`
    };
  }

  // Validate collocationMeaningEn: must be English-only
  if (!isEnglishOnlyText(item.collocationMeaningEn)) {
    return {
      valid: false,
      reason: `items[${index}] collocationMeaningEn must be English only`
    };
  }

  // Validate exampleJa: must be Japanese, single sentence with proper terminal punctuation, longer than collocation
  if (!containsJapaneseCharacters(item.exampleJa)) {
    return {
      valid: false,
      reason: `items[${index}] exampleJa must contain Japanese characters`
    };
  }
  if (!isValidJapaneseSentence(item.exampleJa)) {
    return {
      valid: false,
      reason: `items[${index}] exampleJa must be a single sentence with proper Japanese terminal punctuation (гЂ‚пјЃпјџ)`
    };
  }
  if (detectJapaneseMetaLanguage(item.exampleJa)) {
    return {
      valid: false,
      reason: `items[${index}] exampleJa contains teaching/meta language`
    };
  }
  if (String(item.exampleJa || "").length <= String(item.collocationJa || "").length) {
    return {
      valid: false,
      reason: `items[${index}] exampleJa must be longer than collocationJa`
    };
  }

  // Validate exampleEn: must be English-only, single sentence
  if (!isEnglishOnlyText(item.exampleEn)) {
    return {
      valid: false,
      reason: `items[${index}] exampleEn must be English only`
    };
  }
  if (!isSingleSentenceText(item.exampleEn)) {
    return {
      valid: false,
      reason: `items[${index}] exampleEn must be a single sentence`
    };
  }

  return { valid: true };
}

function validateVocabularyDrillItems(items) {
  if (!Array.isArray(items)) {
    return {
      valid: false,
      // genericity-check: allow -- infrastructure literal per genericity policy
      diagnostics: ["items must be an array"]
    };
  }

  if (items.length === 0) {
    return {
      valid: false,
      // genericity-check: allow -- infrastructure literal per genericity policy
      diagnostics: ["items must not be empty"]
    };
  }

  const diagnostics = [];
  const seenIds = new Set();
  const seenWords = new Set();
  const seenExamplesJa = new Set();

  for (let idx = 0; idx < items.length; idx += 1) {
    const itemValidation = validateVocabularyItem(items[idx], idx);
    if (!itemValidation.valid) {
      diagnostics.push(itemValidation.reason);
      return { valid: false, diagnostics };
    }

    const itemId = String(items[idx].id || "").trim();
    if (seenIds.has(itemId)) {
      diagnostics.push(`duplicate item id: ${itemId}`);
      return { valid: false, diagnostics };
    }
    seenIds.add(itemId);

    const normalizedWord = normalizeVocabularyTermForComparison(items[idx].wordJa);
    if (seenWords.has(normalizedWord)) {
      diagnostics.push(`duplicate normalized wordJa: ${normalizedWord}`);
      return { valid: false, diagnostics };
    }
    seenWords.add(normalizedWord);

    const normalizedExampleJa = String(items[idx].exampleJa || "").trim().replace(/\s+/g, "");
    if (seenExamplesJa.has(normalizedExampleJa)) {
      diagnostics.push(`duplicate exampleJa: ${String(items[idx].exampleJa || "").trim()}`);
      return { valid: false, diagnostics };
    }
    seenExamplesJa.add(normalizedExampleJa);
  }

  return {
    valid: true,
    items: items.map((item, idx) => ({
      id: String(item.id || `item-${idx + 1}`).trim(),
      wordJa: String(item.wordJa || "").trim(),
      readingKana: String(item.readingKana || "").trim(),
      pronunciations: (Array.isArray(item.pronunciations) ? item.pronunciations : []).map((plan) => ({
        surface: String(plan && plan.surface || "").trim(),
        readingKana: String(plan && plan.readingKana || "").trim()
      })),
      meaningEn: String(item.meaningEn || "").trim(),
      collocationJa: String(item.collocationJa || "").trim(),
      collocationMeaningEn: String(item.collocationMeaningEn || "").trim(),
      exampleJa: String(item.exampleJa || "").trim(),
      exampleEn: String(item.exampleEn || "").trim()
    })),
    diagnostics: []
  };
}

module.exports = {
  validateVocabularyItem,
  validateVocabularyDrillItems
};
