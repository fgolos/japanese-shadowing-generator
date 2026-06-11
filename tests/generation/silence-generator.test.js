const test = require("node:test");
const assert = require("node:assert/strict");

const { generateSilencePcm, durationMsToSampleCount } = require("../../server/generation/silenceGenerator");

test("zero milliseconds returns empty PCM", () => {
  const res = generateSilencePcm(0);
  assert.equal(res.sampleCount, 0);
  assert.equal(res.actualDurationMs, 0);
  assert.equal(res.pcmBuffer.length, 0);
});

test("one second produces exact sample count", () => {
  const res = generateSilencePcm(1000);
  assert.equal(res.sampleCount, 24000);
  assert.equal(res.actualDurationMs, 1000);
  assert.equal(res.pcmBuffer.length, 48000);
});

test("maximum normal pause is generated", () => {
  const res = generateSilencePcm(4000);
  assert.equal(res.sampleCount, 96000);
  assert.equal(res.pcmBuffer.length, 192000);
});

test("exact byte count matches sample count", () => {
  const res = generateSilencePcm(250);
  assert.equal(res.sampleCount, 6000);
  assert.equal(res.pcmBuffer.length, 12000);
});

test("deterministic rounding uses nearest sample", () => {
  const a = generateSilencePcm(1.3);
  const b = generateSilencePcm(1.3);
  assert.equal(a.sampleCount, durationMsToSampleCount(1.3, 24000));
  assert.equal(a.sampleCount, b.sampleCount);
  assert.deepEqual(a.pcmBuffer, b.pcmBuffer);
});

test("negative pause is rejected", () => {
  assert.throws(
    () => generateSilencePcm(-1),
    (error) => error && error.code === "INVALID_PAUSE_DURATION"
  );
});

test("numeric string pause is rejected", () => {
  assert.throws(
    () => generateSilencePcm("1000"),
    (error) => error && error.code === "INVALID_PAUSE_DURATION"
  );
});

test("NaN and Infinity are rejected", () => {
  assert.throws(
    () => generateSilencePcm(Number.NaN),
    (error) => error && error.code === "INVALID_PAUSE_DURATION"
  );
  assert.throws(
    () => generateSilencePcm(Number.POSITIVE_INFINITY),
    (error) => error && error.code === "INVALID_PAUSE_DURATION"
  );
});