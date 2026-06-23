const test = require("node:test");
const assert = require("node:assert/strict");

const {
  sanitizePlannedFailureDiagnostics,
  PLANNED_FAILURE_DIAGNOSTICS_ALLOWLIST,
  PLANNED_FAILURE_DIAGNOSTICS_PROVIDER_ALLOWLIST
} = require("../../server/generation/plannedFailureDiagnostics");

test("returns null for non-object input", () => {
  assert.equal(sanitizePlannedFailureDiagnostics(null), null);
  assert.equal(sanitizePlannedFailureDiagnostics(undefined), null);
  assert.equal(sanitizePlannedFailureDiagnostics("string"), null);
  assert.equal(sanitizePlannedFailureDiagnostics(42), null);
  assert.equal(sanitizePlannedFailureDiagnostics([1, 2, 3]), null);
});

test("returns null when nothing safe is present", () => {
  assert.equal(sanitizePlannedFailureDiagnostics({}), null);
  assert.equal(sanitizePlannedFailureDiagnostics({ unknown: "value" }), null);
});

test("preserves the full allowlist with valid values", () => {
  const result = sanitizePlannedFailureDiagnostics({
    component: "generation",
    stage: "episode_podcast_drill_real",
    generatorId: "dialogue_practice",
    selectedPracticeFormat: "dialogue_practice",
    canonicalEpisodeType: "dialogue_practice",
    attemptCount: 2,
    errorCodes: ["EXEC_X", "PROVIDER_TIMEOUT"],
    validationCodes: ["MISSING_FIELD"],
    validationErrors: ["Drill line 3 exceeded the maximum length."],
    retryable: true,
    provider: {
      apiSurface: "chat_completions",
      httpStatus: 502,
      finishReason: "length"
    }
  });
  assert.deepEqual(result, {
    component: "generation",
    stage: "episode_podcast_drill_real",
    generatorId: "dialogue_practice",
    selectedPracticeFormat: "dialogue_practice",
    canonicalEpisodeType: "dialogue_practice",
    attemptCount: 2,
    errorCodes: ["EXEC_X", "PROVIDER_TIMEOUT"],
    validationCodes: ["MISSING_FIELD"],
    validationErrors: ["Drill line 3 exceeded the maximum length."],
    retryable: true,
    provider: {
      apiSurface: "chat_completions",
      httpStatus: 502,
      finishReason: "length"
    }
  });
  // Every output key must be in the published allowlist.
  for (const key of Object.keys(result)) {
    assert.ok(PLANNED_FAILURE_DIAGNOSTICS_ALLOWLIST.includes(key), `unexpected key ${key}`);
  }
  for (const key of Object.keys(result.provider)) {
    assert.ok(PLANNED_FAILURE_DIAGNOSTICS_PROVIDER_ALLOWLIST.includes(key), `unexpected provider key ${key}`);
  }
});

test("drops unknown keys entirely", () => {
  const result = sanitizePlannedFailureDiagnostics({
    component: "generation",
    systemPrompt: "you are a helpful assistant",
    providerBody: { messages: [] },
    stack: "Error: boom\n  at foo",
    apiKey: "sk-secret"
  });
  assert.deepEqual(result, { component: "generation" });
});

test("rejects scalar strings carrying data URLs, prompts, or base64", () => {
  const result = sanitizePlannedFailureDiagnostics({
    component: "data:image/png;base64,AAAA",
    stage: "a stage with spaces",
    selectedPracticeFormat: "a format with spaces",
    canonicalEpisodeType: "QQ==+padded/base64",
    generatorId: "x".repeat(65)
  });
  assert.equal(result, null);
});

test("rejects out-of-range numbers and malformed codes", () => {
  const result = sanitizePlannedFailureDiagnostics({
    attemptCount: -1,
    errorCodes: ["lowercase", "with space", "OK_CODE"],
    validationCodes: "not-an-array",
    provider: { httpStatus: 9999 }
  });
  assert.deepEqual(result, { errorCodes: ["OK_CODE"] });
});

test("caps oversized code arrays", () => {
  const many = Array.from({ length: 100 }, (_, i) => `CODE_${i}`);
  const result = sanitizePlannedFailureDiagnostics({ errorCodes: many });
  assert.equal(result.errorCodes.length, 20);
});

test("ignores non-integer and non-boolean scalars", () => {
  const result = sanitizePlannedFailureDiagnostics({
    component: "generation",
    attemptCount: 2.5,
    retryable: "true",
    provider: { httpStatus: "502" }
  });
  assert.deepEqual(result, { component: "generation" });
});

// --- validationErrors (sanitized, capped free-text messages) ---

test("validationErrors keeps human text but drops data URLs and base64 runs", () => {
  const result = sanitizePlannedFailureDiagnostics({
    validationErrors: [
      "ドリル行が長すぎます。",
      "Line 2 is missing a particle.",
      "data:image/png;base64,AAAABBBB",
      "QWxhZGRpbjpvcGVuc2VzYW1lQWxhZGRpbjpvcGVuc2VzYW1lWA==",
      "   ",
      42
    ]
  });
  assert.deepEqual(result, {
    validationErrors: ["ドリル行が長すぎます。", "Line 2 is missing a particle."]
  });
});

test("validationErrors caps count and length", () => {
  const many = Array.from({ length: 50 }, (_, i) => `validation message ${i}`);
  many.push("Z".repeat(500));
  const result = sanitizePlannedFailureDiagnostics({ validationErrors: many });
  assert.equal(result.validationErrors.length, 20);
  for (const message of result.validationErrors) {
    assert.ok(message.length <= 200, `message too long: ${message.length}`);
  }
});

test("validationErrors drops credential and raw-output markers but keeps safe messages", () => {
  const result = sanitizePlannedFailureDiagnostics({
    validationErrors: [
      "Drill line 3 exceeded the maximum length.",
      "Authorization: Bearer abc123def456",
      "api-key=ABCDEF",
      "api_key: ABCDEF",
      "subscription-key: zzzz",
      "client_secret=shhh",
      "password=hunter2",
      "token=opaque",
      "leaked sk-ABCDEFGHIJKLMNOPQRSTUV here",
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0",
      "raw_sample={\"choices\":[]}",
      "raw_output=stuff",
      "provider_body={}",
      "response_body=hello",
      "ドリル行が長すぎます。"
    ]
  });
  // Only the two genuinely safe validation messages survive.
  assert.deepEqual(result, {
    validationErrors: [
      "Drill line 3 exceeded the maximum length.",
      "ドリル行が長すぎます。"
    ]
  });
});

// --- provider (the single allowlisted nested object) ---

test("provider keeps only allowlisted scalar fields", () => {
  const result = sanitizePlannedFailureDiagnostics({
    provider: {
      apiSurface: "responses",
      httpStatus: 429,
      finishReason: "content_filter",
      authorization: "Bearer sk-secret",
      responseBody: { choices: [{ text: "raw model output" }] }
    }
  });
  assert.deepEqual(result, {
    provider: { apiSurface: "responses", httpStatus: 429, finishReason: "content_filter" }
  });
});

test("provider is dropped entirely when it carries no safe field", () => {
  const result = sanitizePlannedFailureDiagnostics({
    component: "generation",
    provider: { authorization: "Bearer sk-secret", body: "raw" }
  });
  assert.deepEqual(result, { component: "generation" });
});

test("provider must be a plain object, not an array or scalar", () => {
  assert.equal(sanitizePlannedFailureDiagnostics({ provider: ["x"] }), null);
  assert.equal(sanitizePlannedFailureDiagnostics({ provider: "azure" }), null);
});
