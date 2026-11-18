"use strict";

/**
 * Dialogue Practice Linguistic Reviewer
 *
 * Independent, grammar-agnostic review of generated dialogue-practice lines.
 *
 * The deterministic structured validator only proves structural facts (schema,
 * language separation, single-sentence lines, speaker switching, no duplicate
 * lines, no unanswered final question). It makes no linguistic claim about
 * whether each line is natural Japanese, whether the Russian meaning aligns,
 * whether a reply coheres with the previous line, or whether the conversation
 * reads as a natural arc. Those judgements are delegated entirely to this
 * reviewer, so the application can support any topic or grammar focus without a
 * code change, registry, or hardcoded fix.
 *
 * The reviewer returns structured per-line results consumed by the shared
 * review runner (server/generation/itemReviewPipeline.js). It cannot rewrite
 * dialogue content: the runner only accepts {id, valid, checks, reason} and
 * rejects any content fields.
 */

// Grammar-agnostic, topic-agnostic checks. None of these names a specific
// grammar construction or topic; they are the same questions for any line.
const DIALOGUE_REVIEW_CHECKS = Object.freeze([
  "naturalJapanese",
  "russianMeaningAligned",
  "coherentResponseToPrevious",
  "registerConsistent",
  "speakerConsistent",
  "learnerBoundaryRespected",
  "grammarFocusUsedNaturally",
  "noTeachingOrMetaLanguage",
  "notDuplicateOrNearDuplicate",
  "supportsNaturalConversationArc",
  "doesNotLeaveConversationUnresolved"
]);

// Fixed, code-authored explanation of each check, sent back to the generator when a
// line fails it. The reviewer's own prose is never used for this: the generator
// only ever sees these sentences, the line position and its own rejected text.
const DIALOGUE_CHECK_REPAIR_HINTS = Object.freeze({
  naturalJapanese: "the Japanese must be natural, idiomatic speech a native speaker would really say",
  russianMeaningAligned: "the Russian meaning must faithfully and idiomatically translate the Japanese line, with the same meaning, tense, polarity, nuance and degree of respect, in a natural Russian register (ты or вы) that fits the speakers' relationship",
  coherentResponseToPrevious: "the line must be a sensible reply to, or continuation of, the previous line",
  registerConsistent: "keep the politeness level consistent with the rest of the conversation",
  speakerConsistent: "keep this speaker's voice and stance consistent",
  learnerBoundaryRespected: "stay within the learner boundary and avoid banned concepts",
  grammarFocusUsedNaturally: "if the grammar focus appears in this line it must be used correctly and naturally, not forced",
  noTeachingOrMetaLanguage: "no teaching or meta commentary, only things the speakers would say",
  notDuplicateOrNearDuplicate: "do not repeat what another line already says",
  supportsNaturalConversationArc: "the line must fit a natural opening, development and close",
  doesNotLeaveConversationUnresolved: "the conversation must not end on an unanswered question"
});

// Fields that describe dialogue content. The reviewer must never return these;
// it judges content, it does not author it.
const DIALOGUE_REVIEW_FORBIDDEN_FIELDS = Object.freeze([
  "speaker",
  "russianMeaning",
  "japaneseText"
]);

