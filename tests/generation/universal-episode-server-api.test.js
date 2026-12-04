const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { ownerHeaders } = require("./support/cloudFixture");

const {
  createAppServer,
  resolveUniversalEpisodeRequestBodyMaxBytes,
  DEFAULT_UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES
} = require("../../server/index");
const {
  createConfiguredPlannedEpisodeRuntime
} = require("../../server/generation/plannedEpisodeRuntime");
const {
  PRACTICE_FORMAT_IDS
} = require("../../server/generation/episodePracticeFormatRegistry");

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

async function httpRequest(port, method, route, body, headers) {
  if (method === "POST" && route.startsWith("/api/generate-episode")) headers = { ...await ownerHeaders(port), ...headers };
  return new Promise((resolve, reject) => {
    const req = require("node:http").request(
      { host: "127.0.0.1", port, path: route, method, headers: headers || {} },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks).toString("utf8") });
        });
      }
    );
    req.on("error", reject);
    if (typeof body !== "undefined") {
      req.write(body);
    }
    req.end();
  });
}

// Read an NDJSON streaming response, returning the parsed milestone events and
// the final result payload.
async function streamRequest(port, route, body) {
  const headers = await ownerHeaders(port);
  return new Promise((resolve, reject) => {
    const req = require("node:http").request(
      {
        host: "127.0.0.1",
        port,
        path: route,
        method: "POST",
        headers
      },
      (res) => {
        let buffer = "";
        const milestones = [];
        let result = null;
        res.on("data", (chunk) => {
          buffer += chunk.toString("utf8");
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            const event = JSON.parse(trimmed);
            if (event.type === "milestone") milestones.push(event);
            if (event.type === "result") result = event.payload;
          }
        });
        res.on("end", () => {
          const trailing = buffer.trim();
          if (trailing) {
            const event = JSON.parse(trailing);
            if (event.type === "milestone") milestones.push(event);
            if (event.type === "result") result = event.payload;
          }
          resolve({ statusCode: res.statusCode, milestones, result });
        });
      }
    );
    req.on("error", reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

async function withServer(serverOptions, fn) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "universal-http-"));
  const audio = path.join(base, "audio.mp3"), script = path.join(base, "script.txt");
  await fs.writeFile(audio, Buffer.from("synthetic media for HTTP wiring only"));
  await fs.writeFile(script, "synthetic script");
  const binding = { projectId: "https://synthetic.invalid", ownerId: randomUUID(), consentId: randomUUID(), acceptedAt: new Date().toISOString() };
  const staged = [];
  const cloudLibraryService = {
    status: async () => ({ configured: true, consentAccepted: true }),
    requireLiveBinding: async () => binding,
    saveWithEpisodeIntent: async (_id, options, save) => {
      assert.deepEqual(options.binding, binding);
      return { binding, result: await save(binding) };
    },
    stageEpisode: async op => { staged.push(op); }
  };
  const server = createAppServer({ ...serverOptions, cloudLibraryService,
    cloudLibraryRemote: {}, artifactStore: { ...serverOptions.artifactStore, getArtifactPaths: () => ({ mp3Path: audio, scriptPath: script }) },
    studyContextStore: require("../../server/studyContextStore").createStudyContextStore({ filePath: path.join(base, "study.json") }) });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try { await fn(server.address().port, staged, server); }
  finally {
    // Every response has been read; drop idle keep-alive sockets instead of waiting for their timeout.
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(base, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

// A finalized service result (the shape the executor wraps and the orchestrator
// returns as generationResult). It mimics a real podcast_drill episode.
function serviceResultSuccess(extra) {
  return Object.assign(
    {
      status: "ok",
      requestId: "universal-req-1",
      userMessage: "Episode generated.",
      generationResult: {
        kind: "episode_v1_podcast_drill_real",
        formatVersion: "episode_v1",
        episode: {
          formatVersion: "episode_v1",
          format: "podcast_drill",
          episode_type: "progressive_grammar_drill",
          title: "Universal Episode",
          topic: "topic",
          language: "ja",
          sections: []
        }
      },
      audio: { contentType: "audio/mpeg", byteLength: 10 },
      script: { text: "synthetic script" },
      sync: { instances: [] },
      validationMeta: { settings: { targetDurationSec: 300 }, errorCodes: [] }
    },
    extra || {}
  );
}

// A real generation service stub that records its inputs and returns success.
function recordingGenerationService(behavior) {
  const calls = [];
  return {
    calls,
    async generateLesson(input, runtimeOptions) {
      calls.push({ input, runtimeOptions });
      if (typeof behavior === "function") {
        return behavior(input, runtimeOptions, calls.length);
      }
      return serviceResultSuccess();
    }
  };
}

// Build server options wired with the REAL planned runtime (real normalize, real
// mock planner, real adapter, real executor) over a stubbed generation service.
function realPipelineOptions(generationService, extra) {
  const runtime = createConfiguredPlannedEpisodeRuntime({
    env: { EPISODE_PLANNER_MODE: "mock" },
    generationService
  });
  return Object.assign(
    {
      plannedEpisodeRuntime: runtime,
      libraryStore: recordingLibraryStore(),
      artifactStore: noopArtifactStore()
    },
    extra || {}
  );
}

function recordingLibraryStore() {
  const saved = [];
  return {
    saved,
    async saveLessonPackage(input, ownership) {
      assert.equal(ownership.cloudLibraryOwned, true);
      assert.ok(ownership.cloudLibraryBinding);
      saved.push(input);
      return { lessonId: ownership.lessonId, savedAt: new Date().toISOString() };
    },
    async listLessons() {
      return [];
    }
  };
}

function noopArtifactStore() {
  return {
    getArtifactPaths: () => ({ mp3Path: "/nonexistent.mp3", scriptPath: "/nonexistent.txt" }),
    async statArtifact() {
      throw new Error("not found");
    },
    async cleanupExpiredArtifacts() {}
  };
}

// A fake orchestrator that records calls and returns a canned result (or emits
// progress before resolving). Used for HTTP mapping and wiring tests.
function recordingOrchestrator(behavior) {
  const calls = [];
  return {
    calls,
    async generate(request, runtimeOptions) {
      calls.push({ request, runtimeOptions });
      return behavior(request, runtimeOptions, calls.length);
    }
  };
}

function orchestratorSuccessResult(extra) {
  return {
    ok: true,
    generationResult: serviceResultSuccess(extra),
    orchestrationMeta: {
      schemaVersion: "planned_episode_orchestration_v1",
      requestedPracticeFormat: "auto",
      selectedPracticeFormat: "progressive_sentence_drill",
      canonicalEpisodeType: "progressive_grammar_drill",
      groundingMode: "source_plus_generated",
      plannerConfidence: 0.5,
      stages: [
        "input_validation",
        "planning",
        "plan_validation",
        "adaptation",
        "planned_input_validation",
        "execution"
      ]
    }
  };
}

const TEXT_ONLY = { input: { text: "Practice ～といい for expressing hopes." }, practiceFormat: "auto", targetDurationSec: 300 };
const IMAGE = { mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" };
const IMAGE_B = { mimeType: "image/png", dataUrl: "data:image/png;base64,BBBB" };

// ---------------------------------------------------------------------------
// Acceptance tests (real pipeline)
// ---------------------------------------------------------------------------

test("accepts a text-only universal request", async () => {
  const service = recordingGenerationService();
  await withServer(realPipelineOptions(service), async (port) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-episode",
      JSON.stringify(TEXT_ONLY),
      { "Content-Type": "application/json" }
    );
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(service.calls.length, 1);
  });
});

test("accepts an image-only universal request", async () => {
  const service = recordingGenerationService();
  await withServer(realPipelineOptions(service), async (port) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-episode",
      JSON.stringify({ input: { images: [IMAGE] }, practiceFormat: "auto", targetDurationSec: 300 }),
      { "Content-Type": "application/json" }
    );
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(service.calls.length, 1);
  });
});

