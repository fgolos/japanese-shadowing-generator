const test = require("node:test");
const assert = require("node:assert/strict");

const {
  PLANNED_ORCHESTRATION_SCHEMA_VERSION,
  PLANNED_ORCHESTRATION_ERROR_CODES,
  createPlannedEpisodeGenerationOrchestrator
} = require("../../server/generation/plannedEpisodeGenerationOrchestrator");
const { createMockEpisodePlanner } = require("../../server/generation/mockEpisodePlanner");
const { PRACTICE_FORMAT_IDS } = require("../../server/generation/episodePracticeFormatRegistry");
const { FORMAT_TO_CANONICAL_EPISODE_TYPE } = require("../../server/generation/plannedGenerationInputContract");

const STAGES = Object.freeze({
  INPUT_VALIDATION: "input_validation",
  PLANNING: "planning",
  PLAN_VALIDATION: "plan_validation",
  ADAPTATION: "adaptation",
  PLANNED_INPUT_VALIDATION: "planned_input_validation",
  EXECUTION: "execution"
});

// 1x1 PNG data URL (valid normalized image for transformation requests).
const PNG_1X1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const VALID_IMAGE = { mimeType: "image/png", dataUrl: PNG_1X1 };

function buildRequest(format) {
  switch (format) {
    case PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL:
      return { input: { images: [VALID_IMAGE] }, practiceFormat: format, targetDurationSec: 300 };
    default:
      return { input: { text: "Practice the target structure." }, practiceFormat: format, targetDurationSec: 300 };
  }
}

function successfulGenerationResult(episodeType) {
  return {
    ok: true,
    generationResult: {
      status: "ok",
      requestId: "req-1",
      generationResult: {
        kind: "episode_v1_podcast_drill_real",
        formatVersion: "episode_v1",
        episode: { episode_type: episodeType }
      },
      userMessage: "done"
    }
  };
}

function recordingExecutor(resultOrFn) {
  const calls = [];
  return {
    calls,
    async execute(plannedGenerationInput, runtimeOptions) {
      calls.push({ plannedGenerationInput, runtimeOptions });
      return typeof resultOrFn === "function"
        ? resultOrFn(plannedGenerationInput, runtimeOptions)
        : resultOrFn;
    }
  };
}

function plannerHonoringExplicitFormats() {
  // Mock planner honors an explicit request.practiceFormat; auto resolves to the
  // configured default.
  return createMockEpisodePlanner({ defaultPracticeFormat: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL });
}

// --- success paths ---

// Transformation and vocabulary drills are retired from the product: see learner-format-policy.test.js.
const EXPLICIT_FORMATS = [
  PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
  PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL
];

for (const format of EXPLICIT_FORMATS) {
  test(`successful explicit ${format} request runs the full pipeline`, async () => {
    const executor = recordingExecutor(successfulGenerationResult(FORMAT_TO_CANONICAL_EPISODE_TYPE[format]));
    const orchestrator = createPlannedEpisodeGenerationOrchestrator({
      planner: plannerHonoringExplicitFormats(),
      executor
    });
    const result = await orchestrator.generate(buildRequest(format));
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(executor.calls.length, 1);
    assert.equal(result.orchestrationMeta.selectedPracticeFormat, format);
    assert.equal(result.orchestrationMeta.requestedPracticeFormat, format);
    assert.equal(result.orchestrationMeta.canonicalEpisodeType, FORMAT_TO_CANONICAL_EPISODE_TYPE[format]);
    assert.deepEqual(result.orchestrationMeta.stages, [
      STAGES.INPUT_VALIDATION,
      STAGES.PLANNING,
      STAGES.PLAN_VALIDATION,
      STAGES.ADAPTATION,
      STAGES.PLANNED_INPUT_VALIDATION,
      STAGES.EXECUTION
    ]);
  });
}

test("successful auto request resolves via the mock planner default format", async () => {
  const executor = recordingExecutor(successfulGenerationResult("progressive_grammar_drill"));
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: createMockEpisodePlanner({ defaultPracticeFormat: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL }),
    executor
  });
  const request = { input: { text: "Practice." }, practiceFormat: "auto", targetDurationSec: 300 };
  const result = await orchestrator.generate(request);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.orchestrationMeta.requestedPracticeFormat, "auto");
  assert.equal(result.orchestrationMeta.selectedPracticeFormat, PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL);
});

test("the planner is always awaited (async planner is supported)", async () => {
  let resolved = false;
  const asyncPlanner = {
    async planEpisode(normalizedRequest) {
      await Promise.resolve();
      resolved = true;
      return createMockEpisodePlanner({ defaultPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE })
        .planEpisode(normalizedRequest);
    }
  };
  const executor = recordingExecutor(successfulGenerationResult("dialogue_practice"));
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({ planner: asyncPlanner, executor });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(resolved, true);
  assert.equal(result.ok, true, JSON.stringify(result));
});

// --- short-circuit failures ---

test("an invalid request stops before the planner", async () => {
  const planner = { planEpisode: () => { throw new Error("planner must not be called"); } };
  const executor = recordingExecutor(successfulGenerationResult("dialogue_practice"));
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({ planner, executor });
  const result = await orchestrator.generate({ input: {} });
  assert.equal(result.ok, false);
  assert.equal(result.stage, STAGES.INPUT_VALIDATION);
  assert.equal(result.errorCodes[0], PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_INPUT_INVALID);
  assert.equal(executor.calls.length, 0);
});

test("a planner-returned failure stops before adaptation and execution", async () => {
  let adaptCalled = false;
  const planner = { planEpisode: async () => ({ ok: false, errorCodes: ["PLANNER_X"], userMessage: "no" }) };
  const executor = recordingExecutor(successfulGenerationResult("dialogue_practice"));
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner,
    executor,
    adaptPlan: () => { adaptCalled = true; return { ok: true }; }
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.stage, STAGES.PLANNING);
  assert.equal(result.errorCodes[0], PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLANNER_FAILED);
  assert.ok(result.errorCodes.includes("PLANNER_X"));
  assert.equal(adaptCalled, false);
  assert.equal(executor.calls.length, 0);
});

test("a thrown planner error is sanitized", async () => {
  const planner = { planEpisode: async () => { throw new Error("data:image/png;base64,SECRET raw text"); } };
  const executor = recordingExecutor(successfulGenerationResult("dialogue_practice"));
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({ planner, executor });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.stage, STAGES.PLANNING);
  assert.deepEqual(result.errorCodes, [PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLANNER_THROWN]);
  assert.ok(!JSON.stringify(result).includes("SECRET"));
  assert.equal(executor.calls.length, 0);
});

test("an invalid returned plan is independently rejected", async () => {
  const planner = { planEpisode: async () => ({ ok: true, plan: { schemaVersion: "nope" } }) };
  const executor = recordingExecutor(successfulGenerationResult("dialogue_practice"));
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({ planner, executor });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.stage, STAGES.PLAN_VALIDATION);
  assert.equal(result.errorCodes[0], PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLAN_INVALID);
  assert.equal(executor.calls.length, 0);
});

test("an adaptation failure stops before execution", async () => {
  const executor = recordingExecutor(successfulGenerationResult("dialogue_practice"));
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor,
    adaptPlan: () => ({ ok: false, errorCodes: ["ADAPT_X"], userMessage: "bad" })
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.stage, STAGES.ADAPTATION);
  assert.equal(result.errorCodes[0], PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_ADAPTATION_FAILED);
  assert.ok(result.errorCodes.includes("ADAPT_X"));
  assert.equal(executor.calls.length, 0);
});

test("an invalid planned input stops before execution", async () => {
  const executor = recordingExecutor(successfulGenerationResult("dialogue_practice"));
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor,
    validatePlannedInput: () => ({ ok: false, errorCodes: ["PLANNED_X"], userMessage: "bad" })
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.stage, STAGES.PLANNED_INPUT_VALIDATION);
  assert.equal(result.errorCodes[0], PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLANNED_INPUT_INVALID);
  assert.equal(executor.calls.length, 0);
});

test("an executor failure is normalized", async () => {
  const executor = recordingExecutor({ ok: false, errorCodes: ["EXEC_X"], userMessage: "exec failed" });
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.stage, STAGES.EXECUTION);
  assert.equal(result.errorCodes[0], PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_EXECUTION_FAILED);
  assert.ok(result.errorCodes.includes("EXEC_X"));
});

test("an execution failure attaches allowlisted triage diagnostics", async () => {
  const executor = recordingExecutor({ ok: false, stage: "generation", errorCodes: ["EXEC_X"], userMessage: "exec failed" });
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.stage, STAGES.EXECUTION);
  assert.ok(result.diagnostics, "diagnostics must be attached on execution failure");
  assert.equal(result.diagnostics.component, "generation");
  assert.equal(result.diagnostics.selectedPracticeFormat, PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
  assert.equal(result.diagnostics.canonicalEpisodeType, FORMAT_TO_CANONICAL_EPISODE_TYPE[PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE]);
  assert.deepEqual(result.diagnostics.errorCodes, ["EXEC_X"]);
});

