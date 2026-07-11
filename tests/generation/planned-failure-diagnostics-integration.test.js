const test = require("node:test");
const assert = require("node:assert/strict");

// Integration coverage for the Phase 6 failure-diagnostics correction.
//
// Proves that the SAFE diagnostics a generation service ALREADY emits on failure
// (attempt count, stable error/warning codes, sanitized validation details,
// failing stage, generator identity, and safe provider metadata) survive the
// full path:
//   fake generationService failure
//     -> plannedGenerationExecutor
//     -> plannedEpisodeGenerationOrchestrator
//     -> server mapUniversalOrchestrationFailure (HTTP payload)
//     -> evaluation deterministic evaluator (persisted failed record)
// while every sensitive / unknown field is discarded at each boundary.

const {
  createPlannedGenerationExecutor
} = require("../../server/generation/plannedGenerationExecutor");
const {
  createPlannedEpisodeGenerationOrchestrator
} = require("../../server/generation/plannedEpisodeGenerationOrchestrator");
const { createMockEpisodePlanner } = require("../../server/generation/mockEpisodePlanner");
const { PRACTICE_FORMAT_IDS } = require("../../server/generation/episodePracticeFormatRegistry");
const {
  FORMAT_TO_CANONICAL_EPISODE_TYPE
} = require("../../server/generation/plannedGenerationInputContract");
const { mapUniversalOrchestrationFailure } = require("../../server/index");
const { evaluateEpisode } = require("../../evaluation/src/deterministicEvaluator");

const SECRET_DATA_URL = "data:image/png;base64,SECRETIMAGEPAYLOAD";
const SECRET_BASE64 = "QWxhZGRpbjpvcGVuc2VzYW1lQWxhZGRpbjpvcGVuc2VzYW1lWA==";
const SECRET_BEARER = "Bearer sk-SECRETKEY";
const SECRET_RAW_OUTPUT = "RAW_MODEL_OUTPUT_SECRET";
// Credential / raw-output markers placed DIRECTLY inside validationMeta.diagnostics
// (the free-form field that becomes validationErrors), not just inside unknown
// provider fields. These must be redacted by the diagnostics sanitizer itself.
const SECRET_AUTH_DIAG = "Authorization: Bearer abc123def456";
const SECRET_TOKEN_DIAG = "token=opaque-session-token";
const SECRET_RAW_SAMPLE_DIAG = "raw_sample={\"choices\":[{\"text\":\"leak\"}]}";

// A fake finalized generation service whose failure payload mirrors the real
// buildEpisodePodcastDrillRealFailurePayload shape, enriched with attemptCount
// and provider metadata, and deliberately seeded with sensitive material.
function buildFakeFailingService() {
  return {
    async generateLesson() {
      return {
        status: "error",
        requestId: "req-fake-1",
        retryable: true,
        attemptCount: 3,
        errorCodes: ["TEXTBOOK_DRILL_GENERATION_INVALID"],
        // Sensitive: the service userMessage may echo raw provider text.
        userMessage: `Provider said: ${SECRET_DATA_URL}`,
        errorMessage: SECRET_RAW_OUTPUT,
        provider: {
          apiSurface: "chat_completions",
          httpStatus: 503,
          finishReason: "length",
          // Sensitive provider fields that must be dropped.
          authorization: SECRET_BEARER,
          responseBody: { choices: [{ text: SECRET_RAW_OUTPUT }] }
        },
        validationMeta: {
          requestedTopic: "weekend plans",
          generationPath: "episode_podcast_drill_real",
          warningCodes: ["DURATION_BAND_LOW"],
          diagnostics: [
            "Drill line 3 exceeded the maximum length.",
            SECRET_DATA_URL,
            SECRET_BASE64,
            SECRET_AUTH_DIAG,
            SECRET_TOKEN_DIAG,
            SECRET_RAW_SAMPLE_DIAG
          ],
          podcastDrillRealError: {
            stage: "episode_podcast_drill_real",
            causeCode: "TEXTBOOK_DRILL_GENERATION_INVALID"
          }
        }
      };
    }
  };
}

