"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { OPERATION_STATES, matchesSaveIntent, sameGrant, validIdentity, validDate } = require("./cloudLibraryStore");
const { validPointer, UUID: uuid } = require("./catalogPointer");
const { verifyManifest } = require("../cloudPublish/remote");
const { parseCloudLibraryPackage, measureAudioDuration, validatedTranscript } = require("./cloudLibraryPackage");
const { DEFAULT_MP3_DURATION_TOLERANCE_MS } = require("../generation/mp3Config");
const { assertAbsolute, assertSafeDestination, assertSourcesOutsideRepository,
  assertNoReparseAncestors, assertSafeComponent } = require("../libraryBackup");

const digest = value => createHash("sha256").update(value).digest("hex");
const hex = /^[a-f0-9]{64}$/;
const check = (condition, message) => { if (!condition) throw new Error(message); };
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
const keys = (value, names) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === names.length && names.every(k => Object.hasOwn(value, k));
const pendingError = "Invalid pending operation; stop the worker and inspect the spool before backup or restore.";
function json(bytes) {
  try { return JSON.parse(bytes); } catch { throw new Error("Invalid recovery JSON; preserve the source and verify the backup."); }
}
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

function validatePending(op, binding) {
  check(keys(op, ["kind", "operationId", "episodeId", "localLessonId", "revisionId", "manifestSha256",
    "binding", "expectedCatalogRevision", "expectedSwitchId", "state", "attempts", "nextAttemptAt", "receiptAt"])
    && ["rollback", "upload"].includes(op.kind) && OPERATION_STATES.includes(op.state) && op.state !== "committed"
    && [op.operationId, op.episodeId, op.localLessonId].every(v => matches(uuid, v))
    && [op.revisionId, op.manifestSha256].every(v => matches(hex, v))
    && keys(op.binding, ["ownerId", "projectId", "consentId", "acceptedAt"]) && matches(uuid, op.binding.consentId)
    && sameGrant(op.binding, op.binding)
    && op.binding.ownerId === binding.ownerId && op.binding.projectId === binding.projectId
    && validPointer(op.expectedCatalogRevision, op.expectedSwitchId, op.kind === "upload")
    && (op.kind !== "rollback" || (op.localLessonId === op.episodeId && op.expectedCatalogRevision !== op.revisionId))
    && Number.isSafeInteger(op.attempts) && op.attempts >= 0 && op.attempts <= 20
    && (op.nextAttemptAt === null || validDate(op.nextAttemptAt)) && (op.receiptAt === null || validDate(op.receiptAt)), pendingError);
}

