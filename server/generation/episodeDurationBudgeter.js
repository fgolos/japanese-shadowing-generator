"use strict";

// Stage 4: deterministic playback-duration budgeting.
//
// targetDurationSec must control HOW existing content is practised, not HOW MUCH
// unique content is invented. This module budgets the flat PLAYBACK STEPS derived
// from an already-built, already-validated canonical episode. It never mutates the
// canonical episode and it never invents, rewrites, omits, truncates, or reorders
// unique content. It only scales playback by:
//   1. adding whole additional practice passes over the existing steps,
//   2. bounded repeat/shadow cycles on practice steps, and
//   3. bounded learner-response pause adjustments.
//
// Intro/outro steps and listen-only natural passes are never duplicated as
// filler, and no silence-only filler is ever added.

const { SYNTHESIS_SPEED_BOUNDS } = require("./constants");
const { getTargetDurationBand } = require("./generationSettings");

// Versioned contract identifiers for the duration-budget diagnostics. The
// deterministic character-rate estimator is an explicit, named contract so both
// estimated (pre-synthesis) and measured (post-synthesis) budgeting can be
// reasoned about and evolved independently of the surrounding pipeline.
const DURATION_BUDGET_SCHEMA_VERSION = "duration_budget_v1";
const DETERMINISTIC_ESTIMATOR_VERSION = "char_rate_v1";

// Section types that contain learner practice and may therefore be repeated as
// additional whole passes. Everything else (brief_intro, brief_outro, the
// listen-only natural_dialogue_* passes, setup, etc.) is left untouched.
const PRACTICE_SECTION_TYPES = new Set([
  "guided_dialogue",
  "progressive_sentences",
  "transformation_practice",
  "vocabulary_practice"
]);

// Deterministic speech-duration model (offline, no synthesis required). The
// absolute calibration only needs to be internally consistent: the budgeter and
// the acceptance tests use this same estimator, so the produced ratios are
// stable and reproducible.
const SPEECH_BASE_MS = 350;
const MS_PER_JP_CHAR = 140;
const MS_PER_LATIN_CHAR = 55;

// Safe caps for the budgeting levers.
const MAX_PRACTICE_PASSES = 8;
const MAX_REPEAT_COUNT = 4; // honoured end-to-end by the playback pipeline; contract bound.
const MIN_PAUSE_MS = 400;
const MAX_PAUSE_MS = 5600;
const MAX_PAUSE_FACTOR = 2.0;
const MIN_PAUSE_FACTOR = 0.5;

// Acceptance band targets.
const TARGET_LOWER_RATIO = 0.9;
const TARGET_UPPER_RATIO = 1.05;
const OVERSHOOT_GUARD_RATIO = 1.08;
const HARD_OVER_RATIO = 1.2;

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

function isPracticeStep(step) {
  return Boolean(step) && isPracticeSectionType(step.sectionType);
}

function isLearnerResponseStep(step) {
  return Boolean(step) && step.expectsLearnerResponse === true;
}

function isRepeatableInteraction(step) {
  const interaction = String((step && step.interaction) || "").trim();
  return interaction === "repeat" || interaction === "shadow";
}

function clampPauseMs(value) {
  return Math.max(MIN_PAUSE_MS, Math.min(MAX_PAUSE_MS, Math.round(Number(value) || 0)));
}

// Group a flat playback-step list into contiguous runs that share the same
// sectionId, preserving order.
function groupContiguousSections(steps) {
  const groups = [];
  let current = null;
  for (const step of steps) {
    if (!current || current.sectionId !== step.sectionId) {
      current = { sectionId: step.sectionId, sectionType: step.sectionType, steps: [] };
      groups.push(current);
    }
    current.steps.push(step);
  }
  return groups;
}

// Lever 1: append whole additional practice passes. Each practice section's
// canonical (first-pass) steps keep their original stepId; passes 2..N replay the
// exact same steps with unique deterministic stepId `${baseStepId}__p${n}`. All
// other fields (sectionId, sectionType, role, text, speechText, pronunciation_kana,
// repeatCount, pauseAfterMs, synthesisSpeed, interaction, expectsLearnerResponse)
// are preserved verbatim. Duplicates are inserted immediately after the run.
function expandPracticePasses(steps, passCount) {
  if (passCount <= 1) {
    return steps.map((step) => ({ ...step }));
  }

  const groups = groupContiguousSections(steps);
  const rebuilt = [];
  for (const group of groups) {
    rebuilt.push(...group.steps.map((step) => ({ ...step })));
    if (!isPracticeSectionType(group.sectionType)) {
      continue;
    }
    for (let pass = 2; pass <= passCount; pass += 1) {
      for (const baseStep of group.steps) {
        rebuilt.push({ ...baseStep, stepId: `${baseStep.stepId}__p${pass}` });
      }
    }
  }
  return rebuilt;
}

function estimatePracticeMs(steps, estimateSpeech = estimateStepSpeechMs) {
  let total = 0;
  for (const step of steps) {
    if (isPracticeStep(step)) {
      total += estimateStepTotalMs(step, estimateSpeech);
    }
  }
  return total;
}

