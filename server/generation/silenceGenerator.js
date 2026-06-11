"use strict";

const { ERROR_CODES } = require("./constants");
const { FIXED_WAV_PCM_FORMAT, SILENCE_ROUNDING_RULE } = require("./audioFormat");

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function durationMsToSampleCount(durationMs, sampleRate) {
  return Math.round((durationMs * sampleRate) / 1000);
}

function generateSilencePcm(pauseAfterMs, options) {
  const format = {
    ...FIXED_WAV_PCM_FORMAT,
    ...(options || {})
  };

  if (typeof pauseAfterMs !== "number" || !Number.isFinite(pauseAfterMs) || pauseAfterMs < 0) {
    throw createError(ERROR_CODES.INVALID_PAUSE_DURATION, "Pause duration must be a finite non-negative number.");
  }

  const sampleCount = durationMsToSampleCount(pauseAfterMs, format.sampleRate);
  const pcmByteLength = sampleCount * format.blockAlign;
  const pcmBuffer = pcmByteLength > 0 ? Buffer.alloc(pcmByteLength, 0) : Buffer.alloc(0);

  return {
    pcmBuffer,
    sampleCount,
    actualDurationMs: (sampleCount * 1000) / format.sampleRate,
    roundingRule: SILENCE_ROUNDING_RULE
  };
}

module.exports = {
  generateSilencePcm,
  durationMsToSampleCount
};