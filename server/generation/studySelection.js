"use strict";

// Study selection: the explicit, structured record of WHAT the learner chose to
// practise, from the Minna catalog (server/minnaCatalog.js, the single source of truth).
//
// It exists so a saved episode can answer "which lesson and which grammar topics was
// this requested for?" without anyone guessing from a title, the free text, or what
// the model wrote. Three rules keep it honest:
//
//   1. It only ever comes from structured request fields: `studySelection` (ordinary
//      current-lesson practice) or `mixedReview`. Free text is never read.
//   2. It records what was REQUESTED. Nothing here claims the generated Japanese
//      verifiably contains every topic (`coverage.verified` is always false).
//   3. It never reaches the generators: it is stored next to the episode, nothing more.

const { getMinnaCatalog, CATALOG_COURSE_ID, MIN_LESSON, MAX_LESSON } = require("../minnaCatalog");

const STUDY_METADATA_SCHEMA_VERSION = 1;
const MAX_STUDY_TOPICS = 12;
const MAX_REVIEW_TOPICS = 60;
const STUDY_INTENTS = Object.freeze({ CURRENT_LESSON: "current_lesson", MIXED_REVIEW: "mixed_review" });
const STUDY_INTENT_SET = new Set(Object.values(STUDY_INTENTS));
const SELECTION_KEYS = new Set(["lessonNumber", "topicIds"]);
const STORED_TOPIC_ID = /^mn-\d{1,2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function invalid(message) {
  return { ok: false, message };
}

// Validate a request's `studySelection` against the catalog.
// Returns { ok: true, selection: { lessonNumber, topicIds } } with the ids in catalog
// order, or { ok: false, message }.
function resolveStudySelection(raw, catalogIndex) {
  const catalog = catalogIndex || getMinnaCatalog();
  if (!isPlainObject(raw)) {
    return invalid("studySelection must be an object with lessonNumber and topicIds.");
  }
  for (const key of Object.keys(raw)) {
    if (!SELECTION_KEYS.has(key)) {
      return invalid(`Unsupported studySelection field: ${key}.`);
    }
  }
  const lessonNumber = raw.lessonNumber;
  if (!Number.isInteger(lessonNumber) || lessonNumber < MIN_LESSON || lessonNumber > MAX_LESSON) {
    return invalid(`studySelection.lessonNumber must be a whole number from ${MIN_LESSON} to ${MAX_LESSON}.`);
  }
  if (!Array.isArray(raw.topicIds) || raw.topicIds.length === 0) {
    return invalid("studySelection.topicIds must list at least one catalog topic id.");
  }
  if (raw.topicIds.length > MAX_STUDY_TOPICS) {
    return invalid(`studySelection.topicIds may list at most ${MAX_STUDY_TOPICS} topics.`);
  }

  const topics = new Map();
  for (const id of raw.topicIds) {
    if (typeof id !== "string") {
      return invalid("Every studySelection.topicIds entry must be a topic id.");
    }
    if (topics.has(id)) {
      return invalid(`studySelection.topicIds must be unique (repeated: ${id.slice(0, 60)}).`);
    }
    const topic = catalog.getTopic(id);
    if (!topic) {
      return invalid(`Unknown catalog topic in studySelection: ${id.slice(0, 60)}.`);
    }
    if (topic.lessonNumber !== lessonNumber) {
      return invalid(`Topic ${id} belongs to lesson ${topic.lessonNumber}, not lesson ${lessonNumber}.`);
    }
    topics.set(id, topic);
  }
  // Supporting words and usage rules are context, never a stand-alone exercise, so a
  // selection made only of them says nothing about what was practised.
  if (![...topics.values()].some((topic) => topic.kind === "target")) {
    return invalid("studySelection needs at least one standalone grammar target (not only supporting words or usage rules).");
  }

  return {
    ok: true,
    selection: {
      lessonNumber,
      topicIds: [...topics.values()].sort((a, b) => a.order - b.order).map((topic) => topic.id)
    }
  };
}

// A request may carry both a typed `studySelection` and a `mixedReview`, but never two
// sources that disagree: the companion must be exactly the Mixed Review's current side.
// `mixedSelection` is resolveMixedReviewSelection(...).selection.
function checkStudySelectionAgreesWithMixedReview(selection, mixedSelection) {
  const sameLesson = selection.lessonNumber === mixedSelection.currentLesson;
  const sameTopics = selection.topicIds.length === mixedSelection.currentTopicIds.length
    && selection.topicIds.every((id) => mixedSelection.currentTopicIds.includes(id));
  if (!sameLesson || !sameTopics) {
    return invalid("studySelection contradicts mixedReview: it must name the same current lesson and topics, or be left out.");
  }
  return { ok: true };
}

function buildCoverage(mixed) {
  return {
    basis: "requested",
    verified: false,
    ...(mixed ? { note: "mixed_review_samples_review_topics" } : {})
  };
}

// The `study` record stored with an episode, from ALREADY VALIDATED request fields.
// `request` is { mixedReview?, studySelection? } as left by normalizeEpisodeInputRequest.
// Returns null when the request carried no explicit selection (an unclassified episode).
function buildStudyMetadata(request, catalogIndex) {
  const catalog = catalogIndex || getMinnaCatalog();
  const source = isPlainObject(request) ? request : {};
  const base = {
    schemaVersion: STUDY_METADATA_SCHEMA_VERSION,
    course: CATALOG_COURSE_ID,
    catalogVersion: catalog.catalog.catalogVersion
  };

  if (source.mixedReview) {
    const lessons = source.mixedReview.currentTopicIds.map((id) => catalog.getTopic(id).lessonNumber);
    return {
      ...base,
      intent: STUDY_INTENTS.MIXED_REVIEW,
      lessonNumber: lessons[0],
      currentTopicIds: source.mixedReview.currentTopicIds.slice(),
      reviewTopicIds: source.mixedReview.reviewTopicIds.slice(),
      coverage: buildCoverage(true)
    };
  }
  if (source.studySelection) {
    return {
      ...base,
      intent: STUDY_INTENTS.CURRENT_LESSON,
      lessonNumber: source.studySelection.lessonNumber,
      currentTopicIds: source.studySelection.topicIds.slice(),
      reviewTopicIds: [],
      coverage: buildCoverage(false)
    };
  }
  return null;
}

function isUniqueIdList(value, min, max) {
  return Array.isArray(value)
    && value.length >= min
    && value.length <= max
    && value.every((id) => typeof id === "string" && STORED_TOPIC_ID.test(id))
    && new Set(value).size === value.length;
}

// Shape check for a stored `study` record. It needs no catalog (the store has none), so
// it checks structure only; catalog membership was proven when the record was built.
// Returns { ok: true, study } (a clean copy) or { ok: false, message }.
function normalizeStudyMetadata(raw) {
  if (!isPlainObject(raw)) {
    return invalid("study must be an object.");
  }
  if (raw.schemaVersion !== STUDY_METADATA_SCHEMA_VERSION) {
    return invalid("study has an unsupported schemaVersion.");
  }
  if (raw.course !== CATALOG_COURSE_ID) {
    return invalid("study.course is not the Minna catalog.");
  }
  if (!STUDY_INTENT_SET.has(raw.intent)) {
    return invalid("study.intent is not recognised.");
  }
  if (!Number.isInteger(raw.lessonNumber) || raw.lessonNumber < MIN_LESSON || raw.lessonNumber > MAX_LESSON) {
    return invalid("study.lessonNumber is out of range.");
  }
  const mixed = raw.intent === STUDY_INTENTS.MIXED_REVIEW;
  if (!isUniqueIdList(raw.currentTopicIds, 1, MAX_STUDY_TOPICS)) {
    return invalid("study.currentTopicIds must be a unique list of topic ids.");
  }
  if (!isUniqueIdList(raw.reviewTopicIds, mixed ? 1 : 0, mixed ? MAX_REVIEW_TOPICS : 0)) {
    return invalid("study.reviewTopicIds does not match the intent.");
  }
  if (!isPlainObject(raw.coverage) || raw.coverage.basis !== "requested" || raw.coverage.verified !== false) {
    return invalid("study.coverage must state that topics are requested, not verified.");
  }
  return {
    ok: true,
    study: {
      schemaVersion: STUDY_METADATA_SCHEMA_VERSION,
      course: raw.course,
      catalogVersion: typeof raw.catalogVersion === "string" ? raw.catalogVersion.slice(0, 40) : "",
      intent: raw.intent,
      lessonNumber: raw.lessonNumber,
      currentTopicIds: raw.currentTopicIds.slice(),
      reviewTopicIds: raw.reviewTopicIds.slice(),
      coverage: buildCoverage(mixed)
    }
  };
}

// The stored study of an index entry or package, or null when absent or malformed. A
// damaged record never breaks listing: the episode just counts as unclassified.
function readStudyMetadata(raw) {
  if (raw === undefined || raw === null) {
    return null;
  }
  const result = normalizeStudyMetadata(raw);
  return result.ok ? result.study : null;
}

module.exports = {
  STUDY_METADATA_SCHEMA_VERSION,
  MAX_STUDY_TOPICS,
  STUDY_INTENTS,
  resolveStudySelection,
  checkStudySelectionAgreesWithMixedReview,
  buildStudyMetadata,
  normalizeStudyMetadata,
  readStudyMetadata
};
