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
  getVocabularyTermCapacity
};
