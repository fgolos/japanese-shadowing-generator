"use strict";

const FIXED_WAV_PCM_FORMAT = {
  // genericity-check: allow -- infrastructure literal per genericity policy
  container: "RIFF",
  waveId: "WAVE",
  audioFormat: 1,
  channels: 1,
  sampleRate: 24000,
  bitsPerSample: 16,
  bytesPerSample: 2,
  blockAlign: 2,
  byteRate: 48000,
  outputFormat: "riff-24khz-16bit-mono-pcm"
};

const MOCK_AUDIO_LIMITS = {
  MAX_DURATION_MS: 12000,
  MIN_DURATION_MS: 120,
  MAX_TEXT_LENGTH_FOR_DURATION: 400
};

const AUDIO_ASSEMBLY_LIMITS = {
  MAX_PLAYBACK_INSTANCES: 2000,
  MAX_ASSEMBLED_SAMPLES: FIXED_WAV_PCM_FORMAT.sampleRate * 60 * 15,
  MAX_PCM_BYTES: FIXED_WAV_PCM_FORMAT.sampleRate * FIXED_WAV_PCM_FORMAT.bytesPerSample * 60 * 15
};

const SILENCE_ROUNDING_RULE = "nearest_sample";

module.exports = {
  FIXED_WAV_PCM_FORMAT,
  MOCK_AUDIO_LIMITS,
  AUDIO_ASSEMBLY_LIMITS,
  SILENCE_ROUNDING_RULE
};