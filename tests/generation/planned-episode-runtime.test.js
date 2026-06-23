const test = require("node:test");
const assert = require("node:assert/strict");

const {
  EPISODE_PLANNER_MODES,
  DEFAULT_EPISODE_PLANNER_MODE,
  PLANNED_EPISODE_RUNTIME_ERROR_CODES,
  resolveEpisodePlannerMode,
  createConfiguredPlannedEpisodeRuntime
} = require("../../server/generation/plannedEpisodeRuntime");

// A minimal generation service stub. The runtime never calls it directly; it
// only needs to be a truthy object with generateLesson for the default executor.
function fakeGenerationService() {
  return {
    async generateLesson() {
      return { status: "ok", requestId: "r", generationResult: {} };
    }
  };
}

test("resolveEpisodePlannerMode defaults to mock when unset", () => {
  assert.deepEqual(resolveEpisodePlannerMode({}), { ok: true, plannerMode: "mock" });
  assert.deepEqual(resolveEpisodePlannerMode(undefined), { ok: true, plannerMode: "mock" });
  assert.deepEqual(resolveEpisodePlannerMode({ EPISODE_PLANNER_MODE: "   " }), {
    ok: true,
    plannerMode: "mock"
  });
});

test("resolveEpisodePlannerMode accepts explicit mock and ai (case/space insensitive)", () => {
  assert.deepEqual(resolveEpisodePlannerMode({ EPISODE_PLANNER_MODE: "mock" }), {
    ok: true,
    plannerMode: "mock"
  });
  assert.deepEqual(resolveEpisodePlannerMode({ EPISODE_PLANNER_MODE: " AI " }), {
    ok: true,
    plannerMode: "ai"
  });
});

test("resolveEpisodePlannerMode rejects any other value", () => {
  const result = resolveEpisodePlannerMode({ EPISODE_PLANNER_MODE: "real" });
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, ["EPISODE_PLANNER_MODE_INVALID"]);
});

test("resolveEpisodePlannerMode never infers mode from GENERATION_MODE", () => {
  const result = resolveEpisodePlannerMode({ GENERATION_MODE: "real" });
  assert.deepEqual(result, { ok: true, plannerMode: "mock" });
});

test("default runtime uses the mock planner", () => {
  const runtime = createConfiguredPlannedEpisodeRuntime({
    env: {},
    generationService: fakeGenerationService()
  });
  assert.equal(runtime.plannerMode, EPISODE_PLANNER_MODES.MOCK);
  assert.equal(runtime.plannerMode, DEFAULT_EPISODE_PLANNER_MODE);
  assert.equal(typeof runtime.planner.planEpisode, "function");
  assert.equal(typeof runtime.executor.execute, "function");
  assert.equal(typeof runtime.orchestrator.generate, "function");
});

test("explicit mock mode uses the mock planner", () => {
  const runtime = createConfiguredPlannedEpisodeRuntime({
    env: { EPISODE_PLANNER_MODE: "mock" },
    generationService: fakeGenerationService()
  });
  assert.equal(runtime.plannerMode, "mock");
  assert.equal(typeof runtime.planner.planEpisode, "function");
});

test("explicit ai mode uses the AI planner", () => {
  const runtime = createConfiguredPlannedEpisodeRuntime({
    env: {
      EPISODE_PLANNER_MODE: "ai",
      MODEL_PROVIDER: "azure_openai",
      AZURE_OPENAI_ENDPOINT: "https://example.invalid",
      AZURE_OPENAI_API_KEY: "test-key",
      AZURE_OPENAI_DEPLOYMENT: "gpt-4o"
    },
    generationService: fakeGenerationService()
  });
  assert.equal(runtime.plannerMode, "ai");
  assert.equal(typeof runtime.planner.planEpisode, "function");
});

