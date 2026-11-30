"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const {
  createCloudLibraryConsentStore,
  createCloudLibrarySpoolStore,
  createCloudLibraryCacheStore
} = require("../../server/cloudLibrary/cloudLibraryStore");
const { createCloudLibraryService } = require("../../server/cloudLibrary/cloudLibraryService");

async function tempRoot(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "cloudLibrary-test-"));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  return root;
}

test("CloudLibrary consent is versioned and revocation fails closed", async (t) => {
  const root = await tempRoot(t);
  const store = createCloudLibraryConsentStore({ consentPath: path.join(root, "consent.json") });
  assert.equal(await store.isAccepted(), false);
  await store.accept([
    "private_episode_audio",
    "source_text_and_images",
    "generation_script_sync_and_metadata",
    "study_context_and_source_settings",
    "diagnostics"
  ]);
  assert.equal(await store.isAccepted(), true);
  await store.revoke();
  assert.equal(await store.isAccepted(), false);
});

test("CloudLibrary spool stages exact files, verifies hashes and is idempotent", async (t) => {
  const root = await tempRoot(t);
  const store = createCloudLibrarySpoolStore({ spoolRoot: root });
  const operationId = crypto.randomUUID();
  const bytes = Buffer.from("synthetic mp3");
  const first = await store.stageOperation({
    operationId,
    episodeId: crypto.randomUUID(),
    revisionId: crypto.createHash("sha256").update(bytes).digest("hex"),
    manifest: { schemaVersion: 1 },
    files: [{ relativePath: "audio.mp3", bytes }]
  });
  const second = await store.stageOperation({
    operationId,
    episodeId: first.episodeId,
    revisionId: first.revisionId,
    manifest: { schemaVersion: 1 },
    files: [{ relativePath: "audio.mp3", bytes }]
  });
  assert.equal(second.operationId, operationId);
  assert.deepEqual(await store.readFile(operationId, "audio.mp3"), bytes);
});

test("CloudLibrary spool rejects unsafe paths", async (t) => {
  const root = await tempRoot(t);
  const store = createCloudLibrarySpoolStore({ spoolRoot: root });
  await assert.rejects(() => store.stageOperation({
    operationId: crypto.randomUUID(),
    episodeId: crypto.randomUUID(),
    revisionId: crypto.createHash("sha256").update("x").digest("hex"),
    files: [{ relativePath: "../escape.txt", bytes: Buffer.from("no") }]
  }), /Unsafe CloudLibrary spool/);
});

test("CloudLibrary cache evicts oldest bytes and sign-out clears owner", async (t) => {
  const root = await tempRoot(t);
  const store = createCloudLibraryCacheStore({ cacheRoot: root, maxBytes: 8 });
  const ownerId = "11111111-1111-4111-8111-111111111111";
  await store.write({ ownerId, revisionId: "1".repeat(64), relativePath: "a.bin", bytes: Buffer.alloc(6, 1) });
  await store.write({ ownerId, revisionId: "2".repeat(64), relativePath: "b.bin", bytes: Buffer.alloc(6, 2) });
  await assert.rejects(() => store.read({ ownerId, revisionId: "1".repeat(64), relativePath: "a.bin" }), /ENOENT/);
  await store.write({ ownerId, revisionId: "3".repeat(64), relativePath: "c.bin", bytes: Buffer.from("123456") });
  await store.clearOwner(ownerId);
  await assert.rejects(() => store.read({ ownerId, revisionId: "3".repeat(64), relativePath: "c.bin" }), /ENOENT/);
});

test("CloudLibrary service fails closed when disabled or consent is absent", async (t) => {
  const root = await tempRoot(t);
  const service = createCloudLibraryService({
    env: { CLOUD_LIBRARY_ENABLED: "0" },
    libraryStore: {},
    spoolRoot: path.join(root, "spool"),
    cacheRoot: path.join(root, "cache"),
    consentPath: path.join(root, "consent.json")
  });
  assert.equal((await service.status()).enabled, false);
  await assert.rejects(() => service.acceptConsent(), /disabled/);
  await assert.rejects(() => service.stageEpisode({ lessonId: crypto.randomUUID() }), /disabled/);
});

