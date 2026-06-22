"use strict";

const { detectJapaneseMetaLanguage } = require("./progressiveSentencePolicy");

function normalizeSentence(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function pickFirstNonEmptyString(obj, keys) {
  const source = obj && typeof obj === "object" ? obj : {};
  const keyList = Array.isArray(keys) ? keys : [];
  for (const key of keyList) {
    const value = String(source && source[key] || "").trim();
    if (value) {
      return value;
    }
  }
  return "";
}

function resolveProviderItemsArray(parsed) {
  const source = parsed && typeof parsed === "object" ? parsed : null;
  if (!source) {
    return null;
  }

  if (Array.isArray(source.items)) {
    return source.items;
  }
  if (Array.isArray(source.drillItems)) {
    return source.drillItems;
  }
  if (Array.isArray(source.transformationItems)) {
    return source.transformationItems;
  }
  if (Array.isArray(source.drill_items)) {
    return source.drill_items;
  }

  if (source.drill && typeof source.drill === "object") {
    const nested = source.drill;
    if (Array.isArray(nested.items)) {
      return nested.items;
    }
    if (Array.isArray(nested.transformationItems)) {
      return nested.transformationItems;
    }
  }

  return null;
}

function validateTransformationDrillOutputShape(parsed) {
  if (!parsed || typeof parsed !== "object") {
    return { valid: false, reason: "root must be an object" };
  }

  const items = resolveProviderItemsArray(parsed);
  if (!Array.isArray(items) || items.length === 0) {
    return { valid: false, reason: "items must be a non-empty array" };
  }

  const normalizedItems = [];
  for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
    const item = items[itemIndex];
    const englishMeaning = pickFirstNonEmptyString(item, [
      "englishMeaning",
      "english",
      "meaningEnglish",
      "meaning_en"
    ]);
    const sourcePromptJa = pickFirstNonEmptyString(item, [
      "sourcePromptJa",
      "sourceJapanese",
      "sourceJa",
      "promptJapanese",
      "promptJa",
      "source_sentence_ja",
      "source"
    ]);
    const answerJa = pickFirstNonEmptyString(item, [
      "answerJa",
      "answerJapanese",
      "targetJapanese",
      "targetJa",
      "plainJapanese",
      "answer_sentence_ja",
      "answer"
    ]);

    if (!englishMeaning || !sourcePromptJa || !answerJa) {
      return {
        valid: false,
        reason: `items[${itemIndex}] must include englishMeaning, sourcePromptJa, and answerJa`
      };
    }

    normalizedItems.push({
      id: String(item && item.id || "").trim() || `item-${normalizedItems.length + 1}`,
      englishMeaning,
      sourcePromptJa,
      answerJa
    });
  }

  // Reject duplicate generated item IDs
  const seenIds = new Set();
  for (const item of normalizedItems) {
    if (seenIds.has(item.id)) {
      return {
        valid: false,
        reason: `duplicate item id: ${item.id}`
      };
    }
    seenIds.add(item.id);
  }

  return {
    valid: true,
    items: normalizedItems
  };
}

function containsJapaneseCharacters(text) {
  return /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(String(text || ""));
}

function containsLatinLetters(text) {
  return /[A-Za-z]/.test(String(text || ""));
}

function countTerminalPunctuation(text) {
  const matches = String(text || "").match(/[гЂ‚пјЃпјџ.!?]/g);
  return matches ? matches.length : 0;
}

function isSingleSentenceText(text) {
  const sentence = normalizeSentence(text);
  if (!sentence || /[\n\r]/.test(sentence)) {
    return false;
  }
  return countTerminalPunctuation(sentence) <= 1;
}

function normalizeFormName(value) {
  return String(value || "").trim().toLowerCase();
}

function normalizeForSuffix(value) {
  return normalizeSentence(value).replace(/[。！？.!?]+$/u, "");
}



