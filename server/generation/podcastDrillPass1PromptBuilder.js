"use strict";

/**
 * Pass 1 prompt builder for podcast drill core dialogue/scenario generation.
 * Focuses on generating coherent Japanese dialogue material with vocabulary/grammar anchors.
 * Kept separate from legacy shadowing_v1 prompts.
 */

function buildPodcastDrillPass1Prompt(topic, grammarFocus, learnerBoundaryText, bannedConcepts) {
  const topicLine = String(topic || "").trim();
  const grammarLine = grammarFocus ? String(grammarFocus).trim() : null;
  const boundaryLine = learnerBoundaryText ? String(learnerBoundaryText).trim() : null;
  const bannedList = Array.isArray(bannedConcepts) ? bannedConcepts.slice() : [];

  const prompt = [
    "You are generating Pass 1 dialogue material for a podcast drill lesson as STRICT JSON.",
    "Return JSON only. Do not output prose, markdown, code fences, or explanations.",
    "",
    "REQUEST:",
    `- topic: ${topicLine}`,
    grammarLine ? `- grammarFocus: ${grammarLine}` : "- grammarFocus: (none)",
    boundaryLine ? `- learnerBoundary: ${boundaryLine}` : "- learnerBoundary: (none)",
    bannedList.length > 0 ? `- bannedConcepts: ${JSON.stringify(bannedList)}` : "- bannedConcepts: (none)",
    "",
    "OBJECTIVE:",
    "Generate Pass 1 core dialogue material for Japanese podcast drill:",
    "1. 5-10 coherent Japanese dialogue lines centered on the topic.",
    "2. If grammarFocus is provided, each dialogue line should naturally incorporate that grammar construct.",
    "3. Lines should be practical everyday Japanese suitable for learner shadowing practice.",
    "4. Avoid textbook Japanese or awkward direct translations.",
    "5. Respect learnerBoundary constraints (e.g. 'keep it polite', 'keep it conversational').",
    "6. Do NOT use any banned concepts.",
    "",
    "ANCHOR EXTRACTION (automatic):",
    "From the dialogue lines above, extract:",
    "- Vocabulary: 8-15 unique Japanese words/phrases from the dialogue, formatted as simple list.",
    "- Grammar: 3-8 grammar patterns/constructions observed or emphasized in the dialogue.",
    "",
    "OUTPUT JSON SHAPE:",
    JSON.stringify({
      dialogueLines: ["line1 (Japanese only)", "line2 (Japanese only)"],
      anchorVocabulary: ["word1", "phrase2"],
      anchorGrammar: ["grammar1", "grammar2"],
      diagnostics: ["constraint_applied", "note"],
      warnings: ["optional warning"]
    }, null, 2),
    "",
    "CONSTRAINTS:",
    "- dialogueLines: array of 5-10 Japanese sentence strings, no English, no translations.",
    "- Each line should be 5-20 characters (roughly 2-7 words).",
    "- anchorVocabulary: array of 8-15 strings, each a word or short phrase from dialogue.",
    "- anchorGrammar: array of 3-8 strings, each a grammar pattern like '～たり', 'N です', etc.",
    "- diagnostics: optional array of strings explaining any constraints applied.",
    "- warnings: optional array of constraint violations or quality notes.",
    "",
    "STRICT RULES:",
    "- Output valid JSON only.",
    "- All dialogue lines MUST be Japanese only (no English, no romaji).",
    "- All dialogue lines must relate to the topic.",
    "- If grammarFocus is provided, try to incorporate it naturally (not forced).",
    "- Respect learnerBoundary and bannedConcepts absolutely.",
    "- Do not produce meta-commentary or explanations.",
    "- Do not include estimatedDurationSec or other legacy fields."
  ].join("\n");

  return prompt;
}

module.exports = {
  buildPodcastDrillPass1Prompt
};