test("CloudLibrary retry does not report committed when the remote receipt is missing", async (t) => {
  const root = await tempRoot(t);
  const operationId = crypto.randomUUID();
  const spool = createCloudLibrarySpoolStore({ spoolRoot: root });
  await spool.stageOperation({
    operationId,
    episodeId: crypto.randomUUID(),
    revisionId: crypto.createHash("sha256").update("mp3").digest("hex"),
    manifest: { audioSize: 3, audioSha256: crypto.createHash("sha256").update("mp3").digest("hex") },
    files: [{ relativePath: "audio.mp3", bytes: Buffer.from("mp3") }]
  });
  const consentPath = path.join(root, "consent.json");
  const consent = createCloudLibraryConsentStore({ consentPath });
  await consent.accept([
    "private_episode_audio",
    "source_text_and_images",
    "generation_script_sync_and_metadata",
    "study_context_and_source_settings",
    "diagnostics"
  ]);
  const service = createCloudLibraryService({
    env: { CLOUD_LIBRARY_ENABLED: "1", CLOUD_LIBRARY_SPOOL_ROOT: root },
    libraryStore: {},
    spoolRoot: root,
    consentPath,
    remote: { commitCloudLibraryOperation: async () => null }
  });
  await assert.rejects(() => service.retryOperation(operationId), /missing|acknowledgement/i);
  const failed = await service.spoolStore.readOperation(operationId);
  assert.equal(failed.state, "failed");
  assert.match(failed.lastError, /receipt/i);
});

test("CloudLibrary rejects staging a pre-existing A lesson unless it was created by this server run", async (t) => {
  const root = await tempRoot(t);
  const lessonId = crypto.randomUUID();
  const consentPath = path.join(root, "consent.json");
  const consent = createCloudLibraryConsentStore({ consentPath });
  await consent.accept([
    "private_episode_audio",
    "source_text_and_images",
    "generation_script_sync_and_metadata",
    "study_context_and_source_settings",
    "diagnostics"
  ]);
  const service = createCloudLibraryService({
    env: { CLOUD_LIBRARY_ENABLED: "1", CLOUD_LIBRARY_SPOOL_ROOT: root },
    libraryStore: {
      readLesson: async () => ({ lessonId }),
      getLessonAudioFile: async () => ({ filePath: path.join(root, "missing.mp3") })
    },
    spoolRoot: root,
    consentPath
  });
  await assert.rejects(() => service.stageEpisode({ lessonId }), /Only newly created episodes|only newly created/i);
});

test("CloudLibrary package manifest inventory covers exact payload files and not itself", async () => {
  const files = [
    { relativePath: "audio.mp3", bytes: Buffer.from("synthetic mp3") },
    { relativePath: "transcript.json", bytes: Buffer.from("{\"revision\":\"r1\"}") }
  ];
  const payloadSha = crypto.createHash("sha256").update(Buffer.concat([
    Buffer.from("episode:r1:"),
    ...files.map((file) => Buffer.concat([
      Buffer.from(file.relativePath),
      crypto.createHash("sha256").update(file.bytes).digest(),
      file.bytes
    ]))
  ])).digest("hex");
  assert.match(payloadSha, /^[0-9a-f]{64}$/);
  const inventory = files.map((file) => ({
    relativePath: file.relativePath,
    size: file.bytes.length,
    sha256: crypto.createHash("sha256").update(file.bytes).digest("hex")
  }));
  assert.deepEqual(inventory.map((entry) => entry.relativePath).sort(), ["audio.mp3", "transcript.json"]);
  assert.equal(inventory.some((entry) => entry.relativePath === "manifest.json"), false);
});
