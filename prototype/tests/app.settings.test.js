const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildGenerationRequestPayload,
  normalizeGenerationSettings
} = require("../scripts/app.js");

test("buildGenerationRequestPayload uses backend-aligned default settings", () => {
  const payload = buildGenerationRequestPayload("週末", {});

  assert.equal(payload.topic, "週末");
  assert.deepEqual(payload.settings, {
    targetDurationSec: 300,
    learnerLevel: "genki_16",
    lessonFocus: "balanced",
    repetitionIntensity: "standard",
    pauseStyle: "standard"
  });
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "formatVersion"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "episodeType"), false);
});

test("buildGenerationRequestPayload applies selected target duration", () => {
  const payload = buildGenerationRequestPayload("週末", { targetDurationSec: 420 });

  assert.equal(payload.settings.targetDurationSec, 420);
});

test("buildGenerationRequestPayload applies selected learner level", () => {
  const payload = buildGenerationRequestPayload("週末", { learnerLevel: "intermediate" });

  assert.equal(payload.settings.learnerLevel, "intermediate");
});

test("buildGenerationRequestPayload applies selected lesson focus", () => {
  const payload = buildGenerationRequestPayload("週末", { lessonFocus: "conversation_flow" });

  assert.equal(payload.settings.lessonFocus, "conversation_flow");
});

test("normalizeGenerationSettings filters unsupported values to defaults", () => {
  const normalized = normalizeGenerationSettings({
    targetDurationSec: 999,
    learnerLevel: "unknown",
    lessonFocus: "bad",
    repetitionIntensity: "nope",
    pauseStyle: "wide"
  });

  assert.deepEqual(normalized, {
    targetDurationSec: 300,
    learnerLevel: "genki_16",
    lessonFocus: "balanced",
    repetitionIntensity: "standard",
    pauseStyle: "standard"
  });
});

test("buildGenerationRequestPayload keeps legacy mode when format is unset or legacy", () => {
  const payloadUnset = buildGenerationRequestPayload("週末", {}, undefined);
  const payloadLegacy = buildGenerationRequestPayload("週末", {}, "legacy");

  assert.equal(Object.prototype.hasOwnProperty.call(payloadUnset, "formatVersion"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payloadUnset, "episodeType"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payloadLegacy, "formatVersion"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payloadLegacy, "episodeType"), false);
});

test("buildGenerationRequestPayload adds episode preview opt-in fields", () => {
  const payload = buildGenerationRequestPayload("weekend plans", {}, "podcast_drill_preview");

  assert.equal(payload.topic, "weekend plans");
  assert.equal(payload.formatVersion, "episode_v1");
  assert.equal(payload.episodeType, "podcast_drill");
  assert.deepEqual(payload.settings, {
    targetDurationSec: 300,
    learnerLevel: "genki_16",
    lessonFocus: "balanced",
    repetitionIntensity: "standard",
    pauseStyle: "standard"
  });
});
