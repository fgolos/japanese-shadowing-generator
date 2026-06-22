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

  const itemsList = Array.isArray(items)
    ? items.map((item, idx) => 
        `${idx + 1}. ID: ${item.id || `item-${idx + 1}`}\n` +
        `   Word: ${item.wordJa}\n` +
        `   Reading: ${item.readingKana}\n` +
        `   Meaning: ${item.meaningEn}\n` +
        `   Collocation: ${item.collocationJa} (${item.collocationMeaningEn})\n` +
        `   Example: ${item.exampleJa} (${item.exampleEn})`
      ).join("\n")
    : "";

  const sourceSpecificChecks = source === "manual_vocabulary_list"
    ? "\n  - \"requestedTermPreserved\": true if the item preserves the requested term exactly"
    : "\n  - \"topicRelevant\": true only if the item is semantically related to the requested topic";
  const sourceSpecificExampleCheck = source === "manual_vocabulary_list"
    ? "      \"requestedTermPreserved\": true"
    : "      \"topicRelevant\": true";

  // For specialized topics, vocabulary may exceed base learner level.
  const topicLower = String(topic || "").toLowerCase();
  const specializedTopics = ["sns", "social media", "advertising", "marketing", "business", "it", "テクノロジー", "ソーシャルメディア", "マーケティング", "ビジネス", "広告"];
  const isSpecializedTopic = specializedTopics.some((token) => topicLower.includes(String(token).toLowerCase()));
  const learnerLevelGuidance = isSpecializedTopic
    ? `For "${topic}" (a specialized topic), vocabulary may be more advanced than typical ${learnerLevel} material. 
Evaluate learnerLevelAppropriate based on: (1) is it natural Japanese for this domain? (2) would a dedicated lesson on this topic justify teaching this term? 
Reject only if vocabulary is wildly inappropriate even for a specialized lesson.`
    : `Vocabulary should be appropriate for learner level ${learnerLevel}.`;

  return `Review vocabulary items for linguistic correctness.

Source: ${source}
Topic: ${topic}
Learner level: ${learnerLevel}
Specialized topic guidance: ${learnerLevelGuidance}

Items to review:
${itemsList}

For each item, respond with a JSON array with one object per item. Each must have:
- "id": the exact item ID
- "valid": true if all aspects are correct, false otherwise
- "checks": object with boolean properties:
  - "readingCorrect": true if reading accurately represents the word
  - "meaningAccurate": true if meaning is accurate and appropriate
  - "collocationNatural": true if collocation is natural Japanese
  - "exampleUsesIntendedSense": true if example uses the intended sense of polysemous words
  - "exampleMeaningAligned": true if English translation matches the Japanese example
  - "naturalJapanese": true if all Japanese is natural
  - "learnerLevelAppropriate": true if vocabulary is appropriate for the learner level (considering topic specialization)${sourceSpecificChecks}
- "reason": string or null; if null, item is valid; if string, explanation of why invalid

Example response format (strict JSON only, no prose):
[
  {
    "id": "item-1",
    "valid": true,
    "checks": {
      "readingCorrect": true,
      "meaningAccurate": true,
      "collocationNatural": true,
      "exampleUsesIntendedSense": true,
      "exampleMeaningAligned": true,
      "naturalJapanese": true,
      "learnerLevelAppropriate": true,
${sourceSpecificExampleCheck}
    },
    "reason": null
  }
]

Return ONLY valid JSON. Do not include markdown fences or prose.`;
}

function buildMockReviewAllValid(items, context) {
  const source = String((context && context.source) || "free_topic").trim().toLowerCase();
  const sourceSpecificChecks = source === "manual_vocabulary_list"
    ? { requestedTermPreserved: true }
    : { topicRelevant: true };

  return Array.isArray(items)
    ? items.map((item) => ({
        id: item.id || `item-${items.indexOf(item) + 1}`,
        valid: true,
        checks: {
          readingCorrect: true,
          meaningAccurate: true,
          collocationNatural: true,
          exampleUsesIntendedSense: true,
          exampleMeaningAligned: true,
          naturalJapanese: true,
          learnerLevelAppropriate: true,
          ...sourceSpecificChecks
        },
        reason: null
      }))
    : [];
}

function buildMockReviewOneInvalid(items, context) {
  const source = String((context && context.source) || "free_topic").trim().toLowerCase();
  const sourceSpecificChecks = source === "manual_vocabulary_list"
    ? { requestedTermPreserved: true }
    : { topicRelevant: true };

  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  return items.map((item, idx) => {
    const isFirstItem = idx === 0;
    return {
      id: item.id || `item-${idx + 1}`,
      valid: !isFirstItem,
      checks: {
        readingCorrect: true,
        meaningAccurate: !isFirstItem,
        collocationNatural: true,
        exampleUsesIntendedSense: true,
        exampleMeaningAligned: !isFirstItem,
        naturalJapanese: true,
        learnerLevelAppropriate: true,
        ...sourceSpecificChecks,
        ...(source === "free_topic" ? { topicRelevant: !isFirstItem } : {})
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
