const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildGenerationRequestPayload,
  normalizeGenerationSettings,
  resolveDownloadState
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

test("resolveDownloadState exposes links for legacy lesson payloads", () => {
  const state = resolveDownloadState(
    { src: "/artifacts/r1/lesson.mp3", downloadName: "lesson.mp3" },
    { src: "/artifacts/r1/lesson.txt", downloadName: "lesson.txt" }
  );

  assert.equal(state.audio.visible, true);
  assert.equal(state.audio.href, "/artifacts/r1/lesson.mp3");
  assert.equal(state.audio.downloadName, "lesson.mp3");
  assert.equal(state.script.visible, true);
  assert.equal(state.script.href, "/artifacts/r1/lesson.txt");
  assert.equal(state.script.downloadName, "lesson.txt");
});

test("resolveDownloadState clears stale legacy links for transcript-only preview", () => {
  const legacyState = resolveDownloadState(
    { src: "/artifacts/r2/lesson.mp3", downloadName: "lesson.mp3" },
    { src: "/artifacts/r2/lesson.txt", downloadName: "lesson.txt" }
  );
  assert.equal(legacyState.audio.visible, true);
  assert.equal(legacyState.script.visible, true);

  const previewState = resolveDownloadState(null, null);
  assert.equal(previewState.audio.visible, false);
  assert.equal(previewState.audio.href, "");
  assert.equal(previewState.audio.downloadName, "");
  assert.equal(previewState.script.visible, false);
  assert.equal(previewState.script.href, "");
  assert.equal(previewState.script.downloadName, "");
});
