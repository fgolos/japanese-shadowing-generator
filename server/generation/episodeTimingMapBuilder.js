"use strict";

const { ERROR_CODES } = require("./constants");
const { FIXED_WAV_PCM_FORMAT } = require("./audioFormat");
const {
  OWN_TEXT_ADAPTIVE_PAUSE_REVISION,
  OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION,
  OWN_TEXT_TURN_CUE_MS,
  V2_FORMULAS,
  PAUSE_ROUNDING_MS,
  buildAdaptivePauseEntryV2
} = require("./ownTextAdaptivePausePolicy");

// Sub-millisecond tolerance for comparing the final endSample-derived duration to totalDurationMs.
const SAMPLE_DURATION_TOLERANCE_MS = 0.5;

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function assertFiniteField(record, field, instanceId) {
  if (!Number.isFinite(record[field])) {
    throw createError(
      ERROR_CODES.TIMING_MAP_INVALID,
      `Timing record for instance ${instanceId} has non-finite field: ${field}`
    );
  }
}

function resolveNonNegativePauseMs(value, fieldName, instanceId) {
  if (!Number.isFinite(value)) {
    return null;
  }

  if (value < 0) {
    throw createError(
      ERROR_CODES.TIMING_MAP_INVALID,
      `Timing record for instance ${instanceId} has negative ${fieldName}: ${value}`
    );
  }

  return value;
}

