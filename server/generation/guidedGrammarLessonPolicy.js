"use strict";

// Deterministic guided-grammar-lesson policy.
//
// This module owns every timing, count, coverage, and pacing decision for the
// guided grammar lesson. None of these values may be authored by an LLM and
// none of them depend on a particular grammar topic: the only inputs are the
// requested content volume, the number of validated targets, and the length of
// the Japanese the learner is expected to produce.

const { resolvePracticeLength } = require("./drillCoreProfiles");
const { PRODUCTION_PRIMITIVES } = require("./guidedGrammarLessonContentContract");

// Hard ceiling from the episode contract.
const MAX_PAUSE_MS = 10000;

// Reference baselines (milliseconds).
const RECOGNITION_RESPONSE_MS = 3000;
const QUIZ_RESPONSE_MS = 3000;
const PRODUCTION_RESPONSE_MIN_MS = 4000;
const PRODUCTION_RESPONSE_MAX_MS = 8000;
const DIALOGUE_RECOGNITION_PAUSE_MS = 2000;
const DIALOGUE_REPEAT_MIN_MS = 4000;
const DIALOGUE_REPEAT_MAX_MS = 8000;
const EXPLANATORY_GAP_MS = 600;
const SHADOWING_GAP_MS = 250;

// Length scaling: every Japanese character beyond the free allowance adds this
// much response time, bounded by the maxima above.
const RESPONSE_FREE_JAPANESE_CHARS = 8;
const RESPONSE_MS_PER_JAPANESE_CHAR = 120;

// Synthesis speed policy. Russian narration is slightly slowed for clarity,
// drill Japanese is slowed a little so learners can parse it, and the
// continuous shadowing pass runs at natural speed.
const SYNTHESIS_SPEEDS = Object.freeze({
  narratorRu: 0.97,
  japaneseDrill: 0.95,
  japaneseDialogue: 0.95,
  japaneseShadowing: 1
});

// Baseline unique item counts per phase for each content-volume mode. They are
// calibrated on a normal-duration lesson and are then raised, when necessary,
// so every validated target can be covered in a balanced way.
const PHASE_BASE_COUNTS = Object.freeze({
  short: Object.freeze({ recognition: 3, production: 3, contrastOrVariation: 2, quiz: 3, dialogueLines: 4 }),
  normal: Object.freeze({ recognition: 4, production: 4, contrastOrVariation: 3, quiz: 4, dialogueLines: 6 }),
  long: Object.freeze({ recognition: 6, production: 6, contrastOrVariation: 4, quiz: 6, dialogueLines: 8 })
});

// Maximum drills a single practice phase may contribute, so a wide profile can
// never inflate the lesson without bound.
const MAX_DRILLS_PER_PHASE = 12;
// Maximum warmup reinforcement beyond the one mandatory model per target.
const MAX_EXTRA_WARMUP_DRILLS = 4;
const MAX_DIALOGUE_LINES = 10;

function clamp(value, min, max) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return min;
  }
  return Math.max(min, Math.min(max, Math.round(numeric)));
}

function countJapaneseCharacters(text) {
  const matches = String(text || "").match(/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/g);
  return matches ? matches.length : 0;
}

function lengthScaledMs(text, baseMs, maxMs) {
  const extraChars = Math.max(0, countJapaneseCharacters(text) - RESPONSE_FREE_JAPANESE_CHARS);
  return clamp(baseMs + extraChars * RESPONSE_MS_PER_JAPANESE_CHAR, baseMs, Math.min(maxMs, MAX_PAUSE_MS));
}

function isProductionPrimitive(primitive) {
  return PRODUCTION_PRIMITIVES.includes(primitive);
}

// Response window for one drill. Production-style primitives (the learner says
// Japanese) get the longer, length-scaled window; interpretation primitives get
// the fixed recognition window.
function resolveDrillResponseMs(drill, options) {
  const settings = options && typeof options === "object" ? options : {};
  const baseRecognitionMs = Number.isInteger(settings.recognitionMs) ? settings.recognitionMs : RECOGNITION_RESPONSE_MS;
  if (!isProductionPrimitive(drill && drill.type)) {
    return clamp(baseRecognitionMs, 0, MAX_PAUSE_MS);
  }
  const answerJa = (Array.isArray(drill.answerSegments) ? drill.answerSegments : [])
    .filter((segment) => segment.language === "ja")
    .map((segment) => segment.text)
    .join("");
  return lengthScaledMs(answerJa, PRODUCTION_RESPONSE_MIN_MS, PRODUCTION_RESPONSE_MAX_MS);
}

function resolveDialogueRepeatMs(japaneseLine) {
  return lengthScaledMs(japaneseLine, DIALOGUE_REPEAT_MIN_MS, DIALOGUE_REPEAT_MAX_MS);
}