function validateItemAgainstObjective(item, analysis) {
  const sourcePromptJa = normalizeSentence(item && item.sourcePromptJa);
  const answerJa = normalizeSentence(item && item.answerJa);
  const englishMeaning = normalizeSentence(item && item.englishMeaning);
  const objective = analysis && analysis.objective && typeof analysis.objective === "object"
    ? analysis.objective
    : {};
  const fromForm = normalizeFormName(objective.fromForm);
  const toForm = normalizeFormName(objective.toForm);

  if (sourcePromptJa === answerJa) {
    return "sourcePromptJa and answerJa must differ";
  }

  if (!isSingleSentenceText(sourcePromptJa) || !isSingleSentenceText(answerJa)) {
    return "sourcePromptJa and answerJa must each be one sentence";
  }

  if (containsJapaneseCharacters(englishMeaning) || !containsLatinLetters(englishMeaning)) {
    return "englishMeaning must be English-only";
  }

  if (!containsJapaneseCharacters(sourcePromptJa) || containsLatinLetters(sourcePromptJa)) {
    return "sourcePromptJa must be Japanese-only";
  }

  if (!containsJapaneseCharacters(answerJa) || containsLatinLetters(answerJa)) {
    return "answerJa must be Japanese-only";
  }

  const sourceMeta = detectJapaneseMetaLanguage(sourcePromptJa);
  if (sourceMeta) {
    return `sourcePromptJa must not include Japanese grammar-meta language (${sourceMeta})`;
  }
  const answerMeta = detectJapaneseMetaLanguage(answerJa);
  if (answerMeta) {
    return `answerJa must not include Japanese grammar-meta language (${answerMeta})`;
  }

  // Check for genuinely unambiguous invalid forms (morphologically impossible)
  const answerNormalized = normalizeForSuffix(answerJa);
  if (/くじゃなかった$|くじゃない$/.test(answerNormalized)) {
    return "answer uses invalid i-adjective negative family";
  }

  if (fromForm.includes("polite") || fromForm.includes("丁寧") || fromForm.includes("ます")) {
    if (!/です|でした|ます|ました|ません|ませんでした/.test(normalizeForSuffix(sourcePromptJa))) {
      return "sourcePromptJa must use required source form";
    }
  }

  if (toForm.includes("plain") || toForm.includes("普通") || toForm.includes("辞書")) {
    if (/です|でした|ます|ました|ません|ませんでした/.test(normalizeForSuffix(answerJa))) {
      return "answerJa must use required target form";
    }
  }

  return "";
}

function validateTransformationDrillItems(items, analysis, requiredCount) {
  const normalized = Array.isArray(items) ? items : [];
  const seenPair = new Set();
  const seenAnswer = new Set();
  const selected = [];
  const diagnostics = [];

  for (let index = 0; index < normalized.length; index += 1) {
    const item = normalized[index] || {};
    const normalizedItem = {
      id: String(item.id || `item-${index + 1}`).trim() || `item-${index + 1}`,
      englishMeaning: normalizeSentence(item.englishMeaning),
      sourcePromptJa: normalizeSentence(item.sourcePromptJa),
      answerJa: normalizeSentence(item.answerJa)
    };

    const itemError = validateItemAgainstObjective(normalizedItem, analysis);
    if (itemError) {
      diagnostics.push(`items[${index}] ${itemError}`);
      continue;
    }

    const pairKey = `${normalizedItem.sourcePromptJa}::${normalizedItem.answerJa}`;
    if (seenPair.has(pairKey)) {
      diagnostics.push(`items[${index}] duplicate source/answer pair`);
      continue;
    }

    if (seenAnswer.has(normalizedItem.answerJa)) {
      diagnostics.push(`items[${index}] duplicate answerJa`);
      continue;
    }

    seenPair.add(pairKey);
    seenAnswer.add(normalizedItem.answerJa);
    selected.push(normalizedItem);
  }

  if (selected.length < requiredCount) {
    return {
      ok: false,
      diagnostics: [
        `insufficient unique valid items: required=${requiredCount}, available=${selected.length}`,
        ...diagnostics
      ]
    };
  }

  return {
    ok: true,
    items: selected.slice(0, requiredCount),
    diagnostics
  };
}

module.exports = {
  validateTransformationDrillOutputShape,
  validateTransformationDrillItems
};
