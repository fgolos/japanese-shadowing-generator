"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");
const http = require("node:http");
const { createAppServer } = require("../../server/index");
const { createCanonicalDesktop } = require("../../server/cloudLibrary/canonicalDesktop");
const { resolveLibraryRuntime } = require("../../server/config/libraryRuntime");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

function fixture() {
  const episodeId = randomUUID(), active = "a".repeat(64), prev = "b".repeat(64);
  const id = { ownerId: randomUUID(), projectId: "https://synthetic.invalid", sessionEpoch: randomUUID(), expiresAt: Date.now() + 300000 };
  const row = { episode_id: episodeId, owner_id: id.ownerId, active_revision: active, previous_revision: prev, switch_id: randomUUID(),
    listener_visible: true, title: "Тест", audio_path: `${id.ownerId}/${episodeId}/${active}/audio.mp3`,
    duration_sec: 1, created_at: new Date().toISOString(), published_at: new Date().toISOString() };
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

test("an explicit runtime retains identity, context and pending files in either generation mode", async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "cloud-runtime-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const f = fixture();
  const root = path.join(base, "owner-selected-root");
  const repo = path.resolve(__dirname, "../..");
  const runtime = require("../../server/config/libraryRuntime");
  const { SEED_STUDY_CONTEXT } = require("../../server/studyContextStore");
  const context = Buffer.from(JSON.stringify({ ...SEED_STUDY_CONTEXT, updatedAt: new Date().toISOString() }));
  runtime.initializeLibraryRuntime(root, [repo], context, f.id);
  await fs.mkdir(path.join(root, "spool"));
  await fs.writeFile(path.join(root, "spool", "pending"), "preserve-me");
  const env = { APP_MODE: "mock", CLOUD_LIBRARY_ROOT: root, SUPABASE_URL: f.id.projectId };
  for (const mode of ["mock", "live"]) {
    const resolved = runtime.resolveLibraryRuntime({ ...env, APP_MODE: mode }, repo);
    assert.equal(resolved.LIBRARY_ROOT, path.join(root, "staging"));
    assert.deepEqual(resolved.preparedIdentity, { projectId: f.id.projectId, ownerId: f.id.ownerId });
    assert.deepEqual(await fs.readFile(resolved.STUDY_CONTEXT_PATH), context);
    assert.equal(await fs.readFile(path.join(resolved.CLOUD_LIBRARY_SPOOL_ROOT, "pending"), "utf8"), "preserve-me");
  }
  assert.throws(() => runtime.resolveLibraryRuntime({ ...env, SUPABASE_URL: "https://other.invalid" }, repo), /Configured project differs/);
  assert.throws(() => runtime.resolveLibraryRuntime({ ...env, CLOUD_LIBRARY_ROOT: "relative" }, repo), /absolute/);
  assert.throws(() => runtime.resolveLibraryRuntime({ ...env, CLOUD_LIBRARY_ROOT: path.join(repo, "runtime") }, repo), /overlaps/);
  assert.throws(() => runtime.initializeLibraryRuntime(root, [repo], null, f.id), /EEXIST/);
  assert.deepEqual(await fs.readFile(path.join(root, "study-context.json")), context);
  await fs.unlink(path.join(root, "study-context.json"));
  assert.throws(() => runtime.resolveLibraryRuntime(env, repo), /ENOENT|Missing prepared study context/);
  await fs.unlink(path.join(root, runtime.markerName));
  assert.throws(() => runtime.resolveLibraryRuntime(env, repo), /runtime is not configured/);
});

