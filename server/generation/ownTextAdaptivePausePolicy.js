"use strict";

const OWN_TEXT_ADAPTIVE_PAUSE_REVISION = "own-text-adaptive-pauses-v1";
const OWN_TEXT_TURN_CUE_MS = 56;
const PAUSE_ROUNDING_MS = 100;
const SAMPLE_RATE = 24000;

const FORMULAS = {
  slow_repeat: { multiplier: 1.1, allowanceMs: 500, minimumMs: 1500 },
  normal_repeat: { multiplier: 1.2, allowanceMs: 500, minimumMs: 1500 },
  meaning_recall: { multiplier: 1.25, allowanceMs: 1500, minimumMs: 2500 }
};

function createError(message) {
  const error = new Error(message);
  error.code = "OWN_TEXT_ADAPTIVE_PAUSE_INVALID";
  return error;
}

function calculateResponseWindowMs(formula, speechDurationMs) {
  const rule = FORMULAS[formula];
  if (!rule || !Number.isFinite(speechDurationMs) || speechDurationMs <= 0) {
    throw createError("Adaptive pause formula requires a valid reference speech duration.");
  }
  const rawMs = Math.max(rule.minimumMs, rule.multiplier * speechDurationMs + rule.allowanceMs);
  return Math.ceil(rawMs / PAUSE_ROUNDING_MS) * PAUSE_ROUNDING_MS;
}

function buildAdaptivePauseEntry(input) {
  const source = input && typeof input === "object" ? input : {};
  const speechDurationMs = source.basis === "measured"
    ? (source.referenceSpeechSamples * 1000) / source.sampleRate
    : source.referenceSpeechDurationMs;
  if (source.basis === "measured"
    && (!Number.isInteger(source.referenceSpeechSamples) || source.referenceSpeechSamples <= 0
      || source.sampleRate !== SAMPLE_RATE)) {
    throw createError("Measured adaptive pauses require positive PCM sample counts at 24 kHz.");
  }
  const responseWindowMs = calculateResponseWindowMs(source.formula, speechDurationMs);
  return {
    pauseStepId: source.pauseStepId,
    referenceStepId: source.referenceStepId,
    formula: source.formula,
    referenceSpeechDurationMs: speechDurationMs,
    ...(source.basis === "measured"
      ? { referenceSpeechSamples: source.referenceSpeechSamples, sampleRate: source.sampleRate }
      : {}),
    responseWindowMs,
    cueDurationMs: OWN_TEXT_TURN_CUE_MS,
    pauseAfterMs: responseWindowMs + OWN_TEXT_TURN_CUE_MS
  };
}

module.exports = {
  OWN_TEXT_ADAPTIVE_PAUSE_REVISION,
  OWN_TEXT_TURN_CUE_MS,
  PAUSE_ROUNDING_MS,
  SAMPLE_RATE,
  FORMULAS,
  calculateResponseWindowMs,
  buildAdaptivePauseEntry
};
