const test = require("node:test");
const assert = require("node:assert/strict");

const { buildDurationReview } = require("../../server/generation/durationReview");
const { buildVocabularyDrillEpisode } = require("../../server/generation/vocabularyDrillEpisodeBuilder");
const { buildTextbookExerciseDrillEpisode } = require("../../server/generation/textbookExerciseDrillEpisodeBuilder");
const { resolveDrillContentCount } = require("../../server/generation/drillCoreProfiles");

// The exact-minute-duration target model has been retired. Duration review is
// now OBSERVATIONAL: it reports estimated/actual/sync durations and their
// relationships for transparency, plus the content-volume mode (practiceLength)
// and its requested vs. actual unique-content counts, but never compares runtime
// to a target band and never classifies a run as short/long/over/under.

function buildVocabularyItems(count) {
  return Array.from({ length: count }).map((_, i) => ({
    id: `item-${i + 1}`,
    wordJa: `語${i}`,
    readingKana: "ご",
    pronunciations: [],
    meaningEn: "meaning",
    collocationJa: `語${i}する。`,
    collocationMeaningEn: "collocation",
    exampleJa: `例${i}です。`,
    exampleEn: "example"
  }));
}

function buildTransformationEpisode(itemCount) {
  const items = Array.from({ length: itemCount }).map((_, i) => ({
    id: `item-${i + 1}`,
    englishMeaning: `meaning ${i}`,
    sourcePromptJa: `文${i}ます。`,
    answerJa: `文${i}る。`
  }));
  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.9,
    objective: {
      description: "Convert polite to plain.",
      fromForm: "polite",
      toForm: "plain",
      mustPreserve: ["tense", "polarity", "meaning"]
    },
    items,
    ambiguities: [],
    diagnostics: []
  };
  return buildTextbookExerciseDrillEpisode({ analysis, topic: "Textbook exercise", items });
}

test("duration diagnostics are observational after length-mode generation", () => {
  // Without a canonical episode there is nothing to count, so the content-volume
  // counts are null, but the observational duration relationships still hold.
  const review = buildDurationReview({
    settings: { practiceLength: "long" },
    estimatedDurationSec: 292,
    actualAudioDurationSec: 305,
    syncDurationSec: 304
  });

  assert.deepEqual(review, {
    basis: "observational",
    practiceLength: "long",
    requestedUniqueCount: null,
    actualUniqueCount: null,
    estimatedDurationSec: 292,
    actualAudioDurationSec: 305,
    syncDurationSec: 304,
    estimateToActualDeltaSec: 13,
    estimateToActualRatio: 1.0445,
    syncToAudioDeltaSec: -1,
    calibrationApplied: false,
    calibrationStatus: "not_run"
  });

  // No retired target-band fields may reappear.
  assert.equal(review.targetDurationSec, undefined);
  assert.equal(review.targetMinSec, undefined);
  assert.equal(review.targetMaxSec, undefined);
  assert.equal(review.actualBand, undefined);
  assert.equal(review.actualDeltaSec, undefined);

  // Content-volume diagnostics: the review reports the selected practiceLength,
  // the requested unique count (from the shared drill profiles) and the actual
  // unique count counted from the validated canonical episode. Verified across
  // multiple length modes (vocabulary short/normal/long) and a second drill type.
  for (const [practiceLength, itemCount] of [["short", 5], ["normal", 7], ["long", 10]]) {
    const episode = buildVocabularyDrillEpisode({ items: buildVocabularyItems(itemCount) });
    const withEpisode = buildDurationReview({ settings: { practiceLength }, episode });

    assert.equal(withEpisode.practiceLength, practiceLength);
    assert.equal(
      withEpisode.requestedUniqueCount,
      resolveDrillContentCount("vocabulary", practiceLength),
      `${practiceLength}: requestedUniqueCount comes from the shared vocabulary profile`
    );
    assert.equal(
      withEpisode.actualUniqueCount,
      itemCount,
      `${practiceLength}: actualUniqueCount counts the canonical vocabulary items`
    );
    assert.equal(
      withEpisode.actualUniqueCount,
      withEpisode.requestedUniqueCount,
      `${practiceLength}: the canonical episode delivers the requested unique count`
    );
  }

  // Second drill type: transformation at the normal content volume.
  const transformationEpisode = buildTransformationEpisode(resolveDrillContentCount("transformation", "normal"));
  const transformationReview = buildDurationReview({
    settings: { practiceLength: "normal" },
    episode: transformationEpisode
  });
  assert.equal(transformationReview.practiceLength, "normal");
  assert.equal(transformationReview.requestedUniqueCount, resolveDrillContentCount("transformation", "normal"));
  assert.equal(transformationReview.actualUniqueCount, resolveDrillContentCount("transformation", "normal"));
});

test("durationReview reports estimator error and sync-to-audio delta", () => {
  // A large positive estimate-to-actual delta signals the pre-synthesis estimator
  // materially under-predicted the real audio duration; sync-to-audio delta shows
  // the timing map length relative to the encoded audio. Calibration status and
  // flag are surfaced verbatim.
  const review = buildDurationReview({
    settings: { practiceLength: "normal" },
    estimatedDurationSec: 240,
    actualAudioDurationSec: 312,
    syncDurationSec: 309,
    calibrationApplied: true,
    calibrationStatus: "applied"
  });

  assert.equal(review.basis, "observational");
  assert.equal(review.estimateToActualDeltaSec, 72);
  assert.equal(review.estimateToActualRatio, 1.3);
  assert.equal(review.syncToAudioDeltaSec, -3);
  assert.equal(review.calibrationApplied, true);
  assert.equal(review.calibrationStatus, "applied");
});

test("duration review resolves practice length from top-level or settings, defaulting to long", () => {
  assert.equal(buildDurationReview({ practiceLength: "short" }).practiceLength, "short");
  assert.equal(buildDurationReview({ settings: { practiceLength: "normal" } }).practiceLength, "normal");
  // Issue #82: a request without an explicit practiceLength is a long one.
  assert.equal(buildDurationReview({}).practiceLength, "long");
});

test("duration review tolerates missing optional duration inputs", () => {
  const review = buildDurationReview({
    settings: { practiceLength: "normal" }
  });

  assert.equal(review.basis, "observational");
  assert.equal(review.practiceLength, "normal");
  assert.equal(review.estimatedDurationSec, null);
  assert.equal(review.actualAudioDurationSec, null);
  assert.equal(review.syncDurationSec, null);
  assert.equal(review.estimateToActualDeltaSec, null);
  assert.equal(review.estimateToActualRatio, null);
});