test("accepts a text-plus-image universal request", async () => {
  const service = recordingGenerationService();
  await withServer(realPipelineOptions(service), async (port) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-episode",
      JSON.stringify({
        input: { text: "ordering coffee politely", images: [IMAGE] },
        practiceFormat: "auto",
        targetDurationSec: 300
      }),
      { "Content-Type": "application/json" }
    );
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(service.calls.length, 1);
  });
});

test("accepts multiple images at the API level", async () => {
  // The universal contract accepts multiple images for every practice format.
  const service = recordingGenerationService();
  await withServer(realPipelineOptions(service), async (port) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-episode",
      JSON.stringify({
        input: { text: "study these", images: [IMAGE, IMAGE_B] },
        practiceFormat: "auto",
        targetDurationSec: 300
      }),
      { "Content-Type": "application/json" }
    );
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(service.calls.length, 1);
  });
});

// ---------------------------------------------------------------------------
// Rejection tests (real pipeline -> real normalize -> input_validation 400)
// ---------------------------------------------------------------------------

test("rejects an empty request", async () => {
  const service = recordingGenerationService();
  await withServer(realPipelineOptions(service), async (port) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-episode",
      JSON.stringify({ input: {}, practiceFormat: "auto", targetDurationSec: 300 }),
      { "Content-Type": "application/json" }
    );
    assert.equal(res.statusCode, 400, res.body);
    const payload = JSON.parse(res.body);
    assert.equal(payload.status, "error");
    assert.equal(payload.orchestrationStage, "input_validation");
    assert.equal(service.calls.length, 0);
  });
});

