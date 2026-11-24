const test = require("node:test");
const assert = require("node:assert/strict");

const {
  EPISODE_INPUT_ERROR_CODES,
  ALLOWED_TARGET_DURATIONS_SEC,
  normalizeEpisodeInputRequest
} = require("../../server/generation/episodeInputContract");

const PNG_DATA_URL = "data:image/png;base64,AAAA";
const JPEG_DATA_URL = "data:image/jpeg;base64,AAAA";
const WEBP_DATA_URL = "data:image/webp;base64,AAAA";

test("text-only canonical request is accepted", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "some study material" }
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.input.text, "some study material");
  assert.deepEqual(result.normalizedRequest.input.images, []);
  assert.equal(result.normalizedRequest.practiceFormat, "auto");
  assert.equal(result.normalizedRequest.targetDurationSec, 300);
  // Issue #82: a request without practiceLength and without the legacy
  // targetDurationSec creates a long episode.
  assert.equal(result.normalizedRequest.practiceLength, "long");
});

test("legacy targetDurationSec maps to practiceLength without duration replay", () => {
  // Legacy compatibility: a bare targetDurationSec maps to a content-volume mode
  // (short/normal/long). This chooses HOW MUCH unique content is generated; it
  // never re-activates the retired whole-practice replay-pass product model.
  assert.equal(
    normalizeEpisodeInputRequest({ input: { text: "x" }, targetDurationSec: 180 }).normalizedRequest.practiceLength,
    "short"
  );
  assert.equal(
    normalizeEpisodeInputRequest({ input: { text: "x" }, targetDurationSec: 300 }).normalizedRequest.practiceLength,
    "normal"
  );
  assert.equal(
    normalizeEpisodeInputRequest({ input: { text: "x" }, targetDurationSec: 420 }).normalizedRequest.practiceLength,
    "long"
  );

  // An explicit practiceLength always wins over the legacy duration mapping.
  const explicit = normalizeEpisodeInputRequest({
    input: { text: "x" },
    targetDurationSec: 180,
    practiceLength: "long"
  });
  assert.equal(explicit.normalizedRequest.practiceLength, "long");

  // The legacy mapping never emits any replay-pass / duration-target
  // configuration into the normalized request.
  const normalized = normalizeEpisodeInputRequest({ input: { text: "x" }, targetDurationSec: 420 }).normalizedRequest;
  assert.ok(!/__p\d+/.test(JSON.stringify(normalized)), "no pass-suffixed replay identifiers");
  assert.equal(normalized.practicePasses, undefined, "no replay-pass count is introduced");
  assert.equal(normalized.replayPasses, undefined, "no replay-pass configuration is introduced");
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

test("webp image is accepted", () => {
  const result = normalizeEpisodeInputRequest({
    input: { images: [{ mimeType: "image/webp", dataUrl: WEBP_DATA_URL }] }
  });
  assert.equal(result.ok, true);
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

test("image entry with unknown field is rejected as malformed", () => {
  const result = normalizeEpisodeInputRequest({
    input: {
      images: [{ mimeType: "image/png", dataUrl: PNG_DATA_URL, caption: "extra" }]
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

test("data URL not beginning with data:<mime>;base64, is rejected", () => {
  const result = normalizeEpisodeInputRequest({
    input: { images: [{ mimeType: "image/png", dataUrl: "https://example.com/x.png" }] }
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_DATA_URL_INVALID]);
});

test("data URL with MIME mismatch is rejected", () => {
  const result = normalizeEpisodeInputRequest({
    input: { images: [{ mimeType: "image/png", dataUrl: "data:image/jpeg;base64,AAAA" }] }
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_DATA_URL_INVALID]);
});

test("data URL with empty payload is rejected", () => {
  const result = normalizeEpisodeInputRequest({
    input: { images: [{ mimeType: "image/png", dataUrl: "data:image/png;base64," }] }
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_DATA_URL_INVALID]);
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
    practiceFormat: "guided_grammar_lesson"
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.practiceFormat, "guided_grammar_lesson");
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

test("only 180, 300, and 420 durations are accepted", () => {
  assert.deepEqual([...ALLOWED_TARGET_DURATIONS_SEC].sort((a, b) => a - b), [180, 300, 420]);

  for (const duration of [180, 300, 420]) {
    const result = normalizeEpisodeInputRequest({
      input: { text: "study" },
      targetDurationSec: duration
    });
    assert.equal(result.ok, true, `${duration} should be accepted`);
    assert.equal(result.normalizedRequest.targetDurationSec, duration);
  }

  for (const duration of [0, -10, 240, 600, 301]) {
    const result = normalizeEpisodeInputRequest({
      input: { text: "study" },
      targetDurationSec: duration
    });
    assert.equal(result.ok, false, `${duration} should be rejected`);
    assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_TARGET_DURATION_INVALID]);
  }
});

test("unknown top-level field is rejected", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "study" },
    unexpected: true
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_UNKNOWN_FIELD]);
});

const LEGACY_FIELDS = [
  ["contentSource", "free_topic"],
  ["topic", "weekend"],
  ["grammarTarget", "te-form"],
  ["vocabularyTerms", ["a", "b"]],
  ["generationFormat", "podcast_drill_real"],
  ["image", { mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }],
  ["optionalInstruction", "make it fun"]
];

for (const [field, value] of LEGACY_FIELDS) {
  test(`legacy field ${field} is rejected by canonical validation`, () => {
    const result = normalizeEpisodeInputRequest({
      input: { text: "study" },
      [field]: value
    });
    assert.equal(result.ok, false);
    assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_UNKNOWN_FIELD]);
  });
}

test("unknown field inside input is rejected", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "study", vocabularyTerms: ["a"] }
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_UNKNOWN_FIELD]);
});

test("non-object request is rejected", () => {
  const result = normalizeEpisodeInputRequest("not-an-object");
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_NOT_OBJECT]);
});

test("non-string input.text is rejected rather than coerced", () => {
  for (const badText of [42, true, { value: "x" }, ["x"], null]) {
    const result = normalizeEpisodeInputRequest({ input: { text: badText } });
    assert.equal(result.ok, false, `text ${JSON.stringify(badText)} should be rejected`);
    assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_TEXT_INVALID]);
  }
});

test("non-string practiceFormat is rejected rather than coerced to auto", () => {
  // A present `null` practiceFormat must be rejected rather than treated as auto.
  for (const badFormat of [42, true, { value: "auto" }, ["auto"], null]) {
    const result = normalizeEpisodeInputRequest({
      input: { text: "study" },
      practiceFormat: badFormat
    });
    assert.equal(result.ok, false, `practiceFormat ${JSON.stringify(badFormat)} should be rejected`);
    assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_PRACTICE_FORMAT_INVALID]);
  }
});

test("blank practiceFormat string is rejected", () => {
  for (const badFormat of ["", "   ", "\t\n"]) {
    const result = normalizeEpisodeInputRequest({
      input: { text: "study" },
      practiceFormat: badFormat
    });
    assert.equal(result.ok, false, `practiceFormat ${JSON.stringify(badFormat)} should be rejected`);
    assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_PRACTICE_FORMAT_INVALID]);
  }
});

test("targetDurationSec must be a number, not a numeric string or null", () => {
  for (const badDuration of ["300", "180", null, true, { value: 300 }]) {
    const result = normalizeEpisodeInputRequest({
      input: { text: "study" },
      targetDurationSec: badDuration
    });
    assert.equal(result.ok, false, `targetDurationSec ${JSON.stringify(badDuration)} should be rejected`);
    assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_TARGET_DURATION_INVALID]);
  }
});

test("data URL with invalid base64 characters is rejected", () => {
  const result = normalizeEpisodeInputRequest({
    input: { images: [{ mimeType: "image/png", dataUrl: "data:image/png;base64,@@@@" }] }
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_DATA_URL_INVALID]);
});

test("data URL with malformed base64 padding is rejected", () => {
  // "AAA" is not a multiple of 4; "A===" has too many padding characters.
  for (const payload of ["AAA", "A===", "AA=A"]) {
    const result = normalizeEpisodeInputRequest({
      input: { images: [{ mimeType: "image/png", dataUrl: `data:image/png;base64,${payload}` }] }
    });
    assert.equal(result.ok, false, `payload ${payload} should be rejected`);
    assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_DATA_URL_INVALID]);
  }
});

test("data URL with valid padded base64 payload is accepted", () => {
  const result = normalizeEpisodeInputRequest({
    input: { images: [{ mimeType: "image/png", dataUrl: "data:image/png;base64,QUJD" }] }
  });
  assert.equal(result.ok, true);
});

test("validator does not mutate caller input", () => {
  const request = {
    input: { text: "study", images: [{ mimeType: "image/png", dataUrl: PNG_DATA_URL }] },
    practiceFormat: "auto",
    targetDurationSec: 180
  };
  const snapshot = JSON.parse(JSON.stringify(request));
  normalizeEpisodeInputRequest(request);
  assert.deepEqual(request, snapshot);
});
