"use strict";

// Study Context v1: the local store and its HTTP contract.
//
// Everything here is offline. Generation runs in mock mode through the real server,
// library and artifact stores; no provider is called.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { createAppServer } = require("../../server/index");
const {
  createStudyContextStore,
  validateStudyContext,
  SEED_STUDY_CONTEXT,
  STUDY_CONTEXT_ERROR_CODES
} = require("../../server/studyContextStore");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { buildPracticeRequest } = require("../../prototype/scripts/study-context.js");

const TARA = "\uFF5E\u305F\u3089";
const TEMO = "\uFF5E\u3066\u3082";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "study-context-"));
}

function valid(overrides) {
  return {
    currentLesson: 25,
    encounteredThrough: 24,
    currentGrammarFocus: [TARA, TEMO],
    ...overrides
  };
}

async function rejection(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail("expected a rejection");
  return null;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

test("a valid context is normalized and never carries mastery or completion facts", () => {
  const result = validateStudyContext(valid({ currentGrammarFocus: ["  ～たら ", "～ても", "～たら"] }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, {
    schemaVersion: 1,
    course: "minna_no_nihongo_2nd",
    currentLesson: 25,
    currentLessonStatus: "studying",
    encounteredThrough: 24,
    currentGrammarFocus: [TARA, TEMO],
    languageForCues: "ru"
  });
  const text = JSON.stringify(result.value).toLowerCase();
  for (const forbidden of ["master", "complet", "score", "progress", "retention"]) {
    assert.equal(text.includes(forbidden), false, forbidden);
  }
});

test("lessons outside 1-50, non-integers and a bad encountered bound are rejected with the failing field", () => {
  const cases = [
    [valid({ currentLesson: 0, encounteredThrough: 0 }), "currentLesson"],
    [valid({ currentLesson: 51 }), "currentLesson"],
    [valid({ currentLesson: 25.5 }), "currentLesson"],
    [valid({ currentLesson: "25" }), "currentLesson"],
    [valid({ currentLesson: null }), "currentLesson"],
    [valid({ encounteredThrough: 25 }), "encounteredThrough"],
    [valid({ encounteredThrough: 30 }), "encounteredThrough"],
    [valid({ encounteredThrough: -1 }), "encounteredThrough"],
    [valid({ encounteredThrough: "24" }), "encounteredThrough"],
    [valid({ currentLessonStatus: "mastered" }), "currentLessonStatus"],
    [valid({ currentLessonStatus: "completed" }), "currentLessonStatus"],
    [valid({ course: "genki" }), "course"],
    [valid({ languageForCues: "en" }), "languageForCues"],
    [valid({ schemaVersion: 2 }), "schemaVersion"],
    [valid({ mastered: [1, 2] }), "mastered"],
    [valid({ currentGrammarFocus: "～たら" }), "currentGrammarFocus"],
    [valid({ currentGrammarFocus: [1] }), "currentGrammarFocus"],
    [valid({ currentGrammarFocus: ["  "] }), "currentGrammarFocus"],
    [valid({ currentGrammarFocus: ["a".repeat(61)] }), "currentGrammarFocus"],
    [valid({ currentGrammarFocus: Array.from({ length: 9 }, (_, i) => `focus ${i}`) }), "currentGrammarFocus"],
    [[], null],
    [null, null],
    ["lesson 25", null]
  ];
  for (const [input, field] of cases) {
    const result = validateStudyContext(input);
    assert.equal(result.ok, false, JSON.stringify(input));
    assert.equal(result.errorCode, STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_INVALID);
    assert.equal(result.field, field, JSON.stringify(input));
  }
  // The documented edges are accepted.
  assert.equal(validateStudyContext(valid({ currentLesson: 1, encounteredThrough: 0, currentGrammarFocus: [] })).ok, true);
  assert.equal(validateStudyContext(valid({ currentLesson: 50, encounteredThrough: 49 })).ok, true);
});

test("control characters in a focus item are removed, not stored", () => {
  const result = validateStudyContext(valid({ currentGrammarFocus: ["～たら\u0000\u001b[31m"] }));
  assert.equal(result.ok, true);
  assert.equal(/[\u0000-\u001f]/.test(result.value.currentGrammarFocus[0]), false);
});

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

test("with nothing saved the editable seed is returned, flagged as a seed, and no file is written", async () => {
  const dir = tempDir();
  const store = createStudyContextStore({ filePath: path.join(dir, "study-context.json") });
  const result = await store.read();
  assert.equal(result.isSeed, true);
  assert.equal(result.updatedAt, null);
  assert.equal(result.studyContext.currentLesson, 25);
  assert.equal(result.studyContext.encounteredThrough, 24);
  assert.deepEqual(result.studyContext.currentGrammarFocus, [TARA, TEMO]);
  assert.equal(fs.existsSync(path.join(dir, "study-context.json")), false);
  // The seed cannot be modified through the returned copy.
  result.studyContext.currentGrammarFocus.push("x");
  assert.deepEqual(SEED_STUDY_CONTEXT.currentGrammarFocus, [TARA, TEMO]);
});

test("a saved context survives a restart (a new store on the same file) and is no longer a seed", async () => {
  const filePath = path.join(tempDir(), "nested", "study-context.json");
  const saved = await createStudyContextStore({ filePath, now: () => new Date("2026-11-19T10:00:00Z") })
    .save(valid({ currentLesson: 26, encounteredThrough: 25, currentGrammarFocus: ["something I typed"] }));
  assert.equal(saved.isSeed, false);
  assert.equal(saved.updatedAt, "2026-11-19T10:00:00.000Z");

  const restarted = await createStudyContextStore({ filePath }).read();
  assert.equal(restarted.isSeed, false);
  assert.equal(restarted.studyContext.currentLesson, 26);
  assert.deepEqual(restarted.studyContext.currentGrammarFocus, ["something I typed"]);
  assert.equal(restarted.updatedAt, "2026-11-19T10:00:00.000Z");
});

test("saving is atomic: no temp file is left behind, and a failed write leaves the previous file intact", async () => {
  const dir = tempDir();
  const filePath = path.join(dir, "study-context.json");
  const store = createStudyContextStore({ filePath });
  await store.save(valid());
  assert.deepEqual(fs.readdirSync(dir), ["study-context.json"]);
  const before = fs.readFileSync(filePath, "utf8");

  // The temp path is occupied by a directory, so the write cannot happen.
  fs.mkdirSync(`${filePath}.tmp`);
  const error = await rejection(store.save(valid({ currentGrammarFocus: ["changed"] })));
  assert.equal(error.code, STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_WRITE_FAILED);
  assert.equal(fs.readFileSync(filePath, "utf8"), before);
});

test("the stored file holds only the documented fields", async () => {
  const filePath = path.join(tempDir(), "study-context.json");
  await createStudyContextStore({ filePath }).save(valid());
  const stored = JSON.parse(fs.readFileSync(filePath, "utf8"));
  assert.deepEqual(Object.keys(stored).sort(), [
    "course", "currentGrammarFocus", "currentLesson", "currentLessonStatus",
    "encounteredThrough", "languageForCues", "schemaVersion", "updatedAt"
  ]);
});

test("a corrupt file is reported, not silently replaced by the seed, and saving keeps a copy of it", async () => {
  const dir = tempDir();
  const filePath = path.join(dir, "study-context.json");
  const store = createStudyContextStore({ filePath });

  for (const corrupt of ["{not json", JSON.stringify({ currentLesson: 99 }), JSON.stringify({ ...valid(), extra: 1 }), "x".repeat(20000)]) {
    fs.writeFileSync(filePath, corrupt);
    const error = await rejection(store.read());
    assert.equal(error.code, STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_CORRUPT);
  }

  fs.writeFileSync(filePath, "{not json");
  const saved = await store.save(valid({ currentGrammarFocus: [TARA] }));
  assert.equal(saved.studyContext.currentLesson, 25);
  assert.equal(fs.readFileSync(path.join(dir, "study-context.corrupt.json"), "utf8"), "{not json");
  assert.equal((await store.read()).studyContext.currentGrammarFocus[0], TARA);
});

test("overlapping saves are serialized: all succeed, the last one wins, and no temp file is left", async () => {
  const dir = tempDir();
  const filePath = path.join(dir, "study-context.json");
  const store = createStudyContextStore({ filePath });
  const results = await Promise.all([
    store.save(valid({ currentGrammarFocus: ["first"] })),
    store.save(valid({ currentGrammarFocus: ["second"] })),
    store.save(valid({ currentGrammarFocus: ["third"] }))
  ]);
  assert.equal(results.length, 3);
  assert.deepEqual((await store.read()).studyContext.currentGrammarFocus, ["third"]);
  assert.deepEqual(fs.readdirSync(dir), ["study-context.json"]);

  // A refused save in the middle does not break the queue.
  const outcomes = await Promise.allSettled([
    store.save(valid({ currentGrammarFocus: ["kept"] })),
    store.save(valid({ currentLesson: 99 })),
    store.save(valid({ currentGrammarFocus: ["after"] }))
  ]);
  assert.deepEqual(outcomes.map((outcome) => outcome.status), ["fulfilled", "rejected", "fulfilled"]);
  assert.deepEqual((await store.read()).studyContext.currentGrammarFocus, ["after"]);
});

// ---------------------------------------------------------------------------
// Lesson changes
// ---------------------------------------------------------------------------

test("changing 25 to 26 does not carry the old focus over, and nothing is marked encountered or completed on its own", async () => {
  const store = createStudyContextStore({ filePath: path.join(tempDir(), "study-context.json") });
  await store.save(valid());

  // Sending the previous focus back unchanged for the new lesson is refused.
  const refused = await rejection(store.save(valid({ currentLesson: 26 })));
  assert.equal(refused.code, STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_FOCUS_UNCHANGED_FOR_NEW_LESSON);
  assert.equal((await store.read()).studyContext.currentLesson, 25, "a refused save changes nothing");

  // An empty focus is allowed: the position is saved, the focus has to be entered.
  const cleared = await store.save(valid({ currentLesson: 26, currentGrammarFocus: [] }));
  assert.deepEqual(cleared.studyContext.currentGrammarFocus, []);
  assert.equal(cleared.studyContext.encounteredThrough, 24, "the store never advances 'encountered' by itself");
  assert.equal(cleared.studyContext.currentLessonStatus, "studying");

  // A new, explicit focus is accepted.
  const entered = await store.save(valid({ currentLesson: 26, currentGrammarFocus: ["focus typed for 26"] }));
  assert.deepEqual(entered.studyContext.currentGrammarFocus, ["focus typed for 26"]);
});

test("the focus guard also applies to the unsaved seed, and editing the focus within one lesson is free", async () => {
  const store = createStudyContextStore({ filePath: path.join(tempDir(), "study-context.json") });
  const error = await rejection(store.save(valid({ currentLesson: 30, encounteredThrough: 24 })));
  assert.equal(error.code, STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_FOCUS_UNCHANGED_FOR_NEW_LESSON);

  await store.save(valid());
  const edited = await store.save(valid({ currentGrammarFocus: [TARA] }));
  assert.deepEqual(edited.studyContext.currentGrammarFocus, [TARA]);
  const same = await store.save(valid({ currentGrammarFocus: [TARA] }));
  assert.equal(same.studyContext.currentLesson, 25);
});

test("no grammar is invented from a lesson number: every lesson 1-50 saves with an empty focus and stays empty", async () => {
  const store = createStudyContextStore({ filePath: path.join(tempDir(), "study-context.json") });
  for (const lesson of [1, 2, 13, 24, 26, 37, 50]) {
    const saved = await store.save({ currentLesson: lesson, encounteredThrough: lesson - 1, currentGrammarFocus: [] });
    assert.deepEqual(saved.studyContext.currentGrammarFocus, [], `lesson ${lesson}`);
    assert.deepEqual((await store.read()).studyContext.currentGrammarFocus, []);
    assert.deepEqual(buildPracticeRequest(saved.studyContext), { ok: false, reason: "focus_required" });
  }
});

// ---------------------------------------------------------------------------
// HTTP contract, and independence from the existing generation and library paths
// ---------------------------------------------------------------------------

function request(port, method, route, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body));
    const req = http.request(
      { host: "127.0.0.1", port, path: route, method, headers: payload === undefined ? {} : { "Content-Type": "application/json" } },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "null") }));
      }
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

