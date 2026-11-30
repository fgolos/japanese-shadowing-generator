"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { verifyManifest } = require("../cloudPublish/remote");
const { parseCloudLibraryPackage, measureAudioDuration, validatedTranscript } = require("./cloudLibraryPackage");
const { DEFAULT_MP3_DURATION_TOLERANCE_MS } = require("../generation/mp3Config");
const { assertAbsolute, assertSafeDestination, assertSourcesOutsideRepository,
  assertNoReparseAncestors, assertSafeComponent } = require("../libraryBackup");

const digest = value => createHash("sha256").update(value).digest("hex");
const hex = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const check = (condition, message) => { if (!condition) throw new Error(message); };
const encode = value => Buffer.from(JSON.stringify(value), "utf8");
const repo = path.resolve(__dirname, "../..");

async function safeRead(file, expectedSize) {
  await assertNoReparseAncestors(file);
  const stat = await fs.lstat(file);
  check(stat.isFile() && stat.nlink === 1, "Invalid recovery file.");
  check(expectedSize === undefined || stat.size === expectedSize, "Backup blob size mismatch.");
  return fs.readFile(file);
}

async function publishNew(destination, sources, build) {
  assertAbsolute("recovery destination", destination);
  await assertSourcesOutsideRepository([destination], repo);
  await assertSafeDestination(destination, sources);
  // The caller supplies an existing, access-controlled parent directory.
  const stage = await fs.mkdtemp(path.join(path.dirname(destination), ".library-recovery-"));
  try {
    const result = await build(stage);
    await assertSafeDestination(destination, sources);
    await fs.rename(stage, destination);
    return result;
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

function descriptors({ binding, catalog, pending }, revisions) {
  check(uuid.test(binding?.ownerId) && typeof binding.projectId === "string" && binding.projectId.length > 0,
    "Missing backup owner/project binding.");
  const episodes = new Set(), operations = new Set(), expected = new Set();
  for (const row of catalog) {
    check(uuid.test(row.episode_id) && !episodes.has(row.episode_id) && row.owner_id === binding.ownerId
      && typeof row.listener_visible === "boolean" && hex.test(row.active_revision)
      && (row.previous_revision === null || hex.test(row.previous_revision)), "Invalid backup catalog.");
    episodes.add(row.episode_id);
    for (const revision of [row.active_revision, row.previous_revision].filter(Boolean)) {
      expected.add(`${row.episode_id}/${revision}`);
    }
  }
  for (const op of pending) {
    check(uuid.test(op.operationId) && !operations.has(op.operationId) && uuid.test(op.episodeId)
      && hex.test(op.revisionId) && hex.test(op.manifestSha256)
      && (op.expectedCatalogRevision === null || hex.test(op.expectedCatalogRevision))
      && op.binding?.ownerId === binding.ownerId && op.binding.projectId === binding.projectId,
    "Invalid pending operation in backup.");
    operations.add(op.operationId);
  }
  if (!revisions) return [...expected].sort();
  const committed = revisions.map(item => {
    check(Object.keys(item).length === 3 && uuid.test(item.episodeId) && hex.test(item.revision) && hex.test(item.sha256),
      "Invalid committed revision descriptor.");
    return { episodeId: item.episodeId, revision: item.revision, sha256: item.sha256 };
  });
  const byKey = new Map(committed.map(item => [`${item.episodeId}/${item.revision}`, item.sha256]));
  check(revisions.length === expected.size && [...expected].every(key => hex.test(byKey.get(key)))
    && catalog.every(r => byKey.get(`${r.episode_id}/${r.active_revision}`) === r.manifest_sha256),
  "Unresolved backup revision or manifest.");
  return [...committed, ...pending.map(op => ({
    episodeId: op.episodeId, revision: op.revisionId, sha256: op.manifestSha256, operation: op
  }))];
}

function parseManifest(bytes, descriptor) {
  check(digest(bytes) === descriptor.sha256, "Manifest digest mismatch.");
  const manifest = JSON.parse(bytes);
  verifyManifest(manifest, descriptor.episodeId, descriptor.revision);
  const names = new Set(["manifest.json"]);
  for (const f of manifest.files) {
    check(typeof f.relativePath === "string" && !f.relativePath.includes("\\") && hex.test(f.sha256)
      && Number.isSafeInteger(f.size) && f.size >= 0, "Invalid backup inventory.");
    for (const component of f.relativePath.split("/")) assertSafeComponent(component, "backup package");
    const key = f.relativePath.toLowerCase();
    check(!names.has(key), "Duplicate backup path.");
    names.add(key);
  }
  return manifest;
}

async function fence(source) {
  const pending = await source.pending();
  const catalog = await source.catalog();
  const binding = await source.binding();
  return JSON.parse(JSON.stringify({ binding, catalog: [...catalog].sort((a,b) => a.episode_id.localeCompare(b.episode_id)),
    pending: [...pending].sort((a,b) => a.operationId.localeCompare(b.operationId)) }));
}

async function exportLibrary(source, destination) {
  return publishNew(destination, source.roots || [], async stage => {
    const snapshot = await fence(source);
    snapshot.revisions = [];
    for (const key of descriptors(snapshot)) {
      const [episodeId, revision] = key.split("/");
      const row = await source.revision(episodeId, revision);
      snapshot.revisions.push({ episodeId, revision, sha256: row.manifest_sha256 });
    }
    const blobs = path.join(stage, "blobs");
    await fs.mkdir(blobs);
    const seen = new Set();
    async function put(hash, bytes) {
      check(digest(bytes) === hash, "Backup blob digest mismatch.");
      if (!seen.has(hash)) await fs.writeFile(path.join(blobs, hash), bytes, { flag: "wx", mode: 0o600 });
      seen.add(hash);
    }
    for (const item of descriptors(snapshot, snapshot.revisions)) {
      const read = item.operation ? name => source.pendingFile(item.operation.operationId, name)
        : name => source.committedFile(item.episodeId, item.revision, name);
      const bytes = await read("manifest.json");
      const manifest = parseManifest(bytes, item);
      await put(item.sha256, bytes);
      for (const file of manifest.files) {
        const payload = await read(file.relativePath, file);
        check(payload.length === file.size, "Backup blob size mismatch.");
        await put(file.sha256, payload);
      }
    }
    const { revisions, ...before } = snapshot;
    check(JSON.stringify(before) === JSON.stringify(await fence(source)), "Library changed during backup.");
    const envelope = encode({ version: 1, timestamp: new Date().toISOString(), ...before, revisions });
    await fs.writeFile(path.join(stage, "snapshot.json"), envelope, { flag: "wx", mode: 0o600 });
    const sha256 = digest(envelope);
    await verifyLibraryExport(stage, sha256);
    return { sha256 };
  });
}

async function visit(archive, sha256, target) {
  assertAbsolute("archive", archive);
  await assertSourcesOutsideRepository([archive], repo);
  const index = await safeRead(path.join(archive, "snapshot.json"));
  check(hex.test(sha256) && digest(index) === sha256, "Snapshot digest mismatch.");
  const snapshot = JSON.parse(index);
  check(snapshot.version === 1 && Array.isArray(snapshot.revisions), "Unknown backup format.");
  const used = new Set();
  for (const item of descriptors(snapshot, snapshot.revisions)) {
    const bytes = await safeRead(path.join(archive, "blobs", item.sha256));
    used.add(item.sha256);
    const manifest = parseManifest(bytes, item);
    const packageFiles = new Map();
    const packageHash = createHash("sha256").update(`${item.episodeId}:${item.revision}:`);
    const files = [...manifest.files, { relativePath: "manifest.json", size: bytes.length, sha256: item.sha256 }];
    const dir = !target ? null : item.operation
      ? path.join(target, "spool", "operations", item.operation.operationId, "staged")
      : path.join(target, "packages", item.episodeId, item.revision);
    for (const file of files) {
      const payload = file.relativePath === "manifest.json" ? bytes
        : await safeRead(path.join(archive, "blobs", file.sha256), file.size);
      check(payload.length === file.size && digest(payload) === file.sha256, "Backup blob size or digest mismatch.");
      if (file.relativePath !== "manifest.json") {
        packageHash.update(file.relativePath).update(Buffer.from(file.sha256, "hex")).update(payload);
        packageFiles.set(file.relativePath, payload);
      }
      used.add(file.sha256);
      if (dir) {
        const dest = path.join(dir, file.relativePath);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.writeFile(dest, payload, { flag: "wx", mode: 0o600 });
        check(digest(await safeRead(dest)) === file.sha256, "Restore readback failed.");
      }
    }
    check(packageHash.digest("hex") === manifest.packageSha256, "Backup package digest mismatch.");
    const { record } = parseCloudLibraryPackage(item.episodeId, packageFiles, { includeSourceDataUrls: false });
    const durationSec = await measureAudioDuration(record.audioBuffer);
    check(Number.isFinite(manifest.durationSec) && manifest.durationSec > 0 &&
      Math.abs(durationSec - manifest.durationSec) * 1000 <= DEFAULT_MP3_DURATION_TOLERANCE_MS &&
      manifest.audioRevision === manifest.audioSha256, "Invalid backup audio revision or duration.");
    const transcript = validatedTranscript(record, item.episodeId, item.revision, durationSec);
    check(packageFiles.get("transcript.json").equals(Buffer.from(JSON.stringify(transcript, null, 2))), "Backup transcript mismatch.");
    if (dir && item.operation) {
      const op = item.operation;
      const record = { schemaVersion: 1, ...op, state: "staged", manifest, createdAt: snapshot.timestamp,
        updatedAt: snapshot.timestamp, files: files.map(({ relativePath, size, sha256 }) => ({ relativePath, size, sha256 })) };
      await fs.writeFile(path.join(dir, "..", "operation.json"), encode(record), { flag: "wx", mode: 0o600 });
    }
  }
  const entries = await fs.readdir(path.join(archive, "blobs"));
  check(entries.length === used.size && entries.every(name => used.has(name)), "Unexpected backup blob.");
  if (target) {
    await fs.writeFile(path.join(target, "catalog.json"), encode(snapshot.catalog), { flag: "wx", mode: 0o600 });
    await fs.writeFile(path.join(target, "snapshot.json"), index, { flag: "wx", mode: 0o600 });
  }
  return { episodes: snapshot.catalog.length, pending: snapshot.pending.length, blobs: used.size };
}

const verifyLibraryExport = (archive, sha256) => visit(archive, sha256);
const restoreLibrary = (archive, sha256, target) => publishNew(target, [archive], stage => visit(archive, sha256, stage));

// Explicit caller-supplied owner session. No default project, paths, credentials,
// background scheduler or restore-to-cloud API.
function recoverySource(remote, spoolStore, protectedRoots) {
  let identity;
  return {
    roots: protectedRoots,
    async binding() {
      const { projectId, ownerId } = await remote.getCloudLibraryIdentity(identity);
      identity = { projectId, ownerId };
      return identity;
    },
    catalog: () => remote.listCloudLibraryCatalog(),
    async pending() {
      if ((await spoolStore.listIncompleteIntents()).length) throw new Error("Unstaged intent; retry staging before backup.");
      const operations = await spoolStore.listOperations();
      return operations.filter(op => op.state !== "committed").map(op => ({
        operationId: op.operationId, episodeId: op.episodeId, revisionId: op.revisionId, localLessonId: op.localLessonId,
        binding: op.binding, expectedCatalogRevision: op.expectedCatalogRevision, expectedSwitchId: op.expectedSwitchId,
        manifestSha256: op.files.find(f => f.relativePath === "manifest.json").sha256
      }));
    },
    async revision(id, rev) {
      const descriptor = await remote.readCloudLibraryRevision(id, rev);
      return { manifest_sha256: descriptor.manifestSha256 };
    },
    committedFile: (id, rev, name) => remote.downloadCloudLibraryFile(identity.ownerId, id, rev, name),
    pendingFile: (op, name) => spoolStore.readFile(op, name)
  };
}

module.exports = { recoverySource, exportLibrary, verifyLibraryExport, restoreLibrary };
