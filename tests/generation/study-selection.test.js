"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { getMinnaCatalog } = require("../../server/minnaCatalog");
const { normalizeEpisodeInputRequest } = require("../../server/generation/episodeInputContract");
const {
  resolveStudySelection,
  buildStudyMetadata,
  normalizeStudyMetadata,
  readStudyMetadata
} = require("../../server/generation/studySelection");

// The structured study selection: validated against the real Minna catalog, never read
// from free text, and never allowed to contradict a Mixed Review.

const catalog = getMinnaCatalog();
const TARA = "mn-25-tara";
const TEMO = "mn-25-temo";
const MOSHI = "mn-25-moshi";
const MIXED = {
  currentTopicIds: [TARA, TEMO],
  reviewTopicIds: ["mn-23-toki-tense", "mn-23-to-conditional"]
};

function request(extra) {
  return {
    input: { text: "Practice lesson 25.", images: [] },
    practiceFormat: "active_production_drill",
    ...extra
  };
}

test("a valid selection is kept in catalog order, with supporting words allowed next to a target", () => {
  const result = resolveStudySelection({ lessonNumber: 25, topicIds: [MOSHI, TEMO, TARA] }, catalog);
  assert.equal(result.ok, true);
  assert.deepEqual(result.selection, { lessonNumber: 25, topicIds: [TARA, TEMO, MOSHI] });
});

test("a selection must name a real lesson, real topics of THAT lesson, no repeats, and at least one target", () => {
  const rejected = [
    [null, /object/],
    [[], /object/],
    [{ lessonNumber: 25 }, /topicIds/],
    [{ lessonNumber: 25, topicIds: [] }, /at least one/],
    [{ lessonNumber: 25, topicIds: [TARA], extra: 1 }, /Unsupported studySelection field/],
    [{ lessonNumber: 0, topicIds: [TARA] }, /1 to 50/],
    [{ lessonNumber: 51, topicIds: [TARA] }, /1 to 50/],
    [{ lessonNumber: 25.5, topicIds: [TARA] }, /1 to 50/],
    [{ lessonNumber: "25", topicIds: [TARA] }, /1 to 50/],
    [{ lessonNumber: 25, topicIds: [TARA, TARA] }, /unique/],
    [{ lessonNumber: 25, topicIds: [TARA, 7] }, /topic id/],
    [{ lessonNumber: 25, topicIds: ["mn-25-does-not-exist"] }, /Unknown catalog topic/],
    [{ lessonNumber: 25, topicIds: ["mn-24-kuremasu"] }, /belongs to lesson 24/],
    [{ lessonNumber: 24, topicIds: [TARA] }, /belongs to lesson 25/],
    [{ lessonNumber: 25, topicIds: [MOSHI] }, /standalone grammar target/],
    [{ lessonNumber: 25, topicIds: ["mn-25-subordinate-subject"] }, /standalone grammar target/],
    [{ lessonNumber: 25, topicIds: Array.from({ length: 13 }, (_, index) => `mn-25-x${index}`) }, /at most 12/]
  ];
  for (const [raw, message] of rejected) {
    const result = resolveStudySelection(raw, catalog);
    assert.equal(result.ok, false, JSON.stringify(raw));
    assert.match(result.message, message, JSON.stringify(raw));
  }
});

test("the request contract accepts studySelection for any format, stores it normalised, and stays idempotent", () => {
  for (const practiceFormat of ["auto", "progressive_sentence_drill", "dialogue_practice", "guided_grammar_lesson", "active_production_drill"]) {
    const result = normalizeEpisodeInputRequest(request({
      practiceFormat,
      studySelection: { lessonNumber: 25, topicIds: [TEMO, TARA] }
    }));
    assert.equal(result.ok, true, practiceFormat);
    assert.deepEqual(result.normalizedRequest.studySelection, { lessonNumber: 25, topicIds: [TARA, TEMO] });
    // The planner re-validates the normalised request; that must keep working.
    assert.equal(normalizeEpisodeInputRequest(result.normalizedRequest).ok, true, practiceFormat);
  }
  assert.equal("studySelection" in normalizeEpisodeInputRequest(request()).normalizedRequest, false);
});

