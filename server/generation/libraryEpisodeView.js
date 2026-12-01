"use strict";

// Lean, UX-ready view of the local library, and topic matching over it.
//
// A library record here is a small JSON object built from the index entry alone: no MP3,
// no script, no generation result is ever read to produce it. It answers what a listener
// view needs: what the episode is, which Minna lesson and topics it was REQUESTED for,
// whether it is playable, and how long it is.
//
// Topic matching is NOT implemented here. It uses the shared, environment-neutral
// learning-app/scripts/topic-matching.js (the same module the UX preview uses): exact = every
// chosen target, partial = some, only grammar `target` topics count, tightest fit first, a
// Mixed Review episode first only for an actual Mixed Review request. This module only
// adapts library records to that shape.
//
// Honesty rule: tags are what the learner requested when the episode was created.
// `coverage.verified` is always false: nothing here claims the Japanese was proven to
// contain every topic.

const Matching = require("../../learning-app/scripts/topic-matching.js");
const { readStudyMetadata } = require("./studySelection");
const { resolveMixedReviewSelection } = require("./mixedReviewPlan");

const LIBRARY_VIEW_SCHEMA_VERSION = 1;
const STORAGE_REAL = "episode_real_package";

// The learner-facing goal behind each ACTUALLY USED format. It comes from the format the
// episode was generated with, never from words in a title.
const GOAL_BY_FORMAT = Object.freeze({
  active_production_drill: "speak",
  guided_grammar_lesson: "grammar",
  progressive_grammar_drill: "shadow",
  dialogue_practice: "dialogue"
});
const GOALS = Object.freeze(["speak", "grammar", "shadow", "dialogue"]);

// `playable` only says an MP3 exists. A mock run produces a synthetic tone and canned
// script, so it is NOT study material. An episode is study-ready only when its audio was
// made by a real speech service AND its content was not generated in mock mode. The
// modes are the ones recorded at generation time; nothing is guessed.
const REAL_SPEECH_MODES = new Set(["azure", "real"]);

function audioKindOf(playable, stats) {
  if (!playable) {
    return "none";
  }
  const speech = String(stats.speechMode || "").trim().toLowerCase();
  const generation = String(stats.generationMode || "").trim().toLowerCase();
  return REAL_SPEECH_MODES.has(speech) && generation !== "" && generation !== "mock" ? "real_speech" : "test_audio";
}

const topicKindCache = new WeakMap();

// { id: { id, kind } } for the matching rules, built once per catalog.
function topicKindsOf(catalogIndex) {
  if (!topicKindCache.has(catalogIndex)) {
    const byId = {};
    for (const topic of catalogIndex.topicsById.values()) {
      byId[topic.id] = { id: topic.id, kind: topic.kind };
    }
    topicKindCache.set(catalogIndex, byId);
  }
  return topicKindCache.get(catalogIndex);
}

function positiveNumberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

// `audioRevision` and `versionState` are supplied only by the player's lean view; other callers (publication)
// get the record exactly as before.
function toLibraryRecord(entry, audioRevision, versionState) {
  const study = readStudyMetadata(entry && entry.study);
  const format = String(entry && entry.canonicalEpisodeType || "").trim() || null;
  const goal = (format && GOAL_BY_FORMAT[format]) || null;
  const stats = entry && entry.episodeStats && typeof entry.episodeStats === "object" ? entry.episodeStats : {};
  const playable = entry.storageKind === STORAGE_REAL;
  const audioKind = audioKindOf(playable, stats);

  return {
    id: entry.lessonId,
    title: String(entry.displayName || entry.title || "").trim(),
    createdAt: entry.createdAt || null,
    savedAt: entry.savedAt || entry.createdAt || null,
    // A text-only scaffold has no audio file: it must never be offered as playable.
    storage: playable ? "audio" : "text_only",
    playable,
    // "real_speech" (study-ready), "test_audio" (mock tone / canned content) or "none".
    audioKind,
    studyReady: audioKind === "real_speech",
    format,
    goal,
    // Intent comes from the structured request. Without one, an episode is "dialogue"
    // only because its real format is dialogue practice, otherwise simply "custom".
    intent: study ? study.intent : (goal === "dialogue" ? "dialogue" : "custom"),
    lessonNumber: study ? study.lessonNumber : null,
    currentTopicIds: study ? study.currentTopicIds.slice() : [],
    reviewTopicIds: study ? study.reviewTopicIds.slice() : [],
    requestedTopicIds: study ? [...study.currentTopicIds, ...study.reviewTopicIds] : [],
    coverage: study
      ? { ...study.coverage }
      : { basis: "none", verified: false },
    durationSec: positiveNumberOrNull(stats.actualAudioDurationSec) || positiveNumberOrNull(stats.estimatedDurationSec),
    transcriptSizeBytes: positiveNumberOrNull(stats.transcriptSizeBytes),
    isFavorite: entry.isFavorite === true,
    playCount: Number.isFinite(Number(stats.playCount)) ? Number(stats.playCount) : 0,
    generationMode: stats.generationMode || null,
    speechMode: stats.speechMode || null,
    ...(versionState && typeof versionState === "object" && !Array.isArray(versionState) ? {
      sourceInputsAvailable: versionState.sourceInputsAvailable === true,
      previousVersionAvailable: versionState.previousVersionAvailable === true
    } : {}),
    ...(playable && typeof audioRevision === "string" && audioRevision ? { audioRevision } : {})
  };
}

function matchesText(record, query) {
  const tokens = Matching.normalizeQuery(query).split(" ").filter(Boolean);
  if (tokens.length === 0) {
    return true;
  }
  const haystack = Matching.normalizeQuery([record.title, record.format || "", record.goal || ""].join(" "));
  return tokens.every((token) => haystack.includes(token));
}