test("first installation setup is offline, rejects invalid identity and never overwrites a runtime", async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "cloud-library-setup-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, "new-root");
  const repo = path.resolve(__dirname, "../..");
  const { setupLibraryRuntime } = require("../../scripts/setup-library-runtime");
  const env = { CLOUD_LIBRARY_ROOT: root, SUPABASE_URL: "https://synthetic.invalid", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", CLOUD_LIBRARY_OWNER_EMAIL: "owner@example.invalid" };
  const ownerId = randomUUID();
  let calls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => { calls++; throw new Error("unexpected network access"); };
  try {
    assert.throws(() => setupLibraryRuntime(env, repo, "not-a-uuid"), /owner UUID/);
    await assert.rejects(fs.stat(root), /ENOENT/);
    assert.throws(() => setupLibraryRuntime({ ...env, SUPABASE_PUBLISHABLE_KEY: "sb_secret_test" }, repo, ownerId), /secret or service-role key/);
    const result = setupLibraryRuntime(env, repo, ownerId);
    assert.deepEqual(result.preparedIdentity, { projectId: env.SUPABASE_URL, ownerId });
    assert.throws(() => setupLibraryRuntime(env, repo, randomUUID()), /EEXIST/);
    assert.deepEqual(resolveLibraryRuntime(env, repo).preparedIdentity, result.preparedIdentity);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = previousFetch; }
});

