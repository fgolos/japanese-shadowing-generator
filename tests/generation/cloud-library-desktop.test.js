"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");
const { createAppServer } = require("../../server/index");
const { createCanonicalDesktop } = require("../../server/cloudLibrary/canonicalDesktop");
const { canonicalRuntime } = require("../../server/config/canonicalRuntime");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

function fixture() {
  const episodeId = randomUUID(), active = "a".repeat(64), prev = "b".repeat(64);
  const id = { ownerId: randomUUID(), projectId: "https://synthetic.invalid", sessionEpoch: randomUUID(), expiresAt: Date.now() + 300000 };
  const row = { episode_id: episodeId, owner_id: id.ownerId, active_revision: active, previous_revision: prev, switch_id: randomUUID() };
  const files = new Map(Object.entries({
    "audio.mp3": "0123456789", "script.txt": "テスト", "metadata.json": { storageKind: "episode_real_package", formatVersion: "episode_v1", episodeType: "podcast_drill" },
    "settings.json": {}, "generation-result.json": { episode: { sections: [] } }, "diagnostics.json": {}, "sync.json": {}, "validation-meta.json": {},
    "transcript.json": { status: "ok", lessonId: episodeId, revision: active, episode: { sections: [] } },
    "source-inputs/manifest.json": { schemaVersion: 1, practiceFormat: "auto", practiceLength: "normal", input: { text: "テスト", images: [] } }
  }).map(([name, value]) => [name, Buffer.from(typeof value === "string" ? value : JSON.stringify(value))]));
  const manifestBytes = Buffer.from(JSON.stringify({ title: "Тест", studyReady: true, episodeId, packageRevision: active,
    files: [...files].map(([relativePath, b]) => ({ relativePath, size: b.length, sha256: sha(b) })) }));
  row.manifest_sha256 = sha(manifestBytes);
  const pkg = { ...id, manifestBytes, files };
  const env = { activeSession: true, reads: 0 };
  const remote = {
    describeConfig: () => ({ configured: true }), closeAll: async () => {}, logout: async () => { env.activeSession = false; return { signedIn: false }; },
    getCloudLibraryIdentity: async () => env.activeSession ? id : null,
    listCloudLibraryCatalog: async () => [row], readCloudLibraryRevision: async (_, revision) => {
      if (revision === active) return pkg;
      const manifest = { episodeId, packageRevision: prev }, manifestBytes = Buffer.from(JSON.stringify(manifest));
      return { ...id, manifest, manifestBytes, manifestSha256: sha(manifestBytes) };
    },
    readCloudLibraryPackage: async () => { env.reads++; return pkg; },
    rollbackCloudLibraryOperation: async op => { assert.equal(op.expectedCatalogRevision, row.active_revision);
      assert.equal(op.expectedSwitchId, row.switch_id);
      [row.active_revision, row.previous_revision] = [row.previous_revision, row.active_revision]; row.switch_id = op.operationId; }
  };
  return { env, remote, id, pkg, row, active, prev, episodeId };
}

test("CloudLibrary cache hit requires live identity, expires, rejects changed bytes and stale pins", async () => {
  const f = fixture();
  let ms = Date.now();
  const desktop = createCanonicalDesktop(f.remote, { now: () => ms, ttl: 30 });
  try {
    await desktop.read(f.episodeId, f.active); await desktop.read(f.episodeId, f.active);
    assert.equal(f.env.reads, 1);
    ms += 31;
    await desktop.read(f.episodeId, f.active);
    assert.equal(f.env.reads, 2);
    f.env.activeSession = false;
    await assert.rejects(() => desktop.read(f.episodeId, f.active));
    f.env.activeSession = true;
    f.pkg.files.set("audio.mp3", Buffer.from("corrupted!"));
    await assert.rejects(() => desktop.read(f.episodeId, f.active));
    await assert.rejects(() => desktop.read(f.episodeId, f.prev));
  } finally { desktop.clear(); }
});

test("approved cutover isolates old roots and never falls back to local list, old IDs, publish or unowned create", async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "canonical-runtime-"));
  const fresh = path.join(base, "canonical"), old = path.join(base, "old-library");
  const f = fixture();
  await fs.mkdir(old);
  const original = path.join(old, "pending-original");
  await fs.writeFile(original, "untouched");
  const env = { APP_MODE: "mock", SUPABASE_URL:f.id.projectId, CLOUD_LIBRARY_ENABLED: "1", CLOUD_LIBRARY_CUTOVER_APPROVED: "1",
    CLOUD_LIBRARY_CUTOVER_ROOT: fresh, LIBRARY_ROOT: old, ARTIFACT_ROOT: path.join(base, "old-artifacts"),
    PUBLICATION_ROOT: path.join(base, "old-publication"), STUDY_CONTEXT_PATH: path.join(base, "old-study.json") };
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const repo = path.resolve(__dirname, "../..");
  for (const overrides of [{ CLOUD_LIBRARY_CUTOVER_APPROVED: "0" }, { CLOUD_LIBRARY_ENABLED: "0" },
    { CLOUD_LIBRARY_CUTOVER_ROOT: old }, { CLOUD_LIBRARY_CUTOVER_ROOT: path.join(old, "staging") },
    { CLOUD_LIBRARY_CUTOVER_ROOT: base }, { CLOUD_LIBRARY_CUTOVER_ROOT: repo }]) {
    assert.throws(() => canonicalRuntime({ ...env, ...overrides }, repo));
  }
  const unmarked = path.join(base, "preexisting");
  await fs.mkdir(unmarked);
  assert.throws(() => canonicalRuntime({ ...env, CLOUD_LIBRARY_CUTOVER_ROOT: unmarked }, repo));
  assert.throws(() => canonicalRuntime(env, repo), "unprepared runtime must not silently open with seed");
  require("../../server/config/canonicalRuntime").initializeCanonicalRuntime(fresh,[repo,old],null,f.id);
  assert.throws(()=>canonicalRuntime({...env,SUPABASE_URL:"https://other.invalid"},repo),/differs/);
  const resolved = canonicalRuntime(env, repo);
  assert.deepEqual(canonicalRuntime(env, repo), resolved, "restart retains the owned root");
  await fs.cp(fresh, unmarked, { recursive: true });
  assert.throws(() => canonicalRuntime({ ...env, CLOUD_LIBRARY_CUTOVER_ROOT: unmarked }, repo), /Unrecognized/,
    "a copied old runtime is not adopted as a new authority");
  for (const name of ["LIBRARY_ROOT", "ARTIFACT_ROOT", "PUBLICATION_ROOT", "STUDY_CONTEXT_PATH",
    "CLOUD_LIBRARY_SPOOL_ROOT", "CLOUD_LIBRARY_CACHE_ROOT", "CLOUD_LIBRARY_CONSENT_PATH"]) {
    assert.equal(path.dirname(resolved[name]), fresh);
  }
  f.row.listener_visible = true;
  const hidden = { ...f.row, episode_id: randomUUID(), listener_visible: false };
  f.remote.listCloudLibraryCatalog = async () => [f.row, hidden];
  f.remote.session = () => ({ signedIn: f.env.activeSession });
  let consent = false, generations = 0, contextTouches = 0;
  const saved = [], staged = [];
  const server = createAppServer({
    env, publishService: f.remote,
    studyContextStore: { read() { contextTouches++; }, save() { contextTouches++; } },
    libraryStore: { async saveLessonPackage(_, owned) { assert.equal(owned.cloudLibraryOwned, true); saved.push(owned); return { lessonId: owned.lessonId }; } },
    cloudLibraryService: {
      requireLiveBinding: async () => {
        if (!consent || !f.env.activeSession) throw new Error("No grant");
        return f.id;
      },
      saveWithEpisodeIntent: async (_id, opts, save) => ({ binding: opts.binding, result: await save(opts.binding) }),
      stageEpisode: async op => staged.push(op.lessonId)
    },
    plannedEpisodeOrchestrator: { async generate() { generations++; return { ok: true, generationResult: {
      requestId: "mock", status: "ok", generationResult: {}, audio: {}, script: {}, sync: {} } }; } },
    artifactStore: { getArtifactPaths: () => ({ mp3Path: original, scriptPath: original }), cleanupExpiredArtifacts: async () => {} }
  });
  // In-process policy cases only: rejected requests must not even open the store.
  const dispatch = server.listeners("request")[0];
  for (const [method, remoteAddress] of [["GET", "192.0.2.1"], ["PUT", "127.0.0.1"]]) {
    let status;
    await dispatch({ url: "/api/study-context", method, socket: { remoteAddress },
      headers: { host: "localhost", origin: "http://localhost", "content-type": "application/json" } },
    { writeHead(code) { status = code; }, end() {} });
    assert.equal(status, 403);
  }
  assert.equal(contextTouches, 0);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const config = await (await fetch(origin + "/api/publish/config")).json();
    assert.equal(config.canonicalOnly, true);
    const call = (route, method = "GET") => fetch(origin + route, { method,
      headers: { origin, "Content-Type": "application/json", "X-Publish-Token": config.token }, body: method === "GET" ? undefined : "{}" });
    const list = async () => (await call("/api/library/episodes")).json();
    assert.deepEqual((await list()).episodes.map(r => r.id), ["cloud-" + f.episodeId]);
    assert.equal((await call("/api/generate-episode", "POST")).status, 409);
    assert.equal(generations, 0);
    for (const [route, method] of [["/api/library/lessons"], ["/api/library/lessons/" + f.episodeId],
      ["/api/library/lessons/" + f.episodeId + "/regenerate", "POST"], ["/api/library/lessons/" + f.episodeId, "DELETE"],
      ["/api/publish/refresh-status", "POST"], ["/api/publish/plan", "POST"], ["/api/publish/jobs", "POST"]]) {
      assert.equal((await call(route, method)).status, 410, route);
    }
    assert.equal((await (await call("/api/publish/cloud-status")).json()).session.signedIn, true);
    consent = true;
    f.env.activeSession = false;
    const outage = await list();
    assert.equal(outage.cloudCatalog, "unavailable");
    assert.deepEqual(outage.episodes, []);
    assert.equal((await call("/api/generate-episode", "POST")).status, 409);
    assert.equal(generations, 0);
    f.env.activeSession = true;
    const result = await (await call("/api/generate-episode", "POST")).json();
    assert.equal(generations, 1);
    assert.equal(result.cloudLibraryStatus, "pending");
    assert.equal(result.lessonId, "cloud-" + saved[0].lessonId);
    assert.deepEqual(staged, [saved[0].lessonId]);
    assert.equal(await fs.readFile(original, "utf8"), "untouched");
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test("CloudLibrary rollback replay reaches the durable receipt even after the pointer switched", async () => {
  const f = fixture(), opId = randomUUID();
  const originalSwitch = f.row.switch_id = randomUUID();
  const desktop = createCanonicalDesktop(f.remote);
  let saved, switches = 0;
  const execute = async op => {
    if (saved) {
      assert.deepEqual(op, saved, "an ACK replay must not adopt the new switch");
      return { state: "committed" };
    }
    assert.equal(op.expectedSwitchId, originalSwitch);
    saved = op;
    await f.remote.rollbackCloudLibraryOperation(op);
    f.row.switch_id = opId;
    switches++;
    throw new Error("ACK unavailable");
  };
  const rollback = () => desktop.rollback(f.episodeId, f.active, f.prev, f.id, execute, opId, originalSwitch);
  await assert.rejects(rollback, /ACK/);
  await rollback();
  assert.equal(switches, 1);
});

