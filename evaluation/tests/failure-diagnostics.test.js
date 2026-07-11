const test = require("node:test");
const assert = require("node:assert/strict");

const { sanitizeFailureDiagnostics } = require("../src/failureDiagnostics");

test("returns null for non-object input", () => {
  assert.equal(sanitizeFailureDiagnostics(null), null);
  assert.equal(sanitizeFailureDiagnostics(undefined), null);
  assert.equal(sanitizeFailureDiagnostics("x"), null);
  assert.equal(sanitizeFailureDiagnostics([1]), null);
});

test("returns null when nothing safe is present", () => {
  assert.equal(sanitizeFailureDiagnostics({}), null);
  assert.equal(sanitizeFailureDiagnostics({ providerBody: { messages: [] } }), null);
});

test("preserves allowlisted triage fields received over HTTP", () => {
  const result = sanitizeFailureDiagnostics({
    component: "generation",
    stage: "episode_podcast_drill_real",
    generatorId: "vocabulary_drill",
    selectedPracticeFormat: "vocabulary_drill",
    canonicalEpisodeType: "vocabulary_drill",
    attemptCount: 1,
    errorCodes: ["EXEC_X"],
    validationCodes: ["DURATION_BAND_LOW"],
    validationErrors: ["Vocabulary item 4 had no reading."],
    retryable: false,
    provider: { apiSurface: "chat_completions", httpStatus: 502, finishReason: "length" }
  });
  assert.deepEqual(result, {
    component: "generation",
    stage: "episode_podcast_drill_real",
    generatorId: "vocabulary_drill",
    selectedPracticeFormat: "vocabulary_drill",
    canonicalEpisodeType: "vocabulary_drill",
    attemptCount: 1,
    errorCodes: ["EXEC_X"],
    validationCodes: ["DURATION_BAND_LOW"],
    validationErrors: ["Vocabulary item 4 had no reading."],
    retryable: false,
    provider: { apiSurface: "chat_completions", httpStatus: 502, finishReason: "length" }
  });
});

test("never trusts the server: drops unknown and sensitive fields", () => {
  const result = sanitizeFailureDiagnostics({
    component: "generation",
    systemPrompt: "secret prompt",
    rawModelOutput: "data:image/png;base64,SECRET",
    stack: "Error: boom",
    selectedPracticeFormat: "format with spaces",
    provider: { authorization: "Bearer sk-secret", responseBody: "raw" }
  });
  assert.deepEqual(result, { component: "generation" });
  assert.ok(!JSON.stringify(result).includes("SECRET"));
  assert.ok(!JSON.stringify(result).includes("secret prompt"));
});
