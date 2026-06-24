"use strict";

// Stage 4: deterministic playback-duration budgeting.
//
// targetDurationSec must control HOW existing content is practised, not HOW MUCH
// unique content is invented. This module provides ONE shared, deterministic
// estimator and budgeter used by all episode types. It never invents, rewrites,
// omits, truncates, or reorders unique content. It only scales playback by:
//   1. adding whole additional practice passes over the existing items,
//   2. bounded repeat/shadow cycles on practice steps, and
//   3. bounded learner-response pause adjustments.
//
// Intro/outro sections and listen-only natural passes are never duplicated as
// filler, and no silence-only filler is ever added.

const { SYNTHESIS_SPEED_BOUNDS } = require("./constants");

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

function resolveSpeakableText(step) {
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

// Estimate the spoken duration of a single utterance (one occurrence), excluding
// any trailing pause and excluding repeatCount.
function estimateStepSpeechMs(step) {
  const text = resolveSpeakableText(step);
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

// Estimate the total playback duration contributed by a single step including
// its trailing pause and all repeat occurrences.
function estimateStepTotalMs(step) {
  const repeatCount = Number.isInteger(step && step.repeatCount) && step.repeatCount >= 1
    ? step.repeatCount
    : 1;
  const pauseAfterMs = Number.isFinite(step && step.pauseAfterMs) && step.pauseAfterMs > 0
    ? step.pauseAfterMs
    : 0;
  return (estimateStepSpeechMs(step) + pauseAfterMs) * repeatCount;
}

function estimateSectionDurationMs(section) {
  const steps = Array.isArray(section && section.steps) ? section.steps : [];
  let total = 0;
  for (const step of steps) {
    total += estimateStepTotalMs(step);
  }
  return total;
}

// Deterministic estimate of the whole episode's playback duration in milliseconds.
function estimateEpisodeDurationMs(episode) {
  const sections = Array.isArray(episode && episode.sections) ? episode.sections : [];
  let total = 0;
  for (const section of sections) {
    total += estimateSectionDurationMs(section);
  }
  return total;
}

function isPracticeSection(section) {
  return Boolean(section) && PRACTICE_SECTION_TYPES.has(String(section.type || "").trim());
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

// Capture the canonical (single-pass) practice steps for a section so additional
// passes can replay the exact same content with unique deterministic ids.
function snapshotPracticeSteps(section) {
  return (Array.isArray(section.steps) ? section.steps : []).map((step) => structuredClone(step));
}

// Append additional whole practice passes by duplicating the canonical steps with
// unique ids `${baseId}__p${passNumber}`. Pass 1 keeps the original ids.
function applyPracticePasses(practiceSections, snapshots, passCount) {
  for (let s = 0; s < practiceSections.length; s += 1) {
    const section = practiceSections[s];
    const baseSteps = snapshots[s];
    const rebuilt = baseSteps.map((step) => structuredClone(step));
    for (let pass = 2; pass <= passCount; pass += 1) {
      for (const baseStep of baseSteps) {
        const cloned = structuredClone(baseStep);
        cloned.id = `${baseStep.id}__p${pass}`;
        rebuilt.push(cloned);
      }
    }
    section.steps = rebuilt;
  }
}

function collectPracticeSteps(practiceSections) {
  const steps = [];
  for (const section of practiceSections) {
    for (const step of section.steps) {
      steps.push(step);
    }
  }
  return steps;
}

// Lever 2: bounded repeat/shadow cycles. Increment repeatCount one step at a time
// (in deterministic playback order) up to MAX_REPEAT_COUNT, only while it does not
// push the estimate past the overshoot guard.
function applyRepeatCycles(practiceSections, fixedMs, targetMs) {
  const steps = collectPracticeSteps(practiceSections).filter(isRepeatableInteraction);
  let applied = false;
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const step of steps) {
      if (step.repeatCount >= MAX_REPEAT_COUNT) {
        continue;
      }
      const current = fixedMs + estimatePracticeMs(practiceSections);
      if (current >= targetMs) {
        return applied;
      }
      const perOccurrence = estimateStepSpeechMs(step)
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

function estimatePracticeMs(practiceSections) {
  let total = 0;
  for (const section of practiceSections) {
    total += estimateSectionDurationMs(section);
  }
  return total;
}

// Lever 3: bounded learner-response pause scaling to close (or reduce) the
// remaining gap smoothly. Returns the factor actually applied (1 == no change).
function applyPauseScaling(practiceSections, fixedMs, targetMs) {
  const pauseSteps = collectPracticeSteps(practiceSections).filter(
    (step) => isLearnerResponseStep(step) && Number.isFinite(step.pauseAfterMs) && step.pauseAfterMs > 0
  );
  if (pauseSteps.length === 0) {
    return 1;
  }

  const practiceMs = estimatePracticeMs(practiceSections);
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

/**
 * Deterministically budget an episode's playback duration toward targetDurationSec
 * without changing its unique content.
 *
 * @param {object} episode canonical episode_v1 object (already built + validated).
 * @param {object} options { targetDurationSec }
 * @returns {{ episode: object, diagnostics: object }}
 */
function budgetEpisodeDuration(episode, options) {
  if (!episode || typeof episode !== "object" || !Array.isArray(episode.sections)) {
    throw createError("episode must be an object with a sections array.");
  }

  const targetMs = resolveTargetMs(options && options.targetDurationSec);
  const budgeted = structuredClone(episode);
  const estimatedBeforeMs = estimateEpisodeDurationMs(budgeted);

  const baseDiagnostics = {
    targetDurationSec: targetMs === null ? null : Math.round(targetMs / 1000),
    estimatedBeforeSec: toSeconds(estimatedBeforeMs),
    estimatedAfterSec: toSeconds(estimatedBeforeMs),
    appliedStrategy: [],
    passCount: 1,
    ratio: null,
    warnings: []
  };

  // Without a usable target we leave the episode exactly as built.
  if (targetMs === null) {
    baseDiagnostics.warnings.push("BUDGET_TARGET_MISSING");
    return { episode: budgeted, diagnostics: baseDiagnostics };
  }

  const practiceSections = budgeted.sections.filter(isPracticeSection);
  if (practiceSections.length === 0) {
    baseDiagnostics.ratio = estimatedBeforeMs / targetMs;
    baseDiagnostics.warnings.push("BUDGET_NO_PRACTICE_SECTION");
    return { episode: budgeted, diagnostics: baseDiagnostics };
  }

  const snapshots = practiceSections.map(snapshotPracticeSteps);
  const unitMs = estimatePracticeMs(practiceSections); // one canonical pass
  const fixedMs = estimatedBeforeMs - unitMs; // intro/outro/listen-only, constant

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
  applyPracticePasses(practiceSections, snapshots, passCount);
  if (passCount > 1) {
    appliedStrategy.push(`practice_passes:${passCount}`);
  }

  let estimatedAfterMs = fixedMs + estimatePracticeMs(practiceSections);

  // Lever 2: bounded repeat/shadow cycles to climb toward the target.
  if (estimatedAfterMs < targetMs * TARGET_LOWER_RATIO) {
    const changed = applyRepeatCycles(practiceSections, fixedMs, targetMs);
    if (changed) {
      appliedStrategy.push("repeat_cycles");
    }
    estimatedAfterMs = fixedMs + estimatePracticeMs(practiceSections);
  }

  // Lever 3: bounded learner-response pause scaling to close the remaining gap
  // (upward when under target, downward when over and reduction is possible).
  if (estimatedAfterMs < targetMs * TARGET_LOWER_RATIO || estimatedAfterMs > targetMs) {
    const factor = applyPauseScaling(practiceSections, fixedMs, targetMs);
    if (factor !== 1) {
      appliedStrategy.push(factor > 1 ? "pause_expand" : "pause_compress");
    }
    estimatedAfterMs = fixedMs + estimatePracticeMs(practiceSections);
  }

  const warnings = [];
  if (estimatedAfterMs > targetMs * HARD_OVER_RATIO) {
    // Mandatory content alone exceeds the target; it is preserved and we warn.
    warnings.push("BUDGET_MANDATORY_CONTENT_EXCEEDS_TARGET");
  }

  const ratio = estimatedAfterMs / targetMs;

  return {
    episode: budgeted,
    diagnostics: {
      targetDurationSec: Math.round(targetMs / 1000),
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
  budgetEpisodeDuration,
  estimateEpisodeDurationMs,
  estimateStepSpeechMs,
  estimateStepTotalMs,
  isPracticeSection,
  PRACTICE_SECTION_TYPES,
  BUDGETER_ERROR_CODE,
  MAX_PRACTICE_PASSES,
  MAX_REPEAT_COUNT,
  MIN_PAUSE_MS,
  MAX_PAUSE_MS
};
