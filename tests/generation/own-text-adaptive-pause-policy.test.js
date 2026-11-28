"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  calculateResponseWindowMs,
  buildAdaptivePauseEntry,
  OWN_TEXT_TURN_CUE_MS
} = require("../../server/generation/ownTextAdaptivePausePolicy");

test("adaptive pause formulas apply their own floors, allowance and 100ms ceiling", () => {
  assert.equal(calculateResponseWindowMs("slow_repeat", 5000), 6000);
  assert.equal(calculateResponseWindowMs("normal_repeat", 4000), 5300);
  assert.equal(calculateResponseWindowMs("meaning_recall", 4000), 6500);
  assert.equal(calculateResponseWindowMs("slow_repeat", 100), 1500);
  assert.equal(calculateResponseWindowMs("meaning_recall", 100), 2500);
  assert.equal(calculateResponseWindowMs("normal_repeat", 4001), 5400);
});

test("measured pause entries use PCM sample counts and reserve cue time outside usable silence", () => {
  const entry = buildAdaptivePauseEntry({
    pauseStepId: "ru-meaning",
    referenceStepId: "ja-answer",
    formula: "meaning_recall",
    basis: "measured",
    referenceSpeechSamples: 96000,
    sampleRate: 24000
  });

  assert.equal(entry.referenceSpeechDurationMs, 4000);
  assert.equal(entry.responseWindowMs, 6500);
  assert.equal(entry.cueDurationMs, OWN_TEXT_TURN_CUE_MS);
  assert.equal(entry.pauseAfterMs, 6556);
});

test("measured pause entries reject missing or malformed PCM measurements", () => {
  assert.throws(() => buildAdaptivePauseEntry({
    pauseStepId: "ru-meaning",
    referenceStepId: "ja-answer",
    formula: "meaning_recall",
    basis: "measured",
    referenceSpeechSamples: 0,
    sampleRate: 24000
  }), { code: "OWN_TEXT_ADAPTIVE_PAUSE_INVALID" });
});
