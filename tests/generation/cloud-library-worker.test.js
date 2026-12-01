"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { syntheticOwner, stageLinkedUpload } = require("./helpers/cloudLibraryOwner");
const { CONSENT_CATEGORIES, sha256Hex } = require("../../server/cloudLibrary/cloudLibraryStore");
const { createCloudLibraryService } = require("../../server/cloudLibrary/cloudLibraryService");
const { createRemote, libraryResponseError } = require("../../server/cloudPublish/remote");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cloud-worker-"));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const remote = syntheticOwner();
  const config = { env: { CLOUD_LIBRARY_ENABLED: "1" }, spoolRoot: path.join(root, "spool"),
    cacheRoot: path.join(root, "cache"), consentPath: path.join(root, "grant.json"), libraryStore: {}, remote };
  const service = createCloudLibraryService(config);
  return { root, remote, service, config };
}

test("CloudLibrary validates live project, owner, categories and acceptance timestamp before ownership", async t => {
  const { service, remote } = await fixture(t);
  let accepts = 0;
  const accept = remote.acceptCloudLibraryConsent;
  remote.acceptCloudLibraryConsent = (...args) => { accepts++; return accept(...args); };
  await assert.rejects(service.acceptConsent(CONSENT_CATEGORIES.slice(1)), /category/);
  assert.equal(accepts, 0);
  await service.acceptConsent(CONSENT_CATEGORIES);
  const id = await remote.getCloudLibraryIdentity();
  const row = await remote.readCloudLibraryConsent();
  for (const change of [{ ownerId: crypto.randomUUID() }, { projectId: "https://other.invalid" }]) {
    remote.getCloudLibraryIdentity = async () => ({ ...id, ...change });
    await assert.rejects(service.prepareEpisodeIntent(crypto.randomUUID()), /match/);
  }
  remote.getCloudLibraryIdentity = async () => id;
  for (const change of [{ categories: [] }, { revoked_at: row.accepted_at }, { user_id: crypto.randomUUID() },
    { accepted_at: "2030-01-01T00:00:00Z" }, { schema_version: 0 }]) {
    remote.readCloudLibraryConsent = async () => ({ ...row, ...change });
    assert.equal(await service.shouldOwnNewEpisode(), false);
  }
  assert.deepEqual(await service.spoolStore.listIncompleteIntents(), []);
});

test("CloudLibrary reconciles offline revoke after restart only in the original owner's project", async t => {
  const { config, remote, service } = await fixture(t);
  await service.acceptConsent(CONSENT_CATEGORIES);
  let revokes = 0;
  const id = await remote.getCloudLibraryIdentity();
  remote.revokeCloudLibraryConsent = async () => { revokes++; return { revoked: true }; };
  remote.getCloudLibraryIdentity = async () => { throw new Error("offline"); };
  await assert.rejects(service.revokeConsent(), /offline/);
  assert.equal((await service.consentStore.read()).pendingRevoke, true);
  const restarted = createCloudLibraryService(config);
  remote.getCloudLibraryIdentity = async () => ({ ...id, projectId: "https://other.invalid" });
  await assert.rejects(restarted.runWorkerOnce(), /original project/);
  await assert.rejects(restarted.acceptConsent(CONSENT_CATEGORIES), /revocation/);
  assert.equal(revokes, 0);
  remote.getCloudLibraryIdentity = async () => id;
  await restarted.runWorkerOnce();
  await restarted.runWorkerOnce();
  assert.equal(revokes, 1);
  assert.equal((await restarted.consentStore.read()).pendingRevoke, false);
  assert.equal(await restarted.shouldOwnNewEpisode(), false);
});

test("CloudLibrary worker recovers stage/link crash, excludes concurrent retry and reconciles lost ACK after backoff", async t => {
  const { remote, config } = await fixture(t);
  let now = Date.now(), entered, release, sends = 0, confirmed = false;
  const uploading = new Promise(resolve => { entered = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  remote.commitCloudLibraryOperation = async (op, read) => {
    sends++;
    assert.equal((await read("audio.mp3")).toString(), "fixture");
    entered();
    await wait;
    confirmed = true;
    throw new Error("lost ACK");
  };
  remote.reconcileCloudLibraryOperation = async () => ({ committed: confirmed });
  config.now = () => now;
  const service = createCloudLibraryService(config);
  await service.acceptConsent(CONSENT_CATEGORIES);
  const lessonId = crypto.randomUUID(), operationId = crypto.randomUUID();
  const binding = await service.prepareEpisodeIntent(lessonId);
  config.libraryStore.getCloudLibraryBinding = async () => binding;
  const args = { episodeId: lessonId, localLessonId: lessonId, operationId, revisionId: sha256Hex("fixture"), binding,
    expectedCatalogRevision: null, expectedSwitchId: null,
    files: [{ relativePath: "audio.mp3", bytes: Buffer.from("fixture") }] };
  await service.spoolStore.stageOperation(args);
  assert.equal((await service.spoolStore.listIncompleteIntents()).length, 1);
  const restarted = createCloudLibraryService(config);
  const run = restarted.runWorkerOnce();
  await uploading;
  try { await assert.rejects(service.retryOperation(operationId), /in progress/); }
  finally { release(); }
  await run;
  assert.deepEqual(await service.spoolStore.listIncompleteIntents(), []);
  let op = await service.spoolStore.readOperation(operationId);
  assert.equal(op.state, "failed");
  const retryAt = Date.parse(op.nextAttemptAt);
  assert.ok(retryAt > now);
  await service.runWorkerOnce();
  assert.equal((await service.spoolStore.readOperation(operationId)).state, "failed");
  now = retryAt;
  await restarted.runWorkerOnce();
  op = await service.spoolStore.readOperation(operationId);
  assert.equal(op.state, "committed");
  assert.equal(sends, 1);
});

test("CloudLibrary offline save preserves its captured intent, but a prior or concurrent revoke fences later saves", async t => {
  const { config, remote, service } = await fixture(t);
  await service.acceptConsent(CONSENT_CATEGORIES);
  const grant = await service.getCreationBinding();
  const otherProcess = createCloudLibraryService(config);
  const offline = async () => { throw new Error("offline"); };
  remote.getCloudLibraryIdentity = offline;
  const id = crypto.randomUUID();
  const result = await service.saveWithEpisodeIntent(id, { binding: grant }, async binding => {
    assert.deepEqual((await service.spoolStore.readIntent(id)).binding, binding);
    return { lessonId: id };
  });
  assert.equal(result.result.lessonId, id);
  assert.equal((await otherProcess.status()).pendingIntentCount, 1);
  let entered, release;
  const revoking = new Promise(resolve => { entered = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  remote.getCloudLibraryIdentity = async () => { entered(); await wait; return grant; };
  const revoke = otherProcess.revokeConsent();
  await revoking;
  const newId = crypto.randomUUID();
  let saved = false;
  const attempted = service.saveWithEpisodeIntent(newId, { binding: grant }, async () => { saved = true; });
  release();
  await revoke;
  await assert.rejects(attempted, /changed during save/);
  assert.equal(saved, false);
  await assert.rejects(service.prepareEpisodeIntent(newId, { binding: grant }), /changed during save/);
  assert.deepEqual((await service.spoolStore.listIncompleteIntents()).map(i => i.lessonId), [id]);
});

test("CloudLibrary protects configured roots, link aliases, foreign cache data and unsafe relative paths", async t => {
  const { root, config, remote, service } = await fixture(t);
  const library = path.join(root, "keep");
  await fs.mkdir(library);
  for (const overrides of [{ protectedRoots: [library], spoolRoot: root }, { protectedRoots: [library], consentPath: path.join(library, "grant") },
    { cacheRoot: config.spoolRoot }, { spoolRoot: "not-absolute" }, { cacheRoot: undefined }]) {
    assert.throws(() => createCloudLibraryService({ ...config, ...overrides }), /protected|disjoint|absolute/);
  }
  const alias = path.join(root, "alias");
  await fs.symlink(library, alias, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => createCloudLibraryService({ ...config, cacheRoot: path.join(alias, "cache") }), /linked/);
  const id = await remote.getCloudLibraryIdentity();
  const key = { ...id, revisionId: "1".repeat(64), bytes: Buffer.from("fixture"), expectedSha256: sha256Hex("fixture"), relativePath: "audio.mp3" };
  await service.cacheStore.write(key);
  const sentinel = path.join(config.cacheRoot, "keep.txt");
  await fs.writeFile(sentinel, "not cache");
  for (const relativePath of ["../escape", "/absolute", "C:\\system", "CON.txt", "a\\b", "part:stream"]) {
    await assert.rejects(service.cacheStore.write({ ...key, relativePath }), /Unsafe/);
  }
  await assert.rejects(service.cacheStore.read({ ...key, projectId: "https://other.invalid" }), /ENOENT/);
  await assert.rejects(service.cacheStore.write({ ...key, expectedSha256: "0".repeat(64) }), /hash mismatch/);
  await service.cacheStore.clearOwner(id.ownerId);
  assert.equal(await fs.readFile(sentinel, "utf8"), "not cache");
});

test("CloudLibrary separates definitely unused reservations from saved or ambiguous pending originals", async t => {
  const { config, service } = await fixture(t);
  await service.acceptConsent(CONSENT_CATEGORIES);
  const opts = { binding: await service.getCreationBinding() };
  const unmaterialized = crypto.randomUUID(), ambiguous = crypto.randomUUID(), saved = crypto.randomUUID();
  config.libraryStore.isCloudLibrarySaveAbsent = async id => id !== ambiguous;
  for (const id of [unmaterialized, ambiguous]) {
    await assert.rejects(service.saveWithEpisodeIntent(id, opts, async () => {
      // Even if no files exist yet, a live writer's reservation blocks export.
      assert.ok((await service.spoolStore.listIncompleteIntents()).some(i => i.lessonId === id));
      throw new Error("failed to publish");
    }), /failed to publish/);
  }
  await service.saveWithEpisodeIntent(saved, opts, async () => true);
  const restarted = createCloudLibraryService(config);
  assert.deepEqual((await restarted.spoolStore.listIncompleteIntents()).map(i => i.lessonId).sort(), [ambiguous, saved].sort());
  assert.equal((await restarted.spoolStore.readIntent(unmaterialized)).lessonId, unmaterialized);
});

test("CloudLibrary delayed A→B→A edit becomes terminal without upload; rollback replay uses its original receipt", async t => {
  const { config, remote, service } = await fixture(t);
  await service.acceptConsent(CONSENT_CATEGORIES);
  const binding = await service.getCreationBinding();
  const base = "1".repeat(64), target = "2".repeat(64);
  const firstSwitch = crypto.randomUUID();
  let active = base, switchId = firstSwitch, rollbacks = 0, committedId, uploads = 0;
  remote.readCloudLibraryCatalogPointer = async () => ({ active_revision: active, switch_id: switchId });
  remote.reconcileCloudLibraryOperation = async op => ({ committed: op.operationId === committedId });
  remote.commitCloudLibraryOperation = async () => { uploads++; return { committed: true }; };
  remote.rollbackCloudLibraryOperation = async op => {
    rollbacks++; committedId = op.operationId; active = op.revisionId; throw new Error("lost ACK");
  };
  const args = { operationId: crypto.randomUUID(), episodeId: crypto.randomUUID(), expectedCatalogRevision: base, expectedSwitchId: firstSwitch,
    revisionId: target, binding, files: [{ relativePath: "audio.mp3", bytes: Buffer.from("keep") }] };
  await stageLinkedUpload(service.spoolStore, args);
  switchId = crypto.randomUUID(); // Another writer switched away and back to the same content.
  await service.runWorkerOnce();
  assert.equal((await service.spoolStore.readOperation(args.operationId)).state, "conflict");
  await assert.rejects(service.retryOperation(args.operationId), /revision conflict/);
  await service.runWorkerOnce();
  assert.equal(uploads, 0);
  assert.equal((await service.spoolStore.readFile(args.operationId, "audio.mp3")).toString(), "keep");
  const rollback = { episodeId: crypto.randomUUID(), operationId: crypto.randomUUID(), expectedCatalogRevision: active,
    expectedSwitchId: switchId, revisionId: target, manifestSha256: sha256Hex("fixture"), binding };
  await assert.rejects(service.executeRollback(rollback), /lost ACK/);
  const restarted = createCloudLibraryService(config);
  await assert.rejects(restarted.executeRollback({ ...rollback, expectedSwitchId: firstSwitch }), /conflicts/);
  const op = await restarted.executeRollback(rollback);
  assert.equal(op.state, "committed");
  assert.equal(op.isRollback, true);
  assert.equal(rollbacks, 1);
});

test("CloudLibrary rejects incomplete pointer pairs and never links an intent from another switch", async t => {
  const { config, service, remote } = await fixture(t);
  await service.acceptConsent(CONSENT_CATEGORIES);
  const lessonId = crypto.randomUUID(), episodeId = crypto.randomUUID(), base = sha256Hex("base"), first = crypto.randomUUID();
  for (const fields of [{ expectedCatalogRevision: base }, { expectedSwitchId: first }, { expectedSwitchId: null },
    { expectedCatalogRevision: base, expectedSwitchId: "not-an-id" }, { expectedCatalogRevision: [base], expectedSwitchId: first }]) {
    await assert.rejects(service.prepareEpisodeIntent(lessonId, fields), /catalog pointer/);
  }
  const binding = await service.prepareEpisodeIntent(lessonId, { episodeId, expectedCatalogRevision: base, expectedSwitchId: first });
  config.libraryStore.getCloudLibraryBinding = async () => binding;
  const operationId = crypto.randomUUID(), second = crypto.randomUUID();
  let receipts = 0, uploads = 0;
  remote.reconcileCloudLibraryOperation = async () => { receipts++; return { committed: false }; };
  remote.readCloudLibraryCatalogPointer = async () => ({ active_revision: base, switch_id: second });
  remote.commitCloudLibraryOperation = async () => { uploads++; return { committed: true }; };
  await service.spoolStore.stageOperation({ operationId, episodeId, localLessonId: lessonId, expectedCatalogRevision: base,
    expectedSwitchId: second, revisionId: sha256Hex("new"), binding, files: [] });
  await service.runWorkerOnce();
  assert.equal((await service.spoolStore.readOperation(operationId)).state, "staged");
  await assert.rejects(service.stageEpisode({ lessonId }), /conflicting operations/);
  await service.spoolStore.writeIntent({ ...await service.spoolStore.readIntent(lessonId), operationId });
  await assert.rejects(service.stageEpisode({ lessonId }), /conflicts with operation/);
  assert.equal((await service.spoolStore.listIncompleteIntents())[0].corrupt, true);
  await service.runWorkerOnce();
  await assert.rejects(service.retryOperation(operationId), /save intent does not authorize/);
  await assert.rejects(service.reconcileOperation(operationId), /save intent does not authorize/);
  assert.equal(receipts, 0);
  assert.equal(uploads, 0);
});

test("CloudLibrary classifies a late SQL CAS loss as terminal, not auth, quota or outage", async t => {
  const { remote, service } = await fixture(t);
  await service.acceptConsent(CONSENT_CATEGORIES);
  const binding = await service.getCreationBinding();
  const message = "LIBRARY_CATALOG_STALE";
  for (const [status, code, bodyMessage, state, lastError] of [
    [409, "PT409", message, "conflict", /base changed/],
    [409, "40001", message, "failed", /sync pending/],
    [504, "PT409", message, "failed", /unavailable/],
    [403, "42501", "LIBRARY_CONSENT_REQUIRED", "failed", /authorization/],
    [507, "storage_limit", "full", "failed", /quota/],
    [503, "unavailable", "offline", "failed", /unavailable/],
    [409, "PT409", "LIBRARY_OPERATION_CONFLICT", "conflict", /Immutable data/],
    [409, "PT409", "LIBRARY_REVISION_CONFLICT", "conflict", /Immutable data/],
    [409, "PT409", "UNRELATED", "failed", /sync pending/]
  ]) {
    const operationId = crypto.randomUUID();
    await stageLinkedUpload(service.spoolStore, { operationId, episodeId: crypto.randomUUID(), binding, expectedCatalogRevision: null,
      expectedSwitchId: null, revisionId: sha256Hex("content"), files: [] });
    remote.commitCloudLibraryOperation = async () => {
      throw libraryResponseError({ status, json: () => ({ code, message: bodyMessage }) }, true) ||
        Object.assign(new Error("HTTP failure"), { code: "PUBLISH_HTTP" });
    };
    await assert.rejects(service.retryOperation(operationId));
    const op = await service.spoolStore.readOperation(operationId);
    assert.equal(op.state, state);
    assert.match(op.lastError, lastError);
    assert.equal(op.nextAttemptAt === null, state === "conflict");
  }
});

test("remote rollback rejects an ABA before reading objects and returns an exact prior receipt before reading the pointer", async () => {
  const projectId = "https://synthetic.supabase.co", ownerId = crypto.randomUUID();
  const binding = { projectId, ownerId, acceptedAt: "2026-01-02T03:04:05Z" };
  const op = { operationId: crypto.randomUUID(), episodeId: crypto.randomUUID(), binding, isRollback: true,
    expectedCatalogRevision: sha256Hex("A"), expectedSwitchId: crypto.randomUUID(), revisionId: sha256Hex("B"), manifestSha256: sha256Hex("manifest") };
  let sealed = false, pointerReads = 0, objectRequests = 0;
  const remote = createRemote({ url: projectId, publishableKey: "sb_publishable_synthetic", fetchImpl: async target => {
    const url = new URL(target);
    switch (url.pathname) {
      case "/auth/v1/token": return Response.json({ user: { id: ownerId }, access_token: "mock", refresh_token: "mock" });
      case "/rest/v1/app_owner": return Response.json([{ user_id: ownerId }]);
      case "/rest/v1/library_consents": return Response.json([{ accepted_at: binding.acceptedAt, revoked_at: null }]);
      case "/rest/v1/library_catalog":
        pointerReads++;
        assert.equal(url.searchParams.get("select"), "active_revision,switch_id");
        return Response.json([{ active_revision: op.expectedCatalogRevision, switch_id: crypto.randomUUID() }]);
      case "/rest/v1/library_operations": return Response.json(sealed ? [{
        state: "committed", episode_id: op.episodeId, expected_revision: op.revisionId, expected_catalog_revision: op.expectedCatalogRevision,
        expected_switch_id: op.expectedSwitchId, manifest_sha256: op.manifestSha256, is_rollback: true, consent_accepted_at: binding.acceptedAt
      }] : []);
      default: objectRequests++; throw new Error("Unexpected request");
    }
  } });
  await remote.signIn("synthetic@example.invalid", "synthetic");
  await assert.rejects(remote.rollbackCloudLibraryOperation(op), { code: "CLOUD_LIBRARY_CONFLICT" });
  sealed = true;
  assert.equal((await remote.rollbackCloudLibraryOperation(op)).committed, true);
  await assert.rejects(remote.rollbackCloudLibraryOperation({ ...op, expectedSwitchId: crypto.randomUUID() }), { code: "PUBLISH_PRECONDITION" });
  assert.equal(pointerReads, 1);
  assert.equal(objectRequests, 0);
});
