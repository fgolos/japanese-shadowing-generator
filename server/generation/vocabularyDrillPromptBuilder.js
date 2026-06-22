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
  * include exactly one entry for every distinct Latin/alphanumeric segment appearing in wordJa, collocationJa, or exampleJa
  * if the same segment appears in multiple items (e.g., "SNS"), include it in each item's pronunciations with the same readingKana
  * if no such segment appears, return an empty array []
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
5. Verify that the same word sense is used consistently across collocation and example
6. Each item must be independent - do not include related/synonym words in the same set
7. Do not include example sentences that are too complex or use obscure grammar
8. Incomplete or inconsistent pronunciation plans are invalid; ensure full coverage of all Latin/alphanumeric segments

Return ONLY the JSON object. No markdown fences. No explanations.`;
}

module.exports = {
  buildVocabularyGenerationPrompt
};