test("the request contract rejects invalid selections with the study-selection error code", () => {
  const result = normalizeEpisodeInputRequest(request({ studySelection: { lessonNumber: 25, topicIds: ["mn-24-kuremasu"] } }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, ["EPISODE_INPUT_STUDY_SELECTION_INVALID"]);
  // The strict top-level contract is otherwise unchanged.
  assert.equal(normalizeEpisodeInputRequest(request({ lessonNumber: 25 })).ok, false);
});

test("a companion studySelection must exactly match the Mixed Review's current side, and then mixedReview stays the only source", () => {
  const agreeing = normalizeEpisodeInputRequest(request({
    mixedReview: MIXED,
    studySelection: { lessonNumber: 25, topicIds: [TEMO, TARA] }
  }));
  assert.equal(agreeing.ok, true);
  assert.deepEqual(agreeing.normalizedRequest.mixedReview, MIXED);
  assert.equal("studySelection" in agreeing.normalizedRequest, false, "never two sources of truth");

  for (const studySelection of [
    { lessonNumber: 25, topicIds: [TARA] },
    { lessonNumber: 25, topicIds: [TARA, TEMO, MOSHI] },
    { lessonNumber: 24, topicIds: ["mn-24-kuremasu"] },
    { lessonNumber: 23, topicIds: ["mn-23-toki-tense"] }
  ]) {
    const result = normalizeEpisodeInputRequest(request({ mixedReview: MIXED, studySelection }));
    assert.equal(result.ok, false, JSON.stringify(studySelection));
    assert.deepEqual(result.errorCodes, ["EPISODE_INPUT_STUDY_SELECTION_INVALID"]);
  }
});

test("study metadata is built from the structured fields only, and says requested, not verified", () => {
  const ordinary = buildStudyMetadata({ studySelection: { lessonNumber: 25, topicIds: [TARA, TEMO] } }, catalog);
  assert.deepEqual(ordinary, {
    schemaVersion: 1,
    course: "minna_no_nihongo_2nd",
    catalogVersion: catalog.catalog.catalogVersion,
    intent: "current_lesson",
    lessonNumber: 25,
    currentTopicIds: [TARA, TEMO],
    reviewTopicIds: [],
    coverage: { basis: "requested", verified: false }
  });

  const mixed = buildStudyMetadata({ mixedReview: MIXED }, catalog);
  assert.equal(mixed.intent, "mixed_review");
  assert.equal(mixed.lessonNumber, 25);
  assert.deepEqual(mixed.reviewTopicIds, MIXED.reviewTopicIds);
  assert.deepEqual(mixed.coverage, { basis: "requested", verified: false, note: "mixed_review_samples_review_topics" });

  // Free text is never read: a request that only MENTIONS a topic stays unclassified.
  assert.equal(buildStudyMetadata({ input: { text: "Practice mn-25-tara and ～たら, lesson 25" } }, catalog), null);
  assert.equal(buildStudyMetadata({}, catalog), null);
  assert.equal(buildStudyMetadata(null, catalog), null);
});

test("stored study metadata is shape-checked, and a damaged record reads as unclassified instead of failing", () => {
  const good = buildStudyMetadata({ mixedReview: MIXED }, catalog);
  assert.equal(normalizeStudyMetadata(good).ok, true);
  assert.deepEqual(readStudyMetadata(good), good);

  const broken = [
    "text",
    { ...good, schemaVersion: 2 },
    { ...good, course: "genki" },
    { ...good, intent: "dialogue" },
    { ...good, lessonNumber: 51 },
    { ...good, currentTopicIds: [] },
    { ...good, currentTopicIds: [TARA, TARA] },
    { ...good, currentTopicIds: ["not-a-topic-id"] },
    { ...good, reviewTopicIds: [] },
    { ...good, coverage: { basis: "requested", verified: true } },
    { ...good, coverage: { basis: "verified", verified: false } },
    { ...buildStudyMetadata({ studySelection: { lessonNumber: 25, topicIds: [TARA] } }, catalog), reviewTopicIds: ["mn-23-to-conditional"] }
  ];
  for (const record of broken) {
    assert.equal(normalizeStudyMetadata(record).ok, false, JSON.stringify(record));
    assert.equal(readStudyMetadata(record), null);
  }
  assert.equal(readStudyMetadata(undefined), null);
  assert.equal(readStudyMetadata(null), null);
});
