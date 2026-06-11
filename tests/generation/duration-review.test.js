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
    actualBand: "valid"
  });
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