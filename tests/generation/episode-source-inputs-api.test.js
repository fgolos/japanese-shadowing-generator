const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const util = require("node:util");

const { createAppServer } = require("../../server/index");
const { SOURCE_INPUTS_SCHEMA_VERSION } = require("../../server/generation/libraryStore");
const {
  startMockEpisodeServer,
  requestJson,
  snapshotDirectory
} = require("./support/mockEpisodeServer");

// HTTP-level coverage for saved episode inputs. Episodes are generated through
// the real server with mock planner, mock generation, and mock speech, then the
// server is restarted before anything is read back.

function imageOf(mimeType, bytes) {
  return { mimeType, dataUrl: `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}` };
}

const PNG = imageOf("image/png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 11, 12, 13, 14, 15, 16, 17, 18]);
const JPEG = imageOf("image/jpeg", [0xff, 0xd8, 0xff, 0xe0, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32]);
const WEBP = imageOf("image/webp", [0x52, 0x49, 0x46, 0x46, 41, 42, 43, 44, 0x57, 0x45, 0x42, 0x50, 45, 46, 47, 48]);

function base64Of(image) {
  return image.dataUrl.slice(image.dataUrl.indexOf(",") + 1);
}

const TEXT_ONLY_TEXT = "Ordering coffee politely. MARKER-TEXT-ONLY";
const COMBINED_TEXT = "買い物\n値段\n支払う\nUse the attached pages. MARKER-COMBINED";

// `request` is what the browser sends; `expected` is the validated request that
// must come back from the saved source inputs.
const CASES = {
  textOnly: {
    request: { input: { text: `  ${TEXT_ONLY_TEXT}\n` }, practiceFormat: "auto", practiceLength: "short" },
    expected: { input: { text: TEXT_ONLY_TEXT, images: [] }, practiceFormat: "auto", practiceLength: "short" }
  },
  imageOnly: {
    request: { input: { text: "", images: [PNG] }, practiceFormat: "auto", practiceLength: "normal" },
    expected: { input: { text: "", images: [PNG] }, practiceFormat: "auto", practiceLength: "normal" }
  },
  combined: {
    request: {
      input: { text: COMBINED_TEXT, images: [JPEG, PNG, WEBP] },
      practiceFormat: "progressive_sentence_drill",
      practiceLength: "long"
    },
    expected: {
      input: { text: COMBINED_TEXT, images: [JPEG, PNG, WEBP] },
      practiceFormat: "progressive_sentence_drill",
      practiceLength: "long"
    }
  }
};

const SOURCE_FRAGMENTS = [
  "MARKER-TEXT-ONLY",
  "MARKER-COMBINED",
  base64Of(PNG),
  base64Of(JPEG),
  base64Of(WEBP)
];

function assertNoSourceContent(serialized, label) {
  for (const fragment of SOURCE_FRAGMENTS) {
    assert.equal(serialized.includes(fragment), false, `${label} must not contain source content (${fragment})`);
  }
}

const context = {
  baseDir: null,
  server: null,
  generated: {},
  capturedLogs: []
};
const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug"];
const originalStdoutWrite = process.stdout.write;
const originalConsole = {};

// Record application logging only. The server writes structured JSON lines
// straight to stdout and other modules log through console. The test reporter
// shares stdout, so its own output (including assertion diffs) is left out.
function captureApplicationLogs() {
  process.stdout.write = function (chunk, ...rest) {
    const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    if (text.startsWith("{\"level\"")) {
      context.capturedLogs.push(text);
    }
    return originalStdoutWrite.call(process.stdout, chunk, ...rest);
  };
  for (const method of CONSOLE_METHODS) {
    originalConsole[method] = console[method];
    console[method] = function (...args) {
      context.capturedLogs.push(util.format(...args));
      return originalConsole[method].apply(console, args);
    };
  }
}

function restoreApplicationLogs() {
  process.stdout.write = originalStdoutWrite;
  for (const method of CONSOLE_METHODS) {
    console[method] = originalConsole[method];
  }
}

async function readIndexEntry(libraryRoot, lessonId) {
  const index = JSON.parse(await fsp.readFile(path.join(libraryRoot, "index.json"), "utf8"));
  return index.lessons.find((entry) => entry.lessonId === lessonId);
}

test.before(async () => {
  context.baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), "episode-source-inputs-api-"));
  captureApplicationLogs();

  const firstRun = await startMockEpisodeServer(context.baseDir);
  try {
    for (const [name, definition] of Object.entries(CASES)) {
      const response = await requestJson(firstRun.baseUrl, "POST", "/api/generate-episode", definition.request);
      assert.equal(response.status, 200, response.text);
      context.generated[name] = response;
    }
  } finally {
    await firstRun.close();
  }

  // Restart: new stores, services, and server over the same files.
  context.server = await startMockEpisodeServer(context.baseDir);
});

