"use strict";

/**
 * Vocabulary Drill Prompt Builder
 */

const { VOCABULARY_CORE_ITEM_COUNT } = require("./drillCoreProfiles");

function buildVocabularyGenerationPrompt(context) {
  const source = context && context.source;
  const topic = context && context.topic;
  const learnerLevel = (context && context.learnerLevel) || "intermediate";
  const requiredItemCount = Number(context && context.requiredItemCount);
  const manualTerms = Array.isArray(context && context.manualTerms) ? context.manualTerms : [];

  // Stage 4: the unique core count is stable and never derived from duration.
  // Playback duration is scaled downstream by the deterministic budgeter.
  const itemCount = Number.isFinite(requiredItemCount) && requiredItemCount > 0
    ? Math.floor(requiredItemCount)
    : VOCABULARY_CORE_ITEM_COUNT;

  let sourceInstructions = "";
  if (source === "manual_vocabulary_list") {
    const manualTermLines = manualTerms.map((entry, index) => {
      const term = String(entry && entry.requestedTermJa || "").trim();
      const meaning = String(entry && entry.providedMeaningEn || "").trim();
      if (entry && entry.mode === "requested_concept") {
        return `${index + 1}. concept: ${term}`;
      }
      return meaning
        ? `${index + 1}. ${term} = ${meaning}`
        : `${index + 1}. ${term}`;
    }).join("\n");

    sourceInstructions = `
The user has provided a list of vocabulary items. Some are exact Japanese terms and some are concepts in another language.
- For an exact Japanese term, preserve it exactly as provided
- For a "concept:" entry, produce exactly one natural Japanese vocabulary item that means that concept (the Japanese word may differ from the concept text)
- Enrich each item with reading, meaning, collocation, and example
- Produce exactly one item per requested entry, in the same order; do not add extra items

Items:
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
Target items: exactly ${itemCount}

${sourceInstructions}

Return ONE strict JSON object only (no markdown, no prose, no comments):

{
  "items": [
    {
      "id": "item-1",
      "wordJa": "...",
      "readingKana": "...",
      "pronunciations": [
        {
          "surface": "...",
          "readingKana": "..."
        }
      ],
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
- "wordJa": the vocabulary term (kanji + hiragana or katakana, may include Latin/alphanumeric segments like SNS広告 or GPT-4o活用)
- "readingKana": hiragana or katakana reading ONLY (no kanji, no Latin letters) for the ENTIRE wordJa
- "pronunciations": pronunciation plan array for embedded Latin/alphanumeric segments
  * each entry must have: "surface" and "readingKana"
  * "surface" keeps original display form (e.g., "SNS", "Wi-Fi", "GPT-4o")
  * "readingKana" must be kana-only pronunciation for that exact surface
  * CRITICAL: scan wordJa, collocationJa, AND exampleJa for EVERY Latin/alphanumeric segment
  * For EACH distinct segment found (case-insensitive match after NFKC normalization):
    - Add EXACTLY ONE entry to pronunciations array
    - Example: if "SNS" appears in wordJa, collocationJa, AND exampleJa, add only ONE entry for "SNS"
    - Example: if "GPT-4.1" appears in two items, include pronunciation in BOTH items with identical readingKana
  * DO NOT omit segments from pronunciations array even if they are repeated across items
  * DO NOT skip pronunciations for items 2-7; every item must have complete segment coverage
  * if no segments appear, return an empty array []
- "meaningEn": English translation appropriate for the learner level
- "collocationJa": a natural, commonly-used short Japanese sentence using the word (must be exactly one sentence ending with 。 and shorter than exampleJa)
- "collocationMeaningEn": a single English sentence translating collocationJa
- "exampleJa": a complete, natural Japanese sentence using the word in a real-world context (must be exactly one sentence with 。)
- "exampleEn": a single English sentence translating exampleJa
- Total items: ${itemCount}

CRITICAL linguistic quality requirements:
1. All Japanese text MUST be grammatically correct and linguistically natural
2. Collocations must use common, natural verb-noun combinations (not awkward constructions)
3. Example sentences must sound like something a native speaker would actually say
4. Avoid unnatural verb forms or uncommon grammatical structures
5. Verify semantic accuracy: use the precise word needed for each meaning (e.g., distinguish between related terms like フォロー vs フォロワー, 投稿 vs コメント)
6. Verify that the same word sense is used consistently across collocation and example
7. Each item must be independent - do not include related/synonym words in the same set
8. Do not include example sentences that are too complex or use obscure grammar
9. For each collocation, ask: "Would a native Japanese speaker naturally say this combination in real conversation?"
10. Incomplete or inconsistent pronunciation plans are invalid; ensure full coverage of all Latin/alphanumeric segments

PRONUNCIATION COMPLETENESS CHECKLIST (non-negotiable):
- Every item (item-1 through item-${itemCount}) MUST have pronunciations for ALL Latin/alphanumeric segments
- If "SNS" appears in items 1, 3, and 5, then items 1, 3, and 5 EACH must include {"surface": "SNS", "readingKana": "..."} 
- If "Wi-Fi" appears only in item 2, then only item 2 needs it
- This is a hard requirement; generation will fail and retry if ANY item lacks pronunciation for any segment it contains
- Use consistent readingKana for the same segment across all items

Return ONLY the JSON object. No markdown fences. No explanations.`;
}

module.exports = {
  buildVocabularyGenerationPrompt
};
