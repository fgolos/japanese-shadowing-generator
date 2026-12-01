"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { recoverySource, libraryFence, exportLibrary, verifyLibraryExport, restoreLibrary, inspectLibraryReceipt } = require("../../server/cloudLibrary/recovery");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { createCloudLibraryService } = require("../../server/cloudLibrary/cloudLibraryService");
const { createCloudLibrarySpoolStore, CONSENT_CATEGORIES } = require("../../server/cloudLibrary/cloudLibraryStore");
const { syntheticOwner } = require("./helpers/cloudLibraryOwner");
const { createCanonicalDesktop } = require("../../server/cloudLibrary/canonicalDesktop");
const { createCloudLibraryRoutes } = require("../../server/cloudLibrary/cloudLibraryRoutes");

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const revisionRows = (ownerId, episodeId, objects) => [...objects].map(([revision, files]) => ({
  owner_id: ownerId, episode_id: episodeId, revision, manifest_sha256: hash(files.get("manifest.json"))
}));

test("full recovery fence independently pins invisible history and validates every listed owner and pointer", async () => {
  const remote = syntheticOwner(), { ownerId } = await remote.getCloudLibraryIdentity();
  const episodeId = randomUUID(), a = "a".repeat(64), b = "b".repeat(64), c = "c".repeat(64);
  const rows = [a,b,c].map(revision => ({ owner_id: ownerId, episode_id: episodeId, revision, manifest_sha256: hash(revision) }));
  const pointer = { episode_id: episodeId, owner_id: ownerId, switch_id: randomUUID(), listener_visible: true,
    active_revision: c, previous_revision: b, manifest_sha256: hash(c) };
  const source = recoverySource({ ...remote, listCloudLibraryCatalog: async () => [pointer], listCloudLibraryRevisions: async () => rows },
    { listIncompleteIntents: async () => [], listOperations: async () => [] }, []);
  const first = await libraryFence(source);
  assert.deepEqual(first.revisions.map(r => r.revision), [a,b,c]);
  rows[0].manifest_sha256 = hash("different retained package");
  assert.notDeepEqual(await libraryFence(source), first);
  rows[0].owner_id = randomUUID();
  await assert.rejects(libraryFence(source), /owner/);
  rows.shift();
  assert.deepEqual((await libraryFence(source)).revisions.map(r => r.revision), [b,c]);
  rows.push(rows[1]);
  await assert.rejects(libraryFence(source), /Unresolved/);
  rows.splice(0, 1);
  rows.pop();
  await assert.rejects(libraryFence(source), /Unresolved/);
});

