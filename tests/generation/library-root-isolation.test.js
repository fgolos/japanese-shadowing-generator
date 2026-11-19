const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { createAppServer } = require("../../server/index");
const { createLibraryStore, resolveLibraryRoot } = require("../../server/generation/libraryStore");
const { createStudyContextStore } = require("../../server/studyContextStore");

// LIBRARY_ROOT: an isolated library for smoke tests and test runs. The default stays
// runtime/library, and nothing here may touch the owner's real episodes.

const REPO_ROOT = path.join(__dirname, "..", "..");
const REAL_LIBRARY = path.join(REPO_ROOT, "runtime", "library");
const TARA = "mn-25-tara";
const TEMO = "mn-25-temo";

// Name, size and modification time of everything in the real library right now (read only).
async function snapshotRealLibrary() {
  const snapshot = new Map();
  async function walk(dir) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (_error) {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else {
        const stat = await fsp.stat(full);
        snapshot.set(path.relative(REAL_LIBRARY, full), `${stat.size}:${stat.mtimeMs}`);
      }
    }
  }
  await walk(REAL_LIBRARY);
  return snapshot;
}

test("the library folder is chosen by option, then LIBRARY_ROOT, then runtime/library", () => {
  const explicit = path.join(os.tmpdir(), "explicit-lib");
  const fromEnv = path.join(os.tmpdir(), "env-lib");
  assert.equal(resolveLibraryRoot({ libraryRoot: explicit, env: { LIBRARY_ROOT: fromEnv } }), path.resolve(explicit));
  assert.equal(resolveLibraryRoot({ env: { LIBRARY_ROOT: fromEnv } }), path.resolve(fromEnv));
  assert.equal(resolveLibraryRoot({ env: { LIBRARY_ROOT: `  ${fromEnv}  ` } }), path.resolve(fromEnv));
  // Nothing set, or only blanks: the everyday location is unchanged.
  for (const options of [undefined, {}, { env: {} }, { env: { LIBRARY_ROOT: "" } }, { env: { LIBRARY_ROOT: "   " } }, { libraryRoot: " " }]) {
    assert.equal(resolveLibraryRoot(options), path.resolve(REAL_LIBRARY));
  }
  assert.equal(createLibraryStore({}).libraryRoot, path.resolve(REAL_LIBRARY));
  assert.equal(createLibraryStore({ env: { LIBRARY_ROOT: fromEnv } }).libraryRoot, path.resolve(fromEnv));
});

test("with LIBRARY_ROOT set, creating, listing, reading, regenerating and deleting an episode never touch the real library", async () => {
  const before = await snapshotRealLibrary();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "library-root-"));
  const isolated = path.join(base, "isolated-library");
  // No libraryStore and no artifactStore are injected: both are built by the server from the environment.
  const server = createAppServer({
    env: { APP_MODE: "mock", LIBRARY_ROOT: isolated, ARTIFACT_ROOT: path.join(base, "artifacts") },
    studyContextStore: createStudyContextStore({ filePath: path.join(base, "study-context.json") })
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const json = async (method, url, body) => {
    const response = await fetch(`${origin}${url}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  };
  const request = {
    input: { text: "Практика ～たら и ～ても, урок 25", images: [] },
    practiceFormat: "active_production_drill",
    practiceLength: "short",
    studySelection: { lessonNumber: 25, topicIds: [TARA, TEMO] }
  };

  try {
    // Create.
    const created = await json("POST", "/api/generate-episode", request);
    assert.equal(created.status, 200, JSON.stringify(created.body).slice(0, 300));
    const lessonId = created.body.lessonId;
    assert.ok(lessonId);
    assert.ok(fs.existsSync(path.join(isolated, "index.json")), "the index is written in the isolated folder");
    assert.ok(fs.existsSync(path.join(isolated, lessonId)), "the episode folder is in the isolated folder");

    // List and read: the lean record carries the explicit topic ids and says it is test audio.
    const listed = await json("GET", "/api/library/episodes");
    assert.equal(listed.body.episodes.length, 1);
    const record = listed.body.episodes[0];
    assert.equal(record.id, lessonId);
    assert.deepEqual([record.audioKind, record.studyReady], ["test_audio", false]);
    assert.deepEqual([record.lessonNumber, record.requestedTopicIds], [25, [TARA, TEMO]]);
    assert.equal((await json("GET", `/api/library/lessons/${lessonId}`)).status, 200);

    // Regenerate in place, then delete.
    const regenerated = await json("POST", `/api/library/lessons/${lessonId}/regenerate`, request);
    assert.equal(regenerated.status, 200, JSON.stringify(regenerated.body).slice(0, 300));
    assert.equal((await json("GET", "/api/library/episodes")).body.episodes.length, 1, "regeneration replaced the episode in place");
    assert.equal((await json("DELETE", `/api/library/lessons/${lessonId}`)).status, 200);
    assert.equal((await json("GET", "/api/library/episodes")).body.episodes.length, 0);
    assert.equal(fs.existsSync(path.join(isolated, lessonId)), false);

    // The real library is exactly as it was, and never saw this episode.
    const after = await snapshotRealLibrary();
    assert.deepEqual([...after].sort(), [...before].sort(), "no file in runtime/library was added, changed or removed");
    assert.equal([...after.keys()].some((name) => name.includes(lessonId)), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
});

test("two servers with different LIBRARY_ROOT values do not see each other's episodes", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "library-root-two-"));
  const start = async (name) => {
    const server = createAppServer({
      env: { APP_MODE: "mock", LIBRARY_ROOT: path.join(base, name), ARTIFACT_ROOT: path.join(base, `${name}-artifacts`) },
      studyContextStore: createStudyContextStore({ filePath: path.join(base, `${name}-study.json`) })
    });
    await new Promise((resolve) => server.listen(0, resolve));
    return { server, origin: `http://127.0.0.1:${server.address().port}` };
  };
  const a = await start("a");
  const b = await start("b");
  try {
    const created = await fetch(`${a.origin}/api/generate-episode`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: { text: "Практика ～たら", images: [] }, practiceFormat: "active_production_drill" })
    });
    assert.equal(created.status, 200);
    assert.equal((await (await fetch(`${a.origin}/api/library/episodes`)).json()).episodes.length, 1);
    assert.equal((await (await fetch(`${b.origin}/api/library/episodes`)).json()).episodes.length, 0);
  } finally {
    await new Promise((resolve) => a.server.close(resolve));
    await new Promise((resolve) => b.server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
});
