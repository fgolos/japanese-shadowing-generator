const test = require("node:test");
const assert = require("node:assert/strict");

const { buildDurationReview } = require("../../server/generation/durationReview");

test("duration review classifies valid actual duration", () => {
  const review = buildDurationReview({
    settings: { targetDurationSec: 300 },
    estimatedDurationSec: 292,
    actualAudioDurationSec: 305,
    syncDurationSec: 304
  });

  assert.deepEqual(review, {
    targetDurationSec: 300,
    targetMinSec: 270,
    targetMaxSec: 330,
    estimatedDurationSec: 292,
    actualAudioDurationSec: 305,
    syncDurationSec: 304,
    actualDeltaSec: 5,
    actualBand: "valid",
    estimatedDeltaSec: -8,
    estimatedBand: "valid",
    estimateToActualDeltaSec: 13,
    estimateToActualRatio: 1.0445,
    syncToAudioDeltaSec: -1,
    calibrationApplied: false,
    calibrationStatus: "not_run"
  });
});

test("durationReview reports estimator error and sync-to-audio delta", () => {
  // A large positive estimate-to-actual delta signals the pre-synthesis estimator
  // materially under-predicted the real audio duration; sync-to-audio delta shows
  // the timing map length relative to the encoded audio. Calibration status and
  // flag are surfaced verbatim.
  const review = buildDurationReview({
    settings: { targetDurationSec: 300 },
    estimatedDurationSec: 240,
    actualAudioDurationSec: 312,
    syncDurationSec: 309,
    calibrationApplied: true,
    calibrationStatus: "applied"
  });

  assert.equal(review.estimatedDeltaSec, -60);
  assert.equal(review.estimateToActualDeltaSec, 72);
  assert.equal(review.estimateToActualRatio, 1.3);
  assert.equal(review.syncToAudioDeltaSec, -3);
  assert.equal(review.calibrationApplied, true);
  assert.equal(review.calibrationStatus, "applied");
});

test("duration review classifies short and long actual durations", () => {
  const shortReview = buildDurationReview({
    targetDurationSec: 180,
    actualAudioDurationSec: 159
  });
  const longReview = buildDurationReview({
    targetDurationSec: 420,
    actualAudioDurationSec: 471
  });

  assert.equal(shortReview.actualBand, "short");
  assert.equal(shortReview.actualDeltaSec, -21);
  assert.equal(longReview.actualBand, "long");
  assert.equal(longReview.actualDeltaSec, 51);
});

test("duration review tolerates missing optional duration inputs", () => {
  const review = buildDurationReview({
    settings: { targetDurationSec: 300 }
  });

  assert.equal(review.targetDurationSec, 300);
  assert.equal(review.estimatedDurationSec, null);
  assert.equal(review.actualAudioDurationSec, null);
  assert.equal(review.syncDurationSec, null);
  assert.equal(review.actualDeltaSec, null);
  assert.equal(review.actualBand, null);
});