const test = require("node:test");
const assert = require("node:assert/strict");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  startMockEpisodeServer,
  requestJson
} = require("./support/mockEpisodeServer");

// HTTP-level coverage for regenerating an episode in place and restoring its
// previous version. Everything runs through the real server with mock planner,
// mock generation, and mock speech; no paid call is made.

function imageOf(mimeType, bytes) {
  return { mimeType, dataUrl: `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}` };
}

const PNG = imageOf("image/png", [0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8]);
const JPEG = imageOf("image/jpeg", [0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6]);

const ORIGINAL_REQUEST = {
  input: { text: "買い物の練習 MARKER-ORIGINAL", images: [PNG] },
  practiceFormat: "auto",
  practiceLength: "short"
};
const REGENERATED_REQUEST = {
  input: { text: "買い物と値段の練習 MARKER-REGENERATED", images: [JPEG, PNG] },
  practiceFormat: "progressive_sentence_drill",
  practiceLength: "normal"
};

const { randomUUID } = require("node:crypto");
const { ownerHeaders, commitPending } = require("./support/cloudFixture");
const context = { baseDir: null, server: null, failNextSave: false, lessonId: null, original: null };
function startServer() {
  return startMockEpisodeServer(context.baseDir, { libraryStoreOptions: {
    onBeforeRename() {
      if (context.failNextSave) { context.failNextSave = false; throw new Error("Synthetic disk failure"); }
    }
  } });
}
async function restartServer() {
  await context.server.close();
  context.server = await startServer();
}
const route = suffix => `/api/library/lessons/${context.lessonId}${suffix || ""}`;
const call = (method, url, body) => requestJson(context.server.baseUrl, method, url, body);
async function listing() {
  const res = await call("GET", "/api/library/episodes");
  assert.equal(res.status, 200);
  assert.equal(res.payload.cloudCatalog, "ready");
  return res.payload.episodes;
}
async function current() {
  const entries = await listing();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, context.lessonId);
  return entries[0];
}
async function snapshot() {
  const row = await current();
  const playback = await call("GET", route(`?rev=${row.audioRevision}`));
  const source = await call("GET", route(`/source-inputs?rev=${row.audioRevision}&switchId=${row.switchId}`));
  assert.equal(playback.status, 200, playback.text.slice(0, 200));
  assert.equal(source.status, 200);
  return { row, playback: playback.payload, source: source.payload.sourceInputs };
}
function pin(row) { return `rev=${row.audioRevision}&switchId=${row.switchId}`; }
async function regenerate(row, request = REGENERATED_REQUEST) { return call("POST", route(`/regenerate?${pin(row)}`), request); }
async function restore(row) {
  return call("POST", route("/restore-previous"), { revision: row.audioRevision,
    previousRevision: row.previousRevision, switchId: row.switchId, operationId: randomUUID() });
}
function content(s) { return { revision: s.row.audioRevision, playback: { ...s.playback, switchId: undefined }, source: s.source }; }
test.before(async () => {
  context.baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), "episode-regeneration-api-"));
  context.server = await startServer();
  const generated = await call("POST", "/api/generate-episode", ORIGINAL_REQUEST);
  assert.equal(generated.status, 200, generated.text.slice(0, 200));
  context.lessonId = generated.payload.lessonId;
  context.original = await snapshot();
  assert.equal(context.original.row.previousVersionAvailable, false);
});
test.after(async () => {
  if (context.server) await context.server.close();
  if (context.baseDir) await fsp.rm(context.baseDir, { recursive: true, force: true });
});

test("a new episode has no previous cloud revision to restore", async () => {
  const row = await current();
  assert.equal(row.previousRevision, null);
  assert.equal((await restore(row)).status, 409);
  assert.deepEqual(await snapshot(), context.original);
});

test("missing, invalid or stale replacement targets fail before generation", async () => {
  const count = context.server.planner.callCount;
  const row = await current();
  for (const id of ["cloud-00000000-0000-4000-8000-000000000000", "cloud-not-a-uuid", context.lessonId.replace(/^cloud-/, "")]) {
    const result = await call("POST", `/api/library/lessons/${id}/regenerate?${pin(row)}`, REGENERATED_REQUEST);
    assert.ok(result.status >= 400);
  }
  assert.equal((await regenerate({ ...row, switchId: randomUUID() })).status, 409);
  assert.equal((await regenerate({ ...row, audioRevision: "f".repeat(64) })).status, 409);
  assert.equal(context.server.planner.callCount, count);
});