test("CloudLibrary desktop HTTP: verified list/range/text/source, replacement CAS, bound save intent and logout", async t => {
  const f = fixture(), grant = { projectId: f.id.projectId, ownerId: f.id.ownerId, consentId: randomUUID() };
  const events = [];
  let generates = 0;
  const server = createAppServer({
    env: { APP_MODE: "mock", CLOUD_LIBRARY_ENABLED: "1" }, publishService: f.remote,
    cloudLibraryService: {
      requireLiveBinding: async () => grant, getCreationBinding: async () => grant,
      executeRollback: async op => { await f.remote.rollbackCloudLibraryOperation(op); return { state: "committed" }; },
      saveWithEpisodeIntent: async (id, opts, save) => { events.push(["intent", id, opts]); return { binding: grant, result: await save(grant) }; },
      stageEpisode: async op => { events.push(["stage", op.lessonId]); }
    },
    plannedEpisodeOrchestrator: { async generate() { generates++; return { ok: true, generationResult: {
      requestId: "synthetic", status: "ok", generationResult: {}, audio: {}, script: {}, sync: {} } }; } },
    // No generated media, temp writes, provider, credentials or runtime library in this HTTP test.
    artifactStore: { cleanupExpiredArtifacts: async () => {}, getArtifactPaths: () => ({ mp3Path: __filename, scriptPath: __filename }) },
    libraryStore: { isCloudLibraryOwned: async id => id === f.episodeId, listLessons: async () => [], listLessonVersionStates: async () => ({}),
      saveLessonPackage: async (_, opts) => { events.push(["save", opts.lessonId, opts.cloudLibraryBinding]); return { lessonId: opts.lessonId }; } }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = "http://127.0.0.1:" + server.address().port;
  const get = url => fetch(origin + url);
  const { token } = await (await get("/api/publish/config")).json();
  const post = (url, body = {}) => fetch(origin + url, { method: "POST", headers: { origin, "Content-Type": "application/json", "X-Publish-Token": token }, body: JSON.stringify(body) });
  const base = "/api/library/lessons/cloud-" + f.episodeId;
  const pin = "?rev=" + f.active + "&switchId=" + f.row.switch_id;
  const list = await (await get("/api/library/episodes")).json();
  assert.equal(list.episodes[0].id, "cloud-" + f.episodeId);
  assert.equal(list.episodes[0].sourceInputsAvailable, true);
  assert.equal(list.episodes[0].switchId, f.row.switch_id);
  assert.equal(JSON.stringify(list).includes("テスト"), false);
  const audio = await fetch(origin + base + "/audio" + pin, { headers: { Range: "bytes=3-5" } });
  assert.equal(audio.status, 206); assert.equal(await audio.text(), "345");
  assert.equal((await (await get(base + "/transcript" + pin)).json()).revision, f.active);
  assert.equal((await (await get(base + "/source-inputs" + pin)).json()).sourceInputs.input.text, "テスト");
  assert.equal((await get("/api/library/lessons/" + f.episodeId + "/audio")).status, 409);
  assert.equal((await post(base + "/regenerate?rev=" + f.prev + "&switchId=" + f.row.switch_id)).status, 409);
  assert.equal((await post(base + "/regenerate?rev=" + f.active + "&switchId=" + randomUUID())).status, 409);
  assert.equal((await post(base + "/regenerate?rev=" + f.active)).status, 409);
  assert.equal(generates, 0);
  for (const [url, expected] of [[base + "/regenerate" + pin, f.active], ["/api/generate-episode", null]]) {
    events.length = 0;
    const saved = await (await post(url)).json();
    assert.equal(saved.cloudLibraryStatus, "pending");
    assert.deepEqual(events.map(e => e[0]), ["intent", "save", "stage"]);
    assert.equal(events[0][1], events[1][1]); assert.equal(events[2][1], events[0][1]);
    assert.deepEqual(events[1][2], grant);
    assert.equal(events[0][2].expectedCatalogRevision || null, expected);
    if (expected) assert.equal(events[0][2].expectedSwitchId, f.row.switch_id);
    assert.equal(saved.lessonId, "cloud-" + (expected ? f.episodeId : events[0][1]));
  }
  assert.equal((await post(base + "/restore-previous", { revision: f.active, previousRevision: f.prev, switchId: f.row.switch_id, operationId: randomUUID() })).status, 200);
  assert.equal((await get(base + "/audio" + pin)).status, 409);
  await post("/api/publish/logout");
  assert.equal((await (await get("/api/library/episodes")).json()).cloudCatalog, "unavailable");
  assert.equal((await get(base + "/source-inputs")).status, 503);
});
