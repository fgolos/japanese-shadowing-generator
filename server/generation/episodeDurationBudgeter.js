"use strict";

// Stage 4: observational playback-duration estimation.
//
// The whole-practice replay-pass product model has been REMOVED. Episode duration
// is no longer a controlled target: playback steps are never duplicated into
// additional practice passes, bounded repeat/shadow cycles, or stretched
// learner-response pauses to hit an exact runtime. Content volume is chosen up
// front via practiceLength (short/normal/long); the resulting runtime is a
// best-effort, observational consequence of the unique generated content.
//
// This module now only reports a deterministic duration ESTIMATE over the
// playback steps derived from an already-built, already-validated canonical
// episode. It never mutates the canonical episode and never invents, rewrites,
// omits, truncates, reorders, or duplicates content.

const { SYNTHESIS_SPEED_BOUNDS } = require("./constants");

// Versioned contract identifiers for the duration diagnostics. The deterministic
// character-rate estimator is an explicit, named contract so both estimated
// (pre-synthesis) and measured (post-synthesis) observation can be reasoned about
// independently of the surrounding pipeline.
const DURATION_BUDGET_SCHEMA_VERSION = "duration_budget_v1";
const DETERMINISTIC_ESTIMATOR_VERSION = "char_rate_v1";

// Section types that contain learner practice. Retained only so downstream
// consumers can classify practice sections; it no longer drives any replay.
const PRACTICE_SECTION_TYPES = new Set([
  "guided_dialogue",
  "progressive_sentences",
  "transformation_practice",
  "vocabulary_practice",
  "production_practice"
]);

// Deterministic speech-duration model (offline, no synthesis required). The
// absolute calibration only needs to be internally consistent: the estimator and
// the acceptance tests use this same model, so the produced estimates are stable
// and reproducible.
const SPEECH_BASE_MS = 350;
const MS_PER_JP_CHAR = 140;
const MS_PER_LATIN_CHAR = 55;

const BUDGETER_ERROR_CODE = "EPISODE_DURATION_BUDGET_INVALID";

function createError(message) {
  const error = new Error(message);
  error.code = BUDGETER_ERROR_CODE;
  return error;
}

function countJapaneseCharacters(text) {
  const matches = String(text || "").match(/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/g);
  return matches ? matches.length : 0;
}

// Speech estimation may use a normalized copy of the text without mutating the
// stored playback-step text.
function resolveSpeakableTextForEstimate(step) {
  if (step && typeof step.speechText === "string" && step.speechText.trim()) {
    return step.speechText.trim();
  }
  return String((step && step.text) || "").trim();
}

function clampSynthesisSpeed(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return 1;
  }
  return Math.max(SYNTHESIS_SPEED_BOUNDS.MIN, Math.min(SYNTHESIS_SPEED_BOUNDS.MAX, numeric));
}

// The default deterministic speech estimator (one occurrence, excluding trailing
// pause and repeatCount). This is the "char_rate_v1" estimator contract. It is
// used for pre-synthesis budgeting and as a safe fallback for any step whose
// measured duration is unavailable during post-synthesis recalibration.
function estimateStepSpeechMs(step) {
  const text = resolveSpeakableTextForEstimate(step);
  if (!text) {
    return 0;
  }
  const jpChars = countJapaneseCharacters(text);
  const raw = jpChars > 0
    ? SPEECH_BASE_MS + jpChars * MS_PER_JP_CHAR
    : SPEECH_BASE_MS + text.length * MS_PER_LATIN_CHAR;
  // Slower synthesis speed (e.g. 0.9) lengthens the utterance.
  return raw / clampSynthesisSpeed(step && step.synthesisSpeed);
}

// Resolve the speech-duration estimator for a budgeting run. When an injectable
// resolver is supplied (e.g. measured synthesis durations) it is used, but any
// non-finite or negative result falls back to the deterministic estimator so the
// shared policy engine always operates on finite, non-negative milliseconds.
function resolveSpeechEstimator(estimateSpeechMs) {
  if (typeof estimateSpeechMs !== "function") {
    return estimateStepSpeechMs;
  }
  return (step) => {
    const value = Number(estimateSpeechMs(step));
    return Number.isFinite(value) && value >= 0 ? value : estimateStepSpeechMs(step);
  };
}

