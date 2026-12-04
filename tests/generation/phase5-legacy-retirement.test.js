"use strict";

// Phase 5 — retire the legacy generation architecture.
//
// These tests pin the end state of the refactor:
//   * POST /api/generate-lesson is a 410 tombstone that performs NO work.
//   * The legacy content-source router and request adapter no longer exist and
//     are not imported by the server.
//   * POST /api/generate-episode remains the only working generation endpoint.
//   * The universal input contract rejects the retired legacy fields.
//   * Old saved library records still load through the library endpoints.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { createAppServer } = require("../../server/index");
const {
  createConfiguredPlannedEpisodeRuntime
} = require("../../server/generation/plannedEpisodeRuntime");
const {
  normalizeEpisodeInputRequest
} = require("../../server/generation/episodeInputContract");

// ---------------------------------------------------------------------------
// HTTP + server helpers
// ---------------------------------------------------------------------------

function httpRequest(port, method, route, body, headers) {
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

async function withServer(serverOptions, fn) {
  const server = createAppServer(serverOptions);
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  try {
    await fn(port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

// An orchestrator/service/library that record every call so we can assert the
// retired endpoint never reaches them.
function recordingOrchestrator() {
  const calls = [];
  return {
    calls,
    async generate(request, runtimeOptions) {
      calls.push({ request, runtimeOptions });
      return { ok: false, generationResult: { status: "error" }, orchestrationMeta: {} };
    }
  };
}

function recordingLibraryStore(initialRecords) {
  const saved = [];
  const records = Array.isArray(initialRecords) ? initialRecords.slice() : [];
  return {
    saved,
    async saveLessonPackage(input) {
      saved.push(input);
      return { lessonId: `saved-${saved.length}`, savedAt: new Date().toISOString() };
    },
    async listLessons() {
      return records.map((record) => ({
        lessonId: record.lessonId,
        title: record.title,
        savedAt: record.savedAt
      }));
    },
    async readLesson(lessonId) {
      const record = records.find((entry) => entry.lessonId === lessonId);
      if (!record) {
        const error = new Error("Lesson not found.");
        error.code = "LIBRARY_LESSON_NOT_FOUND";
        throw error;
      }
      return record;
    }
  };
}

function recordingGenerationService() {
  const calls = [];
  return {
    calls,
    async generateLesson(input, runtimeOptions) {
      calls.push({ input, runtimeOptions });
      return {
        status: "ok",
        requestId: "phase5-req-1",
        userMessage: "Episode generated.",
        generationResult: {
          kind: "episode_v1_podcast_drill_real",
          formatVersion: "episode_v1",
          episode: {
            formatVersion: "episode_v1",
            format: "podcast_drill",
            episode_type: "progressive_grammar_drill",
            title: "Phase 5 Episode",
            topic: "topic",
            language: "ja",
            sections: []
          }
        },
        validationMeta: { settings: { targetDurationSec: 300 }, errorCodes: [] }
      };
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

function realPipelineOptions(extra) {
  const generationService = recordingGenerationService();
  const runtime = createConfiguredPlannedEpisodeRuntime({
    env: { EPISODE_PLANNER_MODE: "mock" },
    generationService
  });
  return Object.assign(
    {
      generationService,
      plannedEpisodeRuntime: runtime,
      libraryStore: recordingLibraryStore(),
      artifactStore: noopArtifactStore()
    },
    extra || {}
  );
}

const SERVER_ROOT = path.join(__dirname, "..", "..", "server");

// ---------------------------------------------------------------------------
// Retired /api/generate-lesson endpoint
// ---------------------------------------------------------------------------

test("POST /api/generate-lesson responds 410 Gone", async () => {
  await withServer(realPipelineOptions(), async (port) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ topic: "anything" }),
      { "Content-Type": "application/json" }
    );
    assert.equal(res.statusCode, 410, res.body);
  });
});

test("retired endpoint reports the LEGACY_GENERATION_ENDPOINT_REMOVED code", async () => {
  await withServer(realPipelineOptions(), async (port) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ topic: "anything" }),
      { "Content-Type": "application/json" }
    );
    const payload = JSON.parse(res.body);
    assert.equal(payload.status, "error");
    assert.deepEqual(payload.errorCodes, ["LEGACY_GENERATION_ENDPOINT_REMOVED"]);
  });
});

test("retired endpoint does not parse a malformed or oversized body", async () => {
  await withServer(realPipelineOptions(), async (port) => {
    // A huge, syntactically invalid body would error if the route tried to parse
    // it. The tombstone returns 410 regardless.
    const huge = "x".repeat(5 * 1024 * 1024);
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      `{ not json ${huge}`,
      { "Content-Type": "application/json" }
    );
    assert.equal(res.statusCode, 410, res.body);
  });
});