function descriptors({ version, binding, catalog, pending }, revisions, extractionOnly = false) {
  check(keys(binding, ["ownerId", "projectId"]) && validIdentity(binding), "Missing backup owner/project binding.");
  check(Array.isArray(catalog) && Array.isArray(pending), "Invalid backup inventory.");
  const episodes = new Set(), operations = new Set(), expected = new Set(), uploadLessons = new Set();
  for (const row of catalog) {
    check(matches(uuid, row?.episode_id) && !episodes.has(row.episode_id.toLowerCase()) && row.owner_id === binding.ownerId
      && ((extractionOnly && row.switch_id === undefined) || matches(uuid, row.switch_id)) && matches(hex, row.manifest_sha256)
      && typeof row.listener_visible === "boolean" && matches(hex, row.active_revision)
      && (row.previous_revision === null || matches(hex, row.previous_revision)), "Invalid backup catalog.");
    episodes.add(row.episode_id.toLowerCase());
    for (const revision of [row.active_revision, row.previous_revision].filter(Boolean)) {
      expected.add(`${row.episode_id}/${revision}`);
    }
  }
  for (const op of pending) {
    if (extractionOnly) {
      // V1 described uploaded payloads, not replayable operations. Only the
      // identifiers used to locate those bytes have authority during extraction.
      check(op && Object.keys(op).every(k => ["operationId", "episodeId", "revisionId", "localLessonId",
        "binding", "expectedCatalogRevision", "expectedSwitchId", "manifestSha256"].includes(k))
        && matches(uuid, op.operationId) && matches(uuid, op.episodeId) && matches(hex, op.revisionId)
        && matches(hex, op.manifestSha256) && op.binding?.ownerId === binding.ownerId
        && op.binding.projectId === binding.projectId, "Invalid legacy payload descriptor.");
    } else validatePending(op, binding);
    check(!operations.has(op.operationId.toLowerCase()), pendingError);
    operations.add(op.operationId.toLowerCase());
    if (!extractionOnly && op.kind === "upload") {
      check(!uploadLessons.has(op.localLessonId.toLowerCase()), pendingError);
      uploadLessons.add(op.localLessonId.toLowerCase());
    }
    if (op.kind === "rollback") expected.add(`${op.episodeId}/${op.revisionId}`);
  }
  const committed = revisions.map(item => {
    check(keys(item, ["episodeId", "revision", "sha256"]) && matches(uuid, item.episodeId) && matches(hex, item.revision) && matches(hex, item.sha256),
      "Invalid committed revision descriptor.");
    return { episodeId: item.episodeId, revision: item.revision, sha256: item.sha256 };
  });
  const byKey = new Map(committed.map(item => [`${item.episodeId}/${item.revision}`, item.sha256]));
  check(byKey.size === revisions.length && (version === 3 || revisions.length === expected.size)
    && [...expected].every(key => byKey.has(key))
    && catalog.every(r => byKey.get(`${r.episode_id}/${r.active_revision}`) === r.manifest_sha256),
  "Unresolved backup revision or manifest.");
  for (const op of pending) {
    const stored = byKey.get(`${op.episodeId}/${op.revisionId}`);
    check(!stored || stored === op.manifestSha256, "Pending target manifest differs from immutable revision.");
  }
  return [...committed, ...pending.filter(op => extractionOnly || op.kind === "upload").map(op => ({
    episodeId: op.episodeId, revision: op.revisionId, sha256: op.manifestSha256, operation: op
  }))];
}

function parseManifest(bytes, descriptor) {
  check(Buffer.isBuffer(bytes) && digest(bytes) === descriptor.sha256, "Manifest missing or digest mismatch.");
  const manifest = json(bytes);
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
  const binding = await source.binding();
  const pending = await source.pending();
  const catalog = await source.catalog();
  check(typeof source.revisions === "function", "Full immutable revision listing required for backup.");
  const revisions = await source.revisions();
  check(Array.isArray(revisions), "Full immutable revision listing required for backup.");
  const snapshot = { version: 3, binding, catalog, pending, revisions };
  descriptors(snapshot, revisions);
  return JSON.parse(JSON.stringify({ ...snapshot,
    catalog: [...catalog].sort((a,b) => a.episode_id.localeCompare(b.episode_id)),
    pending: [...pending].sort((a,b) => a.operationId.localeCompare(b.operationId)),
    revisions: [...revisions].sort((a,b) => a.episodeId.localeCompare(b.episodeId) || a.revision.localeCompare(b.revision)) }));
}

async function exportLibrary(source, destination) {
  return publishNew(destination, source.roots || [], async stage => {
    const snapshot = await fence(source);
    for (const {episodeId, revision, sha256} of snapshot.revisions) {
      const row = await source.revision(episodeId, revision);
      check(row?.manifest_sha256 === sha256, "Immutable revision changed during backup.");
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
        check(Buffer.isBuffer(payload) && payload.length === file.size, "Backup blob missing or size mismatch.");
        await put(file.sha256, payload);
      }
    }
    check(isDeepStrictEqual(snapshot, await fence(source)), "Library changed during backup.");
    const envelope = encode({ ...snapshot, timestamp: new Date().toISOString() });
    await fs.writeFile(path.join(stage, "snapshot.json"), envelope, { flag: "wx", mode: 0o600 });
    const sha256 = digest(envelope);
    await verifyLibraryExport(stage, sha256);
    return { sha256 };
  });
}