// Newest first (by save time), with a stable tie-break.
function sortNewestFirst(records) {
  return records.slice().sort((a, b) => {
    const delta = new Date(b.savedAt || 0).getTime() - new Date(a.savedAt || 0).getTime();
    return delta || String(a.id).localeCompare(String(b.id));
  });
}

function summarizeMatch(match) {
  return {
    episode: match.episode.record,
    coveredTopicIds: match.covered,
    missingTopicIds: match.missing,
    extraTargetIds: match.extras
  };
}

const MAX_QUERY_TOPICS = 72;
const MAX_QUERY_TEXT_CHARS = 200;

function splitIds(value) {
  return String(value || "").split(",").map((id) => id.trim()).filter(Boolean);
}

// Turn the URLSearchParams of GET /api/library/episodes into validated search params:
//   q=<text>  goal=speak|grammar|shadow|dialogue  playable=true
//   topics=<id,id>                       ordinary practice
//   current=<id,id>&review=<id,id>       a real Mixed Review search
// Unknown ids, duplicates and contradictory modes are rejected, never silently ignored.
function parseLibrarySearchQuery(searchParams, catalogIndex) {
  const bad = (message) => ({ ok: false, message });
  const query = String(searchParams.get("q") || "").slice(0, MAX_QUERY_TEXT_CHARS);
  const goal = String(searchParams.get("goal") || "any");
  if (goal !== "any" && !GOALS.includes(goal)) {
    return bad(`goal must be one of ${GOALS.join(", ")}.`);
  }
  const params = { query, goal, playableOnly: searchParams.get("playable") === "true",
    studyReadyOnly: searchParams.get("ready") === "true" };

  const hasTopics = searchParams.has("topics");
  const hasMixed = searchParams.has("current") || searchParams.has("review");
  if (hasTopics && hasMixed) {
    return bad("Use either topics, or current and review, not both.");
  }
  if (hasTopics) {
    const ids = splitIds(searchParams.get("topics"));
    if (ids.length > MAX_QUERY_TOPICS || new Set(ids).size !== ids.length) {
      return bad("topics must be a unique list of catalog topic ids.");
    }
    const unknown = ids.find((id) => !catalogIndex.getTopic(id));
    if (unknown) {
      return bad(`Unknown catalog topic: ${unknown.slice(0, 60)}.`);
    }
    params.topicIds = ids;
  }
  if (hasMixed) {
    const resolution = resolveMixedReviewSelection({
      currentTopicIds: splitIds(searchParams.get("current")),
      reviewTopicIds: splitIds(searchParams.get("review"))
    }, catalogIndex);
    if (!resolution.ok) {
      return bad(resolution.message);
    }
    params.mixedReview = {
      currentTopicIds: resolution.selection.currentTopicIds,
      reviewTopicIds: resolution.selection.reviewTopicIds
    };
  }
  return { ok: true, params };
}

// params:
//   query             free text matched against title/format only
//   goal              "any" or one of GOALS
//   playableOnly      keep only episodes with audio
//   studyReadyOnly    keep only study-ready episodes (real speech, not a mock run)
//   topicIds          ordinary practice: the chosen catalog topic ids
//   mixedReview       { currentTopicIds, reviewTopicIds } for an actual Mixed Review search
//   versionStates     optional { lessonId: { revision, sourceInputsAvailable, previousVersionAvailable } }
//                     from small package pointers/manifests, never source input contents
// The ids must already be validated against the catalog by the caller.
function searchLibrary(entries, params, catalogIndex) {
  const options = params || {};
  const goal = options.goal && options.goal !== "any" ? options.goal : "any";
  const records = sortNewestFirst(
    (entries || [])
      .filter((entry) => entry && !entry.deletedAt && entry.lessonId)
      .map((entry) => {
        const versionState = options.versionStates ? options.versionStates[entry.lessonId] : undefined;
        const revision = versionState && versionState.revision;
        return toLibraryRecord(entry, revision, versionState);
      }).concat(options.canonicalRecords || [])
  ).filter((record) => (!options.playableOnly || record.playable)
    && (!options.studyReadyOnly || record.studyReady)
    && (goal === "any" || record.goal === goal)
    && matchesText(record, options.query));

  const response = { schemaVersion: LIBRARY_VIEW_SCHEMA_VERSION, matchBasis: "requested_topics" };
  const wantsMixed = Boolean(options.mixedReview);
  const wantsTopics = !wantsMixed && Array.isArray(options.topicIds) && options.topicIds.length > 0;
  if (!wantsMixed && !wantsTopics) {
    return { ...response, episodes: records };
  }

  // `order` 1 is the newest, which is what the shared matching rules sort recency by.
  // Episodes without an explicit selection have no topic ids, so they can never match.
  const episodes = records.map((record, index) => ({
    id: record.id,
    order: index + 1,
    goal: record.goal,
    mixed: record.intent === "mixed_review",
    topicIds: record.requestedTopicIds,
    record
  }));
  const topicKinds = topicKindsOf(catalogIndex);
  const result = wantsMixed
    ? Matching.matchMixedReview(options.mixedReview.currentTopicIds, options.mixedReview.reviewTopicIds, episodes, topicKinds, { goal })
    : Matching.matchByTopics(options.topicIds, episodes, topicKinds, { goal });

  return {
    ...response,
    needs: result.needs,
    selectedTargetIds: result.selectedTargets,
    exact: result.exact.map(summarizeMatch),
    partial: result.partial.map(summarizeMatch)
  };
}

module.exports = {
  LIBRARY_VIEW_SCHEMA_VERSION,
  GOAL_BY_FORMAT,
  GOALS,
  toLibraryRecord,
  parseLibrarySearchQuery,
  searchLibrary
};
