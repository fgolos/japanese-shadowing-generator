"use strict";

const { ERROR_CODES } = require("./constants");
const { SPEECH_SYNTHESIS_DEFAULTS } = require("./speechSynthesisDefaults");
const { synthesizeMockSpeechWav } = require("./mockSpeechSynthesizer");
const { synthesizeSpeechRequest } = require("./speechSynthesisProvider");
const { resolveSpeechMode, resolveSpeechProvider, resolveAzureSpeechConfig } = require("./azureSpeechConfig");
const { synthesizeRequestsWithConcurrency } = require("./synthesizeRequestsWithConcurrency");
const { assembleLosslessEpisodeWav } = require("./episodeAudioAssembler");
const { encodeAndProbeLessonMp3 } = require("./encodeAndProbeLessonMp3");
const { buildEpisodeTimingMap } = require("./episodeTimingMapBuilder");
const { exportEpisodeScript } = require("./episodeScriptExporter");
const { validateLessonAudioPackage } = require("./packageValidator");
const { MP3_OUTPUT } = require("./mp3Config");

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function resolveEffectiveEpisodeSynthesisDefaults(options, speechProvider, azureSpeechConfig) {
  const cfg = options || {};
  const baseDefaults = {
    ...SPEECH_SYNTHESIS_DEFAULTS,
    ...(cfg.synthesisDefaults || {})
  };

  if (speechProvider !== "azure") {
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
 * Orchestrates podcast-drill episode audio generation.
 *
 * Pipeline:
 *   scaffolding result (episode, playbackInstances, synthesisPlan)
 *   → synthesize
 *   → assembleLosslessEpisodeWav
 *   → encodeAndProbeLessonMp3
 *   → buildTimingMap (adapted for episodes)
 *   → exportEpisodeScript
 *   → validateLessonAudioPackage
 *   → return complete package
 *
 * @param {object} input     Scaffolding result with episode, playbackInstances, synthesisPlan.
 * @param {object} [options] Optional config: synthesize, ffmpegPath, ffprobePath, mp3Bitrate, etc.
 * @returns {Promise<object>} Complete podcast-drill audio package.
 */
async function generatePodcastDrillAudioPackage(input, options) {
  const cfg = options || {};

  try {
    if (!input || typeof input !== "object") {
      throw createError(ERROR_CODES.PACKAGE_GENERATION_FAILED, "scaffolding result must be a valid object.");
    }

    const episode = input.episode;
    const playbackInstances = input.playbackInstances || [];
    const synthesisPlan = input.synthesisPlan || {};

    if (!episode || typeof episode !== "object") {
      throw createError(ERROR_CODES.PACKAGE_GENERATION_FAILED, "episode must be a valid object.");
    }

    // Check playbackInstances
    if (!Array.isArray(playbackInstances)) {
      const err = createError(ERROR_CODES.PACKAGE_GENERATION_FAILED, `playbackInstances must be an array, got ${typeof playbackInstances}`);
      err.diagnostics = [`playbackInstances type: ${typeof playbackInstances}`, `playbackInstances value: ${JSON.stringify(playbackInstances).substring(0, 200)}`];
      throw err;
    }

    if (playbackInstances.length === 0) {
      throw createError(ERROR_CODES.EMPTY_PLAYBACK_INSTANCES, "playbackInstances must not be empty.");
    }

    if (!synthesisPlan.synthesisRequests || !Array.isArray(synthesisPlan.synthesisRequests)) {
      const err = createError(ERROR_CODES.PACKAGE_GENERATION_FAILED, `synthesisPlan.synthesisRequests must be an array, got ${!synthesisPlan.synthesisRequests ? 'undefined' : typeof synthesisPlan.synthesisRequests}`);
      err.diagnostics = [`synthesisPlan keys: ${Object.keys(synthesisPlan).join(', ')}`];
      throw err;
    }

    // 1. Resolve speech mode/config.
    const hasInjectedSynthesize = typeof cfg.synthesize === "function";
    const speechMode = hasInjectedSynthesize && typeof cfg.speechMode === "undefined"
      ? "mock"
      : resolveSpeechMode({
        speechMode: cfg.speechMode,
        env: cfg.env
      });
    const speechProvider = hasInjectedSynthesize && typeof cfg.speechMode === "undefined"
      ? "mock"
      : resolveSpeechProvider({
        speechMode: cfg.speechMode,
        speechProvider: cfg.speechProvider,
        env: cfg.env
      });
    const azureSpeechConfig = resolveAzureSpeechConfig({
      ...(cfg.speechConfig || {}),
      env: cfg.env
    });
    const effectiveSynthesisDefaults = resolveEffectiveEpisodeSynthesisDefaults(cfg, speechProvider, azureSpeechConfig);

  // 2. Synthesize each unique request exactly once.
  const synthesize = hasInjectedSynthesize
    ? cfg.synthesize
    : (request) => {
      if (speechMode === "mock") {
        return synthesizeMockSpeechWav(request);
      }
      return synthesizeSpeechRequest(request, {
        speechMode,
        speechProvider,
        speechConfig: azureSpeechConfig,
        env: cfg.env,
        fetchImpl: cfg.fetchImpl,
        sleep: cfg.sleep
      });
    };

  const synthesisInputs = synthesisPlan.synthesisRequests.map((req) => {
    if (!req || typeof req !== "object") {
      const err = createError(ERROR_CODES.PACKAGE_GENERATION_FAILED, `Invalid synthesis request in plan: ${typeof req}`);
      err.diagnostics = [`Request value: ${JSON.stringify(req).substring(0, 200)}`];
      throw err;
    }
    return {
      synthesisKey: req.synthesisKey,
      text: req.text,
      synthesisSpeed: req.synthesisSpeed,
      voice: req.voice,
      locale: req.locale,
      outputFormat: req.outputFormat
    };
  });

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

  // 3. Assemble lossless WAV.
  const assembled = assembleLosslessEpisodeWav({
    playbackInstances,
    instanceToSynthesis: synthesisPlan.instanceToSynthesis || [],
    synthesizedByKey
  });

  // 4. Encode and probe MP3.
  const encoded = await encodeAndProbeLessonMp3(assembled.assembledWavBuffer, {
    sourceDurationMs: assembled.totalDurationMs,
    ffmpegPath: cfg.ffmpegPath,
    ffprobePath: cfg.ffprobePath,
    mp3Bitrate: cfg.mp3Bitrate,
    durationToleranceMs: cfg.durationToleranceMs
  });

  // 5. Build timing map (compatible with episodes).
  const sync = buildEpisodeTimingMap(
    episode,
    playbackInstances,
    assembled.timingRecords,
    assembled.totalDurationMs
  );

  // 6. Export script text.
  const script = exportEpisodeScript(episode);

  // 7. Create "synthetic lesson" wrapper for validation.
  // The packageValidator expects a lesson-like structure, so we create one from the episode.
  const syntheticLesson = {
    title: episode.title,
    topic: episode.topic,
    sections: []
  };

  // 8. Assemble the package.
  const pkg = {
    episode,
    playbackInstances,
    synthesisPlan: {
      requestCount: synthesisPlan.synthesisRequests.length,
      instanceCount: (synthesisPlan.instanceToSynthesis || []).length
    },
    audio: {
      mp3Buffer: encoded.mp3Buffer,
      contentType: MP3_OUTPUT.contentType,
      durationMs: encoded.probe.durationMs,
      byteLength: encoded.mp3Buffer.length,
      format: {
        bitrate: cfg.mp3Bitrate || "96k",
        // genericity-check: allow -- infrastructure literal per genericity policy
        codec: "libmp3lame",
        sampleRate: 24000,
        channels: 1
      }
    },
    sync,
    script,
    diagnostics: {
      playbackInstanceCount: playbackInstances.length,
      uniqueSynthesisRequestCount: synthesisPlan.synthesisRequests.length,
      assembledWavDurationMs: assembled.totalDurationMs,
      mp3ProbedDurationMs: encoded.probe.durationMs,
      durationDeltaMs: encoded.durationValidation.deltaMs,
      mockProvider: speechMode === "mock",
      speechMode,
      speechProvider,
      synthesisProviderDiagnostics: synthesisResults.map((item) => ({
        synthesisKey: item && item.synthesisKey,
        ...(item && item.diagnostics ? item.diagnostics : {})
      })),
      encodingDiagnostics: encoded.encodingDiagnostics
    }
  };

  // 9. Validate the assembled package (using synthetic lesson wrapper).
  validateLessonAudioPackage({
    ...pkg,
    lesson: syntheticLesson
  });

  return pkg;
  } catch (thrownError) {
    // Re-throw with additional context if needed
    if (thrownError && thrownError.code) {
      throw thrownError;
    }
    // Wrap unexpected errors with code
    const err = createError(ERROR_CODES.PACKAGE_GENERATION_FAILED, String((thrownError && thrownError.message) || "Unknown error during audio generation"));
    if (thrownError && thrownError.stack) {
      err.stack = thrownError.stack;
    }
    throw err;
  }
}

module.exports = {
  generatePodcastDrillAudioPackage,
  resolveEffectiveEpisodeSynthesisDefaults
};
