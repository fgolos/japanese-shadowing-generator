"use strict";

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

function isEnglishOnlyText(text) {
  const normalized = String(text || "").trim();
  if (!normalized) {
    return false;
  }
  // Allow letters, numbers, common punctuation, spaces
  return /^[A-Za-z0-9\s\-',.:;!?()\/&]+$/.test(normalized);
}

function isValidReadingKana(text) {
  const normalized = String(text || "").trim();
  if (!normalized) {
    return false;
  }
  // Reading should contain kana but NOT kanji
  if (!containsKana(normalized)) {
    return false;
  }
  if (containsKanji(normalized)) {
    return false;
  }
  return true;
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

  // Validate wordJa: must contain Japanese, or Latin-script Japanese term with pronunciation
  const wordJa = String(item.wordJa || "").trim();
  if (!containsJapaneseCharacters(wordJa) && !containsLatinLetters(wordJa)) {
    return {
      valid: false,
      reason: `items[${index}] wordJa must contain Japanese characters or Latin-script Japanese terms`
    };
  }

  // Validate readingKana: must contain kana, not kanji
  if (!isValidReadingKana(item.readingKana)) {
    return {
      valid: false,
      reason: `items[${index}] readingKana must contain kana only, no kanji`
    };
  }

  // Validate meaningEn: must be English-only
  if (!isEnglishOnlyText(item.meaningEn)) {
    return {
      valid: false,
      reason: `items[${index}] meaningEn must be English only`
    };
  }

  // Validate collocationJa: must be Japanese, single sentence
  if (!containsJapaneseCharacters(item.collocationJa)) {
    return {
      valid: false,
      reason: `items[${index}] collocationJa must contain Japanese characters`
    };
  }
  if (!isSingleSentenceText(item.collocationJa)) {
    return {
      valid: false,
      reason: `items[${index}] collocationJa must be a single sentence`
    };
  }

  // Validate collocationMeaningEn: must be English-only
  if (!isEnglishOnlyText(item.collocationMeaningEn)) {
    return {
      valid: false,
      reason: `items[${index}] collocationMeaningEn must be English only`
    };
  }

  // Validate exampleJa: must be Japanese, single sentence, longer than collocation
  if (!containsJapaneseCharacters(item.exampleJa)) {
    return {
      valid: false,
      reason: `items[${index}] exampleJa must contain Japanese characters`
    };
  }
  if (!isSingleSentenceText(item.exampleJa)) {
    return {
      valid: false,
      reason: `items[${index}] exampleJa must be a single sentence`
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
      diagnostics: ["items must be an array"]
    };
  }

  if (items.length === 0) {
    return {
      valid: false,
      diagnostics: ["items must not be empty"]
    };
  }

  const diagnostics = [];
  const seenIds = new Set();
  const seenWords = new Set();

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

    const normalizedWord = String(items[idx].wordJa || "").trim();
    if (seenWords.has(normalizedWord)) {
      diagnostics.push(`duplicate normalized wordJa: ${normalizedWord}`);
      return { valid: false, diagnostics };
    }
    seenWords.add(normalizedWord);
  }

  return {
    valid: true,
    items: items.map((item, idx) => ({
      id: String(item.id || `item-${idx + 1}`).trim(),
      wordJa: String(item.wordJa || "").trim(),
      readingKana: String(item.readingKana || "").trim(),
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