async function withServer(fn) {
  const base = tempDir();
  const libraryStore = createLibraryStore({ libraryRoot: path.join(base, "library") });
  const studyContextStore = createStudyContextStore({ filePath: path.join(base, "study-context.json") });
  const server = createAppServer({
    env: { ...process.env, EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" },
    artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    libraryStore,
    studyContextStore
  });
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    await fn({ port: server.address().port, base, libraryStore, studyContextStore });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
}

test("GET and PUT /api/study-context read, validate and persist, with explicit errors", async () => {
  await withServer(async ({ port, base }) => {
    const initial = await request(port, "GET", "/api/study-context");
    assert.equal(initial.status, 200);
    assert.equal(initial.body.status, "ok");
    assert.equal(initial.body.isSeed, true);
    assert.equal(initial.body.studyContext.currentLesson, 25);

    const put = await request(port, "PUT", "/api/study-context", valid({ currentGrammarFocus: [TARA] }));
    assert.equal(put.status, 200);
    assert.equal(put.body.isSeed, false);
    assert.deepEqual(put.body.studyContext.currentGrammarFocus, [TARA]);
    assert.ok(fs.existsSync(path.join(base, "study-context.json")));

    const reread = await request(port, "GET", "/api/study-context");
    assert.deepEqual(reread.body.studyContext, put.body.studyContext);

    const outOfRange = await request(port, "PUT", "/api/study-context", valid({ currentLesson: 51 }));
    assert.equal(outOfRange.status, 400);
    assert.equal(outOfRange.body.errorCode, "STUDY_CONTEXT_INVALID");
    assert.equal(outOfRange.body.field, "currentLesson");

    const staleFocus = await request(port, "PUT", "/api/study-context", valid({ currentLesson: 26, currentGrammarFocus: [TARA] }));
    assert.equal(staleFocus.status, 400);
    assert.equal(staleFocus.body.errorCode, "STUDY_CONTEXT_FOCUS_UNCHANGED_FOR_NEW_LESSON");

    assert.equal((await request(port, "PUT", "/api/study-context", "{broken")).status, 400);
    const huge = await request(port, "PUT", "/api/study-context", JSON.stringify({ currentGrammarFocus: ["x".repeat(20000)] }));
    assert.equal(huge.status, 413);

    // The earlier valid save is untouched by all the refused ones.
    assert.equal((await request(port, "GET", "/api/study-context")).body.studyContext.currentLesson, 25);

    fs.writeFileSync(path.join(base, "study-context.json"), "{corrupt");
    const corrupt = await request(port, "GET", "/api/study-context");
    assert.equal(corrupt.status, 422);
    assert.equal(corrupt.body.errorCode, "STUDY_CONTEXT_CORRUPT");
  });
});

test("the study context routes never touch the library", async () => {
  const base = tempDir();
  const explode = () => { throw new Error("the library must not be used by the study context routes"); };
  const guardedLibrary = new Proxy({}, { get: () => explode });
  const server = createAppServer({
    env: { ...process.env, EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" },
    artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    libraryStore: guardedLibrary,
    studyContextStore: createStudyContextStore({ filePath: path.join(base, "study-context.json") })
  });
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const port = server.address().port;
    assert.equal((await request(port, "GET", "/api/study-context")).status, 200);
    assert.equal((await request(port, "PUT", "/api/study-context", valid())).status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
});

test("a prepared request goes through the existing generate route, and a saved episode keeps its own input snapshot when the context later changes", async () => {
  await withServer(async ({ port }) => {
    const context = (await request(port, "GET", "/api/study-context")).body.studyContext;
    const prepared = buildPracticeRequest(context);
    assert.equal(prepared.ok, true);

    // Exactly what the form sends for the shortcut: the existing request contract.
    const generated = await request(port, "POST", "/api/generate-episode", {
      input: { text: prepared.text, images: [] },
      practiceFormat: "active_production_drill",
      practiceLength: "normal"
    });
    assert.equal(generated.status, 200, JSON.stringify(generated.body).slice(0, 400));
    assert.equal(generated.body.generationResult.episode.episode_type, "active_production_drill");

    // Ten unique production windows, and no Japanese is spoken before the first one.
    const steps = generated.body.generationResult.episode.sections[1].steps;
    assert.equal(steps.filter((step) => step.interaction === "answer").length, 10);
    assert.equal(steps[0].role, "narrator_ru");
    assert.match(steps[0].text, /[\u0400-\u04FF]/);

    const lessons = (await request(port, "GET", "/api/library/lessons")).body.lessons;
    assert.equal(lessons.length, 1);
    const lessonId = lessons[0].lessonId;
    const before = (await request(port, "GET", `/api/library/lessons/${encodeURIComponent(lessonId)}/source-inputs`)).body;
    assert.equal(before.sourceInputs.input.text, prepared.text);
    assert.equal(before.sourceInputs.practiceFormat, "active_production_drill");

    // Move the course forward and clear the focus. The saved episode is untouched.
    const moved = await request(port, "PUT", "/api/study-context", { currentLesson: 26, encounteredThrough: 24, currentGrammarFocus: [] });
    assert.equal(moved.status, 200);
    const after = (await request(port, "GET", `/api/library/lessons/${encodeURIComponent(lessonId)}/source-inputs`)).body;
    assert.deepEqual(after.sourceInputs, before.sourceInputs);
    assert.match(after.sourceInputs.input.text, /lesson 25/);
  });
});

test("an ordinary free-text request without the shortcut is unchanged by the study context", async () => {
  await withServer(async ({ port }) => {
    await request(port, "PUT", "/api/study-context", valid({ currentGrammarFocus: [TARA] }));
    const generated = await request(port, "POST", "/api/generate-episode", {
      input: { text: "Ordering coffee politely.", images: [] },
      practiceFormat: "auto",
      practiceLength: "normal"
    });
    assert.equal(generated.status, 200, JSON.stringify(generated.body).slice(0, 300));
    const lessonId = (await request(port, "GET", "/api/library/lessons")).body.lessons[0].lessonId;
    const saved = (await request(port, "GET", `/api/library/lessons/${encodeURIComponent(lessonId)}/source-inputs`)).body;
    assert.equal(saved.sourceInputs.input.text, "Ordering coffee politely.");
    assert.equal(saved.sourceInputs.practiceFormat, "auto");
  });
});
