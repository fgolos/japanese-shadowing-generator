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

function assembleLosslessLessonWav(input, options) {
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
        ERROR_CODES.INVALID_PLAYBACK_ORDER,
        `Playback instances must be sorted by ascending playbackIndex starting at 0. Invalid instance: ${instanceId}`
      );
    }

    const synthesisKey = synthesisKeyByInstance.get(instanceId);
    if (!synthesisKey) {
      throw createError(ERROR_CODES.MISSING_SYNTHESIS_MAPPING, `Missing synthesis mapping for instance ${instanceId}`);
    }

    let parsedSpeech = parsedSpeechByKey.get(synthesisKey);
    if (!parsedSpeech) {
      const synthesized = getSynthesizedResult(synthesizedByKey, synthesisKey);
      if (!synthesized || !Buffer.isBuffer(synthesized.wavBuffer)) {
        throw createError(ERROR_CODES.MISSING_SYNTHESIZED_AUDIO, `Missing synthesized WAV for key ${synthesisKey}`);
      }
      parsedSpeech = parsePcmWavBuffer(synthesized.wavBuffer);
      parsedSpeechByKey.set(synthesisKey, parsedSpeech);
    }

    const speechPcm = parsedSpeech.pcmBuffer;
    const speechSampleCount = parsedSpeech.sampleCount;

    const requestedPauseAfterMs = instance.pauseAfterMs;
    const silence = generateSilencePcm(requestedPauseAfterMs, { sampleRate: config.format.sampleRate });

    const startSample = currentSample;
    const speechEndSample = startSample + speechSampleCount;
    const endSample = speechEndSample + silence.sampleCount;

    const nextTotalSamples = endSample;
    const nextTotalBytes = totalPcmBytes + speechPcm.length + silence.pcmBuffer.length;

    if (nextTotalSamples > config.limits.MAX_ASSEMBLED_SAMPLES || nextTotalBytes > config.limits.MAX_PCM_BYTES) {
      throw createError(ERROR_CODES.AUDIO_ASSEMBLY_TOO_LARGE, "Assembled audio exceeds safe limits.");
    }

    pcmParts.push(speechPcm);
    if (silence.pcmBuffer.length > 0) {
      pcmParts.push(silence.pcmBuffer);
    }

    timingRecords.push({
      instanceId,
      sourceSegmentId: instance.sourceSegmentId,
      playbackIndex: instance.playbackIndex,
      occurrence: instance.occurrence,
      startSample,
      speechEndSample,
      endSample,
      startMs: (startSample * 1000) / config.format.sampleRate,
      speechEndMs: (speechEndSample * 1000) / config.format.sampleRate,
      endMs: (endSample * 1000) / config.format.sampleRate,
      requestedPauseAfterMs,
      actualPauseAfterMs: silence.actualDurationMs,
      synthesisKey
    });

    currentSample = endSample;
    totalPcmBytes = nextTotalBytes;
  }

  const assembledPcm = Buffer.concat(pcmParts, totalPcmBytes);
  const assembledWavBuffer = createPcmWavBuffer(assembledPcm, config.format);

  return {
    assembledWavBuffer,
    totalSampleCount: currentSample,
    totalDurationMs: (currentSample * 1000) / config.format.sampleRate,
    timingRecords,
    diagnostics: {
      uniqueSynthesisKeysUsed: parsedSpeechByKey.size,
      reusedSynthesisCount: Math.max(0, playbackInstances.length - parsedSpeechByKey.size),
      totalPcmBytes
    }
  };
}

module.exports = {
  assembleLosslessLessonWav
};