function estimateFixedMs(steps, estimateSpeech = estimateStepSpeechMs) {
  let total = 0;
  for (const step of steps) {
    if (!isPracticeStep(step)) {
      total += estimateStepTotalMs(step, estimateSpeech);
    }
  }
  return total;
}

// Lever 2: bounded repeat/shadow cycles. Increment repeatCount one step at a time
// (in deterministic playback order) up to MAX_REPEAT_COUNT, only while it does not
// push the estimate past the overshoot guard.
function applyRepeatCycles(steps, fixedMs, targetMs, estimateSpeech = estimateStepSpeechMs) {
  const repeatable = steps.filter((step) => isPracticeStep(step) && isRepeatableInteraction(step));
  let applied = false;
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const step of repeatable) {
      if (step.repeatCount >= MAX_REPEAT_COUNT) {
        continue;
      }
      const current = fixedMs + estimatePracticeMs(steps, estimateSpeech);
      if (current >= targetMs) {
        return applied;
      }
      const perOccurrence = estimateSpeech(step)
        + (Number.isFinite(step.pauseAfterMs) && step.pauseAfterMs > 0 ? step.pauseAfterMs : 0);
      const projected = current + perOccurrence;
      if (projected > targetMs * OVERSHOOT_GUARD_RATIO) {
        continue;
      }
      step.repeatCount += 1;
      applied = true;
      progressed = true;
    }
  }
  return applied;
}

// Lever 3: bounded learner-response pause scaling to close (or reduce) the
// remaining gap smoothly. Returns the factor actually applied (1 == no change).
function applyPauseScaling(steps, fixedMs, targetMs, estimateSpeech = estimateStepSpeechMs) {
  const pauseSteps = steps.filter(
    (step) => isPracticeStep(step)
      && isLearnerResponseStep(step)
      && Number.isFinite(step.pauseAfterMs)
      && step.pauseAfterMs > 0
  );
  if (pauseSteps.length === 0) {
    return 1;
  }

  const practiceMs = estimatePracticeMs(steps, estimateSpeech);
  const currentTotal = fixedMs + practiceMs;
  const pauseTotal = pauseSteps.reduce((sum, step) => sum + step.pauseAfterMs, 0);
  if (pauseTotal <= 0) {
    return 1;
  }

  const remaining = targetMs - currentTotal;
  let factor = 1 + remaining / pauseTotal;
  factor = Math.max(MIN_PAUSE_FACTOR, Math.min(MAX_PAUSE_FACTOR, factor));
  if (Math.abs(factor - 1) < 0.0001) {
    return 1;
  }

  for (const step of pauseSteps) {
    step.pauseAfterMs = clampPauseMs(step.pauseAfterMs * factor);
  }
  return factor;
}

function resolveTargetMs(targetDurationSec) {
  const numeric = Number(targetDurationSec);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return null;
  }
  return Math.round(numeric) * 1000;
}

function toSeconds(ms) {
  return Math.round(ms) / 1000;
}

// Re-number playbackOrder sequentially so duplicated passes occupy the correct
// deterministic positions.
function resequence(steps) {
  for (let i = 0; i < steps.length; i += 1) {
    steps[i].playbackOrder = i;
  }
  return steps;
}

/**
 * Deterministically budget a flat playback-step list toward targetDurationSec
 * without changing its unique content. The canonical episode is never touched.
 *
 * The same shared policy engine drives both pre-synthesis (estimated) and
 * post-synthesis (measured) budgeting. The only difference is the injected
 * speech-duration estimator; the levers (whole practice passes, bounded
 * repeat/shadow cycles, bounded learner-response pauses) are identical.
 *
 * @param {Array<object>} playbackSteps playback steps from buildPlaybackStepsFromEpisode.
 * @param {object} options { targetDurationSec, estimateSpeechMs?, basis? }
 * @returns {{ playbackSteps: Array<object>, diagnostics: object }}
 */