function buildEpisodeTimingMap(episode, playbackInstances, timingRecords, totalDurationMs) {
  if (!Array.isArray(playbackInstances) || playbackInstances.length === 0) {
    throw createError(ERROR_CODES.INVALID_PLAYBACK_INSTANCES, "playbackInstances must be a non-empty array.");
  }
  if (!Array.isArray(timingRecords)) {
    throw createError(ERROR_CODES.TIMING_MAP_INVALID, "timingRecords must be an array.");
  }
  if (!Number.isFinite(totalDurationMs) || totalDurationMs <= 0) {
    throw createError(ERROR_CODES.TIMING_MAP_INVALID, "totalDurationMs must be a positive finite number.");
  }

  // Reject count mismatch early.
  if (timingRecords.length !== playbackInstances.length) {
    throw createError(
      ERROR_CODES.TIMING_MAP_INVALID,
      `timingRecords count (${timingRecords.length}) does not equal playbackInstances count (${playbackInstances.length}).`
    );
  }

  // Build lookup of known playback instance IDs; reject duplicates.
  const knownInstanceIds = new Set();
  const instById = new Map();
  for (const inst of playbackInstances) {
    const id = String((inst && inst.instanceId) || "").trim();
    if (!id) {
      continue;
    }
    if (knownInstanceIds.has(id)) {
      throw createError(
        ERROR_CODES.DUPLICATE_PLAYBACK_INSTANCE_ID,
        `Duplicate playback instance id in playbackInstances: ${id}`
      );
    }
    knownInstanceIds.add(id);
    instById.set(id, inst);
  }

  // Build timing record lookup; reject blank IDs, unknown IDs, duplicates, and invalid numeric fields.
  const recordByInstanceId = new Map();
  for (const record of timingRecords) {
    const id = String((record && record.instanceId) || "").trim();
    if (!id) {
      throw createError(ERROR_CODES.TIMING_MAP_INVALID, "Timing record has a missing or blank instanceId.");
    }
    if (!knownInstanceIds.has(id)) {
      throw createError(
        ERROR_CODES.TIMING_MAP_INVALID,
        `Timing record references unknown instanceId: ${id}`
      );
    }
    if (recordByInstanceId.has(id)) {
      throw createError(
        ERROR_CODES.DUPLICATE_TIMING_RECORD,
        `Duplicate timing record for instance: ${id}`
      );
    }

    // Validate all numeric fields are finite.
    const numericFields = ["playbackIndex", "startSample", "speechEndSample", "endSample", "startMs", "speechEndMs", "endMs"];
    for (const field of numericFields) {
      assertFiniteField(record, field, id);
    }

    // A marked own-text performance pause has no speech samples by design.
    const instance = instById.get(id);
    if (instance && instance.pauseOnly === true) {
      if (instance.pausePromptLabel !== "full_performance"
        || instance.sectionType !== "own_full_performance"
        || record.startSample !== record.speechEndSample) {
        throw createError(
          ERROR_CODES.TIMING_MAP_INVALID,
          `Pause-only timing record for instance ${id} must be a zero-speech own-text full-performance window.`
        );
      }
    } else if (record.startSample >= record.speechEndSample) {
      throw createError(
        ERROR_CODES.TIMING_MAP_INVALID,
        `Timing record for instance ${id}: startSample (${record.startSample}) must be less than speechEndSample (${record.speechEndSample}).`
      );
    }
    if (record.speechEndSample > record.endSample) {
      throw createError(
        ERROR_CODES.TIMING_MAP_INVALID,
        `Timing record for instance ${id}: speechEndSample (${record.speechEndSample}) must be <= endSample (${record.endSample}).`
      );
    }
    if (Number.isFinite(record.requestedResponseWindowMs)
      || Number.isFinite(record.actualResponseWindowMs)
      || Number.isFinite(record.turnCueDurationMs)
      || Number.isFinite(record.responseStartSample)
      || Number.isFinite(record.responseEndSample)) {
      const expectedCueDurationMs = instance && instance.pausePromptLabel === "full_performance"
        ? 0
        : OWN_TEXT_TURN_CUE_MS;
      const responseFields = [
        "requestedResponseWindowMs",
        "actualResponseWindowMs",
        "turnCueDurationMs",
        "responseStartSample",
        "responseEndSample"
      ];
      if (responseFields.some((field) => !Number.isFinite(record[field]))
        || record.requestedResponseWindowMs <= 0
        || record.requestedResponseWindowMs + expectedCueDurationMs !== instance.pauseAfterMs
        || record.turnCueDurationMs !== expectedCueDurationMs
        || record.turnCueDurationMs < 0
        || record.responseStartSample !== record.speechEndSample + (record.turnCueDurationMs * FIXED_WAV_PCM_FORMAT.sampleRate) / 1000
        || record.responseEndSample !== record.endSample
        || Math.abs(
          record.actualResponseWindowMs
          - ((record.responseEndSample - record.responseStartSample) * 1000) / FIXED_WAV_PCM_FORMAT.sampleRate
        ) > SAMPLE_DURATION_TOLERANCE_MS
        || Math.abs(
          record.actualPauseAfterMs
          - record.turnCueDurationMs
          - record.actualResponseWindowMs
        ) > SAMPLE_DURATION_TOLERANCE_MS) {
        throw createError(ERROR_CODES.TIMING_MAP_INVALID, `Adaptive response-window timing for instance ${id} is inconsistent.`);
      }
    }

    recordByInstanceId.set(id, record);
  }

  const ownTextMetadata = episode && episode.episode_type === "own_text_memorization"
    ? episode.ownTextMemorization
    : null;
  const pausePolicy = ownTextMetadata && ownTextMetadata.pausePolicy;
  if (pausePolicy && pausePolicy.basis === "measured") {
    if (![OWN_TEXT_ADAPTIVE_PAUSE_REVISION, OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION].includes(pausePolicy.version)
      || !Array.isArray(pausePolicy.entries) || pausePolicy.entries.length === 0) {
      throw createError(ERROR_CODES.TIMING_MAP_INVALID, "Measured own-text pause policy is missing or unsupported.");
    }

    const instanceBySourceStepId = new Map();
    for (const instance of playbackInstances) {
      if (!instance || typeof instance.sourceStepId !== "string") {
        continue;
      }
      if (instanceBySourceStepId.has(instance.sourceStepId)) {
        throw createError(ERROR_CODES.TIMING_MAP_INVALID, "Measured own-text timing has ambiguous source-step instances.");
      }
      instanceBySourceStepId.set(instance.sourceStepId, instance);
    }

    const pauseStepIds = new Set();
    if (pausePolicy.version === OWN_TEXT_ADAPTIVE_PAUSE_REVISION) {
      for (const entry of pausePolicy.entries) {
        if (!entry || typeof entry.pauseStepId !== "string" || typeof entry.referenceStepId !== "string"
          || pauseStepIds.has(entry.pauseStepId)
          || !Number.isInteger(entry.referenceSpeechSamples) || entry.referenceSpeechSamples <= 0
          || entry.sampleRate !== FIXED_WAV_PCM_FORMAT.sampleRate
          || !Number.isInteger(entry.responseWindowMs) || entry.responseWindowMs <= 0
          || entry.cueDurationMs !== OWN_TEXT_TURN_CUE_MS
          || entry.pauseAfterMs !== entry.responseWindowMs + entry.cueDurationMs) {
          throw createError(ERROR_CODES.TIMING_MAP_INVALID, "Measured own-text pause policy contains invalid timing metadata.");
        }
        pauseStepIds.add(entry.pauseStepId);

        const pauseInstance = instanceBySourceStepId.get(entry.pauseStepId);
        const referenceInstance = instanceBySourceStepId.get(entry.referenceStepId);
        const pauseRecord = pauseInstance && recordByInstanceId.get(String(pauseInstance.instanceId || "").trim());
        const referenceRecord = referenceInstance
          && recordByInstanceId.get(String(referenceInstance.instanceId || "").trim());
        const expectedCueSamples = (entry.cueDurationMs * FIXED_WAV_PCM_FORMAT.sampleRate) / 1000;
        const expectedResponseSamples = (entry.responseWindowMs * FIXED_WAV_PCM_FORMAT.sampleRate) / 1000;
        const expectedPauseSamples = (entry.pauseAfterMs * FIXED_WAV_PCM_FORMAT.sampleRate) / 1000;
        if (!pauseInstance || !referenceInstance || !pauseRecord || !referenceRecord
          || pauseInstance.expectsLearnerResponse !== true
          || pauseInstance.pauseAfterMs !== entry.pauseAfterMs
          || pauseRecord.requestedPauseAfterMs !== entry.pauseAfterMs
          || !Number.isFinite(pauseRecord.requestedResponseWindowMs)
          || !Number.isFinite(pauseRecord.actualResponseWindowMs)
          || !Number.isFinite(pauseRecord.turnCueDurationMs)
          || !Number.isFinite(pauseRecord.actualPauseAfterMs)
          || !Number.isFinite(pauseRecord.responseStartSample)
          || !Number.isFinite(pauseRecord.responseEndSample)
          || pauseRecord.requestedResponseWindowMs !== entry.responseWindowMs
          || Math.abs(pauseRecord.actualResponseWindowMs - entry.responseWindowMs) > SAMPLE_DURATION_TOLERANCE_MS
          || pauseRecord.turnCueDurationMs !== entry.cueDurationMs
          || Math.abs(pauseRecord.actualPauseAfterMs - entry.pauseAfterMs) > SAMPLE_DURATION_TOLERANCE_MS
          || pauseRecord.responseStartSample - pauseRecord.speechEndSample !== expectedCueSamples
          || pauseRecord.responseEndSample - pauseRecord.responseStartSample !== expectedResponseSamples
          || pauseRecord.endSample - pauseRecord.speechEndSample !== expectedPauseSamples
          || referenceRecord.speechEndSample - referenceRecord.startSample !== entry.referenceSpeechSamples) {
          throw createError(ERROR_CODES.TIMING_MAP_INVALID, "Measured own-text pause timing does not match its policy or synthesized reference.");
        }
      }
    } else {
      for (const entry of pausePolicy.entries) {
        if (!entry || typeof entry.pauseStepId !== "string" || pauseStepIds.has(entry.pauseStepId)
          || !Array.isArray(entry.references) || entry.references.length === 0
          || !Object.prototype.hasOwnProperty.call(V2_FORMULAS, entry.formula)) {
          throw createError(ERROR_CODES.TIMING_MAP_INVALID, "Measured v2 own-text pause policy has invalid references.");
        }
        pauseStepIds.add(entry.pauseStepId);

        let expectedEntry;
        try {
          expectedEntry = buildAdaptivePauseEntryV2({
            pauseStepId: entry.pauseStepId,
            formula: entry.formula,
            basis: "measured",
            references: entry.references
          });
        } catch (error) {
          if (!error || error.code !== "OWN_TEXT_ADAPTIVE_PAUSE_INVALID") throw error;
          throw createError(ERROR_CODES.TIMING_MAP_INVALID, "Measured v2 own-text pause policy contains invalid sample counts.");
        }
        if (entry.referenceSpeechDurationMs !== expectedEntry.referenceSpeechDurationMs
          || entry.responseWindowMs !== expectedEntry.responseWindowMs
          || entry.cueDurationMs !== expectedEntry.cueDurationMs
          || entry.pauseAfterMs !== expectedEntry.pauseAfterMs) {
          throw createError(ERROR_CODES.TIMING_MAP_INVALID, "Measured v2 own-text pause formula does not match its reference samples.");
        }

        const pauseInstance = instanceBySourceStepId.get(entry.pauseStepId);
        const pauseRecord = pauseInstance && recordByInstanceId.get(String(pauseInstance.instanceId || "").trim());
        const expectedReferences = entry.references.map((reference) => {
          const referenceInstance = reference && instanceBySourceStepId.get(reference.referenceStepId);
          const referenceRecord = referenceInstance
            && recordByInstanceId.get(String(referenceInstance.instanceId || "").trim());
          if (!referenceInstance || !referenceRecord
            || referenceInstance.role !== "speaker_female_ja"
            || referenceInstance.synthesisSpeed !== 1
            || reference.sampleRate !== FIXED_WAV_PCM_FORMAT.sampleRate
            || !Number.isInteger(reference.referenceSpeechSamples)
            || reference.referenceSpeechSamples <= 0
            || referenceRecord.speechEndSample - referenceRecord.startSample !== reference.referenceSpeechSamples) {
            return null;
          }
          return reference;
        });
        const isFullPerformance = entry.formula === "full_performance";
        const expectedCueSamples = (entry.cueDurationMs * FIXED_WAV_PCM_FORMAT.sampleRate) / 1000;
        const expectedResponseSamples = (entry.responseWindowMs * FIXED_WAV_PCM_FORMAT.sampleRate) / 1000;
        const expectedPauseSamples = (entry.pauseAfterMs * FIXED_WAV_PCM_FORMAT.sampleRate) / 1000;
        if (expectedReferences.some((reference) => !reference)
          || !pauseInstance || !pauseRecord
          || (isFullPerformance
            ? pauseInstance.pausePromptLabel !== "full_performance"
              || pauseInstance.sectionType !== "own_full_performance"
            : pauseInstance.pausePromptLabel === "full_performance")
          || pauseInstance.expectsLearnerResponse !== true
          || pauseInstance.pauseAfterMs !== entry.pauseAfterMs
          || pauseRecord.requestedPauseAfterMs !== entry.pauseAfterMs
          || !Number.isFinite(pauseRecord.requestedResponseWindowMs)
          || !Number.isFinite(pauseRecord.actualResponseWindowMs)
          || !Number.isFinite(pauseRecord.turnCueDurationMs)
          || !Number.isFinite(pauseRecord.actualPauseAfterMs)
          || !Number.isFinite(pauseRecord.responseStartSample)
          || !Number.isFinite(pauseRecord.responseEndSample)
          || pauseRecord.requestedResponseWindowMs !== entry.responseWindowMs
          || Math.abs(pauseRecord.actualResponseWindowMs - entry.responseWindowMs) > SAMPLE_DURATION_TOLERANCE_MS
          || pauseRecord.turnCueDurationMs !== entry.cueDurationMs
          || Math.abs(pauseRecord.actualPauseAfterMs - entry.pauseAfterMs) > SAMPLE_DURATION_TOLERANCE_MS
          || pauseRecord.responseStartSample - pauseRecord.speechEndSample !== expectedCueSamples
          || pauseRecord.responseEndSample - pauseRecord.responseStartSample !== expectedResponseSamples
          || pauseRecord.endSample - pauseRecord.speechEndSample !== expectedPauseSamples) {
          throw createError(ERROR_CODES.TIMING_MAP_INVALID, "Measured v2 own-text pause timing does not match its references or rendered window.");
        }
      }
    }
  }

  // Walk the ordered playback instances and assemble the map with strict continuity checks.
  const instances = [];
  let prevEndSample = null;

  for (let i = 0; i < playbackInstances.length; i += 1) {
    const inst = playbackInstances[i];
    const instanceId = String((inst && inst.instanceId) || "").trim();

    if (!instanceId) {
      throw createError(ERROR_CODES.TIMING_MAP_INVALID, `Missing instanceId at playback index ${i}.`);
    }

    const record = recordByInstanceId.get(instanceId);
    if (!record) {
      throw createError(
        ERROR_CODES.MISSING_TIMING_RECORD,
        `Missing timing record for instance: ${instanceId}`
      );
    }

    if (record.playbackIndex !== i) {
      throw createError(
        ERROR_CODES.TIMING_MAP_INVALID,
        `Timing record playbackIndex (${record.playbackIndex}) does not match expected (${i}) for instance: ${instanceId}`
      );
    }

    // First record must start at sample 0.
    if (i === 0 && record.startSample !== 0) {
      throw createError(
        ERROR_CODES.TIMING_MAP_INVALID,
        `First timing record must start at sample 0, got ${record.startSample}.`
      );
    }

    // Each subsequent record must start exactly where the previous record ended (no gaps, no overlaps).
    if (i > 0 && record.startSample !== prevEndSample) {
      throw createError(
        ERROR_CODES.TIMING_MAP_INVALID,
        `Gap or overlap between timing records at instance ${instanceId}: expected startSample ${prevEndSample}, got ${record.startSample}.`
      );
    }

    prevEndSample = record.endSample;

    const requestedPauseAfterMs = resolveNonNegativePauseMs(record.requestedPauseAfterMs, "requestedPauseAfterMs", instanceId)
      ?? resolveNonNegativePauseMs(inst.pauseAfterMs, "requestedPauseAfterMs", instanceId)
      ?? 0;
    const derivedActualPauseAfterMs = record.endMs - record.speechEndMs;
    const actualPauseAfterMs = resolveNonNegativePauseMs(record.actualPauseAfterMs, "actualPauseAfterMs", instanceId)
      ?? resolveNonNegativePauseMs(derivedActualPauseAfterMs, "actualPauseAfterMs", instanceId)
      ?? 0;

    const timingInstance = {
      instanceId,
      sourceStepId: inst.sourceStepId || null,
      sectionId: inst.sectionId || null,
      sectionType: inst.sectionType || null,
      playbackIndex: record.playbackIndex,
      occurrence: inst.occurrence || 1,
      startMs: record.startMs,
      speechEndMs: record.speechEndMs,
      endMs: record.endMs,
      startSample: record.startSample,
      speechEndSample: record.speechEndSample,
      endSample: record.endSample,
      requestedPauseAfterMs,
      actualPauseAfterMs
    };
    if (Number.isFinite(record.requestedResponseWindowMs)
      && Number.isFinite(record.actualResponseWindowMs)
      && Number.isFinite(record.turnCueDurationMs)
      && Number.isFinite(record.responseStartSample)
      && Number.isFinite(record.responseEndSample)) {
      timingInstance.requestedResponseWindowMs = record.requestedResponseWindowMs;
      timingInstance.actualResponseWindowMs = record.actualResponseWindowMs;
      timingInstance.turnCueDurationMs = record.turnCueDurationMs;
      timingInstance.responseStartSample = record.responseStartSample;
      timingInstance.responseEndSample = record.responseEndSample;
      timingInstance.responseStartMs = (record.responseStartSample * 1000) / FIXED_WAV_PCM_FORMAT.sampleRate;
      timingInstance.responseEndMs = (record.responseEndSample * 1000) / FIXED_WAV_PCM_FORMAT.sampleRate;
    }
    instances.push(timingInstance);
  }

  // Validate that the final endSample matches totalDurationMs within a sub-millisecond tolerance.
  if (instances.length > 0) {
    const finalEndSample = instances[instances.length - 1].endSample;
    const derivedDurationMs = (finalEndSample * 1000) / FIXED_WAV_PCM_FORMAT.sampleRate;
    const deltaMs = Math.abs(derivedDurationMs - totalDurationMs);
    if (deltaMs > SAMPLE_DURATION_TOLERANCE_MS) {
      throw createError(
        ERROR_CODES.TIMING_MAP_INVALID,
        `Final endSample derived duration (${derivedDurationMs.toFixed(4)}ms) does not match totalDurationMs (${totalDurationMs}ms), delta: ${deltaMs.toFixed(4)}ms.`
      );
    }
  }

  return {
    sampleRate: FIXED_WAV_PCM_FORMAT.sampleRate,
    durationMs: totalDurationMs,
    instances
  };
}

module.exports = {
  buildEpisodeTimingMap
};
