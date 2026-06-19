"use strict";

/**
 * Vocabulary Drill Prompt Builder
 */

function buildVocabularyGenerationPrompt(context) {
  const source = context && context.source;
  const topic = context && context.topic;
  const learnerLevel = (context && context.learnerLevel) || "intermediate";
  const targetDurationSec = (context && context.targetDurationSec) || 300;
  const requiredItemCount = Number(context && context.requiredItemCount);
  const manualTerms = Array.isArray(context && context.manualTerms) ? context.manualTerms : [];

  let itemCount = Number.isFinite(requiredItemCount) && requiredItemCount > 0
    ? Math.floor(requiredItemCount)
    : 7;
  if (!Number.isFinite(requiredItemCount) || requiredItemCount <= 0) {
    if (targetDurationSec <= 180) itemCount = 4;
    if (targetDurationSec >= 420) itemCount = 10;
  }

  let sourceInstructions = "";
  if (source === "manual_vocabulary_list") {
    const manualTermLines = manualTerms.map((entry, index) => {
      const term = String(entry && entry.requestedTermJa || "").trim();
      const meaning = String(entry && entry.providedMeaningEn || "").trim();
      return meaning
        ? `${index + 1}. ${term} = ${meaning}`
        : `${index + 1}. ${term}`;
    }).join("\n");

    sourceInstructions = `
The user has provided a manual list of Japanese terms to study.
- Preserve each requested term exactly as provided
- Enrich each term with reading, meaning, collocation, and example
- If a user-provided English meaning is given, use it unless it is clearly inaccurate
- Do not add extra terms; generate exactly one item per requested term

Manual terms:
${manualTermLines}`;
  } else {
    const topicPhrase = topic ? `the topic of "${topic}"` : "general learner needs";
    sourceInstructions = `
Topic: ${topicPhrase}

Generate vocabulary items that are DIRECTLY RELEVANT to this topic.
- Every vocabulary item MUST relate to the topic, NOT to a different domain or context
- Choose high-frequency, practical vocabulary that a learner would use when discussing this topic
- Avoid vocabulary from unrelated domains (e.g., avoid work/job vocabulary for "weekend routine")
- Avoid obscure specialist vocabulary unless the topic specifically requires it
- Avoid duplicate words and near-synonyms
- Example contexts and meanings must reinforce the topic, not introduce unrelated domains`;
  }

  return `Generate vocabulary drill items for Japanese language study.

Learner level: ${learnerLevel}
Target items: approximately ${itemCount} for a ${targetDurationSec}-second episode

${sourceInstructions}

Return ONE strict JSON object only (no markdown, no prose, no comments):

{
  "title": "...",
  "focusEn": "...",
  "focusJa": "...",
  "items": [
    {
      "id": "item-1",
      "wordJa": "...",
      "readingKana": "...",
      "meaningEn": "...",
      "collocationJa": "...",
      "collocationMeaningEn": "...",
      "exampleJa": "...",
      "exampleEn": "..."
    }
  ]
}

Rules:
- "id": use item-1, item-2, etc.
- "wordJa": the vocabulary term (kanji + hiragana or katakana)
- "readingKana": hiragana or katakana reading ONLY (no kanji)
- "meaningEn": English translation appropriate for the learner level
- "collocationJa": a natural short Japanese sentence using the word (must be exactly one sentence ending with 。 and shorter than exampleJa)
- "collocationMeaningEn": a single English sentence translating collocationJa
- "exampleJa": a complete Japanese sentence using the word (must be exactly one sentence with 。)
- "exampleEn": a single English sentence translating exampleJa
- All Japanese text must be natural and appropriate for the learner level
- Do not include example sentences that use different senses of polysemous words
- Total items: ${itemCount}

Return ONLY the JSON object. No markdown fences. No explanations.`;
}

module.exports = {
  buildVocabularyGenerationPrompt
};