// Deterministic per-lesson item budget. Counts depend only on the requested
// content volume and the number of validated targets.
function resolveGuidedGrammarLessonBudget(input) {
  const source = input && typeof input === "object" ? input : {};
  const practiceLength = resolvePracticeLength(source);
  const base = PHASE_BASE_COUNTS[practiceLength] || PHASE_BASE_COUNTS.normal;
  const targetCount = Math.max(1, Number.isInteger(source.targetCount) ? source.targetCount : 1);

  return {
    practiceLength,
    targetCount,
    // Every target must be reachable in each practice phase, so the budget can
    // never fall below the number of targets.
    recognition: Math.min(MAX_DRILLS_PER_PHASE, Math.max(base.recognition, targetCount)),
    production: Math.min(MAX_DRILLS_PER_PHASE, Math.max(base.production, targetCount)),
    contrastOrVariation: Math.min(MAX_DRILLS_PER_PHASE, Math.max(base.contrastOrVariation, 1)),
    quiz: Math.min(MAX_DRILLS_PER_PHASE, Math.max(base.quiz, targetCount)),
    // Warmup always models every target once; extra reinforcement is bounded.
    warmupExtra: MAX_EXTRA_WARMUP_DRILLS,
    dialogueLines: Math.min(MAX_DIALOGUE_LINES, base.dialogueLines)
  };
}

// Deterministically choose up to `limit` drills, covering every target id before
// any target is practised twice. Input order is preserved inside each pass, so
// the selection is stable and reproducible.
function selectBalancedDrills(drills, limit, targetIds) {
  const source = Array.isArray(drills) ? drills : [];
  const maxItems = Math.max(0, Number.isInteger(limit) ? limit : source.length);
  if (source.length === 0 || maxItems === 0) {
    return [];
  }

  const ordered = Array.isArray(targetIds) ? targetIds : [];
  const selectedIndexes = new Set();

  const takeIndex = (index) => {
    selectedIndexes.add(index);
  };

  // Coverage pass: one drill per target, in profile target order.
  for (const targetId of ordered) {
    if (selectedIndexes.size >= maxItems) {
      break;
    }
    const index = source.findIndex((drill, drillIndex) => !selectedIndexes.has(drillIndex)
      && Array.isArray(drill.targetIds)
      && drill.targetIds.includes(targetId));
    if (index >= 0) {
      takeIndex(index);
    }
  }

  // Fill pass: remaining drills in authored order.
  for (let index = 0; index < source.length && selectedIndexes.size < maxItems; index += 1) {
    if (!selectedIndexes.has(index)) {
      takeIndex(index);
    }
  }

  // Restore authored order so the lesson still reads naturally.
  return source.filter((_drill, index) => selectedIndexes.has(index));
}

// Warmup selection is coverage-first and never drops a target: every model
// drill needed to introduce a target is kept, and only the optional extra
// reinforcement is bounded.
function selectWarmupDrills(drills, targetIds, extraLimit) {
  const source = Array.isArray(drills) ? drills : [];
  const ordered = Array.isArray(targetIds) ? targetIds : [];
  const required = new Set();

  for (const targetId of ordered) {
    const index = source.findIndex((drill, drillIndex) => !required.has(drillIndex)
      && drill.type === "model"
      && Array.isArray(drill.targetIds)
      && drill.targetIds.includes(targetId));
    if (index >= 0) {
      required.add(index);
    }
  }

  const maxExtra = Math.max(0, Number.isInteger(extraLimit) ? extraLimit : 0);
  let extraTaken = 0;
  const keptIndexes = new Set(required);
  for (let index = 0; index < source.length; index += 1) {
    if (keptIndexes.has(index) || extraTaken >= maxExtra) {
      continue;
    }
    keptIndexes.add(index);
    extraTaken += 1;
  }

  return source.filter((_drill, index) => keptIndexes.has(index));
}

// The three dialogue passes always project the SAME line list, so the line
// budget is applied once, here, and never per pass.
function selectDialogueLines(lines, limit) {
  const source = Array.isArray(lines) ? lines : [];
  const maxLines = Math.max(2, Number.isInteger(limit) ? limit : source.length);
  if (source.length <= maxLines) {
    return source.slice();
  }
  // Keep a whole number of exchanges so the dialogue still ends coherently.
  const kept = maxLines % 2 === 0 ? maxLines : maxLines - 1;
  return source.slice(0, Math.max(2, kept));
}

module.exports = {
  MAX_PAUSE_MS,
  RECOGNITION_RESPONSE_MS,
  QUIZ_RESPONSE_MS,
  PRODUCTION_RESPONSE_MIN_MS,
  PRODUCTION_RESPONSE_MAX_MS,
  DIALOGUE_RECOGNITION_PAUSE_MS,
  DIALOGUE_REPEAT_MIN_MS,
  DIALOGUE_REPEAT_MAX_MS,
  EXPLANATORY_GAP_MS,
  SHADOWING_GAP_MS,
  SYNTHESIS_SPEEDS,
  PHASE_BASE_COUNTS,
  MAX_DRILLS_PER_PHASE,
  MAX_DIALOGUE_LINES,
  isProductionPrimitive,
  resolveDrillResponseMs,
  resolveDialogueRepeatMs,
  resolveGuidedGrammarLessonBudget,
  selectBalancedDrills,
  selectWarmupDrills,
  selectDialogueLines
};
