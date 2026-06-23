const test = require("node:test");
const assert = require("node:assert/strict");

const { mapUniversalOrchestrationFailure } = require("../../server/index");

test("a non-500 orchestration failure surfaces re-sanitized diagnostics", () => {
  const mapped = mapUniversalOrchestrationFailure({
    ok: false,
    stage: "execution",
    errorCodes: ["PLANNED_ORCHESTRATION_EXECUTION_FAILED", "EXEC_X"],
    userMessage: "Planned episode generation failed.",
    diagnostics: {
      component: "generation",
      selectedPracticeFormat: "dialogue_practice",
      canonicalEpisodeType: "dialogue_practice",
      errorCodes: ["EXEC_X"],
      // Sensitive fields that must be dropped by re-sanitization.
      systemPrompt: "you are a helpful assistant",
      providerBody: { messages: [] }
    }
  });
  assert.equal(mapped.httpStatus, 422);
  assert.equal(mapped.payload.orchestrationStage, "execution");
  assert.deepEqual(mapped.payload.diagnostics, {
    component: "generation",
    selectedPracticeFormat: "dialogue_practice",
    canonicalEpisodeType: "dialogue_practice",
    errorCodes: ["EXEC_X"]
  });
  assert.ok(!JSON.stringify(mapped.payload).includes("systemPrompt"));
  assert.ok(!JSON.stringify(mapped.payload).includes("helpful assistant"));
});

test("a failure without safe diagnostics omits the diagnostics key", () => {
  const mapped = mapUniversalOrchestrationFailure({
    ok: false,
    stage: "execution",
    errorCodes: ["PLANNED_ORCHESTRATION_EXECUTION_FAILED"],
    userMessage: "Planned episode generation failed."
  });
  assert.equal(mapped.httpStatus, 422);
  assert.ok(!("diagnostics" in mapped.payload));
});

test("an unknown stage maps to a generic 500 and drops diagnostics", () => {
  const mapped = mapUniversalOrchestrationFailure({
    ok: false,
    stage: "mystery_stage",
    errorCodes: ["WHATEVER"],
    userMessage: "leak me",
    diagnostics: { component: "generation" }
  });
  assert.equal(mapped.httpStatus, 500);
  assert.equal(mapped.payload.userMessage, "Internal server error");
  assert.ok(!("diagnostics" in mapped.payload));
  assert.ok(!("orchestrationStage" in mapped.payload));
});
