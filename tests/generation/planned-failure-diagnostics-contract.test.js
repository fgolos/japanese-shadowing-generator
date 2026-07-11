const test = require("node:test");
const assert = require("node:assert/strict");

// The server (trust boundary 1: building the HTTP failure payload) and the
// evaluation harness (trust boundary 2: never trusts server output) deliberately
// keep SEPARATE allowlist sanitizer implementations. This contract test pins
// them to identical behavior so the duplication can never silently diverge.
const {
  sanitizePlannedFailureDiagnostics
} = require("../../server/generation/plannedFailureDiagnostics");
const {
  sanitizeFailureDiagnostics
} = require("../../evaluation/src/failureDiagnostics");

const CASES = [
  null,
  undefined,
  "string",
  42,
  [1, 2, 3],
  {},
  { unknown: "value" },
  {
    component: "generation",
    stage: "episode_podcast_drill_real",
    generatorId: "dialogue_practice",
    selectedPracticeFormat: "dialogue_practice",
    canonicalEpisodeType: "dialogue_practice",
    attemptCount: 3,
    errorCodes: ["EXEC_X", "PROVIDER_TIMEOUT"],
    validationCodes: ["MISSING_FIELD", "DURATION_BAND_LOW"],
    validationErrors: ["ドリル行が長すぎます。", "Line 2 is missing a particle."],
    retryable: true,
    provider: { apiSurface: "chat_completions", httpStatus: 502, finishReason: "length" }
  },
  {
    component: "data:image/png;base64,AAAA",
    selectedPracticeFormat: "a format with spaces",
    canonicalEpisodeType: "QQ==+padded/base64",
    generatorId: "x".repeat(65)
  },
  {
    attemptCount: -1,
    errorCodes: ["lowercase", "with space", "OK_CODE"],
    validationCodes: "not-an-array",
    provider: { httpStatus: 9999 }
  },
  { errorCodes: Array.from({ length: 100 }, (_, i) => `CODE_${i}`) },
  {
    validationErrors: [
      "ok message",
      "data:image/png;base64,AAAABBBB",
      "QWxhZGRpbjpvcGVuc2VzYW1lQWxhZGRpbjpvcGVuc2VzYW1lWA==",
      "Z".repeat(500),
      "   ",
      42
    ]
  },
  {
    component: "generation",
    systemPrompt: "you are a helpful assistant",
    providerBody: { messages: [] },
    stack: "Error: boom\n  at foo",
    apiKey: "sk-secret",
    provider: { authorization: "Bearer sk-secret", responseBody: "raw" }
  },
  { provider: ["x"] },
  { provider: "azure" },
  {
    // Sensitive credential / raw-output markers placed directly in the
    // free-form validationErrors field must be dropped identically by both
    // sanitizers, while genuinely safe validation messages survive.
    component: "generation",
    validationErrors: [
      "Drill line 3 exceeded the maximum length.",
      "Authorization: Bearer abc123def456",
      "api-key=ABCDEF",
      "subscription-key: zzzz",
      "client_secret=shhh",
      "password=hunter2",
      "token=opaque",
      "key sk-ABCDEFGHIJKLMNOPQRSTUV is leaked",
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0",
      "raw_sample={\"choices\":[]}",
      "raw_output=stuff",
      "provider_body={}",
      "response_body=hello",
      "ドリル行が長すぎます。"
    ]
  }
];

test("server and evaluation sanitizers agree on every contract case", () => {
  for (const input of CASES) {
    const serverResult = sanitizePlannedFailureDiagnostics(input);
    const evaluationResult = sanitizeFailureDiagnostics(input);
    assert.deepEqual(
      evaluationResult,
      serverResult,
      `divergence for input ${JSON.stringify(input)}: server=${JSON.stringify(serverResult)} evaluation=${JSON.stringify(evaluationResult)}`
    );
  }
});