function budgetPlaybackSteps(playbackSteps, options) {
  if (!Array.isArray(playbackSteps)) {
    throw createError("playbackSteps must be an array.");
  }

  const opts = options && typeof options === "object" ? options : {};
  const estimateSpeech = resolveSpeechEstimator(opts.estimateSpeechMs);
  const basis = opts.basis === "measured_synthesis" ? "measured_synthesis" : "estimated";
  const targetMs = resolveTargetMs(opts.targetDurationSec);
  const cloned = playbackSteps.map((step) => ({ ...step }));
  const estimatedBeforeMs = estimatePlaybackStepsDurationMs(cloned, estimateSpeech);

  // Duration band for the resolved target (diagnostics only; the existing
  // point-target budgeting behavior is unchanged).
  const band = targetMs === null ? null : getTargetDurationBand(Math.round(targetMs / 1000));

  const baseDiagnostics = {
    schemaVersion: DURATION_BUDGET_SCHEMA_VERSION,
    basis,
    status: "skipped",
    estimatorVersion: DETERMINISTIC_ESTIMATOR_VERSION,
    targetDurationSec: targetMs === null ? null : Math.round(targetMs / 1000),
    targetMinSec: band ? band.minSec : null,
    targetMaxSec: band ? band.maxSec : null,
    estimatedBeforeSec: toSeconds(estimatedBeforeMs),
    estimatedAfterSec: toSeconds(estimatedBeforeMs),
    appliedStrategy: [],
    passCount: 1,
    ratio: null,
    warnings: []
  };

  // Without a usable target we leave the playback steps exactly as built.
  if (targetMs === null) {
    baseDiagnostics.status = "skipped";
    baseDiagnostics.warnings.push("BUDGET_TARGET_MISSING");
    return { playbackSteps: resequence(cloned), diagnostics: baseDiagnostics };
  }

  const hasPractice = cloned.some(isPracticeStep);
  if (!hasPractice) {
    baseDiagnostics.status = "unchanged";
    baseDiagnostics.ratio = estimatedBeforeMs / targetMs;
    baseDiagnostics.warnings.push("BUDGET_NO_PRACTICE_SECTION");
    return { playbackSteps: resequence(cloned), diagnostics: baseDiagnostics };
  }

  const unitMs = estimatePracticeMs(cloned, estimateSpeech); // one canonical pass
  const fixedMs = estimateFixedMs(cloned, estimateSpeech); // intro/outro/listen-only, constant

  const appliedStrategy = [];

  // Lever 1: whole additional practice passes. Choose the pass count whose total
  // lands at or just below the target so finer levers can close the gap upward.
  let passCount = 1;
  if (unitMs > 0) {
    const ideal = Math.floor((targetMs - fixedMs) / unitMs);
    passCount = Math.max(1, Math.min(MAX_PRACTICE_PASSES, ideal));
    // If staying one pass under leaves us far below target and one more pass would
    // not breach the hard-over guard, prefer the closer pass count.
    const underTotal = fixedMs + unitMs * passCount;
    const overTotal = fixedMs + unitMs * (passCount + 1);
    if (
      passCount < MAX_PRACTICE_PASSES
      && targetMs - underTotal > overTotal - targetMs
      && overTotal <= targetMs * HARD_OVER_RATIO
    ) {
      passCount += 1;
    }
  }

  let budgeted = expandPracticePasses(cloned, passCount);
  if (passCount > 1) {
    appliedStrategy.push(`practice_passes:${passCount}`);
  }

  let estimatedAfterMs = fixedMs + estimatePracticeMs(budgeted, estimateSpeech);

  // Lever 2: bounded repeat/shadow cycles to climb toward the target.
  if (estimatedAfterMs < targetMs * TARGET_LOWER_RATIO) {
    const changed = applyRepeatCycles(budgeted, fixedMs, targetMs, estimateSpeech);
    if (changed) {
      appliedStrategy.push("repeat_cycles");
    }
    estimatedAfterMs = fixedMs + estimatePracticeMs(budgeted, estimateSpeech);
  }

  // Lever 3: bounded learner-response pause scaling to close the remaining gap
  // (upward when under target, downward when over and reduction is possible).
  if (estimatedAfterMs < targetMs * TARGET_LOWER_RATIO || estimatedAfterMs > targetMs) {
    const factor = applyPauseScaling(budgeted, fixedMs, targetMs, estimateSpeech);
    if (factor !== 1) {
      appliedStrategy.push(factor > 1 ? "pause_expand" : "pause_compress");
    }
    estimatedAfterMs = fixedMs + estimatePracticeMs(budgeted, estimateSpeech);
  }

  const warnings = [];
  if (estimatedAfterMs > targetMs * HARD_OVER_RATIO) {
    // Mandatory content alone exceeds the target; it is preserved and we warn.
    warnings.push("BUDGET_MANDATORY_CONTENT_EXCEEDS_TARGET");
  }

  const ratio = estimatedAfterMs / targetMs;

  let status;
  if (warnings.includes("BUDGET_MANDATORY_CONTENT_EXCEEDS_TARGET")) {
    status = "limited";
  } else if (appliedStrategy.length > 0) {
    status = "applied";
  } else {
    status = "unchanged";
  }

  return {
    playbackSteps: resequence(budgeted),
    diagnostics: {
      schemaVersion: DURATION_BUDGET_SCHEMA_VERSION,
      basis,
      status,
      estimatorVersion: DETERMINISTIC_ESTIMATOR_VERSION,
      targetDurationSec: Math.round(targetMs / 1000),
      targetMinSec: band ? band.minSec : null,
      targetMaxSec: band ? band.maxSec : null,
      estimatedBeforeSec: toSeconds(estimatedBeforeMs),
      estimatedAfterSec: toSeconds(estimatedAfterMs),
      appliedStrategy,
      passCount,
      ratio: Number(ratio.toFixed(4)),
      warnings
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
  DETERMINISTIC_ESTIMATOR_VERSION,
  MAX_PRACTICE_PASSES,
  MAX_REPEAT_COUNT,
  MIN_PAUSE_MS,
  MAX_PAUSE_MS,
  TARGET_LOWER_RATIO,
  TARGET_UPPER_RATIO,
  OVERSHOOT_GUARD_RATIO,
  HARD_OVER_RATIO
};
