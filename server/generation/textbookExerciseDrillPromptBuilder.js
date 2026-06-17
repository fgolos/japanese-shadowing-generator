"use strict";

function buildTextbookExerciseDrillPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const analysis = source.analysis && typeof source.analysis === "object" ? source.analysis : {};
  const durationSec = Number(source.targetDurationSec);
  const duration = Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec) : 300;

  return [
    "Generate a structured Japanese transformation drill from analysis JSON.",
    "Return JSON only.",
    `Target duration seconds: ${duration}`,
    `Exercise objective: ${String(analysis.objective && analysis.objective.description || "")}`,
    "Preserve tense and polarity when transforming forms."
  ].join("\n");
}

module.exports = {
  buildTextbookExerciseDrillPrompt
};
