"use strict";

const { ERROR_CODES } = require("./constants");
const { FIXED_WAV_PCM_FORMAT, AUDIO_ASSEMBLY_LIMITS } = require("./audioFormat");
const { parsePcmWavBuffer, createPcmWavBuffer } = require("./wavUtils");
const { durationMsToSampleCount } = require("./silenceGenerator");

const TURN_CUE_MAX_MS = 56;
const TURN_CUE_FREQUENCY_HZ = 932;
const TURN_CUE_PEAK_AMPLITUDE = 0.042;
const MAX_TRAILING_SILENCE_TRIM_MS = 360;
const TRAILING_SILENCE_FLOOR_AMPLITUDE = 180;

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

function assertAssemblyWithinLimits(sampleCount, byteCount, limits) {
  if (sampleCount > limits.MAX_ASSEMBLED_SAMPLES || byteCount > limits.MAX_PCM_BYTES) {
    throw createError(ERROR_CODES.AUDIO_ASSEMBLY_TOO_LARGE, "Assembled audio exceeds the configured size or duration limit.");
  }
}

function generateSilencePcmFromSampleCount(sampleCount, format) {
  const normalizedSampleCount = Number.isFinite(sampleCount) && sampleCount > 0 ? Math.floor(sampleCount) : 0;
  const pcmByteLength = normalizedSampleCount * format.blockAlign;
  return {
    pcmBuffer: pcmByteLength > 0 ? Buffer.alloc(pcmByteLength, 0) : Buffer.alloc(0),
    sampleCount: normalizedSampleCount,
    actualDurationMs: (normalizedSampleCount * 1000) / format.sampleRate
  };
}

function generateTurnCuePcm(sampleCount, format) {
  const normalizedSampleCount = Number.isFinite(sampleCount) && sampleCount > 0 ? Math.floor(sampleCount) : 0;
  if (normalizedSampleCount <= 0) {
    return {
      pcmBuffer: Buffer.alloc(0),
      sampleCount: 0,
      actualDurationMs: 0
    };
  }

  const pcmBuffer = Buffer.alloc(normalizedSampleCount * format.blockAlign, 0);
  const amplitude = Math.max(1, Math.round(32767 * TURN_CUE_PEAK_AMPLITUDE));

  for (let index = 0; index < normalizedSampleCount; index += 1) {
    const progress = normalizedSampleCount <= 1 ? 1 : index / (normalizedSampleCount - 1);
    const envelope = Math.pow(Math.sin(Math.PI * progress), 2.35);
    const frequency = TURN_CUE_FREQUENCY_HZ;
    const radians = (2 * Math.PI * frequency * index) / format.sampleRate;
    const sampleValue = Math.round(Math.sin(radians) * amplitude * envelope);
    pcmBuffer.writeInt16LE(sampleValue, index * format.blockAlign);
  }

  return {
    pcmBuffer,
    sampleCount: normalizedSampleCount,
    actualDurationMs: (normalizedSampleCount * 1000) / format.sampleRate
  };
}

