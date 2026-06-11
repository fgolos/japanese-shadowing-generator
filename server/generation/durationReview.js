"use strict";

const { DEFAULT_GENERATION_SETTINGS, getTargetDurationBand } = require("./generationSettings");

function normalizeDurationSec(value) {
  if (!Number.isFinite(value)) {
    return null;
  }

  return Math.round(value);
}

function resolveTargetDurationSec(input) {
  if (input && typeof input === "object" && Number.isFinite(input.targetDurationSec)) {
    return Number(input.targetDurationSec);
  }

  if (Number.isFinite(input)) {
    return Number(input);
  }

  return DEFAULT_GENERATION_SETTINGS.targetDurationSec;
}

function classifyActualBand(actualAudioDurationSec, targetBand) {
  if (!Number.isFinite(actualAudioDurationSec)) {
    return null;
  }

  if (actualAudioDurationSec < targetBand.minSec) {
    return "short";
  }

  if (actualAudioDurationSec > targetBand.maxSec) {
    return "long";
  }

  return "valid";
}

function buildDurationReview(input) {
  const targetDurationSec = resolveTargetDurationSec(input && (input.settings || input.targetDurationSec));
  const targetBand = getTargetDurationBand(targetDurationSec);
  const estimatedDurationSec = normalizeDurationSec(input && input.estimatedDurationSec);
  const actualAudioDurationSec = normalizeDurationSec(input && input.actualAudioDurationSec);
  const syncDurationSec = normalizeDurationSec(input && input.syncDurationSec);
  const actualDeltaSec = Number.isFinite(actualAudioDurationSec)
    ? actualAudioDurationSec - targetDurationSec
    : null;

  return {
    targetDurationSec,
    targetMinSec: targetBand.minSec,
    targetMaxSec: targetBand.maxSec,
    estimatedDurationSec,
    actualAudioDurationSec,
    syncDurationSec,
    actualDeltaSec,
    actualBand: classifyActualBand(actualAudioDurationSec, targetBand)
  };
}

module.exports = {
  buildDurationReview,
  classifyActualBand
};