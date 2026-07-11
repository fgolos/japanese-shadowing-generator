"use strict";

/**
 * Dialogue Practice Linguistic Reviewer
 *
 * Independent, grammar-agnostic review of generated dialogue-practice lines.
 *
 * The deterministic structured validator only proves structural facts (schema,
 * language separation, single-sentence lines, speaker switching, no duplicate
 * lines, no unanswered final question). It makes no linguistic claim about
 * whether each line is natural Japanese, whether the English meaning aligns,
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
  "englishMeaningAligned",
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

// Fields that describe dialogue content. The reviewer must never return these;
// it judges content, it does not author it.
const DIALOGUE_REVIEW_FORBIDDEN_FIELDS = Object.freeze([
  "speaker",
  "englishMeaning",
  "japaneseText"
]);

function buildDialogueReviewPrompt(context, items) {
  const ctx = context && typeof context === "object" ? context : {};
  const grammarFocus = String(ctx.grammarFocus || "").trim();
  const learnerBoundaryText = String(ctx.learnerBoundaryText || "").trim();
  const bannedConcepts = Array.isArray(ctx.bannedConcepts)
    ? ctx.bannedConcepts.map((c) => String(c || "").trim()).filter((c) => c)
    : [];
  const rejectionFeedback = Array.isArray(ctx.rejectionFeedback)
    ? ctx.rejectionFeedback.map((f) => String(f || "").trim()).filter((f) => f)
    : [];

  const itemsList = Array.isArray(items)
    ? items.map((item, idx) => {
      const position = item.isFinalLine
        ? "final line"
        : (item.isFirstLine ? "opening line" : "middle line");
      const previous = item.previousJapaneseText
        ? item.previousJapaneseText
        : "(none; this is the opening line)";
      return `${idx + 1}. ID: ${item.id || `dl-line-${idx + 1}`}\n`
        + `   Position: ${position}\n`
        + `   Speaker: ${item.speaker}\n`
        + `   Previous line (Japanese): ${previous}\n`
        + `   English meaning: ${item.englishMeaning}\n`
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

  if (rejectionFeedback.length > 0) {
    lines.push("");
    lines.push("A previous attempt was rejected for these reasons; ensure they are resolved:");
    for (const feedback of rejectionFeedback) {
      lines.push(`- ${feedback}`);
    }
  }

  lines.push("");
  lines.push("Lines are given in conversation order. Judge each line in the context of the");
  lines.push("whole conversation (opening, development, and close).");
  lines.push("");
  lines.push("Items to review:");
  lines.push(itemsList);
  lines.push("");
  lines.push("For each item, respond with a JSON array with one object per item. Each must have:");
  lines.push("- \"id\": the exact item ID");
  lines.push("- \"valid\": true only if every check below is true, false otherwise");
  lines.push("- \"checks\": object with boolean properties:");
  lines.push("  - \"naturalJapanese\": true if the Japanese is natural and idiomatic");
  lines.push("  - \"englishMeaningAligned\": true if the englishMeaning accurately translates the japaneseText");
  lines.push("  - \"coherentResponseToPrevious\": true if the line coheres with the previous line (for the opening line, true if it is a natural conversation opener)");
  lines.push("  - \"registerConsistent\": true if the politeness/register is consistent with the conversation");
  lines.push("  - \"speakerConsistent\": true if the speaker's voice and stance are consistent");
  lines.push("  - \"learnerBoundaryRespected\": true if the line respects the learner boundary and avoids banned concepts");
  lines.push("  - \"grammarFocusUsedNaturally\": true if the grammar focus is used naturally when relevant, or true if no grammar focus was provided");
  lines.push("  - \"noTeachingOrMetaLanguage\": true if the line contains no teaching or meta commentary");
  lines.push("  - \"notDuplicateOrNearDuplicate\": true if the line is not a duplicate or near-duplicate of another line");
  lines.push("  - \"supportsNaturalConversationArc\": true if the line fits a natural opening/development/close (the final line should read as a natural close)");
  lines.push("  - \"doesNotLeaveConversationUnresolved\": true unless this is the final line and it leaves the conversation on an unanswered question");
  lines.push("- \"reason\": string or null; if null, item is valid; if string, a concise explanation of why invalid");
  lines.push("");
  lines.push("Return ONLY valid JSON. Do not include markdown fences or prose. Do not include the dialogue content fields (speaker, englishMeaning, japaneseText) in your response.");

  return lines.join("\n");
}

function buildMockDialogueReviewAllValid(items) {
  return Array.isArray(items)
    ? items.map((item, idx) => ({
      id: item.id || `dl-line-${idx + 1}`,
      valid: true,
      checks: {
        naturalJapanese: true,
        englishMeaningAligned: true,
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
  DIALOGUE_REVIEW_FORBIDDEN_FIELDS,
  buildDialogueReviewPrompt,
  buildMockDialogueReviewAllValid
};