test("retired endpoint never reaches the orchestrator, service, or library", async () => {
  const orchestrator = recordingOrchestrator();
  const library = recordingLibraryStore();
  const generationService = recordingGenerationService();
  await withServer(
    {
      plannedEpisodeOrchestrator: orchestrator,
      generationService,
      episodeGenerationService: generationService,
      libraryStore: library,
      artifactStore: noopArtifactStore()
    },
    async (port) => {
      const res = await httpRequest(
        port,
        "POST",
        "/api/generate-lesson",
        JSON.stringify({ topic: "anything", contentSource: "free_topic" }),
        { "Content-Type": "application/json" }
      );
      assert.equal(res.statusCode, 410, res.body);
      assert.equal(orchestrator.calls.length, 0);
      assert.equal(generationService.calls.length, 0);
      assert.equal(library.saved.length, 0);
    }
  );
});

// ---------------------------------------------------------------------------
// Deleted modules / no imports
// ---------------------------------------------------------------------------

test("the legacy content-source router module no longer exists", () => {
  const file = path.join(SERVER_ROOT, "generation", "contentSourcePracticeRouter.js");
  assert.equal(fs.existsSync(file), false);
});

test("the legacy episode request adapter module no longer exists", () => {
  const file = path.join(SERVER_ROOT, "generation", "legacyEpisodeRequestAdapter.js");
  assert.equal(fs.existsSync(file), false);
});

test("server/index.js imports neither legacy module", () => {
  const source = fs.readFileSync(path.join(SERVER_ROOT, "index.js"), "utf8");
  assert.equal(/contentSourcePracticeRouter/.test(source), false);
  assert.equal(/legacyEpisodeRequestAdapter/.test(source), false);
});

// ---------------------------------------------------------------------------
// The universal endpoint remains the only working generation path
// ---------------------------------------------------------------------------

test("POST /api/generate-episode still succeeds with a universal request", async () => {
  const fs = require("node:fs/promises");
  const root = await fs.mkdtemp(require("node:path").join(require("node:os").tmpdir(), "universal-cloud-"));
  const { startMockEpisodeServer, requestJson } = require("./support/mockEpisodeServer");
  let server;
  try {
    server = await startMockEpisodeServer(root);
    const res = await requestJson(server.baseUrl, "POST", "/api/generate-episode", {
      input: { text: "Practice ～といい for expressing hopes." }, practiceFormat: "auto", practiceLength: "short"
    });
    assert.equal(res.status, 200, res.text);
    assert.match(res.payload.lessonId, /^cloud-/);
    const catalog = await requestJson(server.baseUrl, "GET", "/api/library/episodes");
    assert.equal(catalog.payload.episodes[0].id, res.payload.lessonId);
  } finally { if (server) await server.close(); await fs.rm(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// Universal input contract rejects retired legacy fields
// ---------------------------------------------------------------------------

test("universal input contract rejects a top-level contentSource field", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "hello" },
    contentSource: "free_topic"
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, ["EPISODE_INPUT_UNKNOWN_FIELD"]);
});

test("universal input contract rejects the retired topic/generationFormat/episodeType fields", () => {
  for (const legacy of [
    { topic: "daily routines" },
    { generationFormat: "transformation_drill" },
    { episodeType: "textbook_exercise_drill" }
  ]) {
    const result = normalizeEpisodeInputRequest(Object.assign({ input: { text: "hi" } }, legacy));
    assert.equal(result.ok, false, JSON.stringify(legacy));
    assert.deepEqual(result.errorCodes, ["EPISODE_INPUT_UNKNOWN_FIELD"]);
  }
});

// ---------------------------------------------------------------------------
// A retired local record cannot appear in the cloud catalog (the current
// catalog and guarded media routes have dedicated HTTP coverage).
// ---------------------------------------------------------------------------

test("an old local catalog is never a fallback for the cloud library", async () => {
  const library = recordingLibraryStore([{ lessonId: "old-local", title: "Local only" }]);
  await withServer({ libraryStore: library, artifactStore: noopArtifactStore() }, async port => {
    const result = await httpRequest(port, "GET", "/api/library/episodes");
    assert.equal(result.statusCode, 200);
    assert.deepEqual(JSON.parse(result.body).episodes, []);
    assert.equal((await httpRequest(port, "GET", "/api/library/lessons/old-local")).statusCode, 404);
  });
});