async function visit(archive, sha256, target, inspectOp) {
  assertAbsolute("archive", archive);
  await assertSourcesOutsideRepository([archive], repo);
  const index = await safeRead(path.join(archive, "snapshot.json"));
  check(hex.test(sha256) && digest(index) === sha256, "Snapshot digest mismatch.");
  const snapshot = json(index);
  const extractionOnly = snapshot?.version === 1;
  check((extractionOnly || snapshot?.version === 2 || snapshot?.version === 3) && validDate(snapshot.timestamp) && Array.isArray(snapshot.revisions),
    "Unsupported or invalid backup format; re-export from the preserved source.");
  const used = new Set();
  let committedBytes = 0, pendingBytes = 0, manifestBytes = 0, transcriptBytes = 0;
  for (const item of descriptors(snapshot, snapshot.revisions, extractionOnly)) {
    const bytes = await safeRead(path.join(archive, "blobs", item.sha256));
    used.add(item.sha256);
    const manifest = parseManifest(bytes, item);
    const packageFiles = new Map();
    const packageHash = createHash("sha256").update(`${item.episodeId}:${item.revision}:`);
    const files = [...manifest.files, { relativePath: "manifest.json", size: bytes.length, sha256: item.sha256 }];
    const dir = !target ? null : item.operation
      ? extractionOnly ? path.join(target, "extracted-pending", item.operation.operationId)
        : path.join(target, "spool", "operations", item.operation.operationId, "staged")
      : path.join(target, "packages", item.episodeId, item.revision);
    for (const file of files) {
      const payload = file.relativePath === "manifest.json" ? bytes
        : await safeRead(path.join(archive, "blobs", file.sha256), file.size);
      check(payload.length === file.size && digest(payload) === file.sha256, "Backup blob size or digest mismatch.");
      if (item.operation) pendingBytes += payload.length;
      else {
        committedBytes += payload.length;
        if (file.relativePath === "manifest.json") manifestBytes += payload.length;
        if (file.relativePath === "transcript.json") transcriptBytes += payload.length;
      }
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
    if (dir && item.operation && !extractionOnly) {
      await writeOperation(target, snapshot.timestamp, item.operation, manifest,
        files.map(({ relativePath, size, sha256 }) => ({ relativePath, size, sha256 })));
    }
  }
  const entries = await fs.readdir(path.join(archive, "blobs"));
  check(entries.length === used.size && entries.every(name => used.has(name)), "Unexpected backup blob.");
  if (inspectOp !== undefined) {
    const observed = snapshot.pending.find(p => p.operationId === inspectOp?.operationId);
    if (extractionOnly || !observed?.receiptAt) return null;
    const rollback = inspectOp.isRollback === true;
    const manifestSha256 = rollback ? inspectOp.manifestSha256 : inspectOp.files?.find(f => f.relativePath === "manifest.json")?.sha256;
    check((observed.kind === "rollback") === rollback && sameGrant(inspectOp.binding, observed.binding) &&
      observed.manifestSha256 === manifestSha256 && ["episodeId", "revisionId", "expectedCatalogRevision", "expectedSwitchId",
        "localLessonId"].every(key => inspectOp[key] === observed[key]), "Archived receipt does not match operation.");
    return { committedAt: observed.receiptAt };
  }
  if (target) {
    for (const op of snapshot.pending.filter(p => p.kind === "rollback")) {
      await writeOperation(target, snapshot.timestamp, op, {}, []);
    }
    await fs.writeFile(path.join(target, "catalog.json"), encode(snapshot.catalog), { flag: "wx", mode: 0o600 });
    await fs.writeFile(path.join(target, "snapshot.json"), index, { flag: "wx", mode: 0o600 });
  }
  return { episodes: snapshot.catalog.length, pending: snapshot.pending.length, blobs: used.size, extractionOnly,
    fullRevisionInventory: snapshot.version === 3, revisions: snapshot.revisions.length,
    committedBytes, pendingBytes, manifestBytes, transcriptBytes };
}

async function writeOperation(target, timestamp, op, manifest, files) {
  const { kind, receiptAt, manifestSha256, ...fields } = op;
  const dir = path.join(target, "spool", "operations", op.operationId);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const record = { schemaVersion: 1, ...fields, ...(kind === "rollback" ? { isRollback: true, manifestSha256 } : {}),
    manifest, files, createdAt: timestamp, updatedAt: timestamp };
  await fs.writeFile(path.join(dir, "operation.json"), encode(record), { flag: "wx", mode: 0o600 });
  if (kind === "upload") {
    const intents = path.join(target, "spool", "intents");
    const { localLessonId: lessonId, episodeId, binding, expectedCatalogRevision, expectedSwitchId, operationId } = op;
    await fs.mkdir(intents, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(intents, `${lessonId}.json`), encode({
      lessonId, episodeId, binding, expectedCatalogRevision, expectedSwitchId, operationId, createdAt: timestamp
    }), { flag: "wx", mode: 0o600 });
  }
}

const verifyLibraryExport = (archive, sha256) => visit(archive, sha256);
const inspectLibraryReceipt = (archive, sha256, operation) => visit(archive, sha256, null, operation ?? null);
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
    async revisions() {
      const { ownerId } = identity || await this.binding();
      const rows = await remote.listCloudLibraryRevisions();
      check(Array.isArray(rows) && rows.every(r => r?.owner_id === ownerId), "Invalid immutable revision owner.");
      return rows.map(r => ({ episodeId: r.episode_id, revision: r.revision, sha256: r.manifest_sha256 }));
    },
    async pending() {
      if ((await spoolStore.listIncompleteIntents()).length) throw new Error("Unstaged intent; retry staging before backup.");
      const pending = [];
      for (const op of await spoolStore.listOperations()) {
        if (op?.state === "committed") continue;
        check(op?.schemaVersion === 1 && Array.isArray(op.files) && (op.isRollback === undefined || op.isRollback === true), pendingError);
        const rollback = op.isRollback === true;
        const file = op.files.find(f => f?.relativePath === "manifest.json");
        check(rollback ? op.files.length === 0 && keys(op.manifest, []) : file && op.manifestSha256 === undefined, pendingError);
        const descriptor = { kind: rollback ? "rollback" : "upload", operationId: op.operationId, episodeId: op.episodeId,
          revisionId: op.revisionId, localLessonId: op.localLessonId, binding: op.binding, state: op.state,
          expectedCatalogRevision: op.expectedCatalogRevision, expectedSwitchId: op.expectedSwitchId,
          manifestSha256: rollback ? op.manifestSha256 : file.sha256, attempts: op.attempts ?? 0,
          nextAttemptAt: op.nextAttemptAt ?? null, receiptAt: null };
        validatePending(descriptor, identity || await this.binding());
        if (!rollback) {
          let intent;
          try { intent = await spoolStore.readIntent(op.localLessonId); } catch { throw new Error(pendingError); }
          check(intent && intent.operationId === op.operationId && matchesSaveIntent(op, intent), pendingError);
          const bytes = await spoolStore.readFile(op.operationId, "manifest.json");
          const manifest = parseManifest(bytes, { episodeId: op.episodeId, revision: op.revisionId, sha256: descriptor.manifestSha256 });
          check(isDeepStrictEqual(op.manifest, manifest) && isDeepStrictEqual(op.files, [
            ...manifest.files.map(({ relativePath, size, sha256 }) => ({ relativePath, size, sha256 })),
            { relativePath: "manifest.json", size: bytes.length, sha256: digest(bytes) }
          ]), pendingError);
        }
        // Even a staged operation may have been committed by a second copy.
        // No matching live grant means no receipt evidence, never assumed success.
        const grant = await remote.readCloudLibraryConsent(op.binding);
        if (grant && grant.revoked_at === null && grant.accepted_at === op.binding.acceptedAt) {
          const receipt = await remote.reconcileCloudLibraryOperation(op);
          check(receipt?.committed === false || (receipt?.committed === true && validDate(receipt.committedAt)), "Invalid backup receipt.");
          if (receipt.committed) descriptor.receiptAt = receipt.committedAt;
        }
        pending.push(descriptor);
      }
      return pending;
    },
    async revision(id, rev) {
      const descriptor = await remote.readCloudLibraryRevision(id, rev);
      return { manifest_sha256: descriptor?.manifestSha256 };
    },
    committedFile: (id, rev, name) => remote.downloadCloudLibraryFile(identity.ownerId, id, rev, name),
    pendingFile: (op, name) => spoolStore.readFile(op, name)
  };
}

module.exports = { recoverySource, libraryFence: fence, exportLibrary, verifyLibraryExport, restoreLibrary, inspectLibraryReceipt };
