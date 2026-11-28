"use strict";

const { parsePcmWavBuffer } = require("./wavUtils");
const { expandEpisodePlaybackInstances } = require("./episodePlaybackInstanceExpander");
const {
  budgetPlaybackSteps,
  estimateStepSpeechMs,
  resolveBudgetSourceStepId
} = require("./episodeDurationBudgeter");

const CALIBRATION_ERROR_CODE = "EPISODE_DURATION_CALIBRATION_INVALID";

function createError(message) {
  const error = new Error(message);
  error.code = CALIBRATION_ERROR_CODE;
  return error;
}

/**
 * Derive the measured speech duration for a single synthesized result.
 *
 * Priority follows the provider result shapes:
 *   1. top-level durationMs (mock synthesizer)
 *   2. diagnostics.durationMs (azure synthesizer)
 *   3. parsed WAV duration (fallback for any PCM WAV payload)
 *
 * Returns NaN when no usable measurement is available.
 */
function measuredSpeechMs(result) {
  if (!result || typeof result !== "object") {
    return NaN;
  }
  if (Number.isFinite(result.durationMs) && result.durationMs >= 0) {
    return result.durationMs;
  }
  if (
    result.diagnostics
    && typeof result.diagnostics === "object"
    && Number.isFinite(result.diagnostics.durationMs)
    && result.diagnostics.durationMs >= 0
  ) {
    return result.diagnostics.durationMs;
  }
  if (result.wavBuffer) {
    try {
      const parsed = parsePcmWavBuffer(result.wavBuffer);
      if (parsed && Number.isFinite(parsed.durationMs) && parsed.durationMs >= 0) {
        return parsed.durationMs;
      }
    } catch (_error) {
      // Fall through to NaN; a WAV that cannot be parsed is treated as missing.
    }
  }
  return NaN;
}

function canonicalizePlaybackSteps(steps) {
  return JSON.stringify(
    (Array.isArray(steps) ? steps : []).map((step) => {
      const normalized = {};
      for (const key of Object.keys(step || {}).sort()) {
        normalized[key] = step[key];
      }
      return normalized;
    })
  );
}

/**
 * Post-synthesis measured duration recalibration.
 *
 * Re-runs the shared deterministic budgeting policy engine, but with per-step
 * speech durations derived from audio that was ALREADY synthesized for the
 * episode. This never calls the speech provider again: measured durations come
 * exclusively from `synthesizedByKey`, and the rebuilt synthesis plan reuses the
 * initial synthesis identities (keys) so every measured playback instance maps
 * to already-synthesized audio.
 *
 * Fail-closed: if the recalibrated plan ever references a step whose base
 * identity was not part of the initial synthesis, the function throws instead of
 * inventing a new synthesis request.
 *
 * @param {object} input
 * @param {Array<object>} input.sourcePlaybackSteps Pre-budget playback steps (deep copy).
 * @param {Array<object>} input.initialPlaybackSteps Budgeted (estimated) playback steps.
 * @param {Array<object>} input.initialPlaybackInstances Instances from the initial budget.
 * @param {object} input.initialSynthesisPlan { synthesisRequests, instanceToSynthesis }.
 * @param {object} input.synthesizedByKey Map of synthesisKey -> synthesis result.
 * @returns {{ playbackSteps, playbackInstances, synthesisPlan, measuredDurationBudget }}
 */