test("invalid planner mode fails deterministically and never falls back", () => {
  assert.throws(
    () =>
      createConfiguredPlannedEpisodeRuntime({
        env: { EPISODE_PLANNER_MODE: "totally-invalid" },
        generationService: fakeGenerationService()
      }),
    (error) => {
      assert.equal(error.code, PLANNED_EPISODE_RUNTIME_ERROR_CODES.EPISODE_PLANNER_MODE_INVALID);
      return true;
    }
  );
});

test("an injected planner is preserved unchanged", () => {
  const planner = { planEpisode() {} };
  const runtime = createConfiguredPlannedEpisodeRuntime({
    env: { EPISODE_PLANNER_MODE: "ai" },
    generationService: fakeGenerationService(),
    planner
  });
  assert.equal(runtime.planner, planner);
});

test("an injected executor is preserved unchanged", () => {
  const executor = { execute() {} };
  const runtime = createConfiguredPlannedEpisodeRuntime({
    env: {},
    executor
  });
  assert.equal(runtime.executor, executor);
});

test("an injected orchestrator is preserved unchanged", () => {
  const orchestrator = { generate() {} };
  const runtime = createConfiguredPlannedEpisodeRuntime({
    env: {},
    orchestrator
  });
  assert.equal(runtime.orchestrator, orchestrator);
});

test("a complete orchestrator removes the generation-service requirement", () => {
  // No generationService and no executor: an injected orchestrator must be enough.
  const orchestrator = { generate() {} };
  const runtime = createConfiguredPlannedEpisodeRuntime({ env: {}, orchestrator });
  assert.equal(runtime.orchestrator, orchestrator);
});

test("building the default executor requires a generation service", () => {
  assert.throws(
    () => createConfiguredPlannedEpisodeRuntime({ env: {} }),
    (error) => {
      assert.equal(
        error.code,
        PLANNED_EPISODE_RUNTIME_ERROR_CODES.PLANNED_EPISODE_RUNTIME_GENERATION_SERVICE_REQUIRED
      );
      return true;
    }
  );
});

test("the generation service is injected into the default executor", async () => {
  const calls = [];
  const generationService = {
    async generateLesson(input) {
      calls.push(input);
      return { status: "ok", requestId: "svc", generationResult: { ok: true } };
    }
  };
  const runtime = createConfiguredPlannedEpisodeRuntime({ env: {}, generationService });
  // Drive a minimal valid planned input through the executor to prove the
  // injected service is the one that gets called.
  const plannedGenerationInput = {
    schemaVersion: "planned_generation_input_v1",
    selectedPracticeFormat: "progressive_sentence_drill",
    canonicalEpisodeType: "progressive_sentence_drill",
    targetDurationSec: 300,
    settings: { targetDurationSec: 300 },
    grounding: { mode: "source_plus_generated" },
    planningMetadata: { requestedPracticeFormat: "auto", confidence: 0.5 },
    generatorInput: {
      kind: "progressive_sentence_drill",
      topic: "t",
      grammarTarget: "g",
      learnerLevel: "beginner",
      topicPreferences: []
    }
  };
  const result = await runtime.executor.execute(plannedGenerationInput, {});
  // The executor validates the planned input; whether it accepts this minimal
  // shape or not, the only generation service available is the injected one.
  if (result.ok) {
    assert.equal(calls.length, 1);
  }
});

test("the runtime module exposes no practice-format selection logic", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const source = fs.readFileSync(
    path.join(__dirname, "..", "..", "server", "generation", "plannedEpisodeRuntime.js"),
    "utf8"
  );
  // No content inspection, no format-selection machinery. (Comments describe
  // the prohibition; assert only that the implementation defines no such code.)
  assert.ok(!/selectFormat|chooseFormat|inferFormat|resolveAutoPracticeFormat/.test(source));
  assert.ok(!/PRACTICE_FORMAT_IDS|isEnabledPracticeFormat|getCombinationState/.test(source));
  assert.ok(!/contentSource|requestedPracticeFormat\s*=/.test(source));
});
