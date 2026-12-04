const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { createAppServer } = require("../../server/index");
const { createLibraryStore, resolveLibraryRoot } = require("../../server/generation/libraryStore");
const { createStudyContextStore } = require("../../server/studyContextStore");

const { startMockEpisodeServer, requestJson, snapshotDirectory } = require("./support/mockEpisodeServer");
const REAL_LIBRARY = path.join(__dirname, "..", "..", "runtime", "library");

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
  assert.equal(createLibraryStore({ env: { LIBRARY_ROOT: fromEnv } }).libraryRoot, path.resolve(fromEnv));
});

test("isolated staging never writes to a neighbouring protected archive", async () => {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "cloud-root-"));
  const archive = path.join(base, "archive");
  await fsp.mkdir(archive);
  await fsp.writeFile(path.join(archive, "sentinel"), "do not touch");
  const before = await snapshotDirectory(archive);
  let server;
  try {
    server = await startMockEpisodeServer(path.join(base, "desktop"));
    const created = await requestJson(server.baseUrl, "POST", "/api/generate-episode", {
      input: { text: "Практика ～たら" }, practiceFormat: "active_production_drill", practiceLength: "short"
    });
    assert.equal(created.status, 200, created.text);
    const rows = (await requestJson(server.baseUrl, "GET", "/api/library/episodes")).payload.episodes;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, created.payload.lessonId);
    assert.deepEqual(await snapshotDirectory(archive), before);
    assert.ok(server.libraryRoot.startsWith(path.join(base, "desktop")));
  } finally { if (server) await server.close(); await fsp.rm(base, { recursive: true, force: true }); }
});

test("different staging folders share only the explicitly bound cloud catalog", async () => {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "cloud-root-two-"));
  const servers = [];
  try {
    const a = await startMockEpisodeServer(path.join(base, "a")); servers.push(a);
    const created = await requestJson(a.baseUrl, "POST", "/api/generate-episode", {
      input: { text: "Практика ～たら" }, practiceFormat: "active_production_drill", practiceLength: "short"
    });
    assert.equal(created.status, 200, created.text);
    const b = await startMockEpisodeServer(path.join(base, "b"), { remote: a.remote }); servers.push(b);
    const other = await startMockEpisodeServer(path.join(base, "other")); servers.push(other);
    const catalog = server => requestJson(server.baseUrl, "GET", "/api/library/episodes");
    assert.deepEqual((await catalog(b)).payload.episodes.map(row => row.id), [created.payload.lessonId]);
    assert.deepEqual((await catalog(other)).payload.episodes, []);
    assert.notEqual(a.libraryRoot, b.libraryRoot);
  } finally { for (const s of servers) await s.close(); await fsp.rm(base, { recursive: true, force: true }); }
});
