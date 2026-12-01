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
const { syntheticOwner, stageLinkedUpload } = require("./helpers/cloudLibraryOwner");
const { CONSENT_CATEGORIES, sha256Hex } = require("../../server/cloudLibrary/cloudLibraryStore");
const spoolBinding = { ownerId: "11111111-1111-4111-8111-111111111111", projectId: "https://synthetic.invalid",
  consentId: crypto.randomUUID(), acceptedAt: "2026-01-02T03:04:05Z" };

async function tempRoot(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "cloudLibrary-test-"));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  return root;
}

test("CloudLibrary consent is versioned and revocation fails closed", async (t) => {
  const root = await tempRoot(t);
  const store = createCloudLibraryConsentStore({ consentPath: path.join(root, "consent.json") });
  assert.equal(await store.isAccepted(), false);
  const identity = await syntheticOwner().getCloudLibraryIdentity();
  const grant = await store.accept([
    "private_episode_audio",
    "source_text_and_images",
    "generation_script_sync_and_metadata",
    "study_context_and_source_settings",
    "diagnostics"
  ], identity, new Date().toISOString());
  assert.equal(await store.isAccepted(grant), true);
  await store.revoke();
  assert.equal(await store.isAccepted(grant), false);
});

test("CloudLibrary spool stages exact files, verifies hashes and is idempotent", async (t) => {
  const root = await tempRoot(t);
  const store = createCloudLibrarySpoolStore({ spoolRoot: root });
  const operationId = crypto.randomUUID();
  const bytes = Buffer.from("synthetic mp3");
  const first = await store.stageOperation({
    expectedCatalogRevision: null, expectedSwitchId: null,
    binding: spoolBinding,
    operationId,
    episodeId: crypto.randomUUID(),
    revisionId: crypto.createHash("sha256").update(bytes).digest("hex"),
    manifest: { schemaVersion: 1 },
    files: [{ relativePath: "audio.mp3", bytes }]
  });
  const second = await store.stageOperation({
    expectedCatalogRevision: null, expectedSwitchId: null,
    binding: spoolBinding,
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
    expectedCatalogRevision: null, expectedSwitchId: null,
    binding: spoolBinding,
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
  const operation = { operationId: crypto.randomUUID(), episodeId: crypto.randomUUID(), binding: spoolBinding,
    expectedCatalogRevision: null, expectedSwitchId: null,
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
  const key = (n) => ({ ownerId, projectId: "https://synthetic.invalid", revisionId: String(n).repeat(64),
    relativePath: "audio.mp3", bytes: Buffer.alloc(6, n), expectedSha256: sha256Hex(Buffer.alloc(6, n)) });
  await store.write(key(1));
  await store.write(key(2));
  await assert.rejects(() => store.read(key(1)), /ENOENT/);
  await store.write(key(3));
  await store.clearOwner(ownerId);
  await assert.rejects(() => store.read(key(3)), /ENOENT/);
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
      ...syntheticOwner(),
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
  const remote = { ...syntheticOwner(), commitCloudLibraryOperation: async () => null };
  const service = createCloudLibraryService({ env: { CLOUD_LIBRARY_ENABLED: "1" },
    spoolRoot: path.join(root, "spool"), cacheRoot: path.join(root, "cache"), consentPath: path.join(root, "grant.json"), remote });
  await service.acceptConsent(CONSENT_CATEGORIES);
  const spool = service.spoolStore;
  await stageLinkedUpload(spool, {
    expectedCatalogRevision: null, expectedSwitchId: null,
    operationId,
    binding: await service.requireLiveBinding(),
    episodeId: crypto.randomUUID(),
    revisionId: crypto.createHash("sha256").update("mp3").digest("hex"),
    manifest: { audioSize: 3, audioSha256: crypto.createHash("sha256").update("mp3").digest("hex") },
    files: [{ relativePath: "audio.mp3", bytes: Buffer.from("mp3") }]
  });
  await assert.rejects(() => service.retryOperation(operationId), /missing|acknowledgement/i);
  const failed = await service.spoolStore.readOperation(operationId);
  assert.equal(failed.state, "failed");
  assert.match(failed.lastError, /receipt/i);
});

test("CloudLibrary rejects staging an existing local-only lesson even after consent", async (t) => {
  const root = await tempRoot(t);
  const lessonId = crypto.randomUUID();
  const service = createCloudLibraryService({
    env: { CLOUD_LIBRARY_ENABLED: "1", CLOUD_LIBRARY_SPOOL_ROOT: root },
    libraryStore: {
      isCloudLibraryOwned: async () => false,
      readLesson: async () => ({ lessonId }),
      getLessonAudioFile: async () => ({ filePath: path.join(root, "missing.mp3") })
    },
    spoolRoot: path.join(root, "spool"),
    cacheRoot: path.join(root, "cache"),
    consentPath: path.join(root, "grant.json"),
    remote: syntheticOwner()
  });
  await service.acceptConsent(CONSENT_CATEGORIES);
  await assert.rejects(() => service.stageEpisode({ lessonId }), /Only newly created episodes|only newly created/i);
});

test("CloudLibrary snapshots the writer's exact originals and independently checks playable MP3 timings", async (t) => {
  const root = await tempRoot(t);
  const { parseCloudLibraryPackage } = require("../../server/cloudLibrary/cloudLibraryPackage");
  const libraryRoot = path.join(root, "library");
  const libraryStore = require("../../server/generation/libraryStore").createLibraryStore({ libraryRoot });
  const audio = require("node:child_process").execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i",
    "sine=frequency=440:duration=1", "-codec:a", "libmp3lame", "-f", "mp3", "pipe:1"]);
  const episode = { format: "podcast_drill", episode_type: "active_production_drill", title: "Synthetic",
    sections: [{ steps: [{ id: "a", role: "speaker_female_ja", text: "こんにちは" }] }] };
  const sourceInputs = { input: { text: "synthetic input", images: [
    { mimeType: "image/png", dataUrl: "data:image/png;base64,AAE=" },
    { mimeType: "image/jpeg", dataUrl: "data:image/jpeg;base64,AwQ=" }
  ] }, practiceFormat: "auto", practiceLength: "short", studySelection: { lessonNumber: 1, topicIds: ["a"] } };
  const input = { storageKind: "episode_real_package", formatVersion: "episode_v1", episodeType: "podcast_drill",
    generationResult: { episode }, settings: { practiceLength: "short" }, validationMeta: { displayTitle: "Synthetic title" },
    diagnostics: { generationMode: "mock", mp3DurationMs: 999999 }, scriptText: "Synthetic\r\nscript",
    study: { schemaVersion: 1, course: require("../../server/minnaCatalog").CATALOG_COURSE_ID, catalogVersion: "synthetic",
      intent: "current_lesson", lessonNumber: 1, currentTopicIds: ["mn-1-synthetic"], reviewTopicIds: [],
      coverage: { basis: "requested", verified: false } },
    audioBuffer: audio, requestId: "synthetic-request", sourceInputs, sync: { durationMs: 1000,
      instances: [{ sourceStepId: "a", startMs: 0, speechEndMs: 800, endMs: 1000 }] } };
  const service = createCloudLibraryService({
    env: { CLOUD_LIBRARY_ENABLED: "1" }, libraryStore, remote: require("./helpers/cloudLibraryOwner").syntheticOwner(),
    spoolRoot: path.join(root, "spool"), cacheRoot: path.join(root, "cache"),
    consentPath: path.join(root, "consent.json")
  });
  await service.acceptConsent(require("../../server/cloudLibrary/cloudLibraryStore").CONSENT_CATEGORIES);
  async function save(overrides) {
    const lessonId = crypto.randomUUID();
    const binding = await service.prepareEpisodeIntent(lessonId);
    await libraryStore.saveLessonPackage({ ...input, ...overrides }, { lessonId, cloudLibraryOwned: true, cloudLibraryBinding: binding });
    return lessonId;
  }
  const lessonId = await save();
  const dir = path.join(libraryRoot, lessonId);
  await fsp.writeFile(path.join(dir, "raw-provider.log"), "synthetic sentinel");
  await fsp.writeFile(path.join(dir, "source-inputs", "image-999.png"), "unreferenced");
  for (const name of ["generation-result.json", "source-inputs/manifest.json"]) {
    const file = path.join(dir, name);
    await fsp.writeFile(file, `\r\n${JSON.stringify(JSON.parse(await fsp.readFile(file)))}\r\n`);
  }
  const first = await service.stageEpisode({ lessonId });
  const read = (name) => service.spoolStore.readFile(first.operationId, name);
  const manifest = JSON.parse(await read("manifest.json"));
  assert.equal(manifest.audioSize, audio.length);
  const hash = buf => crypto.createHash("sha256").update(buf).digest("hex");
  assert.equal(manifest.audioSha256, hash(audio));
  assert.ok(Math.abs(manifest.durationSec - 1) < 0.1);
  assert.equal(manifest.goal, "speak");
  assert.equal(manifest.title, "Synthetic title");
  assert.deepEqual(manifest.requestedTopicIds, ["mn-1-synthetic"]);
  assert.equal(JSON.parse(await read("transcript.json")).revision, first.revisionId);
  const originals = ["generation-result.json", "audio.mp3", "sync.json", "script.txt", "metadata.json", "settings.json",
    "diagnostics.json", "validation-meta.json", "study.json", "source-inputs/manifest.json",
    "source-inputs/image-001.png", "source-inputs/image-002.jpg"].sort();
  assert.deepEqual(manifest.files.map(f => f.relativePath).sort(), [...originals, "transcript.json"].sort());
  const inventory = [];
  const files = new Map();
  for (const name of originals) {
    const original = await fsp.readFile(path.join(dir, name));
    inventory.push([name, hash(original)]);
    files.set(name, await read(name));
    assert.deepEqual(files.get(name), original);
  }
  assert.equal(first.revisionId, hash(JSON.stringify([1, lessonId, inventory])));
  const canonical = parseCloudLibraryPackage(lessonId, files);
  assert.deepEqual(canonical.sourceInputs, await libraryStore.readLessonSourceInputs(lessonId));
  const local = await libraryStore.readLesson(lessonId);
  for (const [key, value] of Object.entries(canonical.record)) assert.deepEqual(value, local[key]);
  for (const entry of manifest.files) {
    const bytes = await read(entry.relativePath);
    assert.equal(entry.size, bytes.length);
    assert.equal(entry.sha256, hash(bytes));
  }
  await fsp.writeFile(path.join(dir, "script.txt"), "subsequent edit");
  assert.equal((await service.stageEpisode({ lessonId })).operationId, first.operationId);
  assert.equal((await read("script.txt")).toString(), input.scriptText);

  await t.test("snapshot pins the active package directory without supplementing it from initial", async () => {
    const { lessonId: localId } = await libraryStore.saveLessonPackage(input);
    await libraryStore.replaceLessonPackage(localId, { ...input, scriptText: "replacement", sourceInputs: null, study: null });
    const pinned = await libraryStore.readCloudLibraryOriginals(localId);
    assert.equal(pinned.get("script.txt").toString(), "replacement");
    const parsed = parseCloudLibraryPackage(localId, pinned);
    assert.equal(parsed.sourceInputs, null);
    assert.equal(parsed.record.study, null);
    await libraryStore.restorePreviousLessonVersion(localId);
    assert.equal(pinned.get("script.txt").toString(), "replacement");
    assert.equal((await libraryStore.readCloudLibraryOriginals(localId)).get("script.txt").toString(), input.scriptText);
  });

  await t.test("rejects malformed, stale, incomplete and unsafe originals before staging", async () => {
    const failures = [
      ["audio.mp3", Buffer.from("not an mp3")],
      ["sync.json", JSON.stringify({ durationMs: 12000, instances: [{ sourceStepId: "a", startMs: 0, endMs: 12000 }] })],
      ["generation-result.json", "{}"],
      ["source-inputs/image-002.jpg", null],
      ["source-inputs/manifest.json", null],
      ["source-inputs/manifest.json", JSON.stringify({ ...JSON.parse(files.get("source-inputs/manifest.json")),
        input: { text: "", images: [{ fileName: "../script.txt", mimeType: "image/png", byteLength: 2 }] } })],
      ["diagnostics.json", '{"durationReview":{"apiKey":"synthetic sentinel"}}'],
      ["settings.json", '{"extra":"synthetic sentinel"}']
    ];
    for (const [name, content] of failures) {
      const id = await save();
      const file = path.join(libraryRoot, id, name);
      if (content === null) await fsp.unlink(file);
      else await fsp.writeFile(file, content);
      await assert.rejects(service.stageEpisode({ lessonId: id }), e => !e.message.includes("synthetic sentinel"));
    }
    assert.equal((await service.listOperations()).length, 1);
  });
});
