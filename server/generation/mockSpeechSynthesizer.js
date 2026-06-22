"use strict";

const crypto = require("node:crypto");
const { ERROR_CODES, SYNTHESIS_SPEED_BOUNDS } = require("./constants");
const { FIXED_WAV_PCM_FORMAT, MOCK_AUDIO_LIMITS } = require("./audioFormat");
const { createPcmWavBuffer } = require("./wavUtils");

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function buildSeedHash(input) {
  return crypto
    .createHash("sha1")
    .update(JSON.stringify(input))
    .digest();
}

function deterministicDurationMs(input, limits) {
  const textLength = String(input.text || "").trim().length;
  const boundedTextLength = Math.min(textLength, limits.MAX_TEXT_LENGTH_FOR_DURATION);
  const speed = input.synthesisSpeed;

  const seed = buildSeedHash(input);
  const varianceMs = seed[0] * 4;

  const baseMs = 220 + boundedTextLength * 28 + varianceMs;
  const speedAdjustedMs = baseMs / speed;

  return Math.max(
    limits.MIN_DURATION_MS,
    Math.min(limits.MAX_DURATION_MS, Math.round(speedAdjustedMs))
  );
}

function synthesizeMockSpeechWav(synthesisInput, options) {
  const format = {
    ...FIXED_WAV_PCM_FORMAT,
    ...(options && options.format ? options.format : {})
  };
  const limits = {
    ...MOCK_AUDIO_LIMITS,
    ...(options && options.limits ? options.limits : {})
  };

  const input = synthesisInput || {};
  const synthesisKey = String(input.synthesisKey || "").trim();
  if (!synthesisKey) {
    throw createError(ERROR_CODES.MISSING_SYNTHESIS_MAPPING, "synthesisKey is required.");
  }

  const text = String(input.text || "").trim();
  if (!text) {
    throw createError(ERROR_CODES.EMPTY_SEGMENT_TEXT, "text is required for mock synthesis.");
  }

  if (
    typeof input.synthesisSpeed !== "number"
    || !Number.isFinite(input.synthesisSpeed)
    || input.synthesisSpeed < SYNTHESIS_SPEED_BOUNDS.MIN
    || input.synthesisSpeed > SYNTHESIS_SPEED_BOUNDS.MAX
  ) {
    throw createError(ERROR_CODES.INVALID_SYNTHESIS_SPEED, "synthesisSpeed must be a finite number.");
  }

  const voice = String(input.voice || "").trim();
  if (!voice) {
    throw createError(ERROR_CODES.MISSING_SYNTHESIS_MAPPING, "voice is required for mock synthesis.");
  }

  const locale = String(input.locale || "").trim();
  if (!locale) {
    throw createError(ERROR_CODES.MISSING_SYNTHESIS_MAPPING, "locale is required for mock synthesis.");
  }

  const outputFormat = String(input.outputFormat || "").trim();
  if (outputFormat !== format.outputFormat) {
    throw createError(ERROR_CODES.UNSUPPORTED_WAV_FORMAT, `Unsupported output format: ${outputFormat}`);
  }

  const seedInput = {
    synthesisKey,
    text,
    synthesisSpeed: input.synthesisSpeed,
    voice,
    locale,
    outputFormat
  };
  const seed = buildSeedHash(seedInput);
  const durationMs = deterministicDurationMs(seedInput, limits);

  const sampleCount = Math.max(1, Math.round((durationMs * format.sampleRate) / 1000));
  const pcmBuffer = Buffer.alloc(sampleCount * format.blockAlign);

  const minHz = 220;
  const maxHz = 1040;
  const frequency = minHz + (seed[1] / 255) * (maxHz - minHz);
  const amplitude = 2800 + seed[2] * 30;

  for (let i = 0; i < sampleCount; i += 1) {
    const sample = Math.round(amplitude * Math.sin((2 * Math.PI * frequency * i) / format.sampleRate));
    pcmBuffer.writeInt16LE(sample, i * format.bytesPerSample);
  }

  const wavBuffer = createPcmWavBuffer(pcmBuffer, format);

  return {
    synthesisKey,
    wavBuffer,
    durationSamples: sampleCount,
    durationMs: (sampleCount * 1000) / format.sampleRate,
    diagnostics: {
      mode: "deterministic_mock_tone",
      boundedDurationMs: durationMs,
      note: "Mock deterministic duration for tests/local mode only; not a production speech estimate."
    }
  };
}

module.exports = {
  synthesizeMockSpeechWav,
  deterministicDurationMs
};
