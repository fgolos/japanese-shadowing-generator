const test = require("node:test");
const assert = require("node:assert/strict");

const { adaptLegacyRequestToUniversal } = require("../../server/generation/legacyEpisodeRequestAdapter");
const { normalizeEpisodeInputRequest } = require("../../server/generation/episodeInputContract");

test("legacy topic maps to universal input text", () => {
  const universal = adaptLegacyRequestToUniversal({ topic: "weekend plans" });
  assert.equal(universal.input.text, "weekend plans");
  assert.deepEqual(universal.input.images, []);
  assert.equal(universal.practiceFormat, "auto");
});

test("legacy grammarTarget takes precedence over topic", () => {
  const universal = adaptLegacyRequestToUniversal({ topic: "ignored", grammarTarget: "te-form" });
  assert.equal(universal.input.text, "te-form");
});

test("legacy single image maps to a one-element images array", () => {
  const universal = adaptLegacyRequestToUniversal({
    image: { mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }
  });
  assert.equal(universal.input.images.length, 1);
  assert.equal(universal.input.images[0].mimeType, "image/png");
});

test("legacy practiceFormat is carried through", () => {
  const universal = adaptLegacyRequestToUniversal({
    topic: "x",
    practiceFormat: "vocabulary_drill"
  });
  assert.equal(universal.practiceFormat, "vocabulary_drill");
});

test("legacy contentSource is dropped", () => {
  const universal = adaptLegacyRequestToUniversal({ topic: "x", contentSource: "free_topic" });
  assert.equal(Object.prototype.hasOwnProperty.call(universal, "contentSource"), false);
});

test("adapted legacy request passes universal validation", () => {
  const universal = adaptLegacyRequestToUniversal({
    grammarTarget: "te-form",
    practiceFormat: "progressive_sentence_drill",
    settings: { targetDurationSec: 180 }
  });
  const result = normalizeEpisodeInputRequest(universal);
  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.practiceFormat, "progressive_sentence_drill");
  assert.equal(result.normalizedRequest.targetDurationSec, 180);
});

test("legacy supported durations are forwarded", () => {
  for (const duration of [180, 300, 420]) {
    const universal = adaptLegacyRequestToUniversal({
      topic: "x",
      settings: { targetDurationSec: duration }
    });
    assert.equal(universal.targetDurationSec, duration);
  }
});

test("legacy unsupported duration is dropped and falls back to default", () => {
  for (const duration of [250, 600, -10, 0, 181]) {
    const universal = adaptLegacyRequestToUniversal({
      topic: "x",
      settings: { targetDurationSec: duration }
    });
    assert.equal(
      Object.prototype.hasOwnProperty.call(universal, "targetDurationSec"),
      false,
      `duration ${duration} should be dropped`
    );
    const result = normalizeEpisodeInputRequest(universal);
    assert.equal(result.ok, true);
    assert.equal(result.normalizedRequest.targetDurationSec, 300);
  }
});

test("legacy top-level targetDurationSec takes precedence over settings", () => {
  const universal = adaptLegacyRequestToUniversal({
    topic: "x",
    targetDurationSec: 420,
    settings: { targetDurationSec: 180 }
  });
  assert.equal(universal.targetDurationSec, 420);
});
