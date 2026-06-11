"use strict";

const { parsePcmWavBuffer } = require("./wavUtils");
const { resolveMp3Phase3Config } = require("./mp3Config");
const { cleanupTempWorkdir } = require("./tempWorkdir");
const { encodeWavBufferToMp3 } = require("./mp3Encoder");
const { probeAudioFile } = require("./audioProbe");
const { validateEncodedDuration } = require("./durationValidation");

async function encodeAndProbeLessonMp3(assembledWavBuffer, options) {
  const cfg = options || {};
  const resolved = resolveMp3Phase3Config(cfg);
  const parsed = parsePcmWavBuffer(assembledWavBuffer);

  const sourceDurationMs = Number.isFinite(cfg.sourceDurationMs)
    ? cfg.sourceDurationMs
    : Number.isFinite(cfg.expectedDurationMs)
      ? cfg.expectedDurationMs
      : parsed.durationMs;

  const encoded = await encodeWavBufferToMp3(assembledWavBuffer, {
    ffmpegPath: resolved.ffmpegPath,
    mp3Bitrate: resolved.mp3Bitrate,
    keepTemp: Boolean(cfg.keepTemp),
    deferCleanup: true
  });

  const workdir = encoded.tempWorkdir;

  try {
    const probe = await probeAudioFile(encoded.outputPath, {
      ffprobePath: resolved.ffprobePath
    });

    const durationValidation = validateEncodedDuration(
      sourceDurationMs,
      probe.durationMs,
      resolved.durationToleranceMs
    );

    const tempCleanup = await cleanupTempWorkdir(workdir, { keepTemp: Boolean(cfg.keepTemp) });

    return {
      mp3Buffer: encoded.mp3Buffer,
      probe,
      durationValidation,
      encodingDiagnostics: {
        ...encoded.diagnostics,
        tempCleanup
      }
    };
  } catch (error) {
    await cleanupTempWorkdir(workdir, { keepTemp: Boolean(cfg.keepTemp) }).catch(() => null);
    throw error;
  }
}

module.exports = {
  encodeAndProbeLessonMp3
};
