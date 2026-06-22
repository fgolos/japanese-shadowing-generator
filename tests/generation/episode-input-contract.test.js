const test = require("node:test");
const assert = require("node:assert/strict");

const {
  EPISODE_INPUT_ERROR_CODES,
  normalizeEpisodeInputRequest
} = require("../../server/generation/episodeInputContract");

const PNG_DATA_URL = "data:image/png;base64,AAAA";
const JPEG_DATA_URL = "data:image/jpeg;base64,AAAA";

test("text-only canonical request is accepted", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "some study material" }
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.input.text, "some study material");
  assert.deepEqual(result.normalizedRequest.input.images, []);
  assert.equal(result.normalizedRequest.practiceFormat, "auto");
});

test("image-only canonical request is accepted", () => {
  const result = normalizeEpisodeInputRequest({
    input: {
      text: "",
      images: [{ mimeType: "image/png", dataUrl: PNG_DATA_URL }]
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.input.text, "");
  assert.equal(result.normalizedRequest.input.images.length, 1);
  assert.equal(result.normalizedRequest.input.images[0].mimeType, "image/png");
});

test("text plus image is accepted", () => {
  const result = normalizeEpisodeInputRequest({
    input: {
      text: "note",
      images: [{ mimeType: "image/jpeg", dataUrl: JPEG_DATA_URL }]
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.input.text, "note");
  assert.equal(result.normalizedRequest.input.images.length, 1);
});

test("empty request is rejected", () => {
  const result = normalizeEpisodeInputRequest({});

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_EMPTY]);
});

test("whitespace-only text is rejected", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "   \n\t  " }
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_EMPTY]);
});

test("unsupported image MIME type is rejected", () => {
  const result = normalizeEpisodeInputRequest({
    input: {
      images: [{ mimeType: "image/gif", dataUrl: "data:image/gif;base64,AAAA" }]
    }
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_MIME_UNSUPPORTED]);
});

test("malformed image entry is rejected", () => {
  const result = normalizeEpisodeInputRequest({
    input: {
      images: [{ mimeType: "image/png" }]
    }
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_MALFORMED]);
});

test("non-object image entry is rejected as malformed", () => {
  const result = normalizeEpisodeInputRequest({
    input: { images: ["not-an-object"] }
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_MALFORMED]);
});

test("missing images is normalized to an array", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "present" }
  });

  assert.equal(result.ok, true);
  assert.ok(Array.isArray(result.normalizedRequest.input.images));
  assert.equal(result.normalizedRequest.input.images.length, 0);
});

test("non-array images is rejected", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "present", images: { mimeType: "image/png", dataUrl: PNG_DATA_URL } }
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGES_NOT_ARRAY]);
});

test("explicit enabled practice format is accepted", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "study" },
    practiceFormat: "vocabulary_drill"
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.practiceFormat, "vocabulary_drill");
});

test("auto practice format is accepted", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "study" },
    practiceFormat: "auto"
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.practiceFormat, "auto");
});

test("unknown practice format is rejected", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "study" },
    practiceFormat: "definitely_not_a_format"
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_PRACTICE_FORMAT_UNKNOWN]);
});

test("disabled future practice format is rejected", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "study" },
    practiceFormat: "reserved_future_format"
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_PRACTICE_FORMAT_DISABLED]);
});

test("invalid target duration is rejected", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "study" },
    targetDurationSec: -10
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_TARGET_DURATION_INVALID]);
});

test("no contentSource is present in the normalized request", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "study" },
    contentSource: "free_topic"
  });

  assert.equal(result.ok, true);
  assert.equal(Object.prototype.hasOwnProperty.call(result.normalizedRequest, "contentSource"), false);
});
