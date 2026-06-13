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
    "You are generating Pass 1 dialogue material for a canonical Shadowing Marathon podcast drill lesson as STRICT JSON.",
    "Return JSON only. Do not output prose, markdown, code fences, or explanations.",
    "",
    "REQUEST:",
    `- topic: ${topicLine}`,
    grammarLine ? `- grammarFocus: ${grammarLine}` : "- grammarFocus: (none)",
    boundaryLine ? `- learnerBoundary: ${boundaryLine}` : "- learnerBoundary: (none)",
    bannedList.length > 0 ? `- bannedConcepts: ${JSON.stringify(bannedList)}` : "- bannedConcepts: (none)",
    "",
    "OBJECTIVE:",
    "Generate Pass 1 core dialogue material for canonical podcast_drill / shadowing_marathon:",
    "1. 5-10 coherent Japanese dialogue lines centered on the topic.",
    "2. If grammarFocus is provided, use it naturally (not forced) in realistic lines.",
    "3. Lines should be practical everyday Japanese suitable for shadowing.",
    "4. Avoid textbook Japanese, awkward direct translations, and grammar lecture tone.",
    "5. Respect learnerBoundary constraints (e.g. 'keep it polite', 'keep it conversational').",
    "6. Do NOT use any banned concepts.",
    "7. Keep English minimal in final episode design: short instructions/prompts only.",
    "8. Do not design material for removed legacy section patterns.",
    "9. Prepare material for this exact section order:",
    "   setup -> phrase_warmup -> sentence_build -> controlled_variation -> mini_dialogue -> final_natural_pass",
    "10. Final episode contract target is format='podcast_drill' and episode_type='shadowing_marathon'.",
    "11. Material should support: phrase_warmup 6-8 phrase chunks, sentence_build 4-6 sentences, controlled_variation 4-6 Say-style prompt-answer pairs, mini_dialogue 4-8 lines with 3 stages, and listen-only final_natural_pass unless explicit pauses are provided.",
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
    "- Prefer natural Japanese collocations a real speaker would say.",
    "- Respect learnerBoundary and bannedConcepts absolutely.",
    "- Do not produce meta-commentary or explanations.",
    "- Do not include estimatedDurationSec or other legacy fields."
  ].join("\n");

  return prompt;
}

module.exports = {
  buildPodcastDrillPass1Prompt
};
