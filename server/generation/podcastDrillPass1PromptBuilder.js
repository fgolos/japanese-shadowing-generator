"use strict";

const { DIALOGUE_PRACTICE_LINE_RANGE } = require("./drillCoreProfiles");

/**
 * Pass 1 prompt builder for podcast drill core dialogue/scenario generation.
 * Focuses on generating coherent Japanese dialogue material with vocabulary/grammar anchors.
 * Kept separate from episode assembly prompts.
 */

// The number of unique dialogue lines the prompt requests is chosen by the
// content-volume mode (practiceLength: short/normal/long) and resolved by the
// caller. The dialogue content prompt never references a minute duration: the
// selected mode controls how many unique lines are generated, and runtime is an
// observational consequence, not a target.
function resolveContentTargets(requestedLineCount) {
  const count = Number(requestedLineCount);
  if (Number.isFinite(count) && count > 0) {
    return { dialogueLines: `${Math.round(count)}` };
  }
  return { dialogueLines: `${DIALOGUE_PRACTICE_LINE_RANGE.min}-${DIALOGUE_PRACTICE_LINE_RANGE.max}` };
}

function buildPodcastDrillPass1Prompt(topic, grammarFocus, learnerBoundaryText, bannedConcepts, rejectionFeedback, requestedLineCount) {
  const ct = resolveContentTargets(requestedLineCount);
  const topicLine = String(topic || "").trim();
  const grammarLine = grammarFocus ? String(grammarFocus).trim() : null;
  const boundaryLine = learnerBoundaryText ? String(learnerBoundaryText).trim() : null;
  const bannedList = Array.isArray(bannedConcepts) ? bannedConcepts.slice() : [];
  // Reviewer rejection feedback is folded directly into the prompt so the
  // provider sees the correction. Non-array values (e.g. a stray duration) are
  // ignored, keeping the first-attempt prompt byte-identical.
  const feedbackLines = Array.isArray(rejectionFeedback)
    ? rejectionFeedback.map((f) => String(f || "").trim()).filter((f) => f)
    : [];

  const prompt = [
    "You are generating Pass 1 dialogue material for a canonical Dialogue Practice lesson as STRICT JSON.",
    "Return JSON only. Do not output prose, markdown, code fences, or explanations.",
    "",
    "REQUEST:",
    `- topic: ${topicLine}`,
    grammarLine ? `- grammarFocus: ${grammarLine}` : "- grammarFocus: (none)",
    boundaryLine ? `- learnerBoundary: ${boundaryLine}` : "- learnerBoundary: (none)",
    bannedList.length > 0 ? `- bannedConcepts: ${JSON.stringify(bannedList)}` : "- bannedConcepts: (none)",
    `- targetDialogueLines: ${ct.dialogueLines}`,
    "",
    "OBJECTIVE:",
    "Generate Pass 1 core dialogue material for canonical podcast_drill / dialogue_practice:",
    `1. ${ct.dialogueLines} coherent Japanese dialogue lines centered on the topic.`,
    "2. Build one connected conversation with a natural beginning, development, and close.",
    "3. Every line must respond naturally to the previous line; avoid isolated phrases.",
    "4. If grammarFocus is provided, use it naturally (not forced) in realistic lines.",
    "5. Respect learnerBoundary constraints (e.g. 'keep it polite', 'keep it conversational').",
    "6. Do NOT use any banned concepts.",
    "7. Do not include teaching/meta language such as 例文, 文法, 文型, パターン, 練習, 復習, 確認.",
    "8. Each line requires a faithful, idiomatic Russian meaning (russianMeaning) for guided practice. The meaning is spoken aloud before the learner repeats the Japanese.",
    "9. Assign speaker as \"A\" or \"B\" for each line.",
    "10. Final episode contract target is format='podcast_drill' and episode_type='dialogue_practice'.",
    "",
    "OUTPUT JSON SHAPE:",
    JSON.stringify({
      title: "optional short dialogue title",
      scenarioRu: "заселение в гостиницу",
      lines: [
        {
          speaker: "A",
          russianMeaning: "Естественный русский перевод",
          japaneseText: "日本語のせりふ"
        }
      ],
      diagnostics: ["constraint_applied", "note"],
      warnings: ["optional warning"]
    }, null, 2),
    "",
    "CONSTRAINTS:",
    "- scenarioRu: required, one short Russian phrase naming the scene (at most 80 characters and 12 words, one sentence on one line, no Japanese script: write a dish or place name in Russian). It is a technical label, never spoken, not a retelling of the dialogue.",
    `- lines: array of ${ct.dialogueLines} objects with speaker, russianMeaning, japaneseText.`,
    "- speaker must be \"A\" or \"B\" only.",
    "- russianMeaning must be natural Russian (Cyrillic) only, with no Japanese text and no study instructions such as \"repeat after me\".",
    "- russianMeaning must translate exactly what the Japanese speaker says: same meaning, tense, polarity and nuance, with the same tone and degree of respect. Do not add, omit or soften anything.",
    "- Choose the natural Russian register (ты or вы, and the matching tone) from the speakers' relationship and the situation, not from the Japanese verb form. です/ます speech between friends or acquaintances can be ты in Russian, casual speech to a stranger or a superior can still call for вы. Keep each speaker's address to the other consistent through the dialogue.",
    "- Write russianMeaning in Russian only. A name or established term may stay in Latin letters (for example Wi-Fi, IKEA), but never write English words or clauses, for example \"Да, I'll come tomorrow\".",
    "- Short replies are fine: translate a short Japanese reply with an equally short Russian reply, for example \"Да.\" or \"Конечно.\". Do not pad a meaning to make it longer.",
    "- japaneseText must be Japanese only (no English text, no romaji).",
    "- Each line must contain exactly one spoken sentence per language field (do not combine multiple sentences in one line).",
    "- Keep each Japanese line practical and conversational, not overly long.",
    "- diagnostics: optional array of strings explaining any constraints applied.",
    "- warnings: optional array of constraint violations or quality notes.",
    "",
    "STRICT RULES:",
    "- Output valid JSON only.",
    "- All japaneseText lines MUST be Japanese only (no English, no romaji).",
    "- All russianMeaning lines MUST be Russian only.",
    "- Conversation must remain coherent from first to last line.",
    "- If grammarFocus is provided, try to incorporate it naturally (not forced).",
    "- Prefer natural Japanese collocations a real speaker would say.",
    "- Respect learnerBoundary and bannedConcepts absolutely.",
    "- Alternate speakers naturally, but occasional consecutive turns are allowed when conversationally justified.",
    "- Avoid duplicate Japanese lines.",
    "- Do not end the dialogue on an unanswered question.",
    "- Do not produce meta-commentary or explanations.",
    "- Do not include estimatedDurationSec or other legacy fields."
  ].join("\n");

  if (feedbackLines.length === 0) {
    return prompt;
  }

  return [
    prompt,
    "",
    "A previous attempt was rejected. Write a new dialogue that fixes these issues:",
    ...feedbackLines.map((line) => `- ${line}`)
  ].join("\n");
}

module.exports = {
  buildPodcastDrillPass1Prompt
};
