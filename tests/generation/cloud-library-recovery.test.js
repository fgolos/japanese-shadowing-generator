"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { recoverySource, exportLibrary, verifyLibraryExport, restoreLibrary } = require("../../server/cloudLibrary/recovery");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { createCloudLibraryService } = require("../../server/cloudLibrary/cloudLibraryService");
const { createCloudLibrarySpoolStore, CONSENT_CATEGORIES } = require("../../server/cloudLibrary/cloudLibraryStore");
const { syntheticOwner } = require("./helpers/cloudLibraryOwner");

const hash = bytes => createHash("sha256").update(bytes).digest("hex");

test("offline restore verifies playable active, previous and pending original packages", async t => {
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
  async function stage(title, previousRevision = null) {
    const lessonId = previousRevision ? randomUUID() : episodeId;
    const binding = await service.prepareEpisodeIntent(lessonId, { episodeId, expectedCatalogRevision: previousRevision });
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
  const previous = await stage("first");
  const active = await stage("replacement", previous.op.revisionId);
  const pending = await stage("waiting", active.op.revisionId);
  // Only the remote catalog and transport are simulated. Packages, spool records,
  // save intents, recoverySource and recovery file reads use production code.
  const committed = new Map();
  for (const { op, files } of [previous, active]) {
    await service.spoolStore.updateOperation(op.operationId, { state: "committed" });
    committed.set(op.revisionId, files);
  }
  const catalog = [{ episode_id: episodeId, owner_id: ownerId, active_revision: active.op.revisionId,
    previous_revision: previous.op.revisionId, listener_visible: true, manifest_sha256: hash(active.files.get("manifest.json")) }];
  const source = recoverySource({ ...remote, listCloudLibraryCatalog: async () => catalog,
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
      const invalid = { ...source, catalog: async () => [], pending: async () => (await source.pending()).map(p =>
        ({ ...p, manifestSha256: hash(envelope) })), pendingFile: async (_op, name) => files.get(name) };
      const target = path.join(root, fault);
      await assert.rejects(exportLibrary(invalid, target), /verification|digest|transcript/i);
      await assert.rejects(fs.stat(target), { code: "ENOENT" });
    }
  });
  const indexPath = path.join(archive, "snapshot.json");
  const originalIndex = await fs.readFile(indexPath);
  const forged = JSON.parse(originalIndex);
  forged.revisions[0].operation = forged.pending[0];
  const encoded = Buffer.from(JSON.stringify(forged));
  await fs.writeFile(indexPath, encoded);
  await assert.rejects(verifyLibraryExport(archive, hash(encoded)), /committed revision descriptor/);
  await fs.writeFile(indexPath, originalIndex);
  await fs.writeFile(path.join(archive, "blobs", hash(audio)), "damaged");
  await assert.rejects(restoreLibrary(archive, sha256, path.join(root, "damaged")), /digest|size/);
  await assert.rejects(fs.stat(path.join(root, "damaged")), { code: "ENOENT" });
});
