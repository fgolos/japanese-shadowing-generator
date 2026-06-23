"use strict";

// Shared finalized-generator compatibility profiles.
//
// This module is the single source of truth for structural capacity facts that
// the planner-side boundary (the adapter, the planned-generation-input contract,
// and the planned generation executor) must respect so they never emit an input
// the existing finalized generators are structurally guaranteed to reject.
//
// IMPORTANT: this is a compatibility constant, not a re-implementation of any
// generator. It MUST stay aligned with the finalized vocabulary generator's
// duration profile (see vocabularyDrillGenerator.resolveItemProfile and
// vocabularyDrillPromptBuilder):
//   180s -> 4 terms, 300s -> 7 terms, 420s -> 10 terms.

const VOCABULARY_TERM_CAPACITY_BY_DURATION_SEC = Object.freeze({
  180: 4,
  300: 7,
  420: 10
});

// Absolute safety cap for a user-supplied (manual) vocabulary list.
//
// In MANUAL TERM MODE the supplied terms are authoritative: they are never
// merged with generated vocabulary, never truncated, and are NOT rejected merely
// for exceeding the per-duration capacity table above (real duration budgeting is
// a later, systemic concern). This constant only guards against absurd or unsafe
// list sizes so the downstream generator is never handed a pathological input.
const MANUAL_VOCABULARY_MAX_TERMS = 50;

// Resolve the maximum number of manual vocabulary terms the finalized vocabulary
// generator can consume for a given target duration. Returns undefined when the
// duration is not a supported band (callers must treat that as a hard mismatch
// rather than silently defaulting).
function getVocabularyTermCapacity(targetDurationSec) {
  if (typeof targetDurationSec !== "number" || !Number.isFinite(targetDurationSec)) {
    return undefined;
  }
  if (!Object.prototype.hasOwnProperty.call(VOCABULARY_TERM_CAPACITY_BY_DURATION_SEC, targetDurationSec)) {
    return undefined;
  }
  return VOCABULARY_TERM_CAPACITY_BY_DURATION_SEC[targetDurationSec];
}

module.exports = {
  VOCABULARY_TERM_CAPACITY_BY_DURATION_SEC,
  MANUAL_VOCABULARY_MAX_TERMS,
  getVocabularyTermCapacity
};
