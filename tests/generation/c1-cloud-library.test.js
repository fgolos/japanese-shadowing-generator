"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const {
  createC1ConsentStore,
  createC1SpoolStore,
  createC1CacheStore
} = require("../../server/cloudLibrary/c1Store");
const { createC1Service } = require("../../server/cloudLibrary/c1Service");

async function tempRoot(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "c1-test-"));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  return root;
}

test("C1 consent is versioned and revocation fails closed", async (t) => {
  const root = await tempRoot(t);
  const store = createC1ConsentStore({ consentPath: path.join(root, "consent.json") });
  assert.equal(await store.isAccepted(), false);
  await store.accept();
  assert.equal(await store.isAccepted(), true);
  await store.revoke();
  assert.equal(await store.isAccepted(), false);
});

test("C1 spool stages exact files, verifies hashes and is idempotent", async (t) => {
  const root = await tempRoot(t);
  const store = createC1SpoolStore({ spoolRoot: root });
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

test("C1 spool rejects unsafe paths", async (t) => {
  const root = await tempRoot(t);
  const store = createC1SpoolStore({ spoolRoot: root });
  await assert.rejects(() => store.stageOperation({
    operationId: crypto.randomUUID(),
    episodeId: crypto.randomUUID(),
    revisionId: crypto.createHash("sha256").update("x").digest("hex"),
    files: [{ relativePath: "../escape.txt", bytes: Buffer.from("no") }]
  }), /Unsafe C1 spool/);
});

test("C1 cache evicts oldest bytes and sign-out clears owner", async (t) => {
  const root = await tempRoot(t);
  const store = createC1CacheStore({ cacheRoot: root, maxBytes: 8 });
  await store.write({ ownerId: "owner", revisionId: "r1", relativePath: "a.bin", bytes: Buffer.alloc(6, 1) });
  await store.write({ ownerId: "owner", revisionId: "r2", relativePath: "b.bin", bytes: Buffer.alloc(6, 2) });
  await assert.rejects(() => store.read({ ownerId: "owner", revisionId: "r1", relativePath: "a.bin" }), /ENOENT/);
  await store.write({ ownerId: "owner", revisionId: "r3", relativePath: "c.bin", bytes: Buffer.from("123456") });
  await store.clearOwner("owner");
  await assert.rejects(() => store.read({ ownerId: "owner", revisionId: "r3", relativePath: "c.bin" }), /ENOENT/);
});

test("C1 service fails closed when disabled or consent is absent", async (t) => {
  const root = await tempRoot(t);
  const service = createC1Service({
    env: { C1_CLOUD_LIBRARY_ENABLED: "0" },
    libraryStore: {},
    spoolRoot: path.join(root, "spool"),
    cacheRoot: path.join(root, "cache"),
    consentPath: path.join(root, "consent.json")
  });
  assert.equal((await service.status()).enabled, false);
  await assert.rejects(() => service.acceptConsent(), /disabled/);
  await assert.rejects(() => service.stageEpisode({ lessonId: crypto.randomUUID() }), /disabled/);
});
