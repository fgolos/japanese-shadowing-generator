"use strict";

/**
 * Pass 1 prompt builder for podcast drill core dialogue/scenario generation.
 * Focuses on generating coherent Japanese dialogue material with vocabulary/grammar anchors.
 * Kept separate from episode assembly prompts.
 */

function resolveContentTargets(targetDurationSec) {
  const sec = Number.isFinite(targetDurationSec) ? targetDurationSec : 300;
  if (sec <= 180) {
    return { dialogueLines: "6-8" };
  }
  if (sec <= 300) {
    return { dialogueLines: "8-10" };
  }
  return { dialogueLines: "10-12" };
}

function buildPodcastDrillPass1Prompt(topic, grammarFocus, learnerBoundaryText, bannedConcepts, targetDurationSec) {
  const ct = resolveContentTargets(targetDurationSec);
  const topicLine = String(topic || "").trim();
  const grammarLine = grammarFocus ? String(grammarFocus).trim() : null;
  const boundaryLine = learnerBoundaryText ? String(learnerBoundaryText).trim() : null;
  const bannedList = Array.isArray(bannedConcepts) ? bannedConcepts.slice() : [];

  const prompt = [
    // genericity-check: allow -- infrastructure literal per genericity policy
    "You are generating Pass 1 dialogue material for a canonical Dialogue Practice lesson as STRICT JSON.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Return JSON only. Do not output prose, markdown, code fences, or explanations.",
    "",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "REQUEST:",
    `- topic: ${topicLine}`,
    grammarLine ? `- grammarFocus: ${grammarLine}` : "- grammarFocus: (none)",
    boundaryLine ? `- learnerBoundary: ${boundaryLine}` : "- learnerBoundary: (none)",
    bannedList.length > 0 ? `- bannedConcepts: ${JSON.stringify(bannedList)}` : "- bannedConcepts: (none)",
    `- targetDialogueLines: ${ct.dialogueLines}`,
    "",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "OBJECTIVE:",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Generate Pass 1 core dialogue material for canonical podcast_drill / dialogue_practice:",
    `1. ${ct.dialogueLines} coherent Japanese dialogue lines centered on the topic.`,
    // genericity-check: allow -- infrastructure literal per genericity policy
    "2. Build one connected conversation with a natural beginning, development, and close.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "3. Every line must respond naturally to the previous line; avoid isolated phrases.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "4. If grammarFocus is provided, use it naturally (not forced) in realistic lines.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "5. Respect learnerBoundary constraints (e.g. 'keep it polite', 'keep it conversational').",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "6. Do NOT use any banned concepts.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "7. Do not include teaching/meta language such as дѕ‹ж–‡, ж–‡жі•, ж–‡ећ‹, гѓ‘г‚їгѓјгѓі, з·ґзї’, еѕ©зї’, зўєиЄЌ.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "8. Each line requires a natural English meaning for guided practice.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "9. Assign speaker as \"A\" or \"B\" for each line.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "10. Final episode contract target is format='podcast_drill' and episode_type='dialogue_practice'.",
    "",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "OUTPUT JSON SHAPE:",
    JSON.stringify({
      title: "optional short dialogue title",
      scenarioEn: "checking into a hotel",
      scenarioJa: "гѓ›гѓ†гѓ«гЃ§гѓЃг‚§гѓѓг‚Їг‚¤гѓігЃ™г‚‹дјљи©±",
      lines: [
        {
          speaker: "A",
          englishMeaning: "Natural English meaning",
          japaneseText: "ж—Ґжњ¬иЄћгЃ®гЃ›г‚ЉгЃµ"
        }
      ],
      diagnostics: ["constraint_applied", "note"],
      // genericity-check: allow -- infrastructure literal per genericity policy
      warnings: ["optional warning"]
    }, null, 2),
    "",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "CONSTRAINTS:",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- scenarioEn: required concise English scenario phrase (not a full instructional paragraph).",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- scenarioJa: required concise Japanese scenario phrase (not a full instructional paragraph and no teaching/meta language).",
    `- lines: array of ${ct.dialogueLines} objects with speaker, englishMeaning, japaneseText.`,
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- speaker must be \"A\" or \"B\" only.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- englishMeaning must be English only (no Japanese text).",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- japaneseText must be Japanese only (no English text, no romaji).",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Each line must contain exactly one spoken sentence per language field (do not combine multiple sentences in one line).",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Keep each Japanese line practical and conversational, not overly long.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- diagnostics: optional array of strings explaining any constraints applied.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- warnings: optional array of constraint violations or quality notes.",
    "",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "STRICT RULES:",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Output valid JSON only.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- All japaneseText lines MUST be Japanese only (no English, no romaji).",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- All englishMeaning lines MUST be English only.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Conversation must remain coherent from first to last line.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- If grammarFocus is provided, try to incorporate it naturally (not forced).",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Prefer natural Japanese collocations a real speaker would say.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Respect learnerBoundary and bannedConcepts absolutely.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Alternate speakers naturally, but occasional consecutive turns are allowed when conversationally justified.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Avoid duplicate Japanese lines.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Do not end the dialogue on an unanswered question.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Do not produce meta-commentary or explanations.",
    "- Do not include estimatedDurationSec or other legacy fields."
  ].join("\n");

  return prompt;
}

module.exports = {
  buildPodcastDrillPass1Prompt
};
