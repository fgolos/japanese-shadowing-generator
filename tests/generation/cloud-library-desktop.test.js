"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");
const { createAppServer } = require("../../server/index");
const { createCanonicalDesktop } = require("../../server/cloudLibrary/canonicalDesktop");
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
