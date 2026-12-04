"use strict";

// Study Context v2: the local store, the v1 migration and the HTTP contract.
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
const { createCloudFixture, ownerHeaders, studyHeaders, commitPending } = require("./support/cloudFixture");
const {
  createStudyContextStore,
  validateStudyContext,
  SEED_STUDY_CONTEXT,
  STUDY_CONTEXT_ERROR_CODES,
  V1_BACKUP_FILE_NAME
} = require("../../server/studyContextStore");
const { indexCatalog } = require("../../server/minnaCatalog");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const StudyContext = require("../../learning-app/scripts/study-context.js");

const TARA = "\uFF5E\u305F\u3089";
const TEMO = "\uFF5E\u3066\u3082";
const CORRUPT_COPY = "study-context.corrupt.json";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "study-context-"));
}

function valid(overrides) {
  return {
    currentLesson: 25,
    currentFocusTopicIds: ["mn-25-tara", "mn-25-temo"],
    reviewTopicIds: [],
    legacyFocusText: [],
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

test("a valid context is normalized (catalog order, no duplicates) and never carries mastery or completion facts", () => {
  const result = validateStudyContext(valid({
    currentFocusTopicIds: ["mn-25-temo", "mn-25-tara", "mn-25-temo"],
    reviewTopicIds: ["mn-24-kuremasu", "mn-19-ta-form"],
    legacyFocusText: ["  something ", "something"]
  }));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.value, {
    schemaVersion: 2,
    course: "minna_no_nihongo_2nd",
    currentLesson: 25,
    currentLessonStatus: "studying",
    currentFocusTopicIds: ["mn-25-tara", "mn-25-temo"],
    reviewTopicIds: ["mn-19-ta-form", "mn-24-kuremasu"],
    legacyFocusText: ["something"],
    languageForCues: "ru"
  });
  const text = JSON.stringify(result.value).toLowerCase();
  for (const forbidden of ["master", "complet", "score", "progress", "retention", "encountered"]) {
    assert.equal(text.includes(forbidden), false, forbidden);
  }
});

test("lessons outside 1-50, bad topic ids and a later lesson's grammar are rejected with the failing field", () => {
  const cases = [
    [valid({ currentLesson: 0, currentFocusTopicIds: [] }), "currentLesson"],
    [valid({ currentLesson: 51, currentFocusTopicIds: [] }), "currentLesson"],
    [valid({ currentLesson: 25.5 }), "currentLesson"],
    [valid({ currentLesson: "25" }), "currentLesson"],
    [valid({ currentLesson: null }), "currentLesson"],
    [valid({ currentLessonStatus: "mastered" }), "currentLessonStatus"],
    [valid({ currentLessonStatus: "completed" }), "currentLessonStatus"],
    [valid({ course: "genki" }), "course"],
    [valid({ languageForCues: "en" }), "languageForCues"],
    [valid({ schemaVersion: 1 }), "schemaVersion"],
    [valid({ mastered: [1, 2] }), "mastered"],
    [valid({ encounteredThrough: 24 }), "encounteredThrough"],
    [valid({ currentGrammarFocus: [TARA] }), "currentGrammarFocus"],
    // Topic ids: unknown, wrong type, wrong list.
    [valid({ currentFocusTopicIds: ["mn-25-nope"] }), "currentFocusTopicIds"],
    [valid({ currentFocusTopicIds: [25] }), "currentFocusTopicIds"],
    [valid({ currentFocusTopicIds: "mn-25-tara" }), "currentFocusTopicIds"],
    [valid({ currentFocusTopicIds: Array.from({ length: 13 }, () => "mn-25-tara") }), "currentFocusTopicIds"],
    // A focus topic must belong to the current lesson: neither an earlier nor a later lesson's.
    [valid({ currentFocusTopicIds: ["mn-24-kuremasu"] }), "currentFocusTopicIds"],
    [valid({ currentFocusTopicIds: ["mn-26-n-desu"] }), "currentFocusTopicIds"],
    // Review topics must come from earlier lessons only.
    [valid({ reviewTopicIds: ["mn-25-tara"] }), "reviewTopicIds"],
    [valid({ reviewTopicIds: ["mn-26-n-desu"] }), "reviewTopicIds"],
    [valid({ reviewTopicIds: "mn-24-kuremasu" }), "reviewTopicIds"],
    [valid({ legacyFocusText: "x" }), "legacyFocusText"],
    [valid({ legacyFocusText: [1] }), "legacyFocusText"],
    [valid({ legacyFocusText: ["  "] }), "legacyFocusText"],
    [valid({ legacyFocusText: ["a".repeat(61)] }), "legacyFocusText"],
    [valid({ legacyFocusText: Array.from({ length: 9 }, (_, i) => `focus ${i}`) }), "legacyFocusText"],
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
});

test("lessons 1 and 50 are valid, and so are empty selections", () => {
  assert.equal(validateStudyContext(valid({ currentLesson: 1, currentFocusTopicIds: [] })).ok, true);
  assert.equal(validateStudyContext(valid({ currentLesson: 50, currentFocusTopicIds: [] })).ok, true);
  assert.equal(validateStudyContext(valid({ currentFocusTopicIds: [], reviewTopicIds: [], legacyFocusText: [] })).ok, true);
  assert.equal(validateStudyContext({ currentLesson: 25, currentFocusTopicIds: [], reviewTopicIds: [] }).ok, true, "legacyFocusText is optional");
});

test("earlier topics can be ticked for review from any earlier lesson, and are only stored", () => {
  const result = validateStudyContext(valid({ reviewTopicIds: ["mn-24-kuremasu", "mn-18-mae-ni", "mn-19-ta-form"] }));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.value.reviewTopicIds, ["mn-18-mae-ni", "mn-19-ta-form", "mn-24-kuremasu"]);
  assert.deepEqual(result.value.currentFocusTopicIds, ["mn-25-tara", "mn-25-temo"], "review ticks never become the focus");
});

test("control characters in typed text are removed, not stored", () => {
  const result = validateStudyContext(valid({ legacyFocusText: ["note\u0000\u001b[31m"] }));
  assert.equal(result.ok, true);
  assert.equal(/[\u0000-\u001f]/.test(result.value.legacyFocusText[0]), false);
});

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

test("with nothing saved the editable seed is returned, flagged as a seed, and no file is written", async () => {
  const dir = tempDir();
  const store = createStudyContextStore({ filePath: path.join(dir, "study-context.json") });
  const result = await store.read();
  assert.equal(result.isSeed, true);
  assert.equal(result.migratedFromV1, false);
  assert.equal(result.updatedAt, null);
  assert.equal(result.studyContext.currentLesson, 25);
  assert.deepEqual(result.studyContext.currentFocusTopicIds, ["mn-25-tara", "mn-25-temo"]);
  assert.deepEqual(result.studyContext.reviewTopicIds, []);
  assert.equal(fs.existsSync(path.join(dir, "study-context.json")), false);
  // The seed cannot be modified through the returned copy.
  result.studyContext.currentFocusTopicIds.push("x");
  assert.deepEqual(SEED_STUDY_CONTEXT.currentFocusTopicIds, ["mn-25-tara", "mn-25-temo"]);
});

test("a saved context survives a restart (a new store on the same file) and is no longer a seed", async () => {
  const filePath = path.join(tempDir(), "nested", "study-context.json");
  const saved = await createStudyContextStore({ filePath, now: () => new Date("2026-11-19T10:00:00Z") })
    .save(valid({ currentLesson: 26, currentFocusTopicIds: ["mn-26-n-desu"], reviewTopicIds: ["mn-25-tara"], legacyFocusText: ["something I typed"] }));
  assert.equal(saved.isSeed, false);
  assert.equal(saved.updatedAt, "2026-11-19T10:00:00.000Z");

  const restarted = await createStudyContextStore({ filePath }).read();
  assert.equal(restarted.isSeed, false);
  assert.equal(restarted.studyContext.currentLesson, 26);
  assert.deepEqual(restarted.studyContext.currentFocusTopicIds, ["mn-26-n-desu"]);
  assert.deepEqual(restarted.studyContext.reviewTopicIds, ["mn-25-tara"]);
  assert.deepEqual(restarted.studyContext.legacyFocusText, ["something I typed"]);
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
  const error = await rejection(store.save(valid({ legacyFocusText: ["changed"] })));
  assert.equal(error.code, STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_WRITE_FAILED);
  assert.equal(fs.readFileSync(filePath, "utf8"), before);
});

test("the stored file holds only the documented fields, and no 'lessons encountered' value", async () => {
  const filePath = path.join(tempDir(), "study-context.json");
  await createStudyContextStore({ filePath }).save(valid());
  const stored = JSON.parse(fs.readFileSync(filePath, "utf8"));
  assert.deepEqual(Object.keys(stored).sort(), [
    "course", "currentFocusTopicIds", "currentLesson", "currentLessonStatus",
    "languageForCues", "legacyFocusText", "reviewTopicIds", "schemaVersion", "updatedAt"
  ]);
  assert.equal(stored.schemaVersion, 2);
});

test("a corrupt file is reported, not silently replaced by the seed, and saving keeps a copy of it", async () => {
  const dir = tempDir();
  const filePath = path.join(dir, "study-context.json");
  const store = createStudyContextStore({ filePath });

  const corruptFiles = [
    "{not json",
    JSON.stringify({ schemaVersion: 2, currentLesson: 99, currentFocusTopicIds: [], reviewTopicIds: [] }),
    JSON.stringify({ ...valid(), schemaVersion: 2, extra: 1 }),
    JSON.stringify({ ...valid(), schemaVersion: 2, currentFocusTopicIds: ["mn-26-n-desu"] }),
    "x".repeat(20000)
  ];
  for (const corrupt of corruptFiles) {
    fs.writeFileSync(filePath, corrupt);
    const error = await rejection(store.read());
    assert.equal(error.code, STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_CORRUPT);
  }

  fs.writeFileSync(filePath, "{not json");
  const saved = await store.save(valid({ currentFocusTopicIds: ["mn-25-tara"] }));
  assert.equal(saved.studyContext.currentLesson, 25);
  assert.equal(fs.readFileSync(path.join(dir, CORRUPT_COPY), "utf8"), "{not json");
  assert.deepEqual((await store.read()).studyContext.currentFocusTopicIds, ["mn-25-tara"]);
});

test("overlapping saves are serialized: all succeed, the last one wins, and no temp file is left", async () => {
  const dir = tempDir();
  const filePath = path.join(dir, "study-context.json");
  const store = createStudyContextStore({ filePath });
  const results = await Promise.all([
    store.save(valid({ legacyFocusText: ["first"] })),
    store.save(valid({ legacyFocusText: ["second"] })),
    store.save(valid({ legacyFocusText: ["third"] }))
  ]);
  assert.equal(results.length, 3);
  assert.deepEqual((await store.read()).studyContext.legacyFocusText, ["third"]);
  assert.deepEqual(fs.readdirSync(dir), ["study-context.json"]);

  // A refused save in the middle does not break the queue.
  const outcomes = await Promise.allSettled([
    store.save(valid({ legacyFocusText: ["kept"] })),
    store.save(valid({ currentLesson: 99 })),
    store.save(valid({ legacyFocusText: ["after"] }))
  ]);
  assert.deepEqual(outcomes.map((outcome) => outcome.status), ["fulfilled", "rejected", "fulfilled"]);
  assert.deepEqual((await store.read()).studyContext.legacyFocusText, ["after"]);
});

// ---------------------------------------------------------------------------
// Lesson changes
// ---------------------------------------------------------------------------

test("changing 25 to 26 does not carry the old focus over, and nothing is marked reviewed or completed on its own", async () => {
  const store = createStudyContextStore({ filePath: path.join(tempDir(), "study-context.json") });
  await store.save(valid({ legacyFocusText: ["typed for 25"] }));

  // Lesson 25's topics cannot be the focus of lesson 26.
  const stale = await rejection(store.save(valid({ currentLesson: 26, legacyFocusText: [] })));
  assert.equal(stale.code, STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_INVALID);
  assert.equal(stale.field, "currentFocusTopicIds");

  // Neither can the typed focus of lesson 25 be sent back unchanged for lesson 26.
  const refused = await rejection(store.save(valid({ currentLesson: 26, currentFocusTopicIds: [], legacyFocusText: ["typed for 25"] })));
  assert.equal(refused.code, STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_FOCUS_UNCHANGED_FOR_NEW_LESSON);
  assert.equal((await store.read()).studyContext.currentLesson, 25, "a refused save changes nothing");

  // An empty selection is allowed: the position is saved, the topics have to be picked.
  const cleared = await store.save(valid({ currentLesson: 26, currentFocusTopicIds: [], legacyFocusText: [] }));
  assert.deepEqual(cleared.studyContext.currentFocusTopicIds, []);
  assert.deepEqual(cleared.studyContext.reviewTopicIds, [], "lesson 25 is not put into review by moving on");
  assert.equal(cleared.studyContext.currentLessonStatus, "studying");
  assert.equal("encounteredThrough" in cleared.studyContext, false);

  // This lesson's own topics are accepted.
  const entered = await store.save(valid({ currentLesson: 26, currentFocusTopicIds: ["mn-26-n-desu"], legacyFocusText: [] }));
  assert.deepEqual(entered.studyContext.currentFocusTopicIds, ["mn-26-n-desu"]);
});

test("the typed-focus guard also applies to the unsaved seed, and editing within one lesson is free", async () => {
  const store = createStudyContextStore({ filePath: path.join(tempDir(), "study-context.json") });
  await store.save(valid({ legacyFocusText: ["abc"] }));
  const error = await rejection(store.save(valid({ currentLesson: 30, currentFocusTopicIds: [], legacyFocusText: ["abc"] })));
  assert.equal(error.code, STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_FOCUS_UNCHANGED_FOR_NEW_LESSON);

  const edited = await store.save(valid({ currentFocusTopicIds: ["mn-25-tara"], legacyFocusText: ["abc"] }));
  assert.deepEqual(edited.studyContext.currentFocusTopicIds, ["mn-25-tara"]);
  const same = await store.save(valid({ currentFocusTopicIds: ["mn-25-tara"], legacyFocusText: ["abc"] }));
  assert.equal(same.studyContext.currentLesson, 25);
});

test("no grammar is invented from a lesson number: every lesson 1-50 saves with an empty selection and stays empty", async () => {
  const store = createStudyContextStore({ filePath: path.join(tempDir(), "study-context.json") });
  const catalog = StudyContext.indexCatalog(require("../../server/data/minna-catalog.json"));
  for (const lesson of [1, 2, 13, 24, 26, 37, 50]) {
    const saved = await store.save({ currentLesson: lesson, currentFocusTopicIds: [], reviewTopicIds: [] });
    assert.deepEqual(saved.studyContext.currentFocusTopicIds, [], `lesson ${lesson}`);
    assert.deepEqual((await store.read()).studyContext.currentFocusTopicIds, []);
    assert.deepEqual(StudyContext.buildPracticeRequest(saved.studyContext, catalog), { ok: false, reason: "focus_required" });
  }
});

// ---------------------------------------------------------------------------
// Migration from Study Context v1
// ---------------------------------------------------------------------------

const V1_UPDATED_AT = "2026-11-18T09:30:00.000Z";

function v1File(overrides) {
  return {
    schemaVersion: 1,
    course: "minna_no_nihongo_2nd",
    currentLesson: 25,
    currentLessonStatus: "studying",
    encounteredThrough: 24,
    currentGrammarFocus: [TARA, TEMO],
    languageForCues: "ru",
    updatedAt: V1_UPDATED_AT,
    ...overrides
  };
}

function writeV1(dir, overrides) {
  const filePath = path.join(dir, "study-context.json");
  const body = `${JSON.stringify(v1File(overrides), null, 2)}\n`;
  fs.writeFileSync(filePath, body);
  return { filePath, body };
}

test("a saved v1 file is migrated on read: lesson and timestamp kept, exact matches become topic ids, the file is untouched", async () => {
  const dir = tempDir();
  const { filePath, body } = writeV1(dir, { currentGrammarFocus: [TARA, TEMO, "my own note"] });
  const result = await createStudyContextStore({ filePath }).read();

  assert.equal(result.migratedFromV1, true);
  assert.equal(result.isSeed, false);
  assert.equal(result.updatedAt, V1_UPDATED_AT);
  assert.equal(result.studyContext.schemaVersion, 2);
  assert.equal(result.studyContext.currentLesson, 25);
  assert.deepEqual(result.studyContext.currentFocusTopicIds, ["mn-25-tara", "mn-25-temo"]);
  assert.deepEqual(result.studyContext.legacyFocusText, ["my own note"], "unmatched free text is preserved, not discarded");
  assert.deepEqual(result.studyContext.reviewTopicIds, []);
  assert.equal("encounteredThrough" in result.studyContext, false);
  assert.equal(fs.readFileSync(filePath, "utf8"), body, "reading never rewrites the file");
});

test("migration matches only exactly, only within the saved lesson, and tolerates tilde and width variants", async () => {
  const migrate = async (lesson, focus) => {
    const { filePath } = writeV1(tempDir(), { currentLesson: lesson, encounteredThrough: lesson - 1, currentGrammarFocus: focus });
    return (await createStudyContextStore({ filePath }).read()).studyContext;
  };

  const variants = await migrate(25, ["\u301C\u305F\u3089", "~\u3066\u3082"]);
  assert.deepEqual(variants.currentFocusTopicIds, ["mn-25-tara", "mn-25-temo"]);
  assert.deepEqual(variants.legacyFocusText, []);

  // Near matches and longer descriptions are not guessed at.
  const near = await migrate(25, ["tara conditional", `${TARA} conditional`, "\u3082\u3057\u3082"]);
  assert.deepEqual(near.currentFocusTopicIds, []);
  assert.deepEqual(near.legacyFocusText, ["tara conditional", `${TARA} conditional`, "\u3082\u3057\u3082"]);

  // The same text typed for another lesson is not mapped to lesson 25's topic.
  const otherLesson = await migrate(26, [TARA]);
  assert.deepEqual(otherLesson.currentFocusTopicIds, []);
  assert.deepEqual(otherLesson.legacyFocusText, [TARA]);

  // An empty v1 focus stays empty.
  const empty = await migrate(30, []);
  assert.deepEqual(empty.currentFocusTopicIds, []);
  assert.deepEqual(empty.legacyFocusText, []);
});

test("an ambiguous label is kept as text instead of being mapped to one of several topics", async () => {
  const catalog = indexCatalog({
    lessons: [{
      lessonNumber: 1,
      status: "verified",
      topics: [
        { id: "mn-1-a", ja: "\u3044\u3064", ru: "a", kind: "target", aliases: ["same"] },
        { id: "mn-1-b", ja: "\u3069\u3053", ru: "b", kind: "target", aliases: ["same"] }
      ]
    }]
  });
  const { filePath } = writeV1(tempDir(), { currentLesson: 1, encounteredThrough: 0, currentGrammarFocus: ["same", "\u3044\u3064"] });
  const { studyContext } = await createStudyContextStore({ filePath, catalog }).read();
  assert.deepEqual(studyContext.currentFocusTopicIds, ["mn-1-a"]);
  assert.deepEqual(studyContext.legacyFocusText, ["same"]);
});

test("a v1 file with unknown fields or an invalid lesson is reported as corrupt, not guessed at", async () => {
  for (const overrides of [{ extra: 1 }, { currentLesson: 99 }, { currentGrammarFocus: "x" }]) {
    const { filePath } = writeV1(tempDir(), overrides);
    const error = await rejection(createStudyContextStore({ filePath }).read());
    assert.equal(error.code, STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_CORRUPT, JSON.stringify(overrides));
  }
});

test("the first save over a v1 file keeps a backup of the original once, then writes v2", async () => {
  const dir = tempDir();
  const { filePath, body } = writeV1(dir, { currentGrammarFocus: [TARA, "my own note"] });
  const store = createStudyContextStore({ filePath, now: () => new Date("2026-11-20T08:00:00Z") });

  const saved = await store.save(valid({ legacyFocusText: ["my own note"] }));
  assert.equal(saved.migratedFromV1, false);
  assert.equal(fs.readFileSync(path.join(dir, V1_BACKUP_FILE_NAME), "utf8"), body);
  const stored = JSON.parse(fs.readFileSync(filePath, "utf8"));
  assert.equal(stored.schemaVersion, 2);
  assert.equal("encounteredThrough" in stored, false);
  assert.equal("currentGrammarFocus" in stored, false);
  assert.equal(stored.updatedAt, "2026-11-20T08:00:00.000Z");

  // A later save does not overwrite the backup (and a v2 file is not backed up again).
  await store.save(valid({ legacyFocusText: ["changed"] }));
  assert.equal(fs.readFileSync(path.join(dir, V1_BACKUP_FILE_NAME), "utf8"), body);
  assert.deepEqual(fs.readdirSync(dir).sort(), [V1_BACKUP_FILE_NAME, "study-context.json"].sort());
});

test("a v1 file with typed focus for lesson 25 cannot be carried to lesson 26 by the first save", async () => {
  const { filePath } = writeV1(tempDir(), { currentGrammarFocus: ["my own note"] });
  const store = createStudyContextStore({ filePath });
  const error = await rejection(store.save(valid({ currentLesson: 26, currentFocusTopicIds: [], legacyFocusText: ["my own note"] })));
  assert.equal(error.code, STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_FOCUS_UNCHANGED_FOR_NEW_LESSON);
});

// ---------------------------------------------------------------------------
// HTTP contract, and independence from the existing generation and library paths
// ---------------------------------------------------------------------------

async function request(port, method, route, body) {
  const headers = method === "PUT" ? await studyHeaders(port) : method === "POST" ? await ownerHeaders(port) : {};
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body));
    const req = http.request(
      { host: "127.0.0.1", port, path: route, method, headers },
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
  const cloud = await createCloudFixture(base, libraryStore);
  const server = createAppServer({
    ...cloud,
    env: { ...process.env, EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" },
    artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    libraryStore,
    studyContextStore
  });
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    await fn({ port: server.address().port, base, libraryStore, studyContextStore, service: cloud.service });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
}

test("GET /api/minna-catalog serves the read-only catalog, and the picker data cannot be written back", async () => {
  await withServer(async ({ port }) => {
    const response = await request(port, "GET", "/api/minna-catalog");
    assert.equal(response.status, 200);
    assert.equal(response.body.status, "ok");
    assert.deepEqual(response.body.catalog, require("../../server/data/minna-catalog.json"));
    assert.equal(response.body.catalog.lessons.length, 50);
    // No write verb is offered for the catalog.
    for (const method of ["PUT", "POST", "DELETE"]) {
      const refused = await request(port, method, "/api/minna-catalog", {});
      assert.notEqual(refused.status, 200, method);
    }
  });
});

test("GET and PUT /api/study-context read, validate and persist, with explicit errors", async () => {
  await withServer(async ({ port, base }) => {
    const initial = await request(port, "GET", "/api/study-context");
    assert.equal(initial.status, 200);
    assert.equal(initial.body.status, "ok");
    assert.equal(initial.body.isSeed, true);
    assert.equal(initial.body.studyContext.currentLesson, 25);

    const put = await request(port, "PUT", "/api/study-context", valid({ currentFocusTopicIds: ["mn-25-tara", "mn-25-moshi"], reviewTopicIds: ["mn-24-kuremasu"] }));
    assert.equal(put.status, 200);
    assert.equal(put.body.isSeed, false);
    assert.deepEqual(put.body.studyContext.currentFocusTopicIds, ["mn-25-tara", "mn-25-moshi"]);
    assert.deepEqual(put.body.studyContext.reviewTopicIds, ["mn-24-kuremasu"]);
    assert.ok(fs.existsSync(path.join(base, "study-context.json")));

    const reread = await request(port, "GET", "/api/study-context");
    assert.deepEqual(reread.body.studyContext, put.body.studyContext);

    const outOfRange = await request(port, "PUT", "/api/study-context", valid({ currentLesson: 51, currentFocusTopicIds: [] }));
    assert.equal(outOfRange.status, 400);
    assert.equal(outOfRange.body.errorCode, "STUDY_CONTEXT_INVALID");
    assert.equal(outOfRange.body.field, "currentLesson");

    const futureTopic = await request(port, "PUT", "/api/study-context", valid({ currentFocusTopicIds: ["mn-26-n-desu"] }));
    assert.equal(futureTopic.status, 400);
    assert.equal(futureTopic.body.field, "currentFocusTopicIds");

    const staleText = await request(port, "PUT", "/api/study-context", valid({ legacyFocusText: ["typed"] }));
    assert.equal(staleText.status, 200);
    const moved = await request(port, "PUT", "/api/study-context", valid({ currentLesson: 26, currentFocusTopicIds: [], legacyFocusText: ["typed"] }));
    assert.equal(moved.status, 400);
    assert.equal(moved.body.errorCode, "STUDY_CONTEXT_FOCUS_UNCHANGED_FOR_NEW_LESSON");

    assert.equal((await request(port, "PUT", "/api/study-context", "{broken")).status, 400);
    const huge = await request(port, "PUT", "/api/study-context", JSON.stringify({ legacyFocusText: ["x".repeat(20000)] }));
    assert.equal(huge.status, 413);

    // The earlier valid save is untouched by all the refused ones.
    assert.equal((await request(port, "GET", "/api/study-context")).body.studyContext.currentLesson, 25);

    fs.writeFileSync(path.join(base, "study-context.json"), "{corrupt");
    const corrupt = await request(port, "GET", "/api/study-context");
    assert.equal(corrupt.status, 422);
    assert.equal(corrupt.body.errorCode, "STUDY_CONTEXT_CORRUPT");
  });
});

test("a v1 file saved by Study Context v1 is served as a migrated v2 context", async () => {
  await withServer(async ({ port, base }) => {
    writeV1(base, { currentGrammarFocus: [TARA, TEMO] });
    const response = await request(port, "GET", "/api/study-context");
    assert.equal(response.status, 200);
    assert.equal(response.body.migratedFromV1, true);
    assert.equal(response.body.updatedAt, V1_UPDATED_AT);
    assert.deepEqual(response.body.studyContext.currentFocusTopicIds, ["mn-25-tara", "mn-25-temo"]);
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
    assert.equal((await request(port, "GET", "/api/minna-catalog")).status, 200);
    assert.equal((await request(port, "PUT", "/api/study-context", valid())).status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
});

test("a prepared request goes through the existing generate route, and a saved episode keeps its own input snapshot when the context later changes", async () => {
  await withServer(async ({ port, service }) => {
    const catalog = StudyContext.indexCatalog((await request(port, "GET", "/api/minna-catalog")).body.catalog);
    const context = (await request(port, "GET", "/api/study-context")).body.studyContext;
    const prepared = StudyContext.buildPracticeRequest(context, catalog);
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

    await commitPending(service);
    const lessons = (await request(port, "GET", "/api/library/episodes")).body.episodes;
    assert.equal(lessons.length, 1);
    const lessonId = lessons[0].id;
    assert.equal(lessonId, generated.body.lessonId);
    const before = (await request(port, "GET", `/api/library/lessons/${encodeURIComponent(lessonId)}/source-inputs`)).body;
    assert.equal(before.sourceInputs.input.text, prepared.text);
    assert.equal(before.sourceInputs.practiceFormat, "active_production_drill");

    // Move the course forward and clear the selection. The saved episode is untouched.
    const moved = await request(port, "PUT", "/api/study-context", { currentLesson: 26, currentFocusTopicIds: [], reviewTopicIds: [] });
    assert.equal(moved.status, 200);
    const after = (await request(port, "GET", `/api/library/lessons/${encodeURIComponent(lessonId)}/source-inputs`)).body;
    assert.deepEqual(after.sourceInputs, before.sourceInputs);
    assert.match(after.sourceInputs.input.text, /lesson 25/);
  });
});

test("an ordinary free-text request without the shortcut is unchanged by the study context", async () => {
  await withServer(async ({ port, service }) => {
    await request(port, "PUT", "/api/study-context", valid({ currentFocusTopicIds: ["mn-25-tara"] }));
    const generated = await request(port, "POST", "/api/generate-episode", {
      input: { text: "Ordering coffee politely.", images: [] },
      practiceFormat: "auto",
      practiceLength: "normal"
    });
    assert.equal(generated.status, 200, JSON.stringify(generated.body).slice(0, 300));
    await commitPending(service);
    const lessonId = (await request(port, "GET", "/api/library/episodes")).body.episodes[0].id;
    assert.equal(lessonId, generated.body.lessonId);
    const saved = (await request(port, "GET", `/api/library/lessons/${encodeURIComponent(lessonId)}/source-inputs`)).body;
    assert.equal(saved.sourceInputs.input.text, "Ordering coffee politely.");
    assert.equal(saved.sourceInputs.practiceFormat, "auto");
  });
});