test("failed generation leaves the exact current cloud package unchanged", async () => {
  const before = await snapshot();
  context.server.planner.failNextCall = true;
  const result = await regenerate(before.row);
  assert.notEqual(result.status, 200);
  assert.equal(result.payload.status, "error");
  assert.doesNotMatch(result.text, /MARKER-REGENERATED/);
  assert.deepEqual(await snapshot(), before);
});

test("a failed local staging save never replaces the cloud pointer or inputs", async () => {
  const before = await snapshot();
  context.failNextSave = true;
  const result = await regenerate(before.row);
  assert.equal(result.status, 500);
  assert.equal(result.payload.status, "error");
  assert.equal(result.payload.retryable, false, "do not repeat paid generation after an uncertain save");
  assert.equal("lessonId" in result.payload, false);
  assert.doesNotMatch(result.text, /MARKER-REGENERATED/);
  assert.deepEqual(await snapshot(), before);
});

test("regeneration commits one new revision under the same ID and retains the old revision", async () => {
  const before = await snapshot();
  const result = await regenerate(before.row);
  assert.equal(result.status, 200, result.text.slice(0, 200));
  assert.equal(result.payload.lessonId, context.lessonId);
  assert.equal(result.payload.sourceInputsAvailable, true);
  assert.doesNotMatch(result.text, /MARKER-REGENERATED/);
  await restartServer();
  const after = await snapshot();
  assert.equal(after.row.createdAt, before.row.createdAt);
  assert.equal(after.row.previousRevision, before.row.audioRevision);
  assert.equal(after.row.previousVersionAvailable, true);
  assert.notEqual(after.row.audioRevision, before.row.audioRevision);
  assert.notEqual(after.row.switchId, before.row.switchId);
  assert.ok(after.playback.audio.base64 && after.playback.sync.instances.length);
  assert.deepEqual(after.source.input, REGENERATED_REQUEST.input);
  assert.equal(after.source.practiceFormat, REGENERATED_REQUEST.practiceFormat);
  assert.equal(after.source.practiceLength, REGENERATED_REQUEST.practiceLength);
});

test("restore after restart returns the original package byte for byte without generation", async () => {
  const newer = await snapshot();
  const count = context.server.planner.callCount;
  assert.equal((await restore(newer.row)).status, 200);
  assert.equal(context.server.planner.callCount, count);
  await restartServer();
  const original = await snapshot();
  assert.equal(original.row.audioRevision, context.original.row.audioRevision);
  assert.equal(original.row.previousRevision, newer.row.audioRevision);
  assert.deepEqual(content(original), content(context.original));
  assert.equal((await restore(original.row)).status, 200);
  assert.deepEqual(content(await snapshot()), content(newer));
  assert.equal(context.server.planner.callCount, 0);
});

test("streaming regeneration uses the same pinned cloud operation", async () => {
  const before = await current();
  const response = await fetch(context.server.baseUrl + route(`/regenerate?streamProgress=1&${pin(before)}`), {
    method: "POST", headers: await ownerHeaders(context.server.port), body: JSON.stringify(ORIGINAL_REQUEST)
  });
  assert.equal(response.status, 200);
  const events = (await response.text()).split("\n").filter(Boolean).map(JSON.parse);
  assert.ok(events.some(e => e.type === "milestone"));
  const result = events.find(e => e.type === "result").payload;
  assert.equal(result.status, "ok");
  assert.equal(result.lessonId, context.lessonId);
  await commitPending(context.server.service);
  const after = await snapshot();
  assert.equal(after.row.previousRevision, before.audioRevision);
  assert.deepEqual(after.source.input, ORIGINAL_REQUEST.input);
});

test("obsolete local deletion cannot erase an active or retained cloud version", async () => {
  const before = await snapshot();
  const uuid = context.lessonId.replace(/^cloud-/, "");
  const retained = await context.server.remote.readCloudLibraryPackage(uuid, before.row.previousRevision);
  const files = [...retained.files].map(([name, bytes]) => [name, Buffer.from(bytes)]);
  assert.equal((await call("DELETE", route())).status, 409);
  assert.equal((await call("DELETE", `/api/library/lessons/${uuid}`)).status, 404);
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual([...((await context.server.remote.readCloudLibraryPackage(uuid, before.row.previousRevision)).files)], files);
});