test("cloud library startup isolates old roots and never falls back to local list, old IDs, publish or unowned create", async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "canonical-runtime-"));
  const fresh = path.join(base, "canonical"), old = path.join(base, "old-library");
  const f = fixture();
  await fs.mkdir(old);
  const original = path.join(old, "pending-original");
  await fs.writeFile(original, "untouched");
  const env = { APP_MODE: "mock", SUPABASE_URL:f.id.projectId, CLOUD_LIBRARY_ROOT: fresh, LIBRARY_ROOT: old, ARTIFACT_ROOT: path.join(base, "old-artifacts"),
    PUBLICATION_ROOT: path.join(base, "old-publication"), STUDY_CONTEXT_PATH: path.join(base, "old-study.json") };
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const repo = path.resolve(__dirname, "../..");
  require("../../server/config/libraryRuntime").initializeLibraryRuntime(fresh,[repo,old],null,f.id);
  const resolved = resolveLibraryRuntime(env, repo);
  assert.deepEqual(resolveLibraryRuntime(env, repo), resolved, "restart retains the owned root");
  f.row.listener_visible = true;
  const hidden = { ...f.row, episode_id: randomUUID(), listener_visible: false };
  f.remote.listCloudLibraryCatalog = async () => [f.row, hidden];
  f.remote.session = () => ({ signedIn: f.env.activeSession });
  let consent = false, generations = 0, contextTouches = 0;
  const saved = [], staged = [];
  const server = createAppServer({
    env, cloudLibraryRemote: f.remote,
    studyContextStore: { read() { contextTouches++; }, save() { contextTouches++; } },
    libraryStore: { async saveLessonPackage(_, owned) { assert.equal(owned.cloudLibraryOwned, true); saved.push(owned); return { lessonId: owned.lessonId }; } },
    cloudLibraryService: {
      status: async () => ({}),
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
    const firstList = await (await fetch(origin + "/api/library/episodes")).json();
    assert.deepEqual(firstList.episodes.map(r => r.id), ["cloud-" + f.episodeId],
      "the first catalog read initializes the cloud service without a preceding status request");
    const config = await (await fetch(origin + "/api/cloud-library/status")).json();
    const call = (route, method = "GET") => fetch(origin + route, { method,
      headers: { origin, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json", "X-Cloud-Library-Token": config.token || "" }, body: method === "GET" ? undefined : "{}" });
    const list = async () => (await call("/api/library/episodes")).json();
    assert.deepEqual((await list()).episodes.map(r => r.id), ["cloud-" + f.episodeId]);
    assert.equal((await call("/api/generate-episode", "POST")).status, 409);
    assert.equal(generations, 0);
    for (const [route, method] of [["/api/library/lessons"], ["/api/library/lessons/" + f.episodeId],
      ["/api/library/lessons/" + f.episodeId + "/regenerate", "POST"],       ["/api/library/lessons/" + f.episodeId, "DELETE"],
      ["/api/publish/status"]]) {
      assert.equal((await call(route, method)).status, 404, route);
    }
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

test("cloud account routes report configuration and return the session shape used by the desktop", async t => {
  const f = fixture();
  const signedIn = { signedIn: true, email: "owner@example.test" };
  const signedOut = { signedIn: false };
  let logins = 0;
  const server = createAppServer({
    env: { APP_MODE: "mock" }, cloudLibraryRemote: f.remote,
    libraryStore: {}, artifactStore: { cleanupExpiredArtifacts: async () => {} },
    cloudLibraryService: {
      status: async () => ({ configured: false, session: signedOut }),
      login: async (password, remember) => {
        assert.equal(password, "fixture");
        assert.equal(remember, true);
        logins++;
        return signedIn;
      },
      logout: async () => signedOut,
      refreshStatus: async () => ({ session: signedIn, check: { fresh: true }, episodes: {} })
    }
  });

  test("a rejected cloud request cannot start the background worker", async t => {
    const f = fixture();
    let workerStarts = 0;
    const server = createAppServer({
      env: { APP_MODE: "mock" },
      cloudLibraryRemote: f.remote,
      libraryStore: {},
      artifactStore: { cleanupExpiredArtifacts: async () => {} },
      cloudLibraryService: {
        startWorker: () => { workerStarts++; return () => {}; },
        status: async () => ({ configured: true })
      }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const origin = `http://127.0.0.1:${server.address().port}`;

    const rejected = await fetch(origin + "/api/cloud-library/status", {
      headers: { Origin: "http://attacker.example", "Sec-Fetch-Site": "cross-site" }
    });
    assert.equal(rejected.status, 403);
    assert.equal(workerStarts, 0, "worker startup must follow the local-request guard");

    const allowed = await fetch(origin + "/api/cloud-library/status");
    assert.equal(allowed.status, 200);
    assert.equal(workerStarts, 1);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const status = await (await fetch(origin + "/api/cloud-library/status")).json();
  assert.equal(status.configured, false);
  const post = (route, body) => fetch(origin + route, {
    method: "POST", headers: { origin, "Content-Type": "application/json", "X-Cloud-Library-Token": status.token },
    body: JSON.stringify(body)
  });
  for (const headers of [
    { Origin: "http://evil.example", "X-Cloud-Library-Token": status.token, "Content-Type": "application/json" },
    { Origin: origin, "X-Cloud-Library-Token": "wrong", "Content-Type": "application/json" },
    { Origin: origin, "X-Cloud-Library-Token": status.token, "Content-Type": "text/plain" },
    { Origin: origin, "X-Cloud-Library-Token": status.token, "Content-Type": "application/json", "X-Forwarded-For": "127.0.0.1" }
  ]) {
    const response = await fetch(origin + "/api/cloud-library/login", {
      method: "POST", headers, body: JSON.stringify({ password: "fixture", remember: true })
    });
    assert.equal(response.status, 403, JSON.stringify(Object.keys(headers)));
  }
  const hostileHost = await new Promise((resolve, reject) => {
    const request = http.request(`${origin}/api/cloud-library/login`, {
      method: "POST", headers: { Host: "evil.example", Origin: origin,
        "X-Cloud-Library-Token": status.token, "Content-Type": "application/json" }
    }, response => { response.resume(); response.on("end", () => resolve(response.statusCode)); });
    request.on("error", reject);
    request.end(JSON.stringify({ password: "fixture", remember: true }));
  });
  assert.equal(hostileHost, 403);
  assert.equal(logins, 0, "hostile requests never reach the account service");
  assert.deepEqual((await (await post("/api/cloud-library/login", { password: "fixture", remember: true })).json()).session, signedIn);
  const refreshed = await (await post("/api/cloud-library/refresh-status", {})).json();
  assert.deepEqual(refreshed.session, signedIn);
  assert.equal(refreshed.check.fresh, true);
  assert.deepEqual((await (await post("/api/cloud-library/logout", {})).json()).session, signedOut);
});

test("cloud logout failures retain their distinct public error codes", async t => {
  let logoutCode = "CLOUD_LIBRARY_REMOTE_SIGNOUT";
  const server = createAppServer({
    env: { APP_MODE: "mock" },
    cloudLibraryRemote: fixture().remote,
    libraryStore: {}, artifactStore: { cleanupExpiredArtifacts: async () => {} },
    cloudLibraryService: {
      status: async () => ({ configured: true, session: { signedIn: true } }),
      logout: async () => { throw Object.assign(new Error("logout failed"), { code: logoutCode }); }
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const { token } = await (await fetch(origin + "/api/cloud-library/status")).json();
  for (const [internalCode, publicCode] of [
    ["CLOUD_LIBRARY_REMOTE_SIGNOUT", "CLOUD_LIBRARY_REMOTE_SIGNOUT"],
    ["CLOUD_LIBRARY_LOGOUT_INCOMPLETE", "CLOUD_LIBRARY_LOGOUT_INCOMPLETE"]
  ]) {
    logoutCode = internalCode;
    const response = await fetch(origin + "/api/cloud-library/logout", {
      method: "POST",
      headers: { origin, "Content-Type": "application/json", "X-Cloud-Library-Token": token },
      body: "{}"
    });
    const payload = await response.json();
    assert.equal(response.status, 502);
    assert.equal(payload.code, publicCode);
  }
});

test("mock generation cannot save locally when cloud storage is not configured", async t => {
  let saves = 0, generations = 0;
  const server = createAppServer({
    env: { APP_MODE: "mock" },
    cloudLibraryRemote: fixture().remote,
    libraryStore: { saveLessonPackage: async () => { saves++; } },
    artifactStore: { cleanupExpiredArtifacts: async () => {} },
    studyContextStore: { read: async () => ({}) },
    cloudLibraryService: {
      status: async () => ({ configured: false }),
      requireLiveBinding: async () => { throw new Error("Cloud consent required"); }
    },
    plannedEpisodeOrchestrator: { generate: async () => { generations++; return { ok: true }; } }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const status = await (await fetch(origin + "/api/cloud-library/status")).json();
  const token = status.token;
  assert.ok(token);
  const rejected = await fetch(origin + "/api/generate-episode", {
    method: "POST", headers: { origin, "Content-Type": "application/json" }, body: "{}"
  });
  assert.equal(rejected.status, 403, "generation rejects writes without the Cloud Library token");
  const foreignOrigin = await fetch(origin + "/api/generate-episode", {
    method: "POST", headers: { origin: "http://evil.example", "Content-Type": "application/json", "X-Cloud-Library-Token": token }, body: "{}"
  });
  assert.equal(foreignOrigin.status, 403, "a valid token does not bypass the same-origin check");
  const response = await fetch(origin + "/api/generate-episode", {
    method: "POST", headers: { origin, "Content-Type": "application/json", "X-Cloud-Library-Token": token }, body: "{}"
  });
  assert.equal(response.status, 409);
  assert.deepEqual([generations, saves], [0, 0]);
});

test("CloudLibrary desktop HTTP: verified list/range/text/source, replacement CAS, bound save intent and logout", async t => {
  const f = fixture(), grant = { projectId: f.id.projectId, ownerId: f.id.ownerId, consentId: randomUUID() };
  const events = [];
  let generates = 0;
  const server = createAppServer({
    env: { APP_MODE: "mock" }, cloudLibraryRemote: f.remote,
    cloudLibraryService: {
      status: async () => ({}),
      logout: async () => f.remote.logout(),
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
  const { token } = await (await get("/api/cloud-library/status")).json();
  const post = (url, body = {}) => fetch(origin + url, { method: "POST", headers: { origin, "Content-Type": "application/json", "X-Cloud-Library-Token": token }, body: JSON.stringify(body) });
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
  assert.equal((await get("/api/library/lessons/" + f.episodeId + "/audio")).status, 404);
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
  await post("/api/cloud-library/logout");
  assert.equal((await (await get("/api/library/episodes")).json()).cloudCatalog, "unavailable");
  assert.equal((await get(base + "/source-inputs")).status, 503);
});
test("ordinary startup refuses an unprepared library instead of opening local data", () => {
  assert.throws(() => createAppServer({ env: { APP_MODE: "mock" }, requireLibraryRuntime: true }), /CLOUD_LIBRARY_ROOT/);
});

test("malformed multibyte access tokens are refused without throwing", () => {
  const { sameToken } = require("../../server/localRequestGuard");
  assert.equal(sameToken("aa", "éa"), false);
  assert.equal(sameToken("aa", "aa"), true);
});