test.after(async () => {
  restoreApplicationLogs();
  if (context.server) {
    await context.server.close();
  }
  if (context.baseDir) {
    await fsp.rm(context.baseDir, { recursive: true, force: true });
  }
});

test("a generation response reports saved inputs as available without echoing them", () => {
  for (const [name, response] of Object.entries(context.generated)) {
    assert.equal(response.payload.status, "ok", name);
    assert.ok(response.payload.lessonId, `${name} must be saved to the library`);
    assert.equal(response.payload.sourceInputsAvailable, true, name);
    assert.equal(Object.prototype.hasOwnProperty.call(response.payload, "sourceInputs"), false, name);
    assertNoSourceContent(response.text, `${name} generation response`);
  }
});

for (const name of Object.keys(CASES)) {
  test(`${name} inputs are returned on demand after a restart exactly as validated`, async () => {
    const lessonId = context.generated[name].payload.lessonId;
    const response = await requestJson(
      context.server.baseUrl,
      "GET",
      `/api/library/lessons/${lessonId}/source-inputs`
    );

    assert.equal(response.status, 200, response.text);
    assert.deepEqual(response.payload, {
      status: "ok",
      lessonId,
      sourceInputs: { schemaVersion: SOURCE_INPUTS_SCHEMA_VERSION, ...CASES[name].expected }
    });
  });
}

test("the saved practice format is the requested Auto, not the format Auto selected", async () => {
  const generation = context.generated.textOnly.payload;
  const selectedPracticeFormat = generation.validationMeta.selectedPracticeFormat;
  assert.equal(generation.validationMeta.requestedPracticeFormat, "auto");
  assert.ok(selectedPracticeFormat && selectedPracticeFormat !== "auto", "the planner must have resolved Auto");

  const response = await requestJson(
    context.server.baseUrl,
    "GET",
    `/api/library/lessons/${generation.lessonId}/source-inputs`
  );
  assert.equal(response.payload.sourceInputs.practiceFormat, "auto");
  assert.equal(response.text.includes(selectedPracticeFormat), false);
});

test("library listing and playback responses never include source inputs", async () => {
  const listing = await requestJson(context.server.baseUrl, "GET", "/api/library/lessons");
  assert.equal(listing.status, 200, listing.text);
  assert.equal(listing.payload.lessons.length, Object.keys(CASES).length);
  assertNoSourceContent(listing.text, "library listing");
  for (const lesson of listing.payload.lessons) {
    assert.equal(Object.prototype.hasOwnProperty.call(lesson, "sourceInputs"), false);
  }

  for (const [name, generation] of Object.entries(context.generated)) {
    const playback = await requestJson(
      context.server.baseUrl,
      "GET",
      `/api/library/lessons/${generation.payload.lessonId}`
    );
    assert.equal(playback.status, 200, playback.text);
    assert.ok(playback.payload.audio.base64, `${name} must be playable`);
    assert.equal(playback.payload.sourceInputsAvailable, true, name);
    assert.equal(Object.prototype.hasOwnProperty.call(playback.payload, "sourceInputs"), false, name);
    assertNoSourceContent(playback.text, `${name} playback response`);
  }
});

