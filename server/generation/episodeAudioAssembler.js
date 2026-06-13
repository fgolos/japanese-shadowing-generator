"use strict";

const { ERROR_CODES } = require("./constants");
const { FIXED_WAV_PCM_FORMAT, AUDIO_ASSEMBLY_LIMITS } = require("./audioFormat");
const { parsePcmWavBuffer, createPcmWavBuffer } = require("./wavUtils");
const { generateSilencePcm } = require("./silenceGenerator");

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function toMapByInstance(mappingList) {
  if (!Array.isArray(mappingList)) {
    return new Map();
  }

  const map = new Map();
  for (const item of mappingList) {
    const instanceId = String((item && item.instanceId) || "").trim();
    const synthesisKey = String((item && item.synthesisKey) || "").trim();
    if (!instanceId || !synthesisKey) {
      continue;
    }
    if (map.has(instanceId)) {
      throw createError(
        ERROR_CODES.DUPLICATE_PLAYBACK_INSTANCE_ID,
        `Duplicate synthesis mapping for playback instance id: ${instanceId}`
      );
    }
    map.set(instanceId, synthesisKey);
  }
  return map;
}

function getSynthesizedResult(synthesizedByKey, synthesisKey) {
  if (synthesizedByKey instanceof Map) {
    return synthesizedByKey.get(synthesisKey);
  }
  if (synthesizedByKey && typeof synthesizedByKey === "object") {
    return synthesizedByKey[synthesisKey];
  }
  return undefined;
}

function assertAssemblyInputs(playbackInstances, limits) {
  if (!Array.isArray(playbackInstances)) {
    throw createError(ERROR_CODES.INVALID_PLAYBACK_INSTANCES, "playbackInstances must be an array.");
  }
  if (playbackInstances.length === 0) {
    throw createError(ERROR_CODES.EMPTY_PLAYBACK_INSTANCES, "playbackInstances must not be empty.");
  }
  if (playbackInstances.length > limits.MAX_PLAYBACK_INSTANCES) {
    throw createError(ERROR_CODES.AUDIO_ASSEMBLY_TOO_LARGE, "Too many playback instances for assembly.");
  }
}

function assembleLosslessEpisodeWav(input, options) {
  const cfg = options || {};
  const config = {
    ...cfg,
    format: {
      ...FIXED_WAV_PCM_FORMAT,
      ...((cfg && cfg.format) || {})
    },
    limits: {
      ...AUDIO_ASSEMBLY_LIMITS,
      ...((cfg && cfg.limits) || {})
    }
  };

  const playbackInstances = (input && input.playbackInstances) || [];
  const instanceToSynthesis = (input && input.instanceToSynthesis) || [];
  const synthesizedByKey = (input && input.synthesizedByKey) || {};

  assertAssemblyInputs(playbackInstances, config.limits);

  const synthesisKeyByInstance = toMapByInstance(instanceToSynthesis);
  const parsedSpeechByKey = new Map();

  let currentSample = 0;
  let totalPcmBytes = 0;
  const pcmParts = [];
  const timingRecords = [];
  const seenInstanceIds = new Set();

  for (let i = 0; i < playbackInstances.length; i += 1) {
    const instance = playbackInstances[i];
    const instanceId = String((instance && instance.instanceId) || "").trim();

    if (!instanceId) {
      throw createError(ERROR_CODES.MISSING_PLAYBACK_INSTANCE_ID, "Playback instance id is required.");
    }
    if (seenInstanceIds.has(instanceId)) {
      throw createError(ERROR_CODES.DUPLICATE_PLAYBACK_INSTANCE_ID, `Duplicate playback instance id found: ${instanceId}`);
    }
    seenInstanceIds.add(instanceId);

    if (!instance || instance.playbackIndex !== i) {
      throw createError(
        ERROR_CODES.INVALID_PLAYBACK_INSTANCES,
        `Playback instance at position ${i} has mismatched playbackIndex ${instance && instance.playbackIndex}.`
      );
    }

    const synthesisKey = synthesisKeyByInstance.get(instanceId);
    if (!synthesisKey) {
      throw createError(
        ERROR_CODES.SYNTHESIS_KEY_NOT_FOUND,
        `No synthesis key found for playback instance: ${instanceId}`
      );
    }

    let parsedSpeech = parsedSpeechByKey.get(synthesisKey);
    if (!parsedSpeech) {
      const synthesisResult = getSynthesizedResult(synthesizedByKey, synthesisKey);
      if (!synthesisResult) {
        throw createError(
          ERROR_CODES.SYNTHESIS_RESULT_NOT_FOUND,
          `No synthesis result found for synthesis key: ${synthesisKey}`
        );
      }

      const wavBuffer = synthesisResult.wavBuffer || synthesisResult.pcmBuffer;
      if (!Buffer.isBuffer(wavBuffer)) {
        throw createError(
          ERROR_CODES.INVALID_SYNTHESIS_RESULT,
          `Synthesis result for key ${synthesisKey} does not contain a valid wav/pcm buffer.`
        );
      }

      parsedSpeech = parsePcmWavBuffer(wavBuffer);
      parsedSpeechByKey.set(synthesisKey, parsedSpeech);
    }

    // Record speech part.
    const speechPcm = parsedSpeech.pcmBuffer;
    const speechSampleCount = speechPcm.length / (config.format.bytesPerSample || 2);
    const speechStartSample = currentSample;
    const speechEndSample = currentSample + speechSampleCount;

    pcmParts.push(speechPcm);
    totalPcmBytes += speechPcm.length;
    currentSample += speechSampleCount;

    // Insert pause and keep both requested and rendered pause duration for sync consumers.
    const pauseAfterMs = Number.isInteger(instance.pauseAfterMs) ? instance.pauseAfterMs : 0;
    let actualPauseAfterMs = 0;
    if (pauseAfterMs > 0) {
      const silence = generateSilencePcm(pauseAfterMs, config.format);
      const silencePcm = silence.pcmBuffer;
      const silenceSampleCount = silence.sampleCount;
      actualPauseAfterMs = silence.actualDurationMs;
      pcmParts.push(silencePcm);
      totalPcmBytes += silencePcm.length;
      currentSample += silenceSampleCount;
    }

    const pauseEndSample = currentSample;

    const timingRecord = {
      instanceId,
      playbackIndex: instance.playbackIndex,
      startSample: speechStartSample,
      speechEndSample,
      endSample: pauseEndSample,
      startMs: (speechStartSample * 1000) / config.format.sampleRate,
      speechEndMs: (speechEndSample * 1000) / config.format.sampleRate,
      endMs: (pauseEndSample * 1000) / config.format.sampleRate,
      requestedPauseAfterMs: pauseAfterMs,
      actualPauseAfterMs
    };

    timingRecords.push(timingRecord);
  }

  const assembledPcmData = Buffer.concat(pcmParts, totalPcmBytes);
  const totalDurationMs = (currentSample * 1000) / config.format.sampleRate;

  const assembledWavBuffer = createPcmWavBuffer(assembledPcmData, {
    sampleRate: config.format.sampleRate,
    channels: config.format.channels,
    bitsPerSample: config.format.bitsPerSample
  });

  return {
    assembledWavBuffer,
    assembledPcmData,
    totalDurationMs,
    timingRecords
  };
}

module.exports = {
  assembleLosslessEpisodeWav
};
