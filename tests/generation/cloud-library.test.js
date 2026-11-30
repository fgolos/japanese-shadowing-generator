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
  assert.deepEqual(await store.listOperations(), []);
});

test("CloudLibrary publishes one complete spool record on concurrent staging", async (t) => {
  const root = await tempRoot(t);
  const store = createCloudLibrarySpoolStore({ spoolRoot: root });
  const bytes = Buffer.from("source");
  const operation = { operationId: crypto.randomUUID(), episodeId: crypto.randomUUID(),
    revisionId: crypto.createHash("sha256").update(bytes).digest("hex"),
    files: [{ relativePath: "source-inputs/text.json", bytes }] };
  await Promise.all([store.stageOperation(operation), store.stageOperation(operation)]);
  const restarted = createCloudLibrarySpoolStore({ spoolRoot: root });
  assert.equal((await restarted.listOperations()).length, 1);
  assert.deepEqual(await restarted.readFile(operation.operationId, operation.files[0].relativePath), bytes);
  await assert.rejects(() => restarted.stageOperation({ ...operation, files: [] }), /conflict/i);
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

  await t.test("CloudLibrary stops local transfers before trying to revoke remotely while offline", async (t) => {
    const root = await tempRoot(t);
    const config = { env: { CLOUD_LIBRARY_ENABLED: "1" }, spoolRoot: path.join(root, "spool"),
      cacheRoot: path.join(root, "cache"), consentPath: path.join(root, "consent.json") };
    const categories = require("../../server/cloudLibrary/cloudLibraryStore").CONSENT_CATEGORIES;
    const offline = createCloudLibraryService(config);
    await assert.rejects(offline.acceptConsent(categories), /owner session/);
    const service = createCloudLibraryService({ ...config, remote: {
      acceptCloudLibraryConsent: async () => {},
      revokeCloudLibraryConsent: async () => {
        assert.equal(await offline.shouldOwnNewEpisode(), false);
        throw new Error("offline");
      }
    } });
    await service.acceptConsent(categories);
    assert.equal(await service.shouldOwnNewEpisode(), true);
    await assert.rejects(service.revokeConsent(), /offline/);
    await assert.rejects(offline.retryOperation(crypto.randomUUID()), /consent/);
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

test("CloudLibrary rejects staging an existing local-only lesson even after consent", async (t) => {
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
      isCloudLibraryOwned: async () => false,
      readLesson: async () => ({ lessonId }),
      getLessonAudioFile: async () => ({ filePath: path.join(root, "missing.mp3") })
    },
    spoolRoot: root,
    consentPath
  });
  await assert.rejects(() => service.stageEpisode({ lessonId }), /Only newly created episodes|only newly created/i);
});

test("CloudLibrary stages real audio metadata and distinguishes edits with unchanged audio", async (t) => {
  const root = await tempRoot(t);
  const lessonId = crypto.randomUUID();
  const filePath = path.join(root, "fixture.mp3");
  require("node:child_process").execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i",
    "sine=frequency=440:duration=1", "-codec:a", "libmp3lame", filePath]);
  const audio = await fsp.readFile(filePath);
  const record = { storageKind: "episode_real_package", title: "Synthetic lesson", metadata: { durationSec: 1, goal: "reading" } };
  const service = createCloudLibraryService({
    env: { CLOUD_LIBRARY_ENABLED: "1" },
    spoolRoot: path.join(root, "spool"), cacheRoot: path.join(root, "cache"),
    libraryStore: {
      isCloudLibraryOwned: async id => id === lessonId,
      readLesson: async () => record,
      getLessonAudioFile: async () => ({ filePath }),
      readLessonTranscript: async () => ({ episode: { sections: [{ steps: [{ id: "a", text: "こんにちは" }] }] },
        sync: { durationMs: 1000, instances: [{ sourceStepId: "a", startMs: 0, speechEndMs: 800, endMs: 1000 }] } })
    }
  });

  await t.test("CloudLibrary never stages a playable package without its required transcript", async (t) => {
    const root = await tempRoot(t);
    const filePath = path.join(root, "fixture.mp3");
    await fsp.writeFile(filePath, "fixture");
    const lessonId = crypto.randomUUID();
    const service = createCloudLibraryService({
      env: { CLOUD_LIBRARY_ENABLED: "1" }, spoolRoot: path.join(root, "spool"), cacheRoot: path.join(root, "cache"),
      libraryStore: { isCloudLibraryOwned: async () => true, readLesson: async () => ({}),
        getLessonAudioFile: async () => ({ filePath }),
        readLessonTranscript: async () => { throw new Error("Unreadable transcript"); } }
    });
    await service.consentStore.accept(require("../../server/cloudLibrary/cloudLibraryStore").CONSENT_CATEGORIES);
    await assert.rejects(service.stageEpisode({ lessonId }), /transcript/i);
    assert.deepEqual(await service.listOperations(), []);
  });
  await service.consentStore.accept(require("../../server/cloudLibrary/cloudLibraryStore").CONSENT_CATEGORIES);
  const first = await service.stageEpisode({ lessonId });
  const read = (name) => service.spoolStore.readFile(first.operationId, name);
  const manifest = JSON.parse(await read("manifest.json"));
  assert.equal(manifest.audioSize, audio.length);
  assert.equal(manifest.audioSha256, crypto.createHash("sha256").update(audio).digest("hex"));
  assert.equal(manifest.durationSec, 1);
  assert.equal(manifest.goal, "reading");
  assert.equal(JSON.parse(await read("transcript.json")).revision, first.revisionId);
  assert.deepEqual(manifest.files.map(f => f.relativePath).sort(),
    first.files.map(f => f.relativePath).filter(name => name !== "manifest.json").sort());
  for (const entry of manifest.files) {
    const bytes = await read(entry.relativePath);
    assert.equal(entry.size, bytes.length);
    assert.equal(entry.sha256, crypto.createHash("sha256").update(bytes).digest("hex"));
  }
  assert.equal((await service.stageEpisode({ lessonId })).operationId, first.operationId);
  record.metadata.goal = "speaking";
  assert.notEqual((await service.stageEpisode({ lessonId })).revisionId, first.revisionId);
});