test("generating as new from reused inputs leaves the original episode unchanged", async () => {
  const { baseUrl, libraryRoot } = context.server;
  const originalId = context.generated.combined.payload.lessonId;
  const originalDir = path.join(libraryRoot, originalId);
  const originalFiles = await snapshotDirectory(originalDir);
  const originalIndexEntry = await readIndexEntry(libraryRoot, originalId);
  const lessonCountBefore = (await requestJson(baseUrl, "GET", "/api/library/lessons")).payload.lessons.length;

  const reused = (await requestJson(baseUrl, "GET", `/api/library/lessons/${originalId}/source-inputs`))
    .payload.sourceInputs;
  const editedText = `${reused.input.text}\n追加の単語: 割引 MARKER-EDITED`;
  const generation = await requestJson(baseUrl, "POST", "/api/generate-episode", {
    input: { text: editedText, images: reused.input.images },
    practiceFormat: reused.practiceFormat,
    practiceLength: "short"
  });

  assert.equal(generation.status, 200, generation.text);
  const newId = generation.payload.lessonId;
  assert.ok(newId && newId !== originalId, "generate as new must create a different episode");

  assert.deepEqual(await snapshotDirectory(originalDir), originalFiles, "original package files must be untouched");
  assert.deepEqual(await readIndexEntry(libraryRoot, originalId), originalIndexEntry);
  const lessonsAfter = (await requestJson(baseUrl, "GET", "/api/library/lessons")).payload.lessons;
  assert.equal(lessonsAfter.length, lessonCountBefore + 1);

  const originalSource = await requestJson(baseUrl, "GET", `/api/library/lessons/${originalId}/source-inputs`);
  assert.deepEqual(originalSource.payload.sourceInputs, reused);

  const newSource = await requestJson(baseUrl, "GET", `/api/library/lessons/${newId}/source-inputs`);
  assert.deepEqual(newSource.payload.sourceInputs, {
    schemaVersion: SOURCE_INPUTS_SCHEMA_VERSION,
    input: { text: editedText, images: [JPEG, PNG, WEBP] },
    practiceFormat: "progressive_sentence_drill",
    practiceLength: "short"
  });
});

test("a failed generation saves nothing and leaves saved episodes unchanged", async () => {
  const { baseUrl, libraryRoot, planner } = context.server;
  const originalId = context.generated.imageOnly.payload.lessonId;
  const libraryBefore = await snapshotDirectory(libraryRoot);
  const reused = (await requestJson(baseUrl, "GET", `/api/library/lessons/${originalId}/source-inputs`))
    .payload.sourceInputs;

  planner.failNextCall = true;
  const failed = await requestJson(baseUrl, "POST", "/api/generate-episode", {
    input: { text: "Edited before a failure. MARKER-FAILED", images: reused.input.images },
    practiceFormat: reused.practiceFormat,
    practiceLength: reused.practiceLength
  });

  assert.notEqual(failed.status, 200);
  assert.equal(failed.payload.status, "error");
  assert.equal(Object.prototype.hasOwnProperty.call(failed.payload, "lessonId"), false);
  assert.equal(failed.text.includes("MARKER-FAILED"), false, "a failure response must not echo the request");
  assert.deepEqual(await snapshotDirectory(libraryRoot), libraryBefore, "a failed generation must not write to the library");
});

test("an episode saved without inputs still plays and reports that none are saved", async () => {
  const { baseUrl, libraryStore } = context.server;
  // Re-save a real generated package the way packages were saved before source
  // inputs existed: same content, no source inputs.
  const record = await libraryStore.readLesson(context.generated.textOnly.payload.lessonId);
  const legacy = await libraryStore.saveLessonPackage({
    storageKind: record.storageKind,
    formatVersion: record.formatVersion,
    episodeType: record.episodeType,
    generationResult: record.generationResult,
    sync: record.sync,
    scriptText: record.scriptText,
    audioBuffer: record.audioBuffer,
    settings: record.settings,
    diagnostics: record.diagnostics,
    validationMeta: record.validationMeta,
    requestId: "legacy-request-without-inputs"
  });
  assert.equal(fs.existsSync(path.join(context.server.libraryRoot, legacy.lessonId, "source-inputs")), false);

  const playback = await requestJson(baseUrl, "GET", `/api/library/lessons/${legacy.lessonId}`);
  assert.equal(playback.status, 200, playback.text);
  assert.equal(playback.payload.sourceInputsAvailable, false);
  assert.ok(playback.payload.audio.base64);
  assert.ok(playback.payload.sync.instances.length > 0);
  assert.ok(playback.payload.generationResult.episode.sections.length > 0);

  const listing = await requestJson(baseUrl, "GET", "/api/library/lessons");
  assert.ok(listing.payload.lessons.some((lesson) => lesson.lessonId === legacy.lessonId));

  const source = await requestJson(baseUrl, "GET", `/api/library/lessons/${legacy.lessonId}/source-inputs`);
  assert.equal(source.status, 404);
  assert.deepEqual(source.payload.errorCodes, ["LIBRARY_SOURCE_INPUTS_NOT_FOUND"]);
  assert.equal(source.payload.retryable, false);
});