function buildDialogueReviewPrompt(context, items) {
  const ctx = context && typeof context === "object" ? context : {};
  const grammarFocus = String(ctx.grammarFocus || "").trim();
  const learnerBoundaryText = String(ctx.learnerBoundaryText || "").trim();
  const bannedConcepts = Array.isArray(ctx.bannedConcepts)
    ? ctx.bannedConcepts.map((c) => String(c || "").trim()).filter((c) => c)
    : [];

  const itemsList = Array.isArray(items)
    ? items.map((item, idx) => {
      const position = item.isFinalLine
        ? "final line"
        : (item.isFirstLine ? "opening line" : "middle line");
      const previous = item.previousJapaneseText
        ? item.previousJapaneseText
        : "(none; this is the opening line)";
      const previousSpeaker = item.previousSpeaker ? `${item.previousSpeaker}: ` : "";
      return `${idx + 1}. ID: ${item.id || `dl-line-${idx + 1}`}\n`
        + `   Position: ${position}\n`
        + `   Speaker: ${item.speaker}\n`
        + `   Previous line (Japanese): ${item.previousJapaneseText ? previousSpeaker : ""}${previous}\n`
        + `   Russian meaning: ${item.russianMeaning}\n`
        + `   Japanese text: ${item.japaneseText}`;
    }).join("\n")
    : "";

  const lines = [
    "Review dialogue-practice lines for linguistic correctness and conversational coherence.",
    "",
    `Grammar focus (optional): ${grammarFocus || "(none provided)"}`,
    `Learner boundary (optional): ${learnerBoundaryText || "(none provided)"}`,
    `Banned concepts: ${bannedConcepts.length > 0 ? JSON.stringify(bannedConcepts) : "(none)"}`
  ];

  // Deliberately no rejection feedback from earlier attempts: this candidate is a
  // fresh sample, so line numbers from another one would mislead the judge and
  // prime it to look for the old problems. Every candidate is judged on its own.
  lines.push("");
  lines.push("Lines are given in conversation order. Judge each line in the context of the");
  lines.push("whole conversation (opening, development, and close).");
  lines.push("A line may follow a line spoken by the same speaker; the speaker of the previous line is shown.");
  lines.push("");
  lines.push("Items to review:");
  lines.push(itemsList);
  lines.push("");
  lines.push("For each item, respond with a JSON array with one object per item. Each must have:");
  lines.push("- \"id\": the exact item ID");
  lines.push("- \"valid\": true only if every check below is true, false otherwise");
  lines.push("- \"checks\": object with boolean properties:");
  lines.push("  - \"naturalJapanese\": true if the Japanese is natural and idiomatic");
  lines.push("  - \"russianMeaningAligned\": true only if the russianMeaning is a faithful, natural Russian translation of the japaneseText: same meaning, tense, polarity, nuance and degree of respect, with nothing added or omitted, written in Russian only (a name or established term such as Wi-Fi or IKEA may stay in Latin letters; English words or clauses are not allowed). The Russian register (ты or вы) must fit the speakers' relationship and the situation, not be derived from the Japanese verb form: です/ます speech between friends or acquaintances may well be ты, and casual speech to a stranger or a superior may call for вы; judge whether the choice is natural and consistent across the dialogue, and never fail a line merely because です/ます is rendered with ты or the reverse. It is spoken aloud before the learner repeats the Japanese. A short reply such as \"Да.\" or \"Конечно.\" is correct when the Japanese is equally short. False for a mistranslation, an unnatural or word-for-word rendering, a register that does not fit the relationship or changes the tone or respect, English words inside the Russian, or study narration instead of a translation");
  lines.push("  - \"coherentResponseToPrevious\": true if the line coheres with the previous line (for the opening line, true if it is a natural conversation opener)");
  lines.push("  - \"registerConsistent\": true if the politeness/register is consistent with the conversation");
  lines.push("  - \"speakerConsistent\": true if the speaker's voice and stance are consistent");
  lines.push("  - \"learnerBoundaryRespected\": true if the line respects the learner boundary and avoids banned concepts");
  lines.push("  - \"grammarFocusUsedNaturally\": the grammar focus is NOT expected in every line. false only if this line uses the grammar focus incorrectly, unnaturally or in a forced way; true if it uses it correctly and naturally, or does not use it at all, or no grammar focus was provided");
  lines.push("  - \"noTeachingOrMetaLanguage\": true if the line contains no teaching or meta commentary");
  lines.push("  - \"notDuplicateOrNearDuplicate\": true if the line is not a duplicate or near-duplicate of another line");
  lines.push("  - \"supportsNaturalConversationArc\": true if the line fits a natural opening/development/close (the final line should read as a natural close)");
  lines.push("  - \"doesNotLeaveConversationUnresolved\": true unless this is the final line and it leaves the conversation on an unanswered question");
  lines.push("- \"reason\": string or null; if null, item is valid; if string, a concise explanation of why invalid");
  lines.push("");
  lines.push("Return ONLY valid JSON. Do not include markdown fences or prose. Do not include the dialogue content fields (speaker, russianMeaning, japaneseText) in your response.");

  return lines.join("\n");
}

function buildMockDialogueReviewAllValid(items) {
  return Array.isArray(items)
    ? items.map((item, idx) => ({
      id: item.id || `dl-line-${idx + 1}`,
      valid: true,
      checks: {
        naturalJapanese: true,
        russianMeaningAligned: true,
        coherentResponseToPrevious: true,
        registerConsistent: true,
        speakerConsistent: true,
        learnerBoundaryRespected: true,
        grammarFocusUsedNaturally: true,
        noTeachingOrMetaLanguage: true,
        notDuplicateOrNearDuplicate: true,
        supportsNaturalConversationArc: true,
        doesNotLeaveConversationUnresolved: true
      },
      reason: null
    }))
    : [];
}

module.exports = {
  DIALOGUE_REVIEW_CHECKS,
  DIALOGUE_CHECK_REPAIR_HINTS,
  DIALOGUE_REVIEW_FORBIDDEN_FIELDS,
  buildDialogueReviewPrompt,
  buildMockDialogueReviewAllValid
};
