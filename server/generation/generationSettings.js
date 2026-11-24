"use strict";

const { ERROR_CODES } = require("./constants");
const {
  PRACTICE_LENGTHS,
  DEFAULT_PRACTICE_LENGTH,
  isValidPracticeLength,
  practiceLengthFromLegacyDurationSec
} = require("./drillCoreProfiles");

const DEFAULT_GENERATION_SETTINGS = {
  targetDurationSec: 300,
  practiceLength: DEFAULT_PRACTICE_LENGTH,
  learnerLevel: "genki_16",
  lessonFocus: "balanced",
  repetitionIntensity: "standard",
  pauseStyle: "standard"
};

const TARGET_DURATION_BANDS = {
  180: { minSec: 160, maxSec: 210, repairableMinSec: 100, repairableMaxSec: 300 },
  300: { minSec: 270, maxSec: 330, repairableMinSec: 180, repairableMaxSec: 450 },
  420: { minSec: 380, maxSec: 470, repairableMinSec: 300, repairableMaxSec: 560 }
};

const LEARNER_LEVEL_GUIDANCE = {
  beginner_review: "Beginner review level. Keep grammar very simple, short clauses, and high repetition.",
  genki_16: "Approximately Genki Lesson 16 level with lower-intermediate grammar and controlled sentence complexity.",
  lower_intermediate: "Lower-intermediate level with practical everyday sentence combinations and moderate clause complexity.",
  intermediate: "Intermediate level with natural connected speech while staying clear and shadowing-friendly."
};

const LESSON_FOCUS_GUIDANCE = {
  balanced: "Balanced focus across practical grammar, conversation flow, and vocabulary reuse.",
  grammar_pattern: "Prioritize repeated practice of the requested grammar pattern while preserving natural Japanese lines.",
  conversation_flow: "Prioritize flowing conversation-like continuity and connected context progression.",
  vocabulary_reuse: "Prioritize tight reuse of a small core vocabulary set across all sections.",
  natural_recap: "Prioritize natural recap fluency in later sections while keeping earlier scaffolding controlled."
};

const REPETITION_GUIDANCE = {
  light: "Use lighter repetition density; prefer fewer repeats and slightly more compact drilling.",
  standard: "Use standard repetition density suitable for typical shadowing comfort.",
  heavy: "Use heavier repetition density with frequent reinforcement of key lines."
};

const PAUSE_STYLE_GUIDANCE = {
  short: "Use shorter post-line pauses overall while keeping repeat-after sections speakable.",
  standard: "Use standard shadowing pause timing across sections.",
  long: "Use longer repeat-after comfort pauses, especially in controlled practice sections."
};

const SETTINGS_KEYS = [
  "targetDurationSec",
  "practiceLength",
  "learnerLevel",
  "lessonFocus",
  "repetitionIntensity",
  "pauseStyle"
];

// Stable list of valid learner-level identifiers, derived from the guidance map
// so it stays in sync. Exported for contract validation in adapter modules.
const LEARNER_LEVELS = Object.freeze(Object.keys(LEARNER_LEVEL_GUIDANCE));

// Resolve the practiceLength of a settings object. An explicit valid value wins;
// otherwise a supplied legacy targetDurationSec keeps its historical mapping
// (180 -> short, 300 -> normal, 420 -> long) so saved requests and old API
// scenarios are unchanged; otherwise the default ("long", issue #82) applies.
function resolveSettingsPracticeLength(practiceLength, targetDurationSec) {
  if (isValidPracticeLength(practiceLength)) {
    return practiceLength;
  }
  if (typeof targetDurationSec !== "undefined") {
    const legacy = practiceLengthFromLegacyDurationSec(targetDurationSec);
    if (legacy) {
      return legacy;
    }
  }
  return DEFAULT_PRACTICE_LENGTH;
}

function normalizeGenerationSettings(rawSettings) {
  const settings = rawSettings && typeof rawSettings === "object" ? rawSettings : {};

  return {
    targetDurationSec: normalizeTargetDurationSec(settings.targetDurationSec),
    practiceLength: resolveSettingsPracticeLength(settings.practiceLength, settings.targetDurationSec),
    learnerLevel: normalizeEnum(settings.learnerLevel, Object.keys(LEARNER_LEVEL_GUIDANCE), DEFAULT_GENERATION_SETTINGS.learnerLevel),
    lessonFocus: normalizeEnum(settings.lessonFocus, Object.keys(LESSON_FOCUS_GUIDANCE), DEFAULT_GENERATION_SETTINGS.lessonFocus),
    repetitionIntensity: normalizeEnum(settings.repetitionIntensity, Object.keys(REPETITION_GUIDANCE), DEFAULT_GENERATION_SETTINGS.repetitionIntensity),
    pauseStyle: normalizeEnum(settings.pauseStyle, Object.keys(PAUSE_STYLE_GUIDANCE), DEFAULT_GENERATION_SETTINGS.pauseStyle)
  };
}