test("deleting an episode removes its saved inputs from disk", async () => {
  const { baseUrl, libraryRoot } = context.server;
  const lessonId = context.generated.textOnly.payload.lessonId;
  assert.equal(fs.existsSync(path.join(libraryRoot, lessonId, "source-inputs", "manifest.json")), true);

  const deleted = await requestJson(baseUrl, "DELETE", `/api/library/lessons/${lessonId}`);
  assert.equal(deleted.status, 200, deleted.text);

  assert.equal(fs.existsSync(path.join(libraryRoot, lessonId)), false);
  for (const relativePath of await fsp.readdir(libraryRoot, { recursive: true })) {
    const filePath = path.join(libraryRoot, relativePath);
    if ((await fsp.stat(filePath)).isFile()) {
      const content = await fsp.readFile(filePath, "utf8");
      assert.equal(content.includes("MARKER-TEXT-ONLY"), false, `${relativePath} still holds deleted source text`);
    }
  }

  const source = await requestJson(baseUrl, "GET", `/api/library/lessons/${lessonId}/source-inputs`);
  assert.equal(source.status, 404);
  assert.deepEqual(source.payload.errorCodes, ["LIBRARY_LESSON_NOT_FOUND"]);
});

test("the source-inputs route rejects an invalid lesson id", async () => {
  const response = await requestJson(context.server.baseUrl, "GET", "/api/library/lessons/not-a-uuid/source-inputs");
  assert.equal(response.status, 400);
  assert.deepEqual(response.payload.errorCodes, ["LIBRARY_INVALID_LESSON_ID"]);
});

test("a failed library save logs an error code only, never the request", async () => {
  const logStart = context.capturedLogs.length;
  const server = createAppServer({
    // Nothing below may reach a provider: generation is stubbed at the orchestrator.
    episodeGenerationService: {
      async generateLesson() {
        throw new Error("the generation service must not be called in this test");
      }
    },
    plannedEpisodeOrchestrator: {
      async generate() {
        return {
          ok: true,
          generationResult: {
            status: "ok",
            requestId: "save-failure-request",
            generationResult: {
              kind: "episode_v1_podcast_drill_real",
              formatVersion: "episode_v1",
              episode: { format: "podcast_drill", episode_type: "vocabulary_drill", title: "t", topic: "t", sections: [] }
            },
            validationMeta: { settings: {} }
          },
          orchestrationMeta: { requestedPracticeFormat: "vocabulary_drill", selectedPracticeFormat: "vocabulary_drill" }
        };
      }
    },
    libraryStore: {
      async saveLessonPackage(input) {
        // Worst case: the storage error itself quotes everything it was given.
        throw new Error(`disk full while writing ${JSON.stringify(input.sourceInputs)}`);
      }
    },
    artifactStore: { async cleanupExpiredArtifacts() {} }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  try {
    const response = await requestJson(
      `http://127.0.0.1:${server.address().port}`,
      "POST",
      "/api/generate-episode",
      CASES.combined.request
    );
    assert.equal(response.status, 200, response.text);
    assert.equal(Object.prototype.hasOwnProperty.call(response.payload, "lessonId"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(response.payload, "sourceInputsAvailable"), false);
    assertNoSourceContent(response.text, "response after a failed save");
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }

  const saveFailureLogs = context.capturedLogs.slice(logStart).join("\n");
  assert.ok(saveFailureLogs.includes("library_save_failed"), "the failed save must have been logged");
  assertNoSourceContent(saveFailureLogs, "save-failure log output");
});

test("nothing logged while generating, restarting, reading, or deleting contains source inputs", () => {
  assertNoSourceContent(context.capturedLogs.join("\n"), "application log output");
});
