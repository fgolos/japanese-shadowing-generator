"use strict";

const {
  normalizeGenerationSettings,
  getTargetDurationBand
} = require("./generationSettings");

function buildRepairPrompt(topic, validationErrors, rawOutput, repairContext, rawSettings) {
  const ctx = repairContext || {};
  const settings = normalizeGenerationSettings(rawSettings);
  const durationBand = getTargetDurationBand(settings.targetDurationSec);

  const durationInstruction = ctx.durationAction === "expand"
    ? `Duration fix: lesson is too short. Expand naturally across all required sections toward ${durationBand.minSec}..${durationBand.maxSec} seconds.`
    : ctx.durationAction === "shorten"
      ? `Duration fix: lesson is too long. Shorten naturally across all required sections toward ${durationBand.minSec}..${durationBand.maxSec} seconds.`
      : `Duration fix: if duration is outside ${durationBand.minSec}..${durationBand.maxSec} seconds, adjust naturally while preserving all constraints.`;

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
    "Preserve Japanese-only spoken content and keep the requested learner profile.",
    `normalizedSettings: ${JSON.stringify(settings)}`,
    durationInstruction,
    unrelatedTopicInstruction,
    "Do not add visibleLabel.",
    "Do not add estimatedDurationSec.",
    "Ensure topicSignals are Japanese and appear across relevant sections.",
    "This is the single allowed repair attempt.",
    `requestedTopic: ${topic}`,
    `estimatedDurationSec: ${typeof ctx.estimatedDurationSec === "number" ? ctx.estimatedDurationSec : "unknown"}`,
    `targetDurationSec: ${settings.targetDurationSec}`,
    `targetDurationSecRange: ${durationBand.minSec}..${durationBand.maxSec}`,
    `Validation errors: ${validationErrors.join(", ")}`,
    "Invalid JSON/input follows:",
    rawOutput
  ].filter(Boolean).join("\n");
}

module.exports = {
  buildRepairPrompt
};
