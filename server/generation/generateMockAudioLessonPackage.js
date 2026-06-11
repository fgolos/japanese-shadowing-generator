"use strict";

const { ERROR_CODES } = require("./constants");
const { SPEECH_SYNTHESIS_DEFAULTS } = require("./speechSynthesisDefaults");
const { expandPlaybackInstances } = require("./playbackInstanceExpander");
const { buildSynthesisPlan } = require("./synthesisPlanner");
const { synthesizeMockSpeechWav } = require("./mockSpeechSynthesizer");
const { synthesizeSpeechRequest } = require("./speechSynthesisProvider");
const { resolveSpeechMode, resolveAzureSpeechConfig } = require("./azureSpeechConfig");
const { synthesizeRequestsWithConcurrency } = require("./synthesizeRequestsWithConcurrency");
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

function resolveEffectiveSynthesisDefaults(options, speechMode, azureSpeechConfig) {
  const cfg = options || {};
  const baseDefaults = {
    ...SPEECH_SYNTHESIS_DEFAULTS,
    ...(cfg.synthesisDefaults || {})
  };

  if (speechMode !== "azure") {
    return baseDefaults;
  }

  const effective = {
    ...baseDefaults,
    voice: azureSpeechConfig.voice,
    locale: azureSpeechConfig.locale,
    outputFormat: azureSpeechConfig.outputFormat
  };

  if (typeof azureSpeechConfig.synthesisSettingsVersion !== "undefined") {
    effective.synthesisSettingsVersion = azureSpeechConfig.synthesisSettingsVersion;
  }

  return effective;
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

  // 1. Resolve speech mode/config first so plan identity uses effective provider defaults.
  const hasInjectedSynthesize = typeof cfg.synthesize === "function";
  const speechMode = hasInjectedSynthesize && typeof cfg.speechMode === "undefined"
    ? "mock"
    : resolveSpeechMode({
      speechMode: cfg.speechMode,
      env: cfg.env
    });
  const azureSpeechConfig = resolveAzureSpeechConfig({
    ...(cfg.speechConfig || {}),
    env: cfg.env
  });
  const effectiveSynthesisDefaults = resolveEffectiveSynthesisDefaults(cfg, speechMode, azureSpeechConfig);

  // 2. Expand playback instances.
  const playbackInstances = expandPlaybackInstances(lesson);

  // 3. Build synthesis plan (deduplicates repeated text/speed combinations).
  const plan = buildSynthesisPlan(playbackInstances, effectiveSynthesisDefaults);

  // 4. Synthesize each unique request exactly once.

  const synthesize = hasInjectedSynthesize
    ? cfg.synthesize
    : (request) => {
      if (speechMode === "mock") {
        return synthesizeMockSpeechWav(request);
      }
      return synthesizeSpeechRequest(request, {
        speechMode,
        speechConfig: azureSpeechConfig,
        env: cfg.env,
        fetchImpl: cfg.fetchImpl,
        sleep: cfg.sleep
      });
    };

  const synthesisInputs = plan.synthesisRequests.map((req) => ({
    synthesisKey: req.synthesisKey,
    text: req.text,
    synthesisSpeed: req.synthesisSpeed,
    voice: req.voice,
    locale: req.locale,
    outputFormat: req.outputFormat
  }));

  let synthesisResults;
  try {
    if (hasInjectedSynthesize || speechMode === "mock") {
      synthesisResults = [];
      for (const request of synthesisInputs) {
        synthesisResults.push(await synthesize(request));
      }
    } else {
      synthesisResults = await synthesizeRequestsWithConcurrency(
        synthesisInputs,
        synthesize,
        { concurrency: azureSpeechConfig.maxConcurrency }
      );
    }
  } catch (synthError) {
    const err = createError(
      synthError.code || ERROR_CODES.PACKAGE_GENERATION_FAILED,
      `Synthesis failed: ${synthError.message}`
    );
    if (synthError && synthError.diagnostics) {
      err.diagnostics = synthError.diagnostics;
    }
    throw err;
  }

  const synthesizedByKey = {};
  for (const result of synthesisResults) {
    synthesizedByKey[result.synthesisKey] = result;
  }

  // 5. Assemble lossless WAV.
  const assembled = assembleLosslessLessonWav({
    playbackInstances,
    instanceToSynthesis: plan.instanceToSynthesis,
    synthesizedByKey
  });

  // 6. Encode and probe MP3.
  const encoded = await encodeAndProbeLessonMp3(assembled.assembledWavBuffer, {
    sourceDurationMs: assembled.totalDurationMs,
    ffmpegPath: cfg.ffmpegPath,
    ffprobePath: cfg.ffprobePath,
    mp3Bitrate: cfg.mp3Bitrate,
    durationToleranceMs: cfg.durationToleranceMs
  });

  // 7. Build timing map (API-ready sync map).
  const sync = buildTimingMap(
    lesson,
    playbackInstances,
    assembled.timingRecords,
    assembled.totalDurationMs
  );

  // 8. Export script text.
  const script = exportLessonScript(lesson);

  // 9. Assemble the package.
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
      mockProvider: speechMode === "mock",
      speechMode,
      synthesisProviderDiagnostics: synthesisResults.map((item) => ({
        synthesisKey: item && item.synthesisKey,
        ...(item && item.diagnostics ? item.diagnostics : {})
      })),
      encodingDiagnostics: encoded.encodingDiagnostics
    }
  };

  // 10. Validate the assembled package.
  validateLessonAudioPackage(pkg);

  return pkg;
}

module.exports = {
  generateMockAudioLessonPackage,
  resolveEffectiveSynthesisDefaults
};
