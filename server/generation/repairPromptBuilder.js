"use strict";

function buildRepairPrompt(topic, validationErrors, rawOutput, repairContext) {
  const ctx = repairContext || {};
  const durationInstruction = ctx.durationAction === "expand"
    ? "Duration fix: lesson is too short. Expand naturally across all required sections toward 270..330 seconds."
    : ctx.durationAction === "shorten"
      ? "Duration fix: lesson is too long. Shorten naturally across all required sections toward 270..330 seconds."
      : "Duration fix: if duration is outside 270..330 seconds, adjust naturally while preserving all constraints.";

  const unrelatedTopicInstruction = ctx.topicUnrelated
    ? [
      `Generated topic was unrelated: ${String(ctx.generatedTopic || "unknown")}`,
      `Rewrite the entire lesson around requestedTopic: ${topic}`,
      "Use repeated natural examples centered on the requested grammar/vocabulary."
    ].join("\n")
    : null;

  return [
    "Repair the lesson JSON output according to validation errors.",
    "Return JSON only (no prose, no markdown, no code fences).",
    "Preserve the original requestedTopic exactly in intent and keep topic relevance throughout.",
    "Preserve all six required sections in exact order with valid schema/enum values.",
    "Preserve Japanese-only spoken content and approximately Genki Lesson 16 level.",
    durationInstruction,
    unrelatedTopicInstruction,
    "Do not add visibleLabel.",
    "Do not add estimatedDurationSec.",
    "Ensure topicSignals are Japanese and appear across relevant sections.",
    "This is the single allowed repair attempt.",
    `requestedTopic: ${topic}`,
    `estimatedDurationSec: ${typeof ctx.estimatedDurationSec === "number" ? ctx.estimatedDurationSec : "unknown"}`,
    `targetDurationSecRange: 270..330`,
    `Validation errors: ${validationErrors.join(", ")}`,
    "Invalid JSON/input follows:",
    rawOutput
  ].filter(Boolean).join("\n");
}

module.exports = {
  buildRepairPrompt
};