function calibrateEpisodeDurationFromSynthesis(input) {
  const cfg = input && typeof input === "object" ? input : {};
  const sourcePlaybackSteps = Array.isArray(cfg.sourcePlaybackSteps) ? cfg.sourcePlaybackSteps : null;
  const initialPlaybackSteps = Array.isArray(cfg.initialPlaybackSteps) ? cfg.initialPlaybackSteps : [];
  const initialPlaybackInstances = Array.isArray(cfg.initialPlaybackInstances)
    ? cfg.initialPlaybackInstances
    : [];
  const initialSynthesisPlan = cfg.initialSynthesisPlan && typeof cfg.initialSynthesisPlan === "object"
    ? cfg.initialSynthesisPlan
    : {};
  const synthesizedByKey = cfg.synthesizedByKey && typeof cfg.synthesizedByKey === "object"
    ? cfg.synthesizedByKey
    : {};

  if (!sourcePlaybackSteps) {
    throw createError("sourcePlaybackSteps must be an array.");
  }

  const initialRequests = Array.isArray(initialSynthesisPlan.synthesisRequests)
    ? initialSynthesisPlan.synthesisRequests
    : [];
  const initialLinks = Array.isArray(initialSynthesisPlan.instanceToSynthesis)
    ? initialSynthesisPlan.instanceToSynthesis
    : [];

  // Map base source step id -> synthesis key using the initial plan. Because the
  // synthesis key is independent of stepId (it depends on speakable text, speed,
  // role and voice), every occurrence and every practice pass of the same source
  // step resolves to the same key. Pass suffixes are stripped for the base id.
  const instanceIdToSourceStepId = new Map();
  for (const instance of initialPlaybackInstances) {
    if (instance && instance.instanceId) {
      instanceIdToSourceStepId.set(instance.instanceId, instance.sourceStepId);
    }
  }

  const stepIdToKey = new Map();
  for (const link of initialLinks) {
    const sourceStepId = instanceIdToSourceStepId.get(link && link.instanceId);
    if (!sourceStepId) {
      continue;
    }
    const baseId = resolveBudgetSourceStepId(sourceStepId);
    if (!stepIdToKey.has(baseId)) {
      stepIdToKey.set(baseId, link.synthesisKey);
    }
  }

  // Collect the measured speech duration for each initial synthesis request.
  const measuredMsByKey = new Map();
  let missing = 0;
  for (const request of initialRequests) {
    const key = request && request.synthesisKey;
    const ms = measuredSpeechMs(synthesizedByKey[key]);
    if (Number.isFinite(ms) && ms >= 0) {
      measuredMsByKey.set(key, ms);
    } else {
      missing += 1;
    }
  }

  // Measured estimator: resolve a step to its measured speech duration. When no
  // measurement is available for a step, return NaN so the shared budgeter falls
  // back to its deterministic per-step estimate (partial-data resilience).
  const measuredEstimator = (step) => {
    const baseId = resolveBudgetSourceStepId(String((step && step.stepId) || ""));
    const key = stepIdToKey.get(baseId);
    if (key && measuredMsByKey.has(key)) {
      return measuredMsByKey.get(key);
    }
    return NaN;
  };

  // Aggregate estimated-vs-measured ratio across measured source steps (diagnostics only).
  let sumEstimated = 0;
  let sumMeasured = 0;
  let measuredSpeechItemCount = 0;
  for (const step of sourcePlaybackSteps) {
    const measured = measuredEstimator(step);
    if (Number.isFinite(measured) && measured >= 0) {
      sumEstimated += estimateStepSpeechMs(step);
      sumMeasured += measured;
      measuredSpeechItemCount += 1;
    }
  }
  const estimatedToMeasuredSpeechRatio = sumEstimated > 0
    ? Number((sumMeasured / sumEstimated).toFixed(4))
    : null;

  // Re-run the shared OBSERVATIONAL estimator with measured speech durations. No
  // replay passes, repeat cycles, or pause scaling are ever introduced: the
  // measured steps are the source steps unchanged, only the per-step speech
  // duration is measured instead of estimated.
  const budget = budgetPlaybackSteps(sourcePlaybackSteps, {
    estimateSpeechMs: measuredEstimator,
    basis: "measured_synthesis"
  });

  const diagnostics = budget.diagnostics;

  // Rebuild playback instances from the recalibrated steps.
  const playbackInstances = expandEpisodePlaybackInstances(budget.playbackSteps);

  // Rebuild the synthesis plan by REUSING the initial synthesis identities. No
  // new synthesis request can be introduced: every measured instance must map to
  // an initial key or the calibration fails closed.
  const requestByKey = new Map();
  for (const request of initialRequests) {
    if (request && request.synthesisKey) {
      requestByKey.set(request.synthesisKey, request);
    }
  }

  const measuredRequestByKey = new Map();
  const instanceToSynthesis = [];
  for (const instance of playbackInstances) {
    if (instance.pauseOnly === true) {
      instanceToSynthesis.push({
        instanceId: instance.instanceId,
        role: instance.role,
        synthesisKey: null
      });
      continue;
    }
    const baseId = resolveBudgetSourceStepId(instance.sourceStepId);
    const key = stepIdToKey.get(baseId);
    if (!key) {
      throw createError("measured recalibration referenced an unsynthesized step identity.");
    }
    instanceToSynthesis.push({
      instanceId: instance.instanceId,
      role: instance.role,
      synthesisKey: key
    });
    let request = measuredRequestByKey.get(key);
    if (!request) {
      const initialRequest = requestByKey.get(key);
      if (!initialRequest) {
        throw createError("measured recalibration referenced an unsynthesized synthesis key.");
      }
      request = { ...initialRequest, playbackInstanceIds: [] };
      measuredRequestByKey.set(key, request);
    }
    request.playbackInstanceIds.push(instance.instanceId);
  }
  const synthesisRequests = Array.from(measuredRequestByKey.values());

  // Public measured-duration diagnostics (no text/keys/voices/exceptions). The
  // measured projection is reported for transparency only; it is never compared
  // to a runtime target because no exact-duration target exists.
  const projectedAfterSec = diagnostics.estimatedAfterSec;

  const warnings = [];
  if (missing > 0) {
    warnings.push("DURATION_MEASURED_DATA_INCOMPLETE");
  }

  // Whether the measured recalibration changed the playback plan versus the
  // initial estimated plan. In the observational model the steps are never
  // duplicated or reordered, so this only reflects benign resequencing.
  const replanApplied = canonicalizePlaybackSteps(initialPlaybackSteps)
    !== canonicalizePlaybackSteps(budget.playbackSteps);

  const measuredDurationBudget = {
    schemaVersion: diagnostics.schemaVersion,
    basis: "measured_synthesis",
    status: "observational",
    estimatorVersion: diagnostics.estimatorVersion,
    estimatedDurationSec: projectedAfterSec,
    projectedAfterSec,
    appliedStrategy: diagnostics.appliedStrategy.slice(),
    passCount: diagnostics.passCount,
    replanApplied,
    measuredSpeechItemCount,
    missingMeasurementCount: missing,
    estimatedToMeasuredSpeechRatio,
    warnings
  };

  return {
    playbackSteps: budget.playbackSteps,
    playbackInstances,
    synthesisPlan: {
      synthesisRequests,
      instanceToSynthesis
    },
    measuredDurationBudget
  };
}

module.exports = {
  calibrateEpisodeDurationFromSynthesis,
  measuredSpeechMs,
  CALIBRATION_ERROR_CODE
};
