"use strict";

const { ERROR_CODES } = require("./constants");
const { SPEECH_SYNTHESIS_DEFAULTS } = require("./speechSynthesisDefaults");
const { expandPlaybackInstances } = require("./playbackInstanceExpander");
const { buildSynthesisPlan } = require("./synthesisPlanner");
const { synthesizeMockSpeechWav } = require("./mockSpeechSynthesizer");
const { assembleLosslessLessonWav } = require("./losslessAudioAssembler");
const { encodeAndProbeLessonMp3 } = require("./encodeAndProbeLessonMp3");
const { buildTimingMap } = require("./timingMapBuilder");
const { exportLessonScript } = require("./scriptExporter");
const { validateLessonAudioPackage } = require("./packageValidator");
const { MP3_OUTPUT } = require("./mp3Config");

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Orchestrates the complete mock-audio package for a validated lesson.
 *
 * Pipeline:
 *   lesson
 *   → expandPlaybackInstances
 *   → buildSynthesisPlan
 *   → synthesize (mock by default; swap via options.synthesize for other providers)
 *   → assembleLosslessLessonWav
 *   → encodeAndProbeLessonMp3
 *   → buildTimingMap
 *   → exportLessonScript
 *   → validateLessonAudioPackage
 *   → return complete package
 *
 * @param {object} lesson    Validated lesson JSON.
 * @param {object} [options] Optional config: synthesize, ffmpegPath, ffprobePath, mp3Bitrate,
 *                           durationToleranceMs, synthesisDefaults.
 * @returns {Promise<object>} Complete lesson audio package.
 */
async function generateMockAudioLessonPackage(lesson, options) {
  const cfg = options || {};

  if (!lesson || typeof lesson !== "object") {
    throw createError(ERROR_CODES.PACKAGE_GENERATION_FAILED, "lesson must be a valid lesson object.");
  }

  // 1. Expand playback instances.
  const playbackInstances = expandPlaybackInstances(lesson);

  // 2. Build synthesis plan (deduplicates repeated text/speed combinations).
  const plan = buildSynthesisPlan(playbackInstances, {
    ...SPEECH_SYNTHESIS_DEFAULTS,
    ...(cfg.synthesisDefaults || {})
  });

  // 3. Synthesize each unique request exactly once.
  //    Accept an injected synthesize function so Azure (or any provider) can replace mock later.
  const synthesize = typeof cfg.synthesize === "function" ? cfg.synthesize : synthesizeMockSpeechWav;

  const synthesizedByKey = {};
  for (const req of plan.synthesisRequests) {
    let result;
    try {
      result = await synthesize({
        synthesisKey: req.synthesisKey,
        text: req.text,
        synthesisSpeed: req.synthesisSpeed,
        voice: req.voice,
        locale: req.locale,
        outputFormat: req.outputFormat
      });
    } catch (synthError) {
      const err = createError(
        synthError.code || ERROR_CODES.PACKAGE_GENERATION_FAILED,
        `Synthesis failed for key ${req.synthesisKey}: ${synthError.message}`
      );
      throw err;
    }
    synthesizedByKey[req.synthesisKey] = result;
  }

  // 4. Assemble lossless WAV.
  const assembled = assembleLosslessLessonWav({
    playbackInstances,
    instanceToSynthesis: plan.instanceToSynthesis,
    synthesizedByKey
  });

  // 5. Encode and probe MP3.
  const encoded = await encodeAndProbeLessonMp3(assembled.assembledWavBuffer, {
    sourceDurationMs: assembled.totalDurationMs,
    ffmpegPath: cfg.ffmpegPath,
    ffprobePath: cfg.ffprobePath,
    mp3Bitrate: cfg.mp3Bitrate,
    durationToleranceMs: cfg.durationToleranceMs
  });

  // 6. Build timing map (API-ready sync map).
  const sync = buildTimingMap(
    lesson,
    playbackInstances,
    assembled.timingRecords,
    assembled.totalDurationMs
  );

  // 7. Export script text.
  const script = exportLessonScript(lesson);

  // 8. Assemble the package.
  const pkg = {
    lesson,
    playbackInstances,
    synthesisPlan: {
      requestCount: plan.synthesisRequests.length,
      instanceCount: plan.instanceToSynthesis.length
    },
    audio: {
      mp3Buffer: encoded.mp3Buffer,
      contentType: MP3_OUTPUT.contentType,
      durationMs: encoded.probe.durationMs,
      byteLength: encoded.mp3Buffer.length,
      format: {
        bitrate: cfg.mp3Bitrate || "96k",
        codec: "libmp3lame",
        sampleRate: 24000,
        channels: 1
      }
    },
    sync,
    script,
    diagnostics: {
      playbackInstanceCount: playbackInstances.length,
      uniqueSynthesisRequestCount: plan.synthesisRequests.length,
      assembledWavDurationMs: assembled.totalDurationMs,
      mp3ProbedDurationMs: encoded.probe.durationMs,
      durationDeltaMs: encoded.durationValidation.deltaMs,
      mockProvider: true,
      encodingDiagnostics: encoded.encodingDiagnostics
    }
  };

  // 9. Validate the assembled package.
  validateLessonAudioPackage(pkg);

  return pkg;
}

module.exports = {
  generateMockAudioLessonPackage
};