test("a thrown executor error is sanitized", async () => {
  const executor = { execute: async () => { throw new Error("data:image/png;base64,SECRET"); } };
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.stage, STAGES.EXECUTION);
  assert.deepEqual(result.errorCodes, [PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_EXECUTOR_THROWN]);
  assert.ok(!JSON.stringify(result).includes("SECRET"));
  assert.equal(result.diagnostics, undefined, "thrown-executor failures must not attach diagnostics");
});

// --- thrown stage dependencies are contained (one per stage) ---

const THROWN_SECRET = "data:image/png;base64,STAGE_SECRET_LEAK";

test("a thrown normalizeRequest is contained at input_validation", async () => {
  const planner = { planEpisode: () => { throw new Error("planner must not run"); } };
  const executor = recordingExecutor(successfulGenerationResult("dialogue_practice"));
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner,
    executor,
    normalizeRequest: () => { throw new Error(THROWN_SECRET); }
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.stage, STAGES.INPUT_VALIDATION);
  assert.deepEqual(result.errorCodes, [PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_INPUT_INVALID]);
  assert.ok(!JSON.stringify(result).includes("STAGE_SECRET_LEAK"));
  assert.equal(executor.calls.length, 0);
});

test("a thrown validatePlan is contained at plan_validation", async () => {
  let adaptCalled = false;
  const executor = recordingExecutor(successfulGenerationResult("dialogue_practice"));
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor,
    validatePlan: () => { throw new Error(THROWN_SECRET); },
    adaptPlan: () => { adaptCalled = true; return { ok: true }; }
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.stage, STAGES.PLAN_VALIDATION);
  assert.deepEqual(result.errorCodes, [PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLAN_INVALID]);
  assert.ok(!JSON.stringify(result).includes("STAGE_SECRET_LEAK"));
  assert.equal(adaptCalled, false);
  assert.equal(executor.calls.length, 0);
});

test("a thrown adaptPlan is contained at adaptation", async () => {
  let validatePlannedCalled = false;
  const executor = recordingExecutor(successfulGenerationResult("dialogue_practice"));
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor,
    adaptPlan: () => { throw new Error(THROWN_SECRET); },
    validatePlannedInput: () => { validatePlannedCalled = true; return { ok: true }; }
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.stage, STAGES.ADAPTATION);
  assert.deepEqual(result.errorCodes, [PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_ADAPTATION_FAILED]);
  assert.ok(!JSON.stringify(result).includes("STAGE_SECRET_LEAK"));
  assert.equal(validatePlannedCalled, false);
  assert.equal(executor.calls.length, 0);
});

test("a thrown validatePlannedInput is contained at planned_input_validation", async () => {
  const executor = recordingExecutor(successfulGenerationResult("dialogue_practice"));
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor,
    validatePlannedInput: () => { throw new Error(THROWN_SECRET); }
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.stage, STAGES.PLANNED_INPUT_VALIDATION);
  assert.deepEqual(result.errorCodes, [PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_PLANNED_INPUT_INVALID]);
  assert.ok(!JSON.stringify(result).includes("STAGE_SECRET_LEAK"));
  assert.equal(executor.calls.length, 0);
});

// --- downstream stages consume the VALIDATED outputs, not the raw upstream ---

test("adaptation receives the validated plan copy, not the raw planner plan", async () => {
  const { validateEpisodePlan } = require("../../server/generation/episodePlanContract");
  let rawPlan = null;
  let adaptReceivedPlan = null;
  const planner = {
    async planEpisode(normalizedRequest) {
      const result = await plannerHonoringExplicitFormats().planEpisode(normalizedRequest);
      rawPlan = result.plan;
      return result;
    }
  };
  const executor = recordingExecutor(successfulGenerationResult("dialogue_practice"));
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner,
    executor,
    // The validator returns an equivalent but DISTINCT copy carrying a marker.
    validatePlan: (plan) => {
      const validation = validateEpisodePlan(plan);
      if (!validation.ok) return validation;
      const copy = JSON.parse(JSON.stringify(validation.plan));
      copy.__validatedPlanMarker = "VALIDATED_PLAN_COPY";
      return { ok: true, plan: copy };
    },
    // Capture the plan handed to adaptation, then defer to the real adapter on
    // a clean copy so the rest of the pipeline still succeeds.
    adaptPlan: (req, plan) => {
      adaptReceivedPlan = plan;
      const { adaptEpisodePlanToGenerationInput } = require("../../server/generation/episodePlanToGenerationInputAdapter");
      const clean = JSON.parse(JSON.stringify(plan));
      delete clean.__validatedPlanMarker;
      return adaptEpisodePlanToGenerationInput(req, clean);
    }
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(adaptReceivedPlan, "adaptation must have been called");
  assert.equal(adaptReceivedPlan.__validatedPlanMarker, "VALIDATED_PLAN_COPY");
  assert.notEqual(adaptReceivedPlan, rawPlan, "adaptation must not receive the raw planner plan");
});