function buildOrchestrator() {
  const executor = createPlannedGenerationExecutor({ generationService: buildFakeFailingService() });
  return createPlannedEpisodeGenerationOrchestrator({
    planner: createMockEpisodePlanner({ defaultPracticeFormat: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL }),
    executor
  });
}

const DIALOGUE_REQUEST = Object.freeze({
  input: { text: "Practice talking about weekend plans." },
  practiceFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
  targetDurationSec: 300
});

test("service failure diagnostics survive into the failed evaluation record", async () => {
  const orchestrator = buildOrchestrator();
  const orchestratorResult = await orchestrator.generate(DIALOGUE_REQUEST);

  assert.equal(orchestratorResult.ok, false);
  assert.equal(orchestratorResult.stage, "execution");

  const mapped = mapUniversalOrchestrationFailure(orchestratorResult);
  assert.equal(mapped.httpStatus, 422);
  const payload = mapped.payload;
  assert.equal(payload.status, "error");
  assert.ok(payload.diagnostics, "HTTP payload must carry diagnostics");

  const deterministic = evaluateEpisode({
    response: payload,
    errorCodes: payload.errorCodes,
    orchestrationStage: payload.orchestrationStage,
    scriptText: ""
  });

  assert.equal(deterministic.status, "fail");
  const diag = deterministic.metrics.failureDiagnostics;
  assert.ok(diag, "failed evaluation record must persist failureDiagnostics");

  // The safe service diagnostics survived end to end.
  assert.equal(diag.component, "generation");
  assert.equal(diag.stage, "episode_podcast_drill_real");
  assert.equal(diag.generatorId, PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
  assert.equal(diag.selectedPracticeFormat, PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
  assert.equal(diag.canonicalEpisodeType, FORMAT_TO_CANONICAL_EPISODE_TYPE[PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE]);
  assert.equal(diag.attemptCount, 3);
  assert.equal(diag.retryable, true);
  assert.ok(diag.errorCodes.includes("TEXTBOOK_DRILL_GENERATION_INVALID"));
  assert.deepEqual(diag.validationCodes, ["DURATION_BAND_LOW"]);
  assert.deepEqual(diag.validationErrors, ["Drill line 3 exceeded the maximum length."]);
  assert.deepEqual(diag.provider, {
    apiSurface: "chat_completions",
    httpStatus: 503,
    finishReason: "length"
  });

  // Nothing sensitive leaked anywhere in the persisted record.
  const serialized = JSON.stringify(deterministic);
  for (const secret of [
    SECRET_DATA_URL,
    SECRET_BASE64,
    SECRET_BEARER,
    SECRET_RAW_OUTPUT,
    SECRET_AUTH_DIAG,
    SECRET_TOKEN_DIAG,
    SECRET_RAW_SAMPLE_DIAG,
    "data:image/"
  ]) {
    assert.ok(!serialized.includes(secret), `leaked sensitive material: ${secret}`);
  }
  // No unknown provider fields survived.
  assert.deepEqual(Object.keys(diag.provider).sort(), ["apiSurface", "finishReason", "httpStatus"]);
});

test("the HTTP failure payload itself never carries sensitive service material", async () => {
  const orchestrator = buildOrchestrator();
  const orchestratorResult = await orchestrator.generate(DIALOGUE_REQUEST);
  const { payload } = mapUniversalOrchestrationFailure(orchestratorResult);
  const serialized = JSON.stringify(payload);
  for (const secret of [
    SECRET_DATA_URL,
    SECRET_BASE64,
    SECRET_BEARER,
    SECRET_RAW_OUTPUT,
    SECRET_AUTH_DIAG,
    SECRET_TOKEN_DIAG,
    SECRET_RAW_SAMPLE_DIAG
  ]) {
    assert.ok(!serialized.includes(secret), `leaked sensitive material: ${secret}`);
  }
  // The generic orchestration message replaces any service userMessage.
  assert.equal(payload.userMessage, "Planned episode generation failed.");
});