test("pending descriptors distinguish empty rollback inventories and reject corrupt spool records explicitly", async () => {
  const remote = syntheticOwner();
  const binding = { ...await remote.getCloudLibraryIdentity(), consentId: randomUUID(), acceptedAt: new Date().toISOString() };
  const episodeId = randomUUID();
  const rollback = { schemaVersion: 1, operationId: randomUUID(), episodeId, localLessonId: episodeId,
    binding, expectedCatalogRevision: "b".repeat(64), expectedSwitchId: randomUUID(), revisionId: "a".repeat(64),
    manifestSha256: "c".repeat(64), files: [], manifest: {}, isRollback: true, state: "staged" };
  let op = rollback;
  const source = recoverySource(remote, { listIncompleteIntents: async () => [], listOperations: async () => [op] }, []);
  const [pending] = await source.pending();
  assert.equal(pending.kind, "rollback");
  assert.equal(pending.manifestSha256, rollback.manifestSha256);
  const committedAt = new Date().toISOString();
  let probes = 0;
  remote.readCloudLibraryConsent = async () => ({ revoked_at: null, accepted_at: binding.acceptedAt });
  remote.reconcileCloudLibraryOperation = async candidate => {
    assert.deepEqual(candidate, rollback);
    probes++;
    return { committed: true, committedAt };
  };
  assert.equal((await source.pending())[0].receiptAt, committedAt, "staged is not proof the backend has no receipt");
  remote.readCloudLibraryConsent = async () => ({ revoked_at: committedAt, accepted_at: binding.acceptedAt });
  assert.equal((await source.pending())[0].receiptAt, null);
  assert.equal(probes, 1, "a revoked grant cannot look up receipts");
  for (const patch of [{ isRollback: undefined }, { isRollback: "yes" }, { expectedSwitchId: undefined },
    { expectedSwitchId: null }, { expectedCatalogRevision: null }, { expectedCatalogRevision: rollback.revisionId },
    { binding: { ...binding, consentId: null } }, { binding: { ...binding, acceptedAt: "never" } },
    { binding: { ...binding, ownerId: randomUUID() } }, { manifestSha256: ["bad"] }, { files: [{ relativePath: "audio.mp3" }] },
    { state: "corrupt" }, { localLessonId: "../other" }]) {
    op = { ...rollback, ...patch };
    await assert.rejects(source.pending(), /Invalid pending operation; stop the worker/);
  }
  op = { corrupt: true, state: "corrupt" };
  await assert.rejects(source.pending(), /inspect the spool/);
});

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cloud-recovery-"));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const libraryRoot = path.join(root, "library"), spoolRoot = path.join(root, "spool");
  const libraryStore = createLibraryStore({ libraryRoot });
  const remote = syntheticOwner(), episodeId = randomUUID();
  const { ownerId } = await remote.getCloudLibraryIdentity();
  const service = createCloudLibraryService({ env: { CLOUD_LIBRARY_ENABLED: "1" }, libraryStore, remote,
    spoolRoot, cacheRoot: path.join(root, "cache"), consentPath: path.join(root, "consent.json") });
  await service.acceptConsent(CONSENT_CATEGORIES);
  const audio = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
    "-codec:a", "libmp3lame", "-f", "mp3", "pipe:1"]);
  async function stage(title, previousRevision = null, expectedSwitchId = previousRevision && randomUUID()) {
    const lessonId = previousRevision ? randomUUID() : episodeId;
    const binding = await service.prepareEpisodeIntent(lessonId, { episodeId, expectedCatalogRevision: previousRevision, expectedSwitchId });
    await libraryStore.saveLessonPackage({
      storageKind: "episode_real_package", formatVersion: "episode_v1", episodeType: "podcast_drill",
      generationResult: { episode: { format: "podcast_drill", episode_type: "active_production_drill", title,
        sections: [{ steps: [{ id: "a", role: "speaker_female_ja", text: title }] }] } },
      settings: {}, diagnostics: { generationMode: "mock", speechMode: "mock" }, validationMeta: {},
      scriptText: title + "\r\n", requestId: "synthetic", audioBuffer: audio,
      sourceInputs: { input: { text: title, images: [{ mimeType: "image/png", dataUrl: "data:image/png;base64,AAE=" }] },
        practiceFormat: "auto", practiceLength: "short" },
      sync: { durationMs: 1000, instances: [{ sourceStepId: "a", startMs: 0, speechEndMs: 800, endMs: 1000 }] }
    }, { lessonId, cloudLibraryOwned: true, cloudLibraryBinding: binding });
    const op = await service.stageEpisode({ lessonId });
    const files = new Map();
    for (const f of op.files) files.set(f.relativePath, await service.spoolStore.readFile(op.operationId, f.relativePath));
    return { op, files };
  }
  return { stage, root, libraryRoot, spoolRoot, service, remote, ownerId, episodeId, audio };
}