test("execution and metadata consume the validated planned input copy", async () => {
  const { validatePlannedGenerationInput } = require("../../server/generation/plannedGenerationInputContract");
  let executorReceived = null;
  const executor = {
    async execute(plannedGenerationInput) {
      executorReceived = plannedGenerationInput;
      return successfulGenerationResult("dialogue_practice");
    }
  };
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor,
    // Return an equivalent but DISTINCT validated copy with marker scalar values
    // in the exact fields the orchestration metadata reads.
    validatePlannedInput: (input) => {
      const validation = validatePlannedGenerationInput(input);
      if (!validation.ok) return validation;
      const copy = JSON.parse(JSON.stringify(validation.plannedGenerationInput));
      copy.selectedPracticeFormat = "MARKER_SELECTED_FORMAT";
      copy.canonicalEpisodeType = "MARKER_CANONICAL_TYPE";
      copy.grounding.mode = "MARKER_GROUNDING_MODE";
      copy.planningMetadata.requestedPracticeFormat = "MARKER_REQUESTED_FORMAT";
      copy.planningMetadata.confidence = "MARKER_CONFIDENCE";
      copy.__validatedInputMarker = "VALIDATED_INPUT_COPY";
      return { ok: true, plannedGenerationInput: copy };
    }
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(executorReceived, "executor must have been called");
  assert.equal(executorReceived.__validatedInputMarker, "VALIDATED_INPUT_COPY");
  // Orchestration metadata is derived from the validated copy.
  assert.equal(result.orchestrationMeta.selectedPracticeFormat, "MARKER_SELECTED_FORMAT");
  assert.equal(result.orchestrationMeta.canonicalEpisodeType, "MARKER_CANONICAL_TYPE");
  assert.equal(result.orchestrationMeta.groundingMode, "MARKER_GROUNDING_MODE");
  assert.equal(result.orchestrationMeta.requestedPracticeFormat, "MARKER_REQUESTED_FORMAT");
  assert.equal(result.orchestrationMeta.plannerConfidence, "MARKER_CONFIDENCE");
});

test("executor-supplied failure secrets never reach the orchestrator result", async () => {
  const SECRET = "ORCH_LEVEL_SECRET_marker";
  const executor = recordingExecutor({
    ok: false,
    stage: "generation",
    errorCodes: ["EXEC_X", `LEAK ${SECRET}`],
    userMessage: `Underlying failure exposed ${SECRET}`,
    generationResult: { status: "error", diagnostics: [SECRET] }
  });
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.stage, STAGES.EXECUTION);
  assert.ok(!JSON.stringify(result).includes(SECRET), `secret leaked: ${JSON.stringify(result)}`);
  assert.equal(result.userMessage, "Planned episode generation failed.");
  assert.deepEqual(result.errorCodes, [
    PLANNED_ORCHESTRATION_ERROR_CODES.PLANNED_ORCHESTRATION_EXECUTION_FAILED,
    "EXEC_X"
  ]);
});

// --- at-most-once / no retries ---

test("every dependency is invoked at most once with no retries", async () => {
  const counts = { plan: 0, validatePlan: 0, adapt: 0, validatePlanned: 0, execute: 0 };
  const realPlanner = plannerHonoringExplicitFormats();
  const planner = {
    async planEpisode(normalizedRequest) {
      counts.plan += 1;
      return realPlanner.planEpisode(normalizedRequest);
    }
  };
  const { validateEpisodePlan } = require("../../server/generation/episodePlanContract");
  const { adaptEpisodePlanToGenerationInput } = require("../../server/generation/episodePlanToGenerationInputAdapter");
  const { validatePlannedGenerationInput } = require("../../server/generation/plannedGenerationInputContract");
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner,
    executor: {
      async execute() {
        counts.execute += 1;
        return successfulGenerationResult("dialogue_practice");
      }
    },
    validatePlan: (plan) => { counts.validatePlan += 1; return validateEpisodePlan(plan); },
    adaptPlan: (req, plan) => { counts.adapt += 1; return adaptEpisodePlanToGenerationInput(req, plan); },
    validatePlannedInput: (input) => { counts.validatePlanned += 1; return validatePlannedGenerationInput(input); }
  });
  await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.deepEqual(counts, { plan: 1, validatePlan: 1, adapt: 1, validatePlanned: 1, execute: 1 });
});