function trimTrailingSilencePcm(pcmBuffer, format) {
  if (!Buffer.isBuffer(pcmBuffer) || pcmBuffer.length === 0) {
    return {
      pcmBuffer: Buffer.alloc(0),
      sampleCount: 0,
      trimmedSampleCount: 0,
      trimmedDurationMs: 0
    };
  }

  const bytesPerFrame = format.blockAlign;
  const sampleCount = Math.floor(pcmBuffer.length / bytesPerFrame);
  if (sampleCount <= 1) {
    return {
      pcmBuffer,
      sampleCount,
      trimmedSampleCount: 0,
      trimmedDurationMs: 0
    };
  }

  const maxTrimSamples = Math.min(
    sampleCount - 1,
    durationMsToSampleCount(MAX_TRAILING_SILENCE_TRIM_MS, format.sampleRate)
  );
  let trimSamples = 0;

  while (trimSamples < maxTrimSamples) {
    const frameIndex = sampleCount - 1 - trimSamples;
    const frameOffset = frameIndex * bytesPerFrame;
    let peak = 0;

    for (let channel = 0; channel < format.channels; channel += 1) {
      const sampleOffset = frameOffset + (channel * format.bytesPerSample);
      const sampleValue = Math.abs(pcmBuffer.readInt16LE(sampleOffset));
      if (sampleValue > peak) {
        peak = sampleValue;
      }
    }

    if (peak > TRAILING_SILENCE_FLOOR_AMPLITUDE) {
      break;
    }

    trimSamples += 1;
  }

  if (trimSamples <= 0) {
    return {
      pcmBuffer,
      sampleCount,
      trimmedSampleCount: 0,
      trimmedDurationMs: 0
    };
  }

  const trimmedSampleCount = sampleCount - trimSamples;
  const trimmedByteLength = trimmedSampleCount * bytesPerFrame;

  return {
    pcmBuffer: pcmBuffer.subarray(0, trimmedByteLength),
    sampleCount: trimmedSampleCount,
    trimmedSampleCount: trimSamples,
    trimmedDurationMs: (trimSamples * 1000) / format.sampleRate
  };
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
  const learnerResponseWindowsByInstance = (input && input.learnerResponseWindowsByInstance) || new Map();
  const adaptiveWindowEntries = learnerResponseWindowsByInstance instanceof Map
    ? [...learnerResponseWindowsByInstance.entries()]
    : Object.entries(learnerResponseWindowsByInstance);

  assertAssemblyInputs(playbackInstances, config.limits);
  if (adaptiveWindowEntries.some(([instanceId, durationMs]) => !instanceId
    || !Number.isInteger(durationMs) || durationMs <= 0)) {
    throw createError(ERROR_CODES.INVALID_PLAYBACK_INSTANCES, "Adaptive learner-response windows must have positive integer durations and instance ids.");
  }

  const synthesisKeyByInstance = toMapByInstance(instanceToSynthesis);
  const parsedSpeechByKey = new Map();
  const adaptiveWindowByInstance = new Map(adaptiveWindowEntries);
  const seenAdaptiveWindows = new Set();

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
    const requestedResponseWindowMs = adaptiveWindowByInstance.get(instanceId);
    if (typeof requestedResponseWindowMs === "number") {
      const isFullPerformance = instance.pausePromptLabel === "full_performance";
      const cueDurationMs = isFullPerformance ? 0 : TURN_CUE_MAX_MS;
      if (instance.expectsLearnerResponse !== true
        || (isFullPerformance && instance.sectionType !== "own_full_performance")
        || instance.pauseAfterMs !== requestedResponseWindowMs + cueDurationMs) {
        throw createError(ERROR_CODES.INVALID_PLAYBACK_INSTANCES, "Adaptive response-window timing must match its canonical cue policy.");
      }
      seenAdaptiveWindows.add(instanceId);
    }
    if (instance.pausePromptLabel === "full_performance"
      && (instance.sectionType !== "own_full_performance"
        || instance.pauseAfterMs !== (typeof requestedResponseWindowMs === "number" ? requestedResponseWindowMs : 90000)
        || instance.expectsLearnerResponse !== true)) {
      throw createError(ERROR_CODES.INVALID_PLAYBACK_INSTANCES, "Full-performance windows must use their canonical own-text learner-response duration.");
    }
    if (instance.pauseOnly === true) {
      if (instance.pausePromptLabel !== "full_performance"
        || instance.sectionType !== "own_full_performance"
        || instance.pauseAfterMs !== (typeof requestedResponseWindowMs === "number" ? requestedResponseWindowMs : 90000)
        || instance.expectsLearnerResponse !== true
        || instance.text !== ""
        || synthesisKey) {
        throw createError(ERROR_CODES.INVALID_PLAYBACK_INSTANCES, "Pause-only audio is restricted to the own-text full-performance window.");
      }
      const pauseAfterMs = Number.isInteger(instance.pauseAfterMs) ? instance.pauseAfterMs : 0;
      const startSample = currentSample;
      if (pauseAfterMs > 0) {
        const totalPauseSampleCount = durationMsToSampleCount(pauseAfterMs, config.format.sampleRate);
        const nextBytes = totalPcmBytes + totalPauseSampleCount * config.format.blockAlign;
        assertAssemblyWithinLimits(currentSample + totalPauseSampleCount, nextBytes, config.limits);
        const silence = generateSilencePcmFromSampleCount(totalPauseSampleCount, config.format);
        pcmParts.push(silence.pcmBuffer);
        totalPcmBytes = nextBytes;
        currentSample += totalPauseSampleCount;
      }
      const endSample = currentSample;
      const timingRecord = {
        instanceId,
        sourceStepId: instance.sourceStepId,
        playbackIndex: instance.playbackIndex,
        playbackOrder: instance.sourcePlaybackOrder,
        startSample,
        speechEndSample: startSample,
        endSample,
        startMs: (startSample * 1000) / config.format.sampleRate,
        speechStartMs: (startSample * 1000) / config.format.sampleRate,
        speechEndMs: (startSample * 1000) / config.format.sampleRate,
        endMs: (endSample * 1000) / config.format.sampleRate,
        requestedPauseAfterMs: pauseAfterMs,
        pauseAfterMs,
        actualPauseAfterMs: pauseAfterMs
      };
      if (typeof requestedResponseWindowMs === "number") {
        timingRecord.requestedResponseWindowMs = requestedResponseWindowMs;
        timingRecord.actualResponseWindowMs = pauseAfterMs;
        timingRecord.turnCueDurationMs = 0;
        timingRecord.responseStartSample = startSample;
        timingRecord.responseEndSample = endSample;
      }
      timingRecords.push(timingRecord);
      continue;
    }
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
    const trimmedSpeech = trimTrailingSilencePcm(parsedSpeech.pcmBuffer, config.format);
    const speechPcm = trimmedSpeech.pcmBuffer;
    const speechSampleCount = trimmedSpeech.sampleCount;
    const speechStartSample = currentSample;
    const speechEndSample = currentSample + speechSampleCount;

    // Insert pause and keep both requested and rendered pause duration for sync consumers.
    const pauseAfterMs = Number.isInteger(instance.pauseAfterMs) ? instance.pauseAfterMs : 0;
    let actualPauseAfterMs = 0;
    let totalPauseSampleCount = 0;
    let cueSampleCount = 0;
    if (pauseAfterMs > 0) {
      totalPauseSampleCount = durationMsToSampleCount(pauseAfterMs, config.format.sampleRate);
      const shouldAddTurnCue = instance.expectsLearnerResponse === true
        && instance.pausePromptLabel !== "full_performance";
      cueSampleCount = shouldAddTurnCue
        ? Math.min(totalPauseSampleCount, durationMsToSampleCount(TURN_CUE_MAX_MS, config.format.sampleRate))
        : 0;
      actualPauseAfterMs = (totalPauseSampleCount * 1000) / config.format.sampleRate;
    }

    const nextSampleCount = speechEndSample + totalPauseSampleCount;
    const nextByteCount = totalPcmBytes + speechPcm.length + totalPauseSampleCount * config.format.blockAlign;
    assertAssemblyWithinLimits(nextSampleCount, nextByteCount, config.limits);

    pcmParts.push(speechPcm);
    totalPcmBytes += speechPcm.length;
    currentSample = speechEndSample;

    if (totalPauseSampleCount > 0) {
      const shouldAddTurnCue = cueSampleCount > 0;
      const cue = shouldAddTurnCue ? generateTurnCuePcm(cueSampleCount, config.format) : null;
      const silence = generateSilencePcmFromSampleCount(totalPauseSampleCount - cueSampleCount, config.format);

      if (cue && cue.pcmBuffer.length > 0) {
        pcmParts.push(cue.pcmBuffer);
        totalPcmBytes += cue.pcmBuffer.length;
        currentSample += cue.sampleCount;
      }

      if (silence.pcmBuffer.length > 0) {
        pcmParts.push(silence.pcmBuffer);
        totalPcmBytes += silence.pcmBuffer.length;
        currentSample += silence.sampleCount;
      }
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
    if (typeof requestedResponseWindowMs === "number") {
      timingRecord.requestedResponseWindowMs = requestedResponseWindowMs;
      timingRecord.actualResponseWindowMs = actualPauseAfterMs - (cueSampleCount * 1000) / config.format.sampleRate;
      timingRecord.turnCueDurationMs = (cueSampleCount * 1000) / config.format.sampleRate;
      timingRecord.responseStartSample = speechEndSample + cueSampleCount;
      timingRecord.responseEndSample = pauseEndSample;
    }

    timingRecords.push(timingRecord);
  }

  if (seenAdaptiveWindows.size !== adaptiveWindowByInstance.size) {
    throw createError(ERROR_CODES.INVALID_PLAYBACK_INSTANCES, "An adaptive learner-response window did not match an assembled playback instance.");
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
  assembleLosslessEpisodeWav,
  trimTrailingSilencePcm
};
