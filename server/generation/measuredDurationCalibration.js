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
 * @param {number} input.targetDurationSec Resolved target duration in seconds.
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
  const targetDurationSec = cfg.targetDurationSec;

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

  // Re-run the shared budgeting policy engine with measured speech durations.
  const budget = budgetPlaybackSteps(sourcePlaybackSteps, {
    targetDurationSec,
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

  // Public measured-duration diagnostics (no text/keys/voices/exceptions).
  const projectedAfterSec = diagnostics.estimatedAfterSec;
  const targetMinSec = diagnostics.targetMinSec;
  const targetMaxSec = diagnostics.targetMaxSec;

  const warnings = [];
  if (diagnostics.warnings.includes("BUDGET_MANDATORY_CONTENT_EXCEEDS_TARGET")) {
    warnings.push("DURATION_MANDATORY_CONTENT_EXCEEDS_TARGET");
  }
  // The measured projection can land outside the target band after every bounded
  // lever the shared budget policy could apply has already been attempted (whole
  // practice passes, repeat/shadow cycles, and pause scaling). Whenever the final
  // measured projection is below the band minimum or above the band maximum, the
  // outcome is surfaced as unreachable-within-limits WITHOUT changing the target
  // band and WITHOUT adding silence filler. The pass-count position (maxed or
  // floored) is not part of this public decision.
  const belowBand = Number.isFinite(targetMinSec) && Number.isFinite(projectedAfterSec)
    && projectedAfterSec < targetMinSec;
  const aboveBand = Number.isFinite(targetMaxSec) && Number.isFinite(projectedAfterSec)
    && projectedAfterSec > targetMaxSec;
  const outsideTargetBand = belowBand || aboveBand;
  if (outsideTargetBand) {
    warnings.push("DURATION_TARGET_UNREACHABLE_WITHIN_LIMITS");
  }
  if (missing > 0) {
    warnings.push("DURATION_MEASURED_DATA_INCOMPLETE");
  }

  // Whether the measured recalibration actually changed the playback plan versus
  // the initial estimated plan. A changed plan must never be reported as
  // "unchanged", even when the measured budgeter applied no explicit lever
  // strategy of its own (e.g. a single measured pass replacing a multi-pass
  // estimate).
  const replanApplied = canonicalizePlaybackSteps(initialPlaybackSteps)
    !== canonicalizePlaybackSteps(budget.playbackSteps);

  let status;
  if (diagnostics.targetDurationSec === null) {
    status = "unavailable";
  } else if (
    warnings.includes("DURATION_MANDATORY_CONTENT_EXCEEDS_TARGET")
    || warnings.includes("DURATION_TARGET_UNREACHABLE_WITHIN_LIMITS")
  ) {
    status = "limited";
  } else if (diagnostics.appliedStrategy.length > 0 || replanApplied) {
    status = "applied";
  } else {
    status = "unchanged";
  }

  const measuredDurationBudget = {
    schemaVersion: diagnostics.schemaVersion,
    basis: "measured_synthesis",
    status,
    estimatorVersion: diagnostics.estimatorVersion,
    targetDurationSec: diagnostics.targetDurationSec,
    targetMinSec,
    targetMaxSec,
    projectedBeforeSec: diagnostics.estimatedBeforeSec,
    projectedAfterSec,
    appliedStrategy: diagnostics.appliedStrategy.slice(),
    passCount: diagnostics.passCount,
    ratio: diagnostics.ratio,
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