// --- safe metadata / no leakage ---

test("a successful result exposes only safe orchestration metadata", async () => {
  const executor = recordingExecutor(successfulGenerationResult("dialogue_practice"));
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result).sort(), ["generationResult", "ok", "orchestrationMeta"]);
  assert.deepEqual(Object.keys(result.orchestrationMeta).sort(), [
    "canonicalEpisodeType",
    "groundingMode",
    "plannerConfidence",
    "requestedPracticeFormat",
    "schemaVersion",
    "selectedPracticeFormat",
    "stages"
  ]);
  assert.equal(result.orchestrationMeta.schemaVersion, PLANNED_ORCHESTRATION_SCHEMA_VERSION);
});

test("a successful result never exposes the request text or image data URLs", async () => {
  const secretText = "SUPER_SECRET_LEARNER_TEXT";
  const executor = recordingExecutor({
    ok: true,
    generationResult: { status: "ok", generationResult: { kind: "episode_v1_podcast_drill_real" } }
  });
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor
  });
  const request = {
    input: { text: secretText },
    practiceFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
    targetDurationSec: 300
  };
  const result = await orchestrator.generate(request);
  assert.equal(result.ok, true);
  // Only the executor's own generationResult is forwarded; orchestration
  // metadata must not echo the request, plan, planned input, text, or images.
  const meta = JSON.stringify(result.orchestrationMeta);
  assert.ok(!meta.includes(secretText));
  assert.ok(!meta.includes("data:image"));
  assert.ok(!Object.prototype.hasOwnProperty.call(result, "normalizedRequest"));
  assert.ok(!Object.prototype.hasOwnProperty.call(result, "episodePlan"));
  assert.ok(!Object.prototype.hasOwnProperty.call(result, "plannedGenerationInput"));
});

test("a transformation failure result never leaks image data URLs", async () => {
  const executor = recordingExecutor({ ok: false, errorCodes: ["EXEC_X"], userMessage: "failed" });
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL));
  assert.equal(result.ok, false);
  assert.ok(!JSON.stringify(result).includes("data:image"));
});

// --- purity ---

test("the request argument is not mutated", async () => {
  const executor = recordingExecutor(successfulGenerationResult("dialogue_practice"));
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor
  });
  const request = buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
  const snapshot = JSON.parse(JSON.stringify(request));
  await orchestrator.generate(request);
  assert.deepEqual(request, snapshot);
});

// --- progress events ---

test("progress events distinguish orchestration and generation scopes", async () => {
  const events = [];
  const executor = {
    async execute(_input, runtimeOptions) {
      // Simulate downstream generation progress.
      runtimeOptions.onProgress({ stage: "synthesis", elapsedMs: 12 });
      return successfulGenerationResult("dialogue_practice");
    }
  };
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor
  });
  await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE), {
    onProgress: (entry) => events.push(entry)
  });
  const orchestrationStages = events.filter((e) => e.scope === "orchestration").map((e) => e.stage);
  assert.deepEqual(orchestrationStages, [
    STAGES.INPUT_VALIDATION,
    STAGES.PLANNING,
    STAGES.PLAN_VALIDATION,
    STAGES.ADAPTATION,
    STAGES.PLANNED_INPUT_VALIDATION,
    STAGES.EXECUTION
  ]);
  const generationEvents = events.filter((e) => e.scope === "generation");
  assert.equal(generationEvents.length, 1);
  assert.deepEqual(generationEvents[0], { scope: "generation", stage: "synthesis", elapsedMs: 12 });
});

test("a throwing progress callback never fails generation", async () => {
  const executor = {
    async execute(_input, runtimeOptions) {
      runtimeOptions.onProgress({ stage: "synthesis", elapsedMs: 1 });
      return successfulGenerationResult("dialogue_practice");
    }
  };
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner: plannerHonoringExplicitFormats(),
    executor
  });
  const result = await orchestrator.generate(buildRequest(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE), {
    onProgress: () => { throw new Error("consumer boom"); }
  });
  assert.equal(result.ok, true, JSON.stringify(result));
});
