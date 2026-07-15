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
// content-volume profile (see vocabularyDrillGenerator.resolveItemProfile and
// vocabularyDrillPromptBuilder), which now derives its unique item count from the
// selected practiceLength (short/normal/long) rather than from an exact duration.

const { resolveDrillContentCount } = require("./drillCoreProfiles");

// Absolute safety cap for a user-supplied (manual) vocabulary list.
//
// In MANUAL TERM MODE the supplied terms are authoritative: they are never
// merged with generated vocabulary, never truncated, and are NOT rejected merely
// for exceeding the per-length capacity below. This constant only guards against
// absurd or unsafe list sizes so the downstream generator is never handed a
// pathological input.
const MANUAL_VOCABULARY_MAX_TERMS = 50;

// Resolve the number of unique generated vocabulary items the finalized
// vocabulary generator produces for a given content-volume mode (practiceLength).
// This is the capacity the planner-side boundary must respect for generated
// (non-manual) vocabulary pools.
function getVocabularyTermCapacity(practiceLength) {
  return resolveDrillContentCount("vocabulary", practiceLength);
}

module.exports = {
  MANUAL_VOCABULARY_MAX_TERMS,
  getVocabularyTermCapacity
};
