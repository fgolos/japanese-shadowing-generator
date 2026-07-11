"use strict";

/**
 * Vocabulary Drill Linguistic Reviewer
 * 
 * Handles AI-assisted review of vocabulary items.
 * Checks: reading accuracy, meaning accuracy, collocation naturalness,
 * example sentence correctness, and learner level appropriateness.
 */

function buildVocabularyReviewPrompt(context, items) {
  const learnerLevel = (context && context.learnerLevel) || "intermediate";
  const source = (context && context.source) || "free_topic";
  const topic = (context && context.topic) || "general";
  const isManual = String(source).trim().toLowerCase() === "manual_vocabulary_list";
  const requestedItems = Array.isArray(context && context.requestedItems) ? context.requestedItems : [];

  const itemsList = Array.isArray(items)
    ? items.map((item, idx) => {
      const requested = requestedItems[idx] || {};
      const requestLine = isManual
        ? `\n   Requested value: ${requested.requestedValue == null ? "" : requested.requestedValue}`
          + `\n   Request mode: ${requested.mode || "exact_term"}`
        : "";
      return `${idx + 1}. ID: ${item.id || `item-${idx + 1}`}${requestLine}\n`
        + `   Word: ${item.wordJa}\n`
        + `   Full reading: ${item.readingKana}\n`
        + `   Pronunciations: ${JSON.stringify(Array.isArray(item.pronunciations) ? item.pronunciations : [])}\n`
        + `   Meaning: ${item.meaningEn}\n`
        + `   Collocation: ${item.collocationJa} (${item.collocationMeaningEn})\n`
        + `   Example: ${item.exampleJa} (${item.exampleEn})`;
    }).join("\n")
    : "";

  // Manual-list items carry an explicit per-item request mode. Each item must be
  // judged with exactly the check matching its mode — exact_term items with
  // exactTermPreserved, requested_concept items with requestedConceptAligned. The
  // other mode's check must NOT be emitted for that item.
  const sourceSpecificChecks = isManual
    ? "\n  For an item whose Request mode is \"exact_term\":"
      + "\n  - \"exactTermPreserved\": true only if wordJa reproduces the Requested value's Japanese lexical form byte-for-byte"
      + "\n  For an item whose Request mode is \"requested_concept\":"
      + "\n  - \"requestedConceptAligned\": true only if wordJa is a single natural Japanese word whose meaning matches the Requested value concept"
    : "\n  - \"topicRelevant\": true only if the item is semantically related to the requested topic";

  // The example response is built from real objects and serialized with
  // JSON.stringify so it is ALWAYS strict, parseable JSON with no inline
  // comments. For a manual list, two separate valid examples are shown: one
  // exact_term item carrying exactTermPreserved and one requested_concept item
  // carrying requestedConceptAligned. The other mode's check never appears on an
  // item.
  const commonExampleChecks = {
    fullReadingCorrect: true,
    latinPronunciationsCorrect: true,
    pronunciationsConsistent: true,
    meaningAccurate: true,
    collocationNatural: true,
    exampleUsesIntendedSense: true,
    exampleMeaningAligned: true,
    naturalJapanese: true,
    learnerLevelAppropriate: true
  };
  const exampleResponse = isManual
    ? [
      {
        id: "item-1",
        valid: true,
        checks: Object.assign({}, commonExampleChecks, { exactTermPreserved: true }),
        reason: null
      },
      {
        id: "item-2",
        valid: true,
        checks: Object.assign({}, commonExampleChecks, { requestedConceptAligned: true }),
        reason: null
      }
    ]
    : [
      {
        id: "item-1",
        valid: true,
        checks: Object.assign({}, commonExampleChecks, { topicRelevant: true }),
        reason: null
      }
    ];
  const exampleJson = JSON.stringify(exampleResponse, null, 2);

  return `Review vocabulary items for linguistic correctness.

Source: ${source}
Topic: ${topic}
Learner level: ${learnerLevel}

Items to review:
${itemsList}

For each item, respond with a JSON array with one object per item. Each must have:
- "id": the exact item ID
- "valid": true if all aspects are correct, false otherwise
- "checks": object with boolean properties:
  - "fullReadingCorrect": true if readingKana accurately represents the full wordJa
  - "latinPronunciationsCorrect": true if each pronunciations entry has correct kana for its surface
  - "pronunciationsConsistent": true if pronunciation entries are consistent with usage in wordJa/collocationJa/exampleJa
  - "meaningAccurate": true if meaning is accurate and appropriate
  - "collocationNatural": true if collocation is natural Japanese
  - "exampleUsesIntendedSense": true if example uses the intended sense of polysemous words
  - "exampleMeaningAligned": true if English translation matches the Japanese example
  - "naturalJapanese": true if all Japanese is natural
  - "learnerLevelAppropriate": true if vocabulary is appropriate for the learner level (considering topic specialization)${sourceSpecificChecks}
- "reason": string or null; if null, item is valid; if string, explanation of why invalid

Example response format (strict JSON only, no prose):
${exampleJson}

Return ONLY valid JSON. Do not include markdown fences or prose.`;
}

// Build the mode-specific check object for a manual-list item, or the topical
// check object for a free-topic item. The irrelevant mode-specific check is
// never included.
function buildSourceSpecificChecks(source, mode, value) {
  if (String(source).trim().toLowerCase() !== "manual_vocabulary_list") {
    return { topicRelevant: value };
  }
  return mode === "requested_concept"
    ? { requestedConceptAligned: value }
    : { exactTermPreserved: value };
}

function buildMockReviewAllValid(items, context) {
  const source = String((context && context.source) || "free_topic").trim().toLowerCase();
  const itemModes = Array.isArray(context && context.itemModes) ? context.itemModes : [];

  return Array.isArray(items)
    ? items.map((item, idx) => ({
        id: item.id || `item-${idx + 1}`,
        valid: true,
        checks: {
          fullReadingCorrect: true,
          latinPronunciationsCorrect: true,
          pronunciationsConsistent: true,
          meaningAccurate: true,
          collocationNatural: true,
          exampleUsesIntendedSense: true,
          exampleMeaningAligned: true,
          naturalJapanese: true,
          learnerLevelAppropriate: true,
          ...buildSourceSpecificChecks(source, itemModes[idx], true)
        },
        reason: null
      }))
    : [];
}

function buildMockReviewOneInvalid(items, context) {
  const source = String((context && context.source) || "free_topic").trim().toLowerCase();
  const itemModes = Array.isArray(context && context.itemModes) ? context.itemModes : [];

  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  return items.map((item, idx) => {
    const isFirstItem = idx === 0;
    return {
      id: item.id || `item-${idx + 1}`,
      valid: !isFirstItem,
      checks: {
        fullReadingCorrect: true,
        latinPronunciationsCorrect: true,
        pronunciationsConsistent: true,
        meaningAccurate: !isFirstItem,
        collocationNatural: true,
        exampleUsesIntendedSense: true,
        exampleMeaningAligned: !isFirstItem,
        naturalJapanese: true,
        learnerLevelAppropriate: true,
        ...buildSourceSpecificChecks(source, itemModes[idx], !isFirstItem)
      },
      reason: isFirstItem ? "meaning does not match the vocabulary item" : null
    };
  });
}

function buildMockReviewMalformed() {
  return { invalid: "not an array" };
}

module.exports = {
  buildVocabularyReviewPrompt,
  buildMockReviewAllValid,
  buildMockReviewOneInvalid,
  buildMockReviewMalformed
};
