"use strict";

const OWN_TEXT_ADAPTIVE_PAUSE_REVISION = "own-text-adaptive-pauses-v1";
const OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION = "own-text-adaptive-pauses-v2";
const OWN_TEXT_TURN_CUE_MS = 56;
const PAUSE_ROUNDING_MS = 100;
const SAMPLE_RATE = 24000;

const FORMULAS = {
  slow_repeat: { multiplier: 1.1, allowanceMs: 500, minimumMs: 1500 },
  normal_repeat: { multiplier: 1.2, allowanceMs: 500, minimumMs: 1500 },
  meaning_recall: { multiplier: 1.25, allowanceMs: 1500, minimumMs: 2500 }
};

const V2_FORMULAS = {
  slow_repeat: { multiplier: 1.05, allowanceMs: 400, minimumMs: 1000 },
  normal_repeat: { multiplier: 1.05, allowanceMs: 300, minimumMs: 1000 },
  meaning_recall: { multiplier: 1.1, allowanceMs: 750, minimumMs: 1500 },
  paragraph_recall: { multiplier: 1.15, allowanceMs: 1500, minimumMs: 3000 },
  full_performance: { multiplier: 1.2, allowanceMs: 3000, minimumMs: 5000 }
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

function buildAdaptivePauseEntryV2(input) {
  const source = input && typeof input === "object" ? input : {};
  const rule = Object.prototype.hasOwnProperty.call(V2_FORMULAS, source.formula)
    ? V2_FORMULAS[source.formula]
    : null;
  if (!rule || typeof source.pauseStepId !== "string" || !source.pauseStepId.trim()
    || !["estimated", "measured"].includes(source.basis)
    || !Array.isArray(source.references) || source.references.length === 0) {
    throw createError("Version 2 adaptive pauses require a formula, pause step, basis and reference steps.");
  }

  const seenReferenceIds = new Set();
  const references = source.references.map((reference) => {
    if (!reference || typeof reference.referenceStepId !== "string" || !reference.referenceStepId.trim()
      || seenReferenceIds.has(reference.referenceStepId)) {
      throw createError("Version 2 adaptive pauses require unique reference step ids.");
    }
    seenReferenceIds.add(reference.referenceStepId);

    if (source.basis === "measured") {
      if (!Number.isInteger(reference.referenceSpeechSamples) || reference.referenceSpeechSamples <= 0
        || reference.sampleRate !== SAMPLE_RATE) {
        throw createError("Measured version 2 pauses require positive PCM sample counts at 24 kHz.");
      }
      return {
        referenceStepId: reference.referenceStepId,
        referenceSpeechSamples: reference.referenceSpeechSamples,
        sampleRate: reference.sampleRate
      };
    }

    if (!Number.isFinite(reference.referenceSpeechDurationMs) || reference.referenceSpeechDurationMs <= 0) {
      throw createError("Estimated version 2 pauses require positive reference speech durations.");
    }
    return {
      referenceStepId: reference.referenceStepId,
      referenceSpeechDurationMs: reference.referenceSpeechDurationMs
    };
  });

  const referenceSpeechDurationMs = references.reduce((total, reference) => total + (
    source.basis === "measured"
      ? (reference.referenceSpeechSamples * 1000) / reference.sampleRate
      : reference.referenceSpeechDurationMs
  ), 0);
  if (!Number.isFinite(referenceSpeechDurationMs)) {
    throw createError("Version 2 adaptive pauses require a finite aggregate speech duration.");
  }
  const rawMs = Math.max(
    rule.minimumMs,
    rule.multiplier * referenceSpeechDurationMs + rule.allowanceMs
  );
  const responseWindowMs = Math.ceil(rawMs / PAUSE_ROUNDING_MS) * PAUSE_ROUNDING_MS;
  const cueDurationMs = source.formula === "full_performance" ? 0 : OWN_TEXT_TURN_CUE_MS;

  return {
    pauseStepId: source.pauseStepId,
    formula: source.formula,
    references,
    referenceSpeechDurationMs,
    responseWindowMs,
    cueDurationMs,
    pauseAfterMs: responseWindowMs + cueDurationMs
  };
}

module.exports = {
  OWN_TEXT_ADAPTIVE_PAUSE_REVISION,
  OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION,
  OWN_TEXT_TURN_CUE_MS,
  PAUSE_ROUNDING_MS,
  SAMPLE_RATE,
  FORMULAS,
  V2_FORMULAS,
  calculateResponseWindowMs,
  buildAdaptivePauseEntry,
  buildAdaptivePauseEntryV2
};
