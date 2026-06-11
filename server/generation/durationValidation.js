"use strict";

const { ERROR_CODES } = require("./constants");

function createError(code, message, diagnostics) {
  const error = new Error(message);
  error.code = code;
  if (diagnostics) {
    error.diagnostics = diagnostics;
  }
  return error;
}

function assertFiniteNumber(value, label) {
  if (!Number.isFinite(value)) {
    throw createError(
      ERROR_CODES.AUDIO_DURATION_MISMATCH,
      `${label} must be a finite number.`
    );
  }
}

function validateEncodedDuration(sourceDurationMs, encodedDurationMs, toleranceMs) {
  assertFiniteNumber(sourceDurationMs, "sourceDurationMs");
  assertFiniteNumber(encodedDurationMs, "encodedDurationMs");
  assertFiniteNumber(toleranceMs, "toleranceMs");
  if (toleranceMs < 0) {
    throw createError(ERROR_CODES.AUDIO_DURATION_MISMATCH, "toleranceMs must be non-negative.");
  }

  const deltaMs = Math.abs(encodedDurationMs - sourceDurationMs);
  const diagnostics = {
    sourceDurationMs,
    encodedDurationMs,
    deltaMs,
    toleranceMs
  };

  if (deltaMs > toleranceMs) {
    throw createError(
      ERROR_CODES.AUDIO_DURATION_MISMATCH,
      `Encoded MP3 duration delta ${deltaMs.toFixed(3)}ms exceeds tolerance ${toleranceMs}ms.`,
      diagnostics
    );
  }

  return {
    ok: true,
    ...diagnostics
  };
}

module.exports = {
  validateEncodedDuration
};