test("offline restore verifies playable active, previous and pending original packages", async t => {
  const { stage, root, libraryRoot, spoolRoot, service, remote, ownerId, episodeId, audio } = await fixture(t);
  const previous = await stage("first");
  const active = await stage("replacement", previous.op.revisionId, previous.op.operationId);
  const pending = await stage("waiting", active.op.revisionId, active.op.operationId);
  // Only the remote catalog and transport are simulated. Packages, spool records,
  // save intents, recoverySource and recovery file reads use production code.
  const committed = new Map();
  for (const { op, files } of [previous, active]) {
    await service.spoolStore.updateOperation(op.operationId, { state: "committed" });
    committed.set(op.revisionId, files);
  }
  const catalog = [{ episode_id: episodeId, owner_id: ownerId, active_revision: active.op.revisionId,
    previous_revision: previous.op.revisionId, switch_id: active.op.operationId, listener_visible: true, manifest_sha256: hash(active.files.get("manifest.json")) }];
  const source = recoverySource({ ...remote, listCloudLibraryCatalog: async () => catalog,
    listCloudLibraryRevisions: async () => revisionRows(ownerId, episodeId, committed),
    reconcileCloudLibraryOperation: async () => ({ committed: false }),
    readCloudLibraryRevision: async (id, rev) => {
      assert.equal(id, episodeId);
      return { manifestSha256: hash(committed.get(rev).get("manifest.json")) };
    },
    downloadCloudLibraryFile: async (owner, id, rev, name) => {
      assert.equal(owner, ownerId);
      assert.equal(id, episodeId);
      return committed.get(rev).get(name);
    } }, service.spoolStore, [libraryRoot, spoolRoot]);
  const archive = path.join(root, "independent"), restored = path.join(root, "clean");
  const { sha256 } = await exportLibrary(source, archive);
  const verified = await verifyLibraryExport(archive, sha256);
  assert.equal(verified.pending, 1);
  assert.equal(verified.episodes, 1);
  await restoreLibrary(archive, sha256, restored);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(restored, "catalog.json"))), catalog);
  const recoveredSpool = createCloudLibrarySpoolStore({ spoolRoot: path.join(restored, "spool") });
  const op = await recoveredSpool.readOperation(pending.op.operationId);
  assert.equal(op.state, "staged");
  assert.equal(op.expectedCatalogRevision, active.op.revisionId);
  assert.equal(op.expectedSwitchId, active.op.operationId);
  assert.equal(op.isRollback, undefined);
  assert.equal(op.manifestSha256, undefined);
  assert.equal((await recoveredSpool.readIntent(op.localLessonId)).operationId, op.operationId);
  assert.deepEqual(await recoveredSpool.listIncompleteIntents(), []);
  for (const pkg of [previous, active, pending]) {
    for (const [name, bytes] of pkg.files) {
      const actual = pkg === pending ? await recoveredSpool.readFile(op.operationId, name)
        : await fs.readFile(path.join(restored, "packages", episodeId, pkg.op.revisionId, name));
      assert.deepEqual(actual, bytes);
    }
  }
  await assert.rejects(restoreLibrary(archive, sha256, restored), /exists/);
  const unstable = { ...source, committedFile: async (...args) => {
    catalog[0].listener_visible = false;
    return source.committedFile(...args);
  } };
  await assert.rejects(exportLibrary(unstable, path.join(root, "unstable")), /changed/);

  await t.test("rejects incomplete inventories, bad package hashes and inconsistent derived transcripts", async () => {
    for (const fault of ["incomplete", "packageSha", "transcript"]) {
      const files = new Map(pending.files);
      const manifest = JSON.parse(files.get("manifest.json"));
      if (fault === "incomplete") manifest.files = manifest.files.filter(f => f.relativePath === "metadata.json");
      if (fault === "packageSha") manifest.packageSha256 = "f".repeat(64);
      if (fault === "transcript") {
        files.set("transcript.json", previous.files.get("transcript.json"));
        const digest = createHash("sha256").update(`${episodeId}:${manifest.packageRevision}:`);
        for (const f of manifest.files) {
          const bytes = files.get(f.relativePath);
          f.sha256 = hash(bytes);
          f.size = bytes.length;
          digest.update(f.relativePath).update(Buffer.from(f.sha256, "hex")).update(bytes);
        }
        manifest.packageSha256 = digest.digest("hex");
      }
      const envelope = Buffer.from(JSON.stringify(manifest));
      files.set("manifest.json", envelope);
      const invalid = { ...source, revisions: async () => [], catalog: async () => [], pending: async () => (await source.pending()).map(p =>
        ({ ...p, manifestSha256: hash(envelope) })), pendingFile: async (_op, name) => files.get(name) };
      const target = path.join(root, fault);
      await assert.rejects(exportLibrary(invalid, target), /verification|digest|transcript/i);
      await assert.rejects(fs.stat(target), { code: "ENOENT" });
    }
  });

  // Only transport, authorization and DB tables are synthetic. Catalog, immutable
  // objects and attested receipts come exclusively from a new restore directory.
  async function restoredBackend(root) {
    const { binding } = JSON.parse(await fs.readFile(path.join(root, "snapshot.json")));
    const [row] = JSON.parse(await fs.readFile(path.join(root, "catalog.json")));
    const identity = { ...binding, expiresAt: Date.now() + 300000, sessionEpoch: randomUUID() };
    const readFile = (revision, name) => fs.readFile(path.join(root, "packages", row.episode_id, revision, name));
    const remote = {
      ...syntheticOwner(),
      getCloudLibraryIdentity: async () => identity,
      listCloudLibraryCatalog: async () => [row],
      readCloudLibraryCatalogPointer: async () => row,
      async readCloudLibraryRevision(id, revision) {
        assert.equal(id, row.episode_id);
        const manifestBytes = await readFile(revision, "manifest.json");
        return { ...identity, manifestBytes, manifest: JSON.parse(manifestBytes), manifestSha256: hash(manifestBytes) };
      },
      async readCloudLibraryPackage(id, revision) {
        const pkg = await remote.readCloudLibraryRevision(id, revision);
        const files = new Map();
        for (const f of pkg.manifest.files) files.set(f.relativePath, await readFile(revision, f.relativePath));
        return { ...pkg, files };
      }
    };
    const worker = createCloudLibraryService({ env: { CLOUD_LIBRARY_ENABLED: "1" }, remote,
      spoolRoot: path.join(root, "spool"), cacheRoot: path.join(root, "cache"), consentPath: path.join(root, "consent.json") });
    return { row, remote, worker };
  }

  async function checkDesktop(remote, row, title, audioHash) {
    const canonical = createCanonicalDesktop(remote);
    const routes = createCloudLibraryRoutes({ canonical, service: {}, parseByteRange: () => null });
    try {
      const { records } = await canonical.list();
      assert.deepEqual(records.map(r => [r.id, r.audioRevision]), [["cloud-" + row.episode_id, row.active_revision]]);
      const get = async action => {
        const url = new URL(`http://localhost/api/library/lessons/cloud-${row.episode_id}/${action}?rev=${row.active_revision}`);
        let result;
        await routes.handle({ method: "GET", headers: { host: "localhost" }, socket: { remoteAddress: "127.0.0.1" } },
          { writeHead(code) { assert.equal(code, 200); }, end(bytes) { result = bytes; } }, url);
        return result;
      };
      assert.equal(hash(await get("audio")), audioHash);
      const transcript = JSON.parse(await get("transcript"));
      assert.equal(transcript.revision, row.active_revision);
      assert.ok(JSON.stringify(transcript.episode).includes(title));
      const { sourceInputs } = JSON.parse(await get("source-inputs"));
      assert.equal(sourceInputs.input.text, title);
      assert.equal(sourceInputs.input.images[0].dataUrl, "data:image/png;base64,AAE=");
    } finally { routes.close(); }
  }

  await t.test("offline recovery drill: clean desktop and read-only receipt recognition before switch, after lost ACK and after advance", async t => {
    const { stage, root, libraryRoot, spoolRoot, service, remote, ownerId, episodeId, audio } = await fixture(t);
    const audioHash = hash(audio);
    const objects = new Map();
    async function commit(title, base, switchId) {
      const pkg = await stage(title, base, switchId);
      objects.set(pkg.op.revisionId, pkg.files);
      await service.spoolStore.updateOperation(pkg.op.operationId, { state: "committed" });
      return pkg.op;
    }
    const a = await commit("first drill lesson", null, null);
    const b = await commit("second drill lesson", a.revisionId, a.operationId);
    const args = { episodeId, expectedCatalogRevision: b.revisionId, expectedSwitchId: b.operationId,
      revisionId: a.revisionId, manifestSha256: hash(objects.get(a.revisionId).get("manifest.json")), operationId: randomUUID(), binding: b.binding };
    const queued = await service.spoolStore.stageOperation({ ...args, isRollback: true, files: [] });
    let receipt, row;
    const point = (active, previous, switchId) => {
      row = { episode_id: episodeId, owner_id: ownerId, previous_revision: previous, active_revision: active,
        switch_id: switchId, listener_visible: false, manifest_sha256: hash(objects.get(active).get("manifest.json")) };
    };
    const source = recoverySource({ ...remote, listCloudLibraryCatalog: async () => [row],
      listCloudLibraryRevisions: async () => revisionRows(ownerId, episodeId, objects),
      readCloudLibraryRevision: async (_, rev) => ({ manifestSha256: hash(objects.get(rev).get("manifest.json")) }),
      downloadCloudLibraryFile: async (_owner, _id, rev, name) => objects.get(rev).get(name),
      reconcileCloudLibraryOperation: async op => {
        assert.deepEqual(op.operationId, args.operationId);
        assert.deepEqual(op.binding, args.binding);
        return receipt || { committed: false };
      }
    }, service.spoolStore, [libraryRoot, spoolRoot]);
    const archives = [];
    async function backup(label, title) {
      const archive = path.join(root, "archive-" + label);
      const { sha256 } = await exportLibrary(source, archive);
      archives.push({ archive, label, title, sha256 });
    }
    point(b.revisionId, a.revisionId, b.operationId);
    await backup("before", "second drill lesson");
    point(a.revisionId, b.revisionId, args.operationId);
    receipt = { committed: true, committedAt: new Date().toISOString() };
    // Another copy committed while the source still has a staged record.
    await backup("lost-ack", "first drill lesson");
    const c = await commit("third drill lesson", a.revisionId, args.operationId);
    const d = await commit("fourth drill lesson", c.revisionId, c.operationId);
    point(d.revisionId, c.revisionId, d.operationId);
    await backup("advanced", "fourth drill lesson");
    const retainedFiles = objects.get(b.revisionId);
    await t.test("changing only an unreferenced retained revision invalidates the independent fence", async () => {
      let pass = 0;
      const unstable = { ...source, revisions: async () => {
        const rows = await source.revisions();
        return ++pass === 1 ? rows : rows.filter(r => r.revision !== b.revisionId);
      } };
      await assert.rejects(exportLibrary(unstable, path.join(root, "retained-change")), /changed/);
    });
    await t.test("a stale rollback requires exactly its immutable target, not a catalog substitute", async () => {
      const target = path.join(root, "bad-target");
      const corrupt = { ...source, pending: async () => (await source.pending()).map(p => ({
        ...p, manifestSha256: row.manifest_sha256
      })) };
      await assert.rejects(exportLibrary(corrupt, target), /target manifest/);
      await assert.rejects(fs.stat(target), { code: "ENOENT" });
      const badBlob = { ...source, committedFile: async (id, rev, name) =>
        rev === a.revisionId && name === "script.txt" ? Buffer.alloc(objects.get(rev).get(name).length) : source.committedFile(id, rev, name) };
      await assert.rejects(exportLibrary(badBlob, target), /blob digest/);
      await assert.rejects(fs.stat(target), { code: "ENOENT" });
    });
    objects.clear();
    for (const sourcePath of [libraryRoot, spoolRoot, path.join(root, "consent.json")]) {
      await fs.rm(sourcePath, { recursive: true, force: true });
    }
    for (const { archive, label, title, sha256 } of archives) {
      await t.test(label, async () => {
        const clean = path.join(root, "restored-" + label);
        await restoreLibrary(archive, sha256, clean);
        if (label === "advanced") {
          for (const [file, bytes] of retainedFiles) {
            assert.deepEqual(await fs.readFile(path.join(clean, "packages", episodeId, b.revisionId, file)), bytes);
          }
        }
        const backend = await restoredBackend(clean);
        await checkDesktop(backend.remote, backend.row, title, audioHash);
        const op = await backend.worker.spoolStore.readOperation(args.operationId);
        for (const key of [...Object.keys(args), "isRollback", "files", "manifest"]) assert.deepEqual(op[key], queued[key]);
        assert.equal(op.state, "staged");
        await assert.rejects(fs.stat(path.join(clean, "spool", "operations", op.operationId, "staged")), { code: "ENOENT" });
        assert.equal(hash((await backend.remote.readCloudLibraryPackage(episodeId, args.revisionId)).manifestBytes), args.manifestSha256);
        await assert.rejects(backend.worker.retryOperation(args.operationId), /consent/);
        const fresh = await backend.worker.acceptConsent(CONSENT_CATEGORIES);
        assert.notEqual(fresh.consentId, op.binding.consentId);
        await assert.rejects(backend.worker.retryOperation(op.operationId), /consent/);
        await assert.rejects(backend.worker.reconcileOperation(op.operationId), /consent/);
        // Inspect the restored ledger, not the live worker. A receipt is evidence, not a grant.
        const found = await inspectLibraryReceipt(archive, sha256, op);
        assert.deepEqual(found, label === "before" ? null : { committedAt: receipt.committedAt });
        if (found) await assert.rejects(inspectLibraryReceipt(archive, sha256, { ...op, expectedSwitchId: randomUUID() }), /does not match/);
        assert.deepEqual(await backend.worker.spoolStore.readOperation(op.operationId), op);
        await checkDesktop(backend.remote, backend.row, title, audioHash);
      });
    }
  });
  const indexPath = path.join(archive, "snapshot.json");
  const originalIndex = await fs.readFile(indexPath);
  await t.test("older v2 archives remain verifiable and restorable, without claiming complete retention", async () => {
    const bytes = Buffer.from(JSON.stringify({ ...JSON.parse(originalIndex), version: 2 }));
    await fs.writeFile(indexPath, bytes);
    const target = path.join(root, "restore-v2");
    assert.equal((await verifyLibraryExport(archive, hash(bytes))).fullRevisionInventory, false);
    const result = await restoreLibrary(archive, hash(bytes), target);
    assert.equal(result.extractionOnly, false);
    assert.deepEqual(await fs.readFile(path.join(target, "packages", episodeId, active.op.revisionId, "script.txt")),
      active.files.get("script.txt"));
  });
  await t.test("verified v1 extraction never synthesizes a queue or missing switch", async () => {
    const legacy = JSON.parse(originalIndex);
    legacy.version = 1;
    for (const row of legacy.catalog) delete row.switch_id;
    for (const p of legacy.pending) {
      for (const key of ["kind", "state", "attempts", "nextAttemptAt", "receiptAt", "expectedSwitchId"]) delete p[key];
    }
    const bytes = Buffer.from(JSON.stringify(legacy));
    await fs.writeFile(indexPath, bytes);
    const extracted = path.join(root, "legacy");
    const result = await restoreLibrary(archive, hash(bytes), extracted);
    assert.equal(result.extractionOnly, true);
    for (const [name, original] of pending.files) {
      assert.deepEqual(await fs.readFile(path.join(extracted, "extracted-pending", op.operationId, name)), original);
    }
    await assert.rejects(fs.stat(path.join(extracted, "spool")), { code: "ENOENT" });
    const bad = { ...legacy, pending: [{ ...legacy.pending[0], manifestSha256: "f".repeat(64) }] };
    const badBytes = Buffer.from(JSON.stringify(bad));
    await fs.writeFile(indexPath, badBytes);
    const missing = path.join(root, "legacy-missing");
    await assert.rejects(restoreLibrary(archive, hash(badBytes), missing));
    await assert.rejects(fs.stat(missing), { code: "ENOENT" });
  });
  const forged = JSON.parse(originalIndex);
  forged.revisions[0].operation = forged.pending[0];
  const encoded = Buffer.from(JSON.stringify(forged));
  await fs.writeFile(indexPath, encoded);
  await assert.rejects(verifyLibraryExport(archive, hash(encoded)), /committed revision descriptor/);
  for (const change of [
    s => { delete s.pending[0].expectedSwitchId; },
    s => { s.pending[0].expectedCatalogRevision = null; },
    s => { s.pending[0].binding.consentId = "not-a-grant"; },
    s => { s.pending[0].kind = "rollback"; },
    s => { s.catalog[0].switch_id = null; }
  ]) {
    const snapshot = JSON.parse(originalIndex);
    change(snapshot);
    const tampered = Buffer.from(JSON.stringify(snapshot));
    await fs.writeFile(indexPath, tampered);
    await assert.rejects(verifyLibraryExport(archive, hash(tampered)), /Invalid pending operation|Invalid backup catalog/);
  }
  await fs.writeFile(indexPath, originalIndex);
  await fs.writeFile(path.join(archive, "blobs", hash(audio)), "damaged");
  await assert.rejects(restoreLibrary(archive, sha256, path.join(root, "damaged")), /digest|size/);
  await assert.rejects(fs.stat(path.join(root, "damaged")), { code: "ENOENT" });
});
