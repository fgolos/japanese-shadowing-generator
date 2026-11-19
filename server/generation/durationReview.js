"use strict";

const {
  DEFAULT_PRACTICE_LENGTH,
  normalizePracticeLength,
  resolveDrillContentCount
} = require("./drillCoreProfiles");

// Episode runtime is an OBSERVATIONAL, best-effort consequence of the selected
// content-volume mode (practiceLength: short/normal/long). There is no exact
// minute target, no target band, and no shortfall/overrun classification: the
// only levers are HOW MANY unique items were generated, never HOW LONG playback
// must last. This review therefore reports measured/estimated durations for
// transparency without ever comparing them to a runtime target.

// Safe content-volume anchors. For each recognized drill episode type, exactly
// one canonical step id per UNIQUE generated item matches the anchor, so counting
// distinct matches yields the actual unique-content count WITHOUT counting
// playback steps, per-item repetitions, sync entries, or audio instances. Only
// step ids (never text, prompts, provider output, keys, or voices) are inspected.
const CANONICAL_CONTENT_ANCHORS = Object.freeze({
  progressive_grammar_drill: Object.freeze({
    drillType: "progressive",
    sectionType: "progressive_sentences",
    anchor: /^ps-step-\d+-ja-clear$/
  }),
  vocabulary_drill: Object.freeze({
    drillType: "vocabulary",
    sectionType: "vocabulary_practice",
    anchor: /^vp-item-\d+-word-clear$/
  }),
  transformation_drill: Object.freeze({
    drillType: "transformation",
    sectionType: "transformation_practice",
    anchor: /^tp-item-\d+-answer-clear$/
  }),
  active_production_drill: Object.freeze({
    drillType: "activeProduction",
    sectionType: "production_practice",
    anchor: /^ap-step-\d+-ja$/
  }),
  dialogue_practice: Object.freeze({
    drillType: "dialogue",
    sectionType: "natural_dialogue_first",
    anchor: /^nd1-line-\d+$/
  })
});

function normalizeDurationSec(value) {
  if (!Number.isFinite(value)) {
    return null;
  }

  return Math.round(value);
}

function resolveReviewPracticeLength(input) {
  const source = input && typeof input === "object" ? input : {};
  if (typeof source.practiceLength === "string" && source.practiceLength) {
    return normalizePracticeLength(source.practiceLength);
  }
  const settings = source.settings && typeof source.settings === "object" ? source.settings : {};
  if (typeof settings.practiceLength === "string" && settings.practiceLength) {
    return normalizePracticeLength(settings.practiceLength);
  }
  return DEFAULT_PRACTICE_LENGTH;
}

// Count the UNIQUE generated content items in a validated canonical episode by
// matching one anchor step id per item. Returns null when the episode is absent
// or not a recognized content-volume drill type.
function resolveCanonicalUniqueContent(episode) {
  if (!episode || typeof episode !== "object") {
    return null;
  }
  const config = CANONICAL_CONTENT_ANCHORS[episode.episode_type];
  if (!config) {
    return null;
  }
  const sections = Array.isArray(episode.sections) ? episode.sections : [];
  const section = sections.find((entry) => entry && entry.type === config.sectionType);
  const steps = section && Array.isArray(section.steps) ? section.steps : [];
  const uniqueItemIds = new Set();
  for (const step of steps) {
    const id = step && typeof step.id === "string" ? step.id : "";
    if (config.anchor.test(id)) {
      uniqueItemIds.add(id);
    }
  }
  return { drillType: config.drillType, actualUniqueCount: uniqueItemIds.size };
}

function buildDurationReview(input) {
  const source = input && typeof input === "object" ? input : {};
  const practiceLength = resolveReviewPracticeLength(source);
  const estimatedDurationSec = normalizeDurationSec(source.estimatedDurationSec);
  const actualAudioDurationSec = normalizeDurationSec(source.actualAudioDurationSec);
  const syncDurationSec = normalizeDurationSec(source.syncDurationSec);

  // Content-volume diagnostics: how many unique items the chosen practiceLength
  // requests vs. how many the validated canonical episode actually generated.
  // Both are null when the episode is unavailable or not a recognized drill type.
  const canonicalContent = resolveCanonicalUniqueContent(source.episode);
  const requestedUniqueCount = canonicalContent
    ? resolveDrillContentCount(canonicalContent.drillType, practiceLength)
    : null;
  const actualUniqueCount = canonicalContent ? canonicalContent.actualUniqueCount : null;

  const estimateToActualDeltaSec = Number.isFinite(actualAudioDurationSec) && Number.isFinite(estimatedDurationSec)
    ? actualAudioDurationSec - estimatedDurationSec
    : null;
  const estimateToActualRatio = Number.isFinite(actualAudioDurationSec)
    && Number.isFinite(estimatedDurationSec)
    && estimatedDurationSec > 0
    ? Number((actualAudioDurationSec / estimatedDurationSec).toFixed(4))
    : null;
  const syncToAudioDeltaSec = Number.isFinite(syncDurationSec) && Number.isFinite(actualAudioDurationSec)
    ? syncDurationSec - actualAudioDurationSec
    : null;

  const calibrationApplied = Boolean(source.calibrationApplied);
  const calibrationStatus = typeof source.calibrationStatus === "string" && source.calibrationStatus
    ? source.calibrationStatus
    : "not_run";

  return {
    basis: "observational",
    practiceLength,
    requestedUniqueCount,
    actualUniqueCount,
    estimatedDurationSec,
    actualAudioDurationSec,
    syncDurationSec,
    estimateToActualDeltaSec,
    estimateToActualRatio,
    syncToAudioDeltaSec,
    calibrationApplied,
    calibrationStatus
  };
}

module.exports = {
  buildDurationReview
};