test("rejects an unknown top-level field", async () => {
  const service = recordingGenerationService();
  await withServer(realPipelineOptions(service), async (port) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-episode",
      JSON.stringify({ input: { text: "hi" }, practiceFormat: "auto", targetDurationSec: 300, episodeType: "podcast_drill" }),
      { "Content-Type": "application/json" }
    );
    assert.equal(res.statusCode, 400, res.body);
    assert.equal(service.calls.length, 0);
  });
});

test("rejects a contentSource field (does not call the legacy router)", async () => {
  const service = recordingGenerationService();
  await withServer(realPipelineOptions(service), async (port) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-episode",
      JSON.stringify({ input: { text: "hi" }, contentSource: "free_topic", practiceFormat: "auto" }),
      { "Content-Type": "application/json" }
    );
    // The legacy router would accept contentSource; the universal contract
    // rejects it, proving the legacy router is not consulted.
    assert.equal(res.statusCode, 400, res.body);
    assert.equal(service.calls.length, 0);
  });
});

test("rejects a legacy topic field", async () => {
  const service = recordingGenerationService();
  await withServer(realPipelineOptions(service), async (port) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-episode",
      JSON.stringify({ input: { text: "hi" }, topic: "anything", practiceFormat: "auto" }),
      { "Content-Type": "application/json" }
    );
    assert.equal(res.statusCode, 400, res.body);
    assert.equal(service.calls.length, 0);
  });
});

test("rejects a requestedPracticeFormat field", async () => {
  const service = recordingGenerationService();
  await withServer(realPipelineOptions(service), async (port) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-episode",
      JSON.stringify({ input: { text: "hi" }, requestedPracticeFormat: "auto", practiceFormat: "auto" }),
      { "Content-Type": "application/json" }
    );
    assert.equal(res.statusCode, 400, res.body);
    assert.equal(service.calls.length, 0);
  });
});

test("rejects malformed images", async () => {
  const service = recordingGenerationService();
  await withServer(realPipelineOptions(service), async (port) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-episode",
      JSON.stringify({ input: { images: [{ mimeType: "image/png" }] }, practiceFormat: "auto" }),
      { "Content-Type": "application/json" }
    );
    assert.equal(res.statusCode, 400, res.body);
    assert.equal(service.calls.length, 0);
  });
});

test("enforces the universal body-size limit", { timeout: 60000 }, async () => {
  // Build a server whose runtime should never be reached because the body is
  // rejected before parsing.
  const service = recordingGenerationService();
  await withServer(realPipelineOptions(service), async (port, _staged, server) => {
    const huge = "a".repeat(40 * 1024 * 1024);
    const body = JSON.stringify({ input: { text: huge }, practiceFormat: "auto" });
    const headers = { ...await ownerHeaders(port), "Content-Type": "application/json" };
    // The 413 can arrive before the upload is drained; finish it before server teardown.
    const requestDrained = new Promise((resolve, reject) => {
      server.on("request", (req) => {
        if (req.method !== "POST" || req.url !== "/api/generate-episode") return;
        req.once("end", resolve);
        req.once("aborted", () => reject(new Error("Oversized upload was aborted")));
        req.once("error", reject);
      });
    });
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Timed out waiting for the oversized upload to finish"));
      }, 30000);
    });
    try {
      const response = new Promise((resolve, reject) => {
        const req = require("node:http").request(
          { host: "127.0.0.1", port, path: "/api/generate-episode", method: "POST", headers, signal: controller.signal },
          (res) => {
            const chunks = [];
            res.on("data", (chunk) => chunks.push(chunk));
            res.on("error", reject);
            res.on("end", () => {
              req.end(body.slice(DEFAULT_UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES + 1));
              resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks).toString("utf8") });
            });
          }
        );
        req.on("error", reject);
        req.write(body.slice(0, DEFAULT_UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES + 1));
      });
      const [res] = await Promise.race([Promise.all([response, requestDrained]), timeout]);
      assert.equal(res.statusCode, 413, res.body);
      assert.equal(service.calls.length, 0);
    } finally {
      clearTimeout(timer);
    }
  });
});

// ---------------------------------------------------------------------------
// Orchestrator wiring (fake orchestrator)
// ---------------------------------------------------------------------------

test("invokes the planned orchestrator exactly once", async () => {
  const orchestrator = recordingOrchestrator(() => orchestratorSuccessResult());
  await withServer(
    { plannedEpisodeOrchestrator: orchestrator, libraryStore: recordingLibraryStore(), artifactStore: noopArtifactStore() },
    async (port) => {
      const res = await httpRequest(
        port,
        "POST",
        "/api/generate-episode",
        JSON.stringify(TEXT_ONLY),
        { "Content-Type": "application/json" }
      );
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(orchestrator.calls.length, 1);
      // The raw universal request is forwarded unchanged to the orchestrator.
      assert.deepEqual(orchestrator.calls[0].request, TEXT_ONLY);
      // A runtime options object (with onProgress for streaming) is forwarded.
      assert.equal(typeof orchestrator.calls[0].runtimeOptions, "object");
    }
  );
});

test("streaming milestones retain their scope", async () => {
  const orchestrator = recordingOrchestrator((request, runtimeOptions) => {
    runtimeOptions.onProgress({ scope: "orchestration", stage: "planning" });
    runtimeOptions.onProgress({ scope: "generation", stage: "generating_script", elapsedMs: 12 });
    return orchestratorSuccessResult();
  });
  await withServer(
    { plannedEpisodeOrchestrator: orchestrator, libraryStore: recordingLibraryStore(), artifactStore: noopArtifactStore() },
    async (port) => {
      const res = await streamRequest(port, "/api/generate-episode?streamProgress=1", TEXT_ONLY);
      assert.equal(res.milestones.length, 2);
      assert.equal(res.milestones[0].scope, "orchestration");
      assert.equal(res.milestones[0].stage, "planning");
      assert.equal(res.milestones[1].scope, "generation");
      assert.equal(res.milestones[1].stage, "generating_script");
      assert.equal(res.milestones[1].elapsedMs, 12);
      assert.equal(res.result.status, "ok");
    }
  );
});

test("success preserves the playable service payload and safe orchestrationMeta", async () => {
  const orchestrator = recordingOrchestrator(() =>
    orchestratorSuccessResult({
      audio: { contentType: "audio/mpeg", byteLength: 10 },
      script: { text: "script" },
      sync: { instances: [] }
    })
  );
  await withServer(
    { plannedEpisodeOrchestrator: orchestrator, libraryStore: recordingLibraryStore(), artifactStore: noopArtifactStore() },
    async (port) => {
      const res = await httpRequest(
        port,
        "POST",
        "/api/generate-episode",
        JSON.stringify(TEXT_ONLY),
        { "Content-Type": "application/json" }
      );
      assert.equal(res.statusCode, 200, res.body);
      const payload = JSON.parse(res.body);
      assert.equal(payload.status, "ok");
      assert.equal(payload.formatVersion, "episode_v1");
      assert.equal(payload.episodeType, "podcast_drill");
      assert.equal(payload.episodeGenerationMode, "real");
      assert.ok(payload.generationResult.episode);
      assert.ok(payload.audio);
      assert.ok(payload.script);
      assert.ok(payload.sync);
      // Safe scalar orchestration metadata at top level.
      assert.equal(payload.orchestrationMeta.schemaVersion, "planned_episode_orchestration_v1");
      assert.equal(payload.orchestrationMeta.selectedPracticeFormat, "progressive_sentence_drill");
      // Safe planning fields folded into validationMeta.
      assert.equal(payload.validationMeta.plannerMode, "mock");
      assert.equal(payload.validationMeta.selectedPracticeFormat, "progressive_sentence_drill");
      assert.equal(payload.validationMeta.canonicalEpisodeType, "progressive_grammar_drill");
      assert.equal(payload.validationMeta.groundingMode, "source_plus_generated");
      // Never expose the plan, planned input, normalized request, prompts, or images.
      assert.ok(!Object.prototype.hasOwnProperty.call(payload, "episodePlan"));
      assert.ok(!Object.prototype.hasOwnProperty.call(payload, "plannedGenerationInput"));
      assert.ok(!Object.prototype.hasOwnProperty.call(payload, "normalizedRequest"));
    }
  );
});

test("a successful episode is staged for the bound cloud owner", async () => {
  const libraryStore = recordingLibraryStore();
  const orchestrator = recordingOrchestrator(() => orchestratorSuccessResult());
  await withServer(
    { plannedEpisodeOrchestrator: orchestrator, libraryStore, artifactStore: noopArtifactStore() },
    async (port, staged) => {
      const res = await httpRequest(
        port,
        "POST",
        "/api/generate-episode",
        JSON.stringify(TEXT_ONLY),
        { "Content-Type": "application/json" }
      );
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(staged.length, 1);
      assert.equal(JSON.parse(res.body).lessonId, "cloud-" + staged[0].lessonId);
      assert.equal(libraryStore.saved.length, 1);
      const saved = libraryStore.saved[0];
      assert.equal(saved.formatVersion, "episode_v1");
      assert.equal(saved.episodeType, "podcast_drill");
      assert.equal(saved.validationMeta.plannerMode, "mock");
      assert.equal(saved.validationMeta.selectedPracticeFormat, "progressive_sentence_drill");
      // The raw universal input and image data are never persisted.
      assert.ok(!Object.prototype.hasOwnProperty.call(saved, "input"));
      assert.ok(!Object.prototype.hasOwnProperty.call(saved, "images"));
      assert.ok(!Object.prototype.hasOwnProperty.call(saved, "episodePlan"));
    }
  );
});

// ---------------------------------------------------------------------------
// Failure mapping (fake orchestrator)
// ---------------------------------------------------------------------------

function failureResult(stage, errorCodes) {
  return {
    ok: false,
    stage,
    errorCodes,
    userMessage: "Episode generation failed."
  };
}

const FAILURE_STAGE_STATUS = [
  ["input_validation", ["PLANNED_ORCHESTRATION_INPUT_INVALID"], 400],
  ["planning", ["PLANNED_ORCHESTRATION_PLANNER_FAILED"], 502],
  ["plan_validation", ["PLANNED_ORCHESTRATION_PLAN_INVALID"], 422],
  ["adaptation", ["PLANNED_ORCHESTRATION_ADAPTATION_FAILED"], 422],
  ["planned_input_validation", ["PLANNED_ORCHESTRATION_PLANNED_INPUT_INVALID"], 422],
  ["execution", ["PLANNED_ORCHESTRATION_EXECUTION_FAILED"], 422]
];

for (const [stage, codes, expectedStatus] of FAILURE_STAGE_STATUS) {
  test(`failure stage ${stage} maps to HTTP ${expectedStatus}`, async () => {
    const orchestrator = recordingOrchestrator(() => failureResult(stage, codes));
    await withServer(
      { plannedEpisodeOrchestrator: orchestrator, libraryStore: recordingLibraryStore(), artifactStore: noopArtifactStore() },
      async (port) => {
        const res = await httpRequest(
          port,
          "POST",
          "/api/generate-episode",
          JSON.stringify(TEXT_ONLY),
          { "Content-Type": "application/json" }
        );
        assert.equal(res.statusCode, expectedStatus, res.body);
        const payload = JSON.parse(res.body);
        assert.equal(payload.status, "error");
        assert.equal(payload.orchestrationStage, stage);
        assert.deepEqual(payload.errorCodes, codes);
      }
    );
  });
}

test("a planning provider timeout maps to HTTP 504", async () => {
  const orchestrator = recordingOrchestrator(() =>
    failureResult("planning", [
      "PLANNED_ORCHESTRATION_PLANNER_FAILED",
      "AI_EPISODE_PLANNER_PROVIDER_FAILED",
      "EPISODE_PLANNER_PROVIDER_TIMEOUT"
    ])
  );
  await withServer(
    { plannedEpisodeOrchestrator: orchestrator, libraryStore: recordingLibraryStore(), artifactStore: noopArtifactStore() },
    async (port) => {
      const res = await httpRequest(
        port,
        "POST",
        "/api/generate-episode",
        JSON.stringify(TEXT_ONLY),
        { "Content-Type": "application/json" }
      );
      assert.equal(res.statusCode, 504, res.body);
      const payload = JSON.parse(res.body);
      assert.equal(payload.orchestrationStage, "planning");
      assert.equal(payload.retryable, true);
    }
  );
});

test("a failure never exposes source text or image data", async () => {
  const SECRET_TEXT = "TOP-SECRET-LEARNER-TEXT-9q8w7e";
  const SECRET_IMAGE = "data:image/png;base64,SECRETIMAGEPAYLOADZZZZ";
  const orchestrator = recordingOrchestrator(() =>
    failureResult("execution", ["PLANNED_ORCHESTRATION_EXECUTION_FAILED"])
  );
  await withServer(
    { plannedEpisodeOrchestrator: orchestrator, libraryStore: recordingLibraryStore(), artifactStore: noopArtifactStore() },
    async (port) => {
      const res = await httpRequest(
        port,
        "POST",
        "/api/generate-episode",
        JSON.stringify({
          input: { text: SECRET_TEXT, images: [{ mimeType: "image/png", dataUrl: SECRET_IMAGE }] },
          practiceFormat: "auto"
        }),
        { "Content-Type": "application/json" }
      );
      assert.equal(res.statusCode, 422, res.body);
      assert.ok(!res.body.includes(SECRET_TEXT));
      assert.ok(!res.body.includes("SECRETIMAGEPAYLOAD"));
    }
  );
});

test("an unexpected orchestrator throw becomes a generic 500", async () => {
  const orchestrator = recordingOrchestrator(() => {
    throw new Error("boom secret internal detail");
  });
  await withServer(
    { plannedEpisodeOrchestrator: orchestrator, libraryStore: recordingLibraryStore(), artifactStore: noopArtifactStore() },
    async (port) => {
      const res = await httpRequest(
        port,
        "POST",
        "/api/generate-episode",
        JSON.stringify(TEXT_ONLY),
        { "Content-Type": "application/json" }
      );
      assert.equal(res.statusCode, 500, res.body);
      assert.ok(!res.body.includes("boom secret"));
    }
  );
});

// ---------------------------------------------------------------------------
// runtime-modes + legacy coexistence
// ---------------------------------------------------------------------------

test("runtime-modes reports the planner mode without inferring from GENERATION_MODE", async () => {
  const previous = process.env.EPISODE_PLANNER_MODE;
  const previousOverride = process.env.ALLOW_MODE_OVERRIDES;
  process.env.EPISODE_PLANNER_MODE = "ai";
  // An AI planner with mock generation is a mixed (developer) combination: it needs the explicit opt-in.
  process.env.ALLOW_MODE_OVERRIDES = "1";
  try {
    await withServer(
      {
        plannedEpisodeOrchestrator: recordingOrchestrator(() => orchestratorSuccessResult()),
        libraryStore: recordingLibraryStore(),
        artifactStore: noopArtifactStore()
      },
      async (port) => {
        const res = await httpRequest(port, "GET", "/api/runtime-modes");
        const payload = JSON.parse(res.body);
        assert.equal(payload.status, "ok");
        assert.equal(payload.plannerMode, "ai");
        assert.equal(payload.isPlannerMock, false);
        assert.equal(payload.generationMode, "mock", "the planner mode is not inferred from, and does not change, the generation mode");
        assert.equal(payload.appMode, "custom");
        assert.equal(typeof payload.generationMode, "string");
        assert.equal(typeof payload.speechMode, "string");
      }
    );
  } finally {
    if (typeof previous === "undefined") {
      delete process.env.EPISODE_PLANNER_MODE;
    } else {
      process.env.EPISODE_PLANNER_MODE = previous;
    }
    if (typeof previousOverride === "undefined") {
      delete process.env.ALLOW_MODE_OVERRIDES;
    } else {
      process.env.ALLOW_MODE_OVERRIDES = previousOverride;
    }
  }
});

// ---------------------------------------------------------------------------
// Universal request body-size limit (resolved after environment loading)
// ---------------------------------------------------------------------------

test("resolveUniversalEpisodeRequestBodyMaxBytes accepts a positive integer override", () => {
  assert.equal(
    resolveUniversalEpisodeRequestBodyMaxBytes({ UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES: "1048576" }),
    1048576
  );
  assert.equal(
    resolveUniversalEpisodeRequestBodyMaxBytes({ UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES: 4096 }),
    4096
  );
});

test("resolveUniversalEpisodeRequestBodyMaxBytes falls back to the default for invalid values", () => {
  for (const invalid of ["0", "-1", "abc", "", "  ", "12.5", "Infinity", "NaN", undefined, null]) {
    assert.equal(
      resolveUniversalEpisodeRequestBodyMaxBytes({ UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES: invalid }),
      DEFAULT_UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES
    );
  }
  assert.equal(resolveUniversalEpisodeRequestBodyMaxBytes(undefined), DEFAULT_UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES);
  assert.equal(resolveUniversalEpisodeRequestBodyMaxBytes({}), DEFAULT_UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES);
});

test("an env override is honored at server creation and rejects an oversized body", async () => {
  const service = recordingGenerationService();
  // A tiny limit set via the (injected) environment at server creation. The
  // default (32 MiB) would accept this normal-size body, so a 413 proves the
  // override took effect.
  await withServer(
    realPipelineOptions(service, { env: { EPISODE_PLANNER_MODE: "mock", UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES: "64" } }),
    async (port) => {
      const res = await httpRequest(
        port,
        "POST",
        "/api/generate-episode",
        JSON.stringify({ input: { text: "x".repeat(512) }, practiceFormat: "auto", targetDurationSec: 300 }),
        { "Content-Type": "application/json" }
      );
      assert.equal(res.statusCode, 413, res.body);
      const payload = JSON.parse(res.body);
      assert.deepEqual(payload.errorCodes, ["REQUEST_BODY_TOO_LARGE"]);
      assert.equal(service.calls.length, 0);
    }
  );
});

test("an invalid env body-size setting falls back to the default and accepts a normal body", async () => {
  const service = recordingGenerationService();
  await withServer(
    realPipelineOptions(service, { env: { EPISODE_PLANNER_MODE: "mock", UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES: "not-a-number" } }),
    async (port) => {
      const res = await httpRequest(
        port,
        "POST",
        "/api/generate-episode",
        JSON.stringify(TEXT_ONLY),
        { "Content-Type": "application/json" }
      );
      // The default (32 MiB) limit applies, so the request is not rejected as
      // oversized and reaches the runtime.
      assert.notEqual(res.statusCode, 413, res.body);
      assert.equal(service.calls.length, 1);
    }
  );
});