function validateAndNormalizeGenerationSettings(rawSettings) {
  if (typeof rawSettings === "undefined") {
    return { ok: true, settings: { ...DEFAULT_GENERATION_SETTINGS } };
  }

  if (!rawSettings || typeof rawSettings !== "object" || Array.isArray(rawSettings)) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_GENERATION_SETTINGS,
      diagnostics: ["settings must be a JSON object when provided."]
    };
  }

  const diagnostics = [];
  for (const key of Object.keys(rawSettings)) {
    if (!SETTINGS_KEYS.includes(key)) {
      diagnostics.push(`Unsupported settings key: ${key}`);
    }
  }

  const normalized = { ...DEFAULT_GENERATION_SETTINGS };
  for (const key of SETTINGS_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(rawSettings, key)) {
      continue;
    }

    const value = rawSettings[key];
    if (key === "targetDurationSec") {
      const numeric = Number(value);
      if (!Object.prototype.hasOwnProperty.call(TARGET_DURATION_BANDS, numeric)) {
        diagnostics.push(`Invalid targetDurationSec: ${String(value)}`);
      } else {
        normalized.targetDurationSec = numeric;
      }
      continue;
    }

    if (key === "practiceLength") {
      if (!isValidPracticeLength(value)) {
        diagnostics.push(`Invalid practiceLength: ${String(value)}`);
      } else {
        normalized.practiceLength = value;
      }
      continue;
    }

    const allowed = key === "learnerLevel"
      ? Object.keys(LEARNER_LEVEL_GUIDANCE)
      : key === "lessonFocus"
        ? Object.keys(LESSON_FOCUS_GUIDANCE)
        : key === "repetitionIntensity"
          ? Object.keys(REPETITION_GUIDANCE)
          : Object.keys(PAUSE_STYLE_GUIDANCE);

    const enumValue = String(value || "").trim().toLowerCase();
    if (!allowed.includes(enumValue)) {
      diagnostics.push(`Invalid ${key}: ${String(value)}`);
      continue;
    }
    normalized[key] = enumValue;
  }

  if (diagnostics.length > 0) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_GENERATION_SETTINGS,
      diagnostics
    };
  }

  // Legacy compatibility (issue #82): a settings object that names a
  // targetDurationSec but no practiceLength keeps its historical content volume
  // instead of silently becoming a long episode.
  if (
    !Object.prototype.hasOwnProperty.call(rawSettings, "practiceLength")
    && Object.prototype.hasOwnProperty.call(rawSettings, "targetDurationSec")
  ) {
    normalized.practiceLength = resolveSettingsPracticeLength(undefined, normalized.targetDurationSec);
  }

  return { ok: true, settings: normalized };
}

function normalizeTargetDurationSec(value) {
  const numeric = Number(value);
  if (Object.prototype.hasOwnProperty.call(TARGET_DURATION_BANDS, numeric)) {
    return numeric;
  }
  return DEFAULT_GENERATION_SETTINGS.targetDurationSec;
}

function normalizeEnum(value, allowedValues, fallback) {
  const normalized = String(value || "").trim().toLowerCase();
  if (allowedValues.includes(normalized)) {
    return normalized;
  }
  return fallback;
}

function getTargetDurationBand(targetDurationSec) {
  return TARGET_DURATION_BANDS[targetDurationSec] || TARGET_DURATION_BANDS[DEFAULT_GENERATION_SETTINGS.targetDurationSec];
}

function getLearnerLevelGuidance(learnerLevel) {
  return LEARNER_LEVEL_GUIDANCE[learnerLevel] || LEARNER_LEVEL_GUIDANCE[DEFAULT_GENERATION_SETTINGS.learnerLevel];
}

function getLessonFocusGuidance(lessonFocus) {
  return LESSON_FOCUS_GUIDANCE[lessonFocus] || LESSON_FOCUS_GUIDANCE[DEFAULT_GENERATION_SETTINGS.lessonFocus];
}

function getRepetitionGuidance(repetitionIntensity) {
  return REPETITION_GUIDANCE[repetitionIntensity] || REPETITION_GUIDANCE[DEFAULT_GENERATION_SETTINGS.repetitionIntensity];
}

function getPauseStyleGuidance(pauseStyle) {
  return PAUSE_STYLE_GUIDANCE[pauseStyle] || PAUSE_STYLE_GUIDANCE[DEFAULT_GENERATION_SETTINGS.pauseStyle];
}

module.exports = {
  DEFAULT_GENERATION_SETTINGS,
  TARGET_DURATION_BANDS,
  PRACTICE_LENGTHS,
  DEFAULT_PRACTICE_LENGTH,
  LEARNER_LEVELS,
  normalizeGenerationSettings,
  validateAndNormalizeGenerationSettings,
  getTargetDurationBand,
  getLearnerLevelGuidance,
  getLessonFocusGuidance,
  getRepetitionGuidance,
  getPauseStyleGuidance
};