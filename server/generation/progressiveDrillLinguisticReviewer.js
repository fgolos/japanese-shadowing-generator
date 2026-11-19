"use strict";

/**
 * Progressive Sentence Drill Linguistic Reviewer
 *
 * Independent, grammar-agnostic review of generated progressive sentence pairs.
 *
 * The deterministic generator validation only proves structural facts (schema,
 * evidence spans actually occur in the sentence, ordering, bounds). It makes NO
 * linguistic claim about whether an arbitrary Japanese grammar target is used
 * correctly. That judgement is delegated entirely to this reviewer, so the
 * application can support any grammar target without a code change, regex,
 * family id, or curated list.
 *
 * The reviewer receives the requested grammarTarget, the learnerLevel, and for
 * every pair its russianMeaning, japaneseSentence, and targetEvidenceSpansJa.
 * It returns structured per-item results consumed by the shared review runner
 * (server/generation/itemReviewPipeline.js).
 */

// Grammar-agnostic checks. None of these names a grammar construction; they are
// the same questions for any target.
const PROGRESSIVE_REVIEW_CHECKS = Object.freeze([
  "requestedGrammarUsedCorrectly",
  "evidenceSpansAccurate",
  "requestedVariantOrNuancePreserved",
  "naturalJapanese",
  "russianMeaningAligned",
  "learnerLevelAppropriate"
]);

function buildProgressiveReviewPrompt(context, items) {
  const grammarTarget = String((context && context.grammarTarget) || "").trim();
  const learnerScope = String((context && context.learnerScope) || "").trim();
  const learnerLevel = String((context && context.learnerLevel) || "intermediate").trim();
  // A scope the learner stated is the only level statement: judge against it, and do
  // not translate it into another level, textbook series or CEFR grade.
  const levelLine = learnerScope
    ? `Learner scope (stated by the learner; authoritative, no other level applies and none may be inferred): ${learnerScope}`
    : `Learner level: ${learnerLevel}`;
  const levelCheck = learnerScope
    ? "true if the sentence stays within the stated learner scope: it uses no grammar or vocabulary the scope excludes (for example from later lessons)"
    : "true if the sentence is appropriate for the learner level";

  const itemsList = Array.isArray(items)
    ? items.map((item, idx) =>
      `${idx + 1}. ID: ${item.id || `ps-pair-${idx + 1}`}\n`
      + `   Russian meaning: ${item.russianMeaning}\n`
      + `   Japanese sentence: ${item.japaneseSentence}\n`
      + `   Evidence spans (must be the exact substrings realizing the grammar target): ${JSON.stringify(Array.isArray(item.targetEvidenceSpansJa) ? item.targetEvidenceSpansJa : [])}`
    ).join("\n")
    : "";

  return `Review progressive-drill sentence pairs for linguistic correctness.

Requested grammar target: ${grammarTarget}
${levelLine}

The grammar target is described in display form. Inflection and morphology may
change the surface text, so the evidence spans do NOT need to equal the display
target literally. Judge whether the requested grammar is genuinely used.

Items to review:
${itemsList}

For each item, respond with a JSON array with one object per item. Each must have:
- "id": the exact item ID
- "valid": true only if every check below is true, false otherwise
- "checks": object with boolean properties:
  - "requestedGrammarUsedCorrectly": true if the japaneseSentence genuinely uses the requested grammar target (not merely contains the display string as a substring)
  - "evidenceSpansAccurate": true if each evidence span is a verbatim substring of the japaneseSentence that realizes the grammar target. Accept the natural morphophonemic/allomorphic realization (e.g. for ～てしまう accept ～でしまった after a voiced stem); do NOT require an extra lexical-stem character beyond the grammar attachment, and do NOT reject a span merely because the surface kana differs from the display form
  - "requestedVariantOrNuancePreserved": true if the specific requested variant/nuance (politeness, ending, particle) is preserved rather than substituted with a different one
  - "naturalJapanese": true if the Japanese is natural and learner-appropriate
  - "russianMeaningAligned": true if the russianMeaning is a natural, accurate Russian translation of the japaneseSentence and is written in Russian only. It is spoken aloud as the cue before the learner repeats the Japanese, so reject a meaning that is awkward, literal to the point of being unnatural, or that conveys a different tense, polarity, condition or nuance than the Japanese
  - "learnerLevelAppropriate": ${levelCheck}
- "reason": string or null; if null, item is valid; if string, a concise explanation of why invalid

Example response format (strict JSON only, no prose):
[
  {
    "id": "ps-pair-1",
    "valid": true,
    "checks": {
      "requestedGrammarUsedCorrectly": true,
      "evidenceSpansAccurate": true,
      "requestedVariantOrNuancePreserved": true,
      "naturalJapanese": true,
      "russianMeaningAligned": true,
      "learnerLevelAppropriate": true
    },
    "reason": null
  }
]

Return ONLY valid JSON. Do not include markdown fences or prose.`;
}

function buildMockProgressiveReviewAllValid(items) {
  return Array.isArray(items)
    ? items.map((item, idx) => ({
      id: item.id || `ps-pair-${idx + 1}`,
      valid: true,
      checks: {
        requestedGrammarUsedCorrectly: true,
        evidenceSpansAccurate: true,
        requestedVariantOrNuancePreserved: true,
        naturalJapanese: true,
        russianMeaningAligned: true,
        learnerLevelAppropriate: true
      },
      reason: null
    }))
    : [];
}

module.exports = {
  PROGRESSIVE_REVIEW_CHECKS,
  buildProgressiveReviewPrompt,
  buildMockProgressiveReviewAllValid
};
