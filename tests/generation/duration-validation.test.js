const test = require("node:test");
const assert = require("node:assert/strict");

const { validateEncodedDuration } = require("../../server/generation/durationValidation");

test("exact duration match passes", () => {
  const res = validateEncodedDuration(1000, 1000, 100);
  assert.equal(res.ok, true);
  assert.equal(res.deltaMs, 0);
});

test("small delta within tolerance passes", () => {
  const res = validateEncodedDuration(1000, 1080, 100);
  assert.equal(res.ok, true);
  assert.equal(res.deltaMs, 80);
});

test("delta outside tolerance fails", () => {
  assert.throws(
    () => validateEncodedDuration(1000, 1201, 100),
    (error) => error && error.code === "AUDIO_DURATION_MISMATCH"
  );
});

test("invalid numeric values fail clearly", () => {
  assert.throws(
    () => validateEncodedDuration(Number.NaN, 1000, 100),
    (error) => error && error.code === "AUDIO_DURATION_MISMATCH"
  );

  assert.throws(
    () => validateEncodedDuration(1000, Number.POSITIVE_INFINITY, 100),
    (error) => error && error.code === "AUDIO_DURATION_MISMATCH"
  );

  assert.throws(
    () => validateEncodedDuration(1000, 1000, -1),
    (error) => error && error.code === "AUDIO_DURATION_MISMATCH"
  );
});
