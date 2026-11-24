"use strict";

// Shared drill content-volume profiles.
//
// The product selects the AMOUNT of unique generated content via a content-volume
// mode ("practiceLength"): short | normal | long. These modes control how many
// unique items / sentence pairs / dialogue lines each drill format generates.
// They do NOT target an exact audio runtime; actual episode duration is
// observational and best-effort.
//
// Every prompt builder, generator, validator, mock, and episode builder must
// import the per-length counts from here rather than redefining local literals.

const PRACTICE_LENGTHS = Object.freeze(["short", "normal", "long"]);
// Issue #82: every new episode defaults to the "long" content volume. "short"
// and "normal" remain valid explicit API inputs (and the legacy duration
// mapping below) so saved requests and old test scenarios keep working.
const DEFAULT_PRACTICE_LENGTH = "long";

// Per-drill unique-content counts by content-volume mode. "normal" preserves the
// established baseline counts exactly so explicit legacy requests are unchanged;
// the default selection is "long".
const DRILL_CONTENT_PROFILES = Object.freeze({
  progressive: Object.freeze({ short: 5, normal: 8, long: 12 }),
  vocabulary: Object.freeze({ short: 5, normal: 7, long: 10 }),
  transformation: Object.freeze({ short: 5, normal: 8, long: 12 }),
  dialogue: Object.freeze({ short: 6, normal: 8, long: 12 }),
  // Active Production Drill: unique independent-production prompts.
  activeProduction: Object.freeze({ short: 6, normal: 10, long: 14 })
});

// Temporary legacy compatibility: a request may still supply targetDurationSec.
// It is mapped ONCE to a content-volume mode and is never interpreted as a
// duration target thereafter. This mapping must not activate replay passes,
// silence filling, or exact-duration budgeting.
const LEGACY_DURATION_SEC_TO_PRACTICE_LENGTH = Object.freeze({
  180: "short",
  300: "normal",
  420: "long"
});

function isValidPracticeLength(value) {
  return typeof value === "string" && PRACTICE_LENGTHS.includes(value);
}

function normalizePracticeLength(value) {
  return isValidPracticeLength(value) ? value : DEFAULT_PRACTICE_LENGTH;
}

// Map a legacy targetDurationSec to a practiceLength, or null when it is not one
// of the recognized legacy values.
function practiceLengthFromLegacyDurationSec(value) {
  const numeric = Number(value);
  return Object.prototype.hasOwnProperty.call(LEGACY_DURATION_SEC_TO_PRACTICE_LENGTH, numeric)
    ? LEGACY_DURATION_SEC_TO_PRACTICE_LENGTH[numeric]
    : null;
}

// Resolve the effective practiceLength from a generation-input-like object.
// Precedence: an explicit valid practiceLength ALWAYS wins; otherwise the legacy
// targetDurationSec mapping is used purely as temporary compatibility input;
// otherwise the default ("long") applies.
function resolvePracticeLength(input) {
  const source = input && typeof input === "object" ? input : {};
  if (isValidPracticeLength(source.practiceLength)) {
    return source.practiceLength;
  }
  const settings = source.settings && typeof source.settings === "object" ? source.settings : {};
  if (isValidPracticeLength(settings.practiceLength)) {
    return settings.practiceLength;
  }
  const legacyValue = typeof source.targetDurationSec !== "undefined"
    ? source.targetDurationSec
    : settings.targetDurationSec;
  const legacy = practiceLengthFromLegacyDurationSec(legacyValue);
  return legacy || DEFAULT_PRACTICE_LENGTH;
}

// Resolve the requested unique-content count for a drill type and practiceLength.
function resolveDrillContentCount(drillType, practiceLength) {
  const profile = DRILL_CONTENT_PROFILES[drillType];
  if (!profile) {
    throw new Error(`Unknown drill type for content profile: ${String(drillType)}`);
  }
  return profile[normalizePracticeLength(practiceLength)];
}

// Backward-compatible baseline ("normal") constants. Retained so any caller that
// requested the fixed baseline count keeps working; new call sites should use
// resolveDrillContentCount(drillType, practiceLength) instead.
const PROGRESSIVE_CORE_PAIR_COUNT = DRILL_CONTENT_PROFILES.progressive.normal;
const VOCABULARY_CORE_ITEM_COUNT = DRILL_CONTENT_PROFILES.vocabulary.normal;
const TRANSFORMATION_CORE_ITEM_COUNT = DRILL_CONTENT_PROFILES.transformation.normal;
const DIALOGUE_PRACTICE_CORE_LINE_COUNT = DRILL_CONTENT_PROFILES.dialogue.normal;

// Dialogue accepts a range spanning the smallest (short) to largest (long) count.
const DIALOGUE_PRACTICE_LINE_RANGE = Object.freeze({
  min: DRILL_CONTENT_PROFILES.dialogue.short,
  max: DRILL_CONTENT_PROFILES.dialogue.long
});

module.exports = {
  PRACTICE_LENGTHS,
  DEFAULT_PRACTICE_LENGTH,
  DRILL_CONTENT_PROFILES,
  LEGACY_DURATION_SEC_TO_PRACTICE_LENGTH,
  isValidPracticeLength,
  normalizePracticeLength,
  practiceLengthFromLegacyDurationSec,
  resolvePracticeLength,
  resolveDrillContentCount,
  PROGRESSIVE_CORE_PAIR_COUNT,
  VOCABULARY_CORE_ITEM_COUNT,
  TRANSFORMATION_CORE_ITEM_COUNT,
  DIALOGUE_PRACTICE_LINE_RANGE,
  DIALOGUE_PRACTICE_CORE_LINE_COUNT
};
