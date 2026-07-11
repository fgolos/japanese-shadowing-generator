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
  // Count terminal punctuation: Japanese (。！？) and English (.!?)
  const matches = normalized.match(/[。！？.!?]/g);
  return (matches && matches.length) || 0;
}

function countJapaneseSentenceTerminators(text) {
  const normalized = String(text || "").trim();
  if (!normalized) {
    return 0;
  }
  // Count only Japanese terminal punctuation (。！？)
  // Exclude periods inside Latin tokens, e.g., Node.js or GPT-4.1
  const matches = normalized.match(/[。！？]/g);
  return (matches && matches.length) || 0;
}

function isValidJapaneseSentence(text) {
  // Must be Japanese text with exactly one Japanese sentence terminator (。！？)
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
  // 1-based item position for diagnostics. No raw item content (id, wordJa,
  // surfaces, readings, examples, meanings) is ever interpolated into a
  // diagnostic; only stable codes, allowlisted field names, and numeric
  // positions are surfaced.
  const itemPos = index + 1;
  if (!item || typeof item !== "object") {
    return {
      valid: false,
      reason: `vocabulary_item_not_object item=${itemPos}`
    };
  }

  // Check required fields
  const requiredFields = ["id", "wordJa", "readingKana", "meaningEn", "collocationJa", "collocationMeaningEn", "exampleJa", "exampleEn"];
  for (const field of requiredFields) {
    const value = String(item[field] || "").trim();
    if (!value) {
      return {
        valid: false,
        reason: `vocabulary_item_missing_field item=${itemPos} field=${field}`
      };
    }
  }

  // Validate wordJa: Japanese text or explicitly supported Latin-script Japanese term only.
  const wordJa = String(item.wordJa || "").trim();
  if (!isAllowedVocabularyWordJa(wordJa)) {
    return {
      valid: false,
      reason: `vocabulary_word_invalid item=${itemPos}`
    };
  }

  // Validate readingKana: must contain kana, not kanji
  if (!isValidReadingKana(item.readingKana)) {
    return {
      valid: false,
      reason: `vocabulary_reading_invalid item=${itemPos}`
    };
  }

  const pronunciations = Array.isArray(item.pronunciations) ? item.pronunciations : [];
  const extractedSegments = extractDistinctLatinSegmentsFromVocabularyItem(item);
  const extractedMap = new Map(extractedSegments.map((seg) => [seg.key, seg.surface]));
  const seenPronunciationSurfaces = new Set();
  const surfaceReadingMap = new Map();

  for (let pIdx = 0; pIdx < pronunciations.length; pIdx += 1) {
    const pronPos = pIdx + 1;
    const plan = pronunciations[pIdx];
    if (!plan || typeof plan !== "object") {
      return {
        valid: false,
        reason: `vocabulary_pronunciation_not_object item=${itemPos} pronunciation=${pronPos}`
      };
    }

    const surface = String(plan.surface || "").trim();
    const reading = String(plan.readingKana || "").trim();
    if (!surface || !reading) {
      return {
        valid: false,
        reason: `vocabulary_pronunciation_missing_field item=${itemPos} pronunciation=${pronPos}`
      };
    }
    if (!containsLatinLetters(surface)) {
      return {
        valid: false,
        reason: `vocabulary_pronunciation_surface_not_latin item=${itemPos} pronunciation=${pronPos}`
      };
    }
    if (!isValidReadingKana(reading)) {
      return {
        valid: false,
        reason: `vocabulary_pronunciation_reading_invalid item=${itemPos} pronunciation=${pronPos}`
      };
    }

    const key = normalizeSegmentForMatching(surface);
    if (!key) {
      return {
        valid: false,
        reason: `vocabulary_pronunciation_surface_unnormalizable item=${itemPos} pronunciation=${pronPos}`
      };
    }

    // Check for conflicting readings: same normalized surface with different reading
    if (surfaceReadingMap.has(key)) {
      const existingReading = surfaceReadingMap.get(key);
      if (existingReading !== reading) {
        return {
          valid: false,
          reason: `vocabulary_pronunciation_conflict item=${itemPos} pronunciation=${pronPos}`
        };
      }
    } else {
      surfaceReadingMap.set(key, reading);
    }

    if (seenPronunciationSurfaces.has(key)) {
      return {
        valid: false,
        reason: `vocabulary_pronunciation_duplicate item=${itemPos} pronunciation=${pronPos}`
      };
    }
    seenPronunciationSurfaces.add(key);

    if (!extractedMap.has(key)) {
      return {
        valid: false,
        reason: `vocabulary_pronunciation_surface_absent item=${itemPos} pronunciation=${pronPos}`
      };
    }
  }

  for (let segIdx = 0; segIdx < extractedSegments.length; segIdx += 1) {
    const segment = extractedSegments[segIdx];
    if (!seenPronunciationSurfaces.has(segment.key)) {
      return {
        valid: false,
        reason: `vocabulary_pronunciation_missing item=${itemPos} segment=${segIdx + 1}`
      };
    }
  }

  // Validate meaningEn: must be English-only
  if (!isEnglishOnlyText(item.meaningEn)) {
    return {
      valid: false,
      reason: `vocabulary_meaning_not_english item=${itemPos}`
    };
  }

  // Validate collocationJa: must be Japanese, single sentence with proper terminal punctuation
  if (!containsJapaneseCharacters(item.collocationJa)) {
    return {
      valid: false,
      reason: `vocabulary_collocation_not_japanese item=${itemPos}`
    };
  }
  if (!isValidJapaneseSentence(item.collocationJa)) {
    return {
      valid: false,
      reason: `vocabulary_collocation_not_single_sentence item=${itemPos}`
    };
  }
  if (detectJapaneseMetaLanguage(item.collocationJa)) {
    return {
      valid: false,
      reason: `vocabulary_collocation_meta_language item=${itemPos}`
    };
  }

  // Validate collocationMeaningEn: must be English-only
  if (!isEnglishOnlyText(item.collocationMeaningEn)) {
    return {
      valid: false,
      reason: `vocabulary_collocation_meaning_not_english item=${itemPos}`
    };
  }

  // Validate exampleJa: must be Japanese, single sentence with proper terminal punctuation, longer than collocation
  if (!containsJapaneseCharacters(item.exampleJa)) {
    return {
      valid: false,
      reason: `vocabulary_example_not_japanese item=${itemPos}`
    };
  }
  if (!isValidJapaneseSentence(item.exampleJa)) {
    return {
      valid: false,
      reason: `vocabulary_example_not_single_sentence item=${itemPos}`
    };
  }
  if (detectJapaneseMetaLanguage(item.exampleJa)) {
    return {
      valid: false,
      reason: `vocabulary_example_meta_language item=${itemPos}`
    };
  }
  if (String(item.exampleJa || "").length <= String(item.collocationJa || "").length) {
    return {
      valid: false,
      reason: `vocabulary_example_not_longer item=${itemPos}`
    };
  }

  // Validate exampleEn: must be English-only, single sentence
  if (!isEnglishOnlyText(item.exampleEn)) {
    return {
      valid: false,
      reason: `vocabulary_example_meaning_not_english item=${itemPos}`
    };
  }
  if (!isSingleSentenceText(item.exampleEn)) {
    return {
      valid: false,
      reason: `vocabulary_example_meaning_not_single_sentence item=${itemPos}`
    };
  }

  return { valid: true };
}

function validateVocabularyDrillItems(items) {
  if (!Array.isArray(items)) {
    return {
      valid: false,
      diagnostics: ["vocabulary_items_not_array"]
    };
  }

  if (items.length === 0) {
    return {
      valid: false,
      diagnostics: ["vocabulary_items_empty"]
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
      diagnostics.push(`vocabulary_item_duplicate_id item=${idx + 1}`);
      return { valid: false, diagnostics };
    }
    seenIds.add(itemId);

    const normalizedWord = normalizeVocabularyTermForComparison(items[idx].wordJa);
    if (seenWords.has(normalizedWord)) {
      diagnostics.push(`vocabulary_word_duplicate item=${idx + 1}`);
      return { valid: false, diagnostics };
    }
    seenWords.add(normalizedWord);

    const normalizedExampleJa = String(items[idx].exampleJa || "").trim().replace(/\s+/g, "");
    if (seenExamplesJa.has(normalizedExampleJa)) {
      diagnostics.push(`vocabulary_example_duplicate item=${idx + 1}`);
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