// Recover the canonical (pass-1) playback step id from any duplicated additional
// pass id (`<baseId>__pN`). Additional whole practice passes replay existing
// steps under a deterministic suffixed id; measured recalibration uses this to
// map a duplicated step back to its single synthesis identity.
function resolveBudgetSourceStepId(stepId) {
  return String(stepId || "").replace(/__p\d+$/, "");
}

// Estimate the total playback duration contributed by a single step including
// its trailing pause and all repeat occurrences.
function estimateStepTotalMs(step, estimateSpeech = estimateStepSpeechMs) {
  const repeatCount = Number.isInteger(step && step.repeatCount) && step.repeatCount >= 1
    ? step.repeatCount
    : 1;
  const pauseAfterMs = Number.isFinite(step && step.pauseAfterMs) && step.pauseAfterMs > 0
    ? step.pauseAfterMs
    : 0;
  return (estimateSpeech(step) + pauseAfterMs) * repeatCount;
}

// Deterministic estimate of a flat playback-step list's total duration in ms.
function estimatePlaybackStepsDurationMs(steps, estimateSpeech = estimateStepSpeechMs) {
  const list = Array.isArray(steps) ? steps : [];
  let total = 0;
  for (const step of list) {
    total += estimateStepTotalMs(step, estimateSpeech);
  }
  return total;
}

function isPracticeSectionType(sectionType) {
  return PRACTICE_SECTION_TYPES.has(String(sectionType || "").trim());
}

function toSeconds(ms) {
  return Math.round(ms) / 1000;
}

// Preserve deterministic playback order on the returned copy.
function resequence(steps) {
  for (let i = 0; i < steps.length; i += 1) {
    steps[i].playbackOrder = i;
  }
  return steps;
}

/**
 * Observe (estimate) the playback duration of a flat playback-step list WITHOUT
 * changing its content. The canonical episode is never touched and no replay is
 * ever introduced: the returned playback steps are the input steps unchanged.
 *
 * The same deterministic estimator drives both pre-synthesis (estimated) and
 * post-synthesis (measured) observation; the only difference is the injected
 * speech-duration estimator. There are no duration-target levers: content volume
 * is chosen up front via practiceLength, and runtime is an observational result.
 *
 * @param {Array<object>} playbackSteps playback steps from buildPlaybackStepsFromEpisode.
 * @param {object} options { estimateSpeechMs?, basis? }
 * @returns {{ playbackSteps: Array<object>, diagnostics: object }}
 */
function budgetPlaybackSteps(playbackSteps, options) {
  if (!Array.isArray(playbackSteps)) {
    throw createError("playbackSteps must be an array.");
  }

  const opts = options && typeof options === "object" ? options : {};
  const estimateSpeech = resolveSpeechEstimator(opts.estimateSpeechMs);
  const basis = opts.basis === "measured_synthesis" ? "measured_synthesis" : "estimated";
  const cloned = playbackSteps.map((step) => ({ ...step }));
  const estimatedMs = estimatePlaybackStepsDurationMs(cloned, estimateSpeech);

  return {
    playbackSteps: resequence(cloned),
    diagnostics: {
      schemaVersion: DURATION_BUDGET_SCHEMA_VERSION,
      basis,
      status: "observational",
      estimatorVersion: DETERMINISTIC_ESTIMATOR_VERSION,
      estimatedDurationSec: toSeconds(estimatedMs),
      // Retained for backward compatibility with existing diagnostics consumers;
      // equal to estimatedDurationSec because no budgeting mutation occurs.
      estimatedAfterSec: toSeconds(estimatedMs),
      // Exactly one pass over the unique content; replay passes were removed.
      passCount: 1,
      appliedStrategy: [],
      warnings: []
    }
  };
}

module.exports = {
  budgetPlaybackSteps,
  estimatePlaybackStepsDurationMs,
  estimateStepSpeechMs,
  estimateStepTotalMs,
  resolveSpeechEstimator,
  resolveBudgetSourceStepId,
  isPracticeSectionType,
  PRACTICE_SECTION_TYPES,
  BUDGETER_ERROR_CODE,
  DURATION_BUDGET_SCHEMA_VERSION,
  DETERMINISTIC_ESTIMATOR_VERSION
};
