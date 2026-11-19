"use strict";

// The listener-facing details of an episode that a publication package carries, and that an
// approval covers together with the audio revision. This is an allow-list: a new library field
// never becomes publishable (or approved) by accident. Nothing private is in it: no source
// inputs, transcript, diagnostics, request ids, modes, play counts, favourites or paths.

const LISTENER_METADATA_KEYS = Object.freeze([
  "title", "goal", "intent", "lessonNumber", "currentTopicIds", "reviewTopicIds",
  "requestedTopicIds", "coverage", "durationSec", "createdAt"
]);

// From a lean library record (see libraryEpisodeView.toLibraryRecord).
function listenerMetadata(record) {
  return {
    title: record.title,
    goal: record.goal,
    intent: record.intent,
    lessonNumber: record.lessonNumber,
    currentTopicIds: record.currentTopicIds.slice(),
    reviewTopicIds: record.reviewTopicIds.slice(),
    requestedTopicIds: record.requestedTopicIds.slice(),
    coverage: { basis: record.coverage.basis, verified: record.coverage.verified === true },
    durationSec: record.durationSec,
    createdAt: record.createdAt
  };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// A stored snapshot must have exactly the allow-listed keys, so an approvals file cannot carry
// extra text around.
function isListenerMetadata(value) {
  return isPlainObject(value)
    && Object.keys(value).length === LISTENER_METADATA_KEYS.length
    && LISTENER_METADATA_KEYS.every((key) => key in value);
}

// Order-independent comparison: the names of the fields that differ (empty means identical).
function changedMetadataFields(approved, current) {
  return LISTENER_METADATA_KEYS.filter((key) => JSON.stringify(approved[key]) !== JSON.stringify(current[key]));
}

module.exports = { LISTENER_METADATA_KEYS, listenerMetadata, isListenerMetadata, changedMetadataFields, isPlainObject };
