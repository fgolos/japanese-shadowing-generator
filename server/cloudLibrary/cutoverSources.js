"use strict";

const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual: equal } = require("node:util");
const { verifySnapshot, assertAbsolute, assertNoReparseAncestors, assertSafeDestination,
  assertSourcesOutsideRepository, assertSafeComponent } = require("../libraryBackup");
const { verifyLibraryExport } = require("./recovery");
const { validIdentity } = require("./cloudLibraryStore");
const { CATALOG_COLUMNS, TRANSCRIPT_COLUMNS, verifyManifest } = require("../cloudPublish/remote");
const { sha256Hex: hash, canonicalJson, UUID_PATTERN: uuid, MAX_OBJECT_BYTES, TRANSCRIPT_MAX_BYTES,
  looksLikeMp3, objectPathOf } = require("../cloudPublish/common");
const { rowProblems } = require("../cloudPublish/plan");
const { ORIGINAL_FILES, parseCloudLibraryPackage } = require("./cloudLibraryPackage");
const { buildTranscriptPayload } = require("../generation/transcriptView");
const core = require("../../learning-app/scripts/transcript-core");

const repo = path.resolve(__dirname, "../..");
const hex = /^[0-9a-f]{64}$/;
const matches = (re, v) => typeof v === "string" && re.test(v);
const exact = (obj, keys) => obj && typeof obj === "object" && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
function need(ok, message) { if (!ok) throw new Error(message); }
function parse(bytes) {
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new Error("Invalid cutover archive JSON."); }
}
const encode = obj => Buffer.from(canonicalJson(obj));
const textPath = row => `transcripts/${row.episode_id}/${row.revision}.json`;
const audioPath = object => `objects/${object.path}`;
const cmp = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const sorted = (rows, key) => [...rows].sort((a,b) => cmp(a[key], b[key]));
const date = v => typeof v === "string" && Number.isFinite(Date.parse(v));
async function outside(root) {
  assertAbsolute("archive", root);
  await assertSourcesOutsideRepository([root], repo);
  await assertNoReparseAncestors(root);
}

// Use the very bytes read through the checked file descriptor, never a later path read.
async function readFile(root, name, sha256, size) {
  need(typeof name === "string" && !name.includes("\\"), "Invalid archive file name.");
  for (const component of name.split("/")) assertSafeComponent(component, "archive");
  const file = path.join(root, ...name.split("/"));
  await assertNoReparseAncestors(file);
  const before = await fs.lstat(file, { bigint: true });
  need(before.isFile() && before.nlink === 1n, "Archive entry is not a single regular file.");
  const fd = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = await fd.stat({ bigint: true });
    need(stat.isFile() && stat.nlink === 1n && stat.ino === before.ino && stat.dev === before.dev &&
      (size === undefined || BigInt(size) === stat.size), "Archive file changed or has incorrect size.");
    const bytes = await fd.readFile();
    need((size === undefined || bytes.length === size) && (sha256 === undefined ||
      (matches(hex, sha256) && hash(bytes) === sha256)), "Archive file digest mismatch.");
    return bytes;
  } finally { await fd.close(); }
}

function validateLegacy({ version, binding, catalog, transcripts, objects }, downloaded = true) {
  need(exact(binding, ["projectId","ownerId"]) && validIdentity(binding), "Invalid legacy owner/project binding.");
  need(Array.isArray(catalog) && Array.isArray(transcripts) && Array.isArray(objects), "Invalid legacy inventory.");
  const ids = new Map(), paths = new Map();
  for (const r of catalog) {
    need(exact(r, CATALOG_COLUMNS) && matches(uuid, r.id) && !ids.has(r.id) &&
      matches(hex, r.audio_sha256) && r.revision === r.audio_sha256.slice(0,16) &&
      !rowProblems(r).length && r.audio_path === objectPathOf(r.id, r.revision) &&
      typeof r.coverage_verified === "boolean" && (r.duration_sec === null || (Number.isFinite(r.duration_sec) && r.duration_sec > 0)) &&
      date(r.created_at) && date(r.published_at) && [r.current_topic_ids,r.review_topic_ids,r.requested_topic_ids]
        .every(list => Array.isArray(list) && list.every(v => typeof v === "string")), "Invalid or duplicate legacy catalog row.");
    ids.set(r.id, r);
    paths.set(r.audio_path, r.audio_bytes);
  }
  const seen = new Set();
  for (const t of transcripts) {
    need(exact(t, [...TRANSCRIPT_COLUMNS, "published_at"]) && date(t.published_at) &&
      ids.get(t.episode_id)?.revision === t.revision && matches(uuid, t.episode_id) &&
      !seen.has(t.episode_id) && matches(hex, t.body_sha256) && Number.isSafeInteger(t.body_bytes) &&
      t.body_bytes > 0 && t.body_bytes <= TRANSCRIPT_MAX_BYTES && typeof t.has_sync === "boolean",
    "Stray, duplicate or invalid legacy transcript.");
    seen.add(t.episode_id);
  }
  const found = new Set();
  for (const o of objects) {
    const pinned = downloaded && version === 2;
    need(exact(o, pinned ? ["path","size","createdAt","sha256"] : ["path","size","createdAt"]) &&
      typeof o.path === "string" && !found.has(o.path) && Number.isSafeInteger(o.size) &&
      o.size > 0 && o.size <= MAX_OBJECT_BYTES && (o.createdAt === null || date(o.createdAt)),
    "Invalid or duplicate legacy audio object.");
    const [prefix,id,file,...extra] = o.path.split("/");
    need(prefix === "episodes" && matches(uuid,id) && matches(/^[a-f0-9]{16}\.mp3$/,file) && !extra.length &&
      (!pinned || (matches(hex,o.sha256) && file === o.sha256.slice(0,16)+".mp3")) &&
      (paths.has(o.path) ? paths.get(o.path) === o.size && (!pinned || ids.get(id).audio_sha256 === o.sha256)
        : version === 2), "Invalid legacy object path, digest or size.");
    found.add(o.path);
  }
  need([...paths.keys()].every(p => found.has(p)), "Legacy catalog references missing audio.");
}

function transcriptDocument(row, bytes, catalog) {
  need(bytes.length === row.body_bytes && hash(bytes) === row.body_sha256, "Legacy transcript digest mismatch.");
  const doc = parse(bytes), clean = core.sanitizeTranscriptPayload(doc);
  need(exact(doc, ["status","revision","kind","hasSync","episode","sync"]) && doc.status === "ok" && doc.kind === "real" &&
    doc.revision === row.revision && doc.hasSync === row.has_sync && clean.ok && !clean.syncDamaged &&
    equal(clean.episode, doc.episode) && (row.has_sync
      ? clean.instances.length && catalog.duration_sec > 0 && core.timingsFitAudio(clean.instances, catalog.duration_sec) &&
        equal(doc.sync, { durationMs: clean.durationMs, instances: clean.instances })
      : doc.sync === null), "Legacy transcript is not bound to the catalog recording.");
  return doc;
}

const listingPin = snap => hash(encode({...snap, objects:snap.objects.map(({path,size,createdAt})=>({path,size,createdAt}))}));

async function captureLegacy(remote, put, expectedListing) {
  // Upstream errors can include a response body. Never propagate it or attach the session to evidence.
  const call = async (method, ...args) => {
    try { return await remote[method](...args); }
    catch { throw new Error(`Legacy owner read failed (${method}); nothing is authorized.`); }
  };
  const first = await call("getCloudLibraryIdentity");
  const binding = { projectId: first.projectId, ownerId: first.ownerId };
  const catalog = sorted(await call("listCatalog"), "id");
  const text = await call("listTranscripts", { backup: true });
  const listing = await call("listEpisodeObjects", { strict: true });
  need(text?.available === true && listing?.strict === true && Array.isArray(listing.skippedFolders) &&
    !listing.skippedFolders.length, "Incomplete legacy transcript or object listing.");
  const snapshot = { version: 2, binding, catalog, transcripts: sorted(text.rows, "episode_id"),
    objects: sorted(listing.objects, "path").map(o => ({...o})) };
  validateLegacy(snapshot,false);
  if (expectedListing !== undefined) need(listingPin(snapshot) === expectedListing, "Legacy listing changed before payload read.");
  const byId = new Map(catalog.map(r => [r.id, r]));
  for (const o of snapshot.objects) {
    const bytes = await call("downloadObject", o.path, o.size);
    need(Buffer.isBuffer(bytes) && bytes.length === o.size && looksLikeMp3(bytes), "Legacy audio digest or format mismatch.");
    o.sha256 = hash(bytes);
    if (put) await put(audioPath(o), bytes);
  }
  validateLegacy(snapshot);
  for (const t of snapshot.transcripts) {
    const actual = await call("downloadTranscript", t.episode_id, t.revision);
    need(actual?.body_sha256 === t.body_sha256 && actual.has_sync === t.has_sync && typeof actual.body === "string",
      "Legacy transcript listing differs from download.");
    const bytes = Buffer.from(actual.body);
    transcriptDocument(t, bytes, byId.get(t.episode_id));
    if (put) await put(textPath(t), bytes);
  }
  const last = await call("getCloudLibraryIdentity", binding);
  need(last.projectId === first.projectId && last.ownerId === first.ownerId &&
    last.sessionEpoch === first.sessionEpoch, "Legacy owner changed during read.");
  return snapshot;
}

async function legacyFence(remote, expectedListing) { return hash(encode(await captureLegacy(remote, undefined, expectedListing))); }

async function writeNew(root, name, bytes) {
  const file = path.join(root, ...name.split("/"));
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await assertNoReparseAncestors(file);
  await fs.writeFile(file, bytes, { flag: "wx", mode: 0o600 });
}

// Exclusive mkdir, not rename-over-existing: even a preexisting empty target is protected.
// The envelope is written last and only a fully verified directory is returned to the caller.
async function newTarget(dest, roots, build) {
  await outside(dest);
  for (const root of roots) assertAbsolute("protected root", root);
  await assertSafeDestination(dest, roots);
  await fs.mkdir(dest, { mode: 0o700 });
  const owner = await fs.lstat(dest, { bigint: true });
  try { return await build(dest); }
  catch (error) {
    const now = await fs.lstat(dest, { bigint: true }).catch(() => null);
    if (now?.isDirectory() && now.ino === owner.ino && now.dev === owner.dev) {
      await fs.rm(dest, { recursive: true, force: true });
    }
    throw error;
  }
}

async function exportLegacy(remote, destination, protectedRoots = []) {
  return newTarget(destination, protectedRoots, async dir => {
    await legacyPayloadDirs(dir);
    const snapshot = await captureLegacy(remote, (name, bytes) => writeNew(dir, name, bytes));
    const fenceSha256 = hash(encode(snapshot));
    need(await legacyFence(remote,listingPin(snapshot)) === fenceSha256, "Legacy source changed during export.");
    const envelope = encode({ ...snapshot, createdAt: new Date().toISOString() }), sha256 = hash(envelope);
    await writeNew(dir, "snapshot.json", envelope);
    await verifyLegacy(dir, sha256);
    return { sha256, fenceSha256 };
  });
}

async function legacyPayloadDirs(root) {
  for (const dir of ["objects","transcripts"]) await fs.mkdir(path.join(root,dir), { mode: 0o700 });
}

async function exactTree(root, names) {
  // Traverse only directories implied by validated descriptors; never follow an unknown path.
  const tree = new Map([["", new Set(["objects","transcripts"])], ["objects", new Set()], ["transcripts", new Set()]]);
  for (const name of names) {
    let parent = "";
    for (const component of name.split("/")) {
      if (!tree.has(parent)) tree.set(parent, new Set());
      tree.get(parent).add(component);
      parent = parent ? `${parent}/${component}` : component;
    }
  }
  for (const [dir, allowed] of tree) {
    const full = path.join(root, dir);
    await assertNoReparseAncestors(full);
    const found = await fs.readdir(full);
    need(found.length === allowed.size && found.every(v => allowed.has(v)), "Unexpected or missing legacy archive entry.");
  }
}

async function visitLegacy(archive, sha256, put) {
  await outside(archive);
  need(matches(hex, sha256), "Independent legacy archive pin required.");
  const bytes = await readFile(archive, "snapshot.json", sha256);
  const { createdAt, ...snap } = parse(bytes);
  need(date(createdAt) && exact(snap, ["version","binding","catalog","transcripts","objects"]) &&
    [1,2].includes(snap.version), "Invalid legacy snapshot format.");
  validateLegacy(snap);
  const texts = new Map(), byId = new Map(snap.catalog.map(r => [r.id, r]));
  const active = new Map(snap.catalog.map(r => [r.audio_path,r]));
  const names = ["snapshot.json", ...snap.objects.map(audioPath), ...snap.transcripts.map(textPath)];
  await exactTree(archive, names);
  for (const o of snap.objects) {
    const name = audioPath(o), payload = await readFile(archive, name, o.sha256 ?? active.get(o.path).audio_sha256, o.size);
    need(looksLikeMp3(payload), "Legacy audio is not MP3.");
    if (put) await put(name, payload);
  }
  for (const t of snap.transcripts) {
    const name = textPath(t), payload = await readFile(archive, name, t.body_sha256, t.body_bytes);
    texts.set(t.episode_id, transcriptDocument(t, payload, byId.get(t.episode_id)));
    if (put) await put(name, payload);
  }
  if (put) await put("snapshot.json", bytes);
  const audioBytes = snap.objects.reduce((n,o) => n + o.size, 0);
  const transcriptBytes = snap.transcripts.reduce((n,t) => n + t.body_bytes, 0);
  return { version:snap.version, sha256, fenceSha256: hash(encode(snap)), listingSha256:listingPin(snap), createdAt, binding: snap.binding,
    retained:snap.objects.filter(o=>!active.has(o.path)),
    totals: { bytes: audioBytes + transcriptBytes, audioBytes, transcriptBytes, indexBytes: bytes.length },
    published: snap.catalog.map(r => ({ legacyId: r.id, audioSha256: r.audio_sha256, revision: r.revision,
      title: r.title, catalog: r, transcript: texts.get(r.id) ?? null })) };
}
const verifyLegacy = (archive, sha256) => visitLegacy(archive, sha256);
async function restoreLegacy(archive, sha256, target, protectedRoots = []) {
  await outside(archive);
  return newTarget(target, [archive, ...protectedRoots], async dir => {
    await legacyPayloadDirs(dir);
    await visitLegacy(archive, sha256, (name, bytes) => writeNew(dir, name, bytes));
    return verifyLegacy(dir, sha256);
  });
}

const original = name => ORIGINAL_FILES.includes(name) || ["study.json", "source-inputs/manifest.json"].includes(name) ||
  /^source-inputs\/image-[0-9]{3,}\.(?:png|jpg|webp)$/.test(name);

async function localSource({ source, archive, sha256 }, entries, blockers, contexts, archiveOnlyIndex) {
  await outside(archive);
  await readFile(archive, "manifest.json", sha256);
  const verified = await verifySnapshot(archive);
  need(verified.ok && verified.manifestSha256 === sha256, "Pinned #140 backup did not verify.");
  const { manifest, semanticSummary: { library } } = verified;
  const read = e => readFile(archive, `payload/${e.alias}/${e.relativePath}`, e.sha256, e.size);
  const context = manifest.entries.find(e => e.alias === "study-context");
  if (context) contexts.set(source, await read(context));
  const libraryFiles = manifest.entries.filter(e => e.alias === "library");
  const indexFile = libraryFiles.find(e => e.relativePath === "index.json");
  const index = indexFile ? parse(await read(indexFile)).lessons : [];
  const indexRows = new Map(index.map(row => [row.lessonId, row]));
  const approvalsFile = manifest.entries.find(e => e.alias === "publication" && e.relativePath === "approvals.json");
  const approvals = approvalsFile ? parse(await read(approvalsFile)).approvals : {};
  for (const localId of library.orphanPackages) blockers.push({ code: "orphan-package", source, localId });
  let unknown = library.unknownEntries;
  if (archiveOnlyIndex) {
    const { relativePath, sha256: fileSha } = archiveOnlyIndex;
    need(indexFile && unknown.includes(relativePath) &&
      libraryFiles.some(f => f.relativePath === relativePath && f.sha256 === fileSha),
    "Archive-only index does not match the verified backup.");
    unknown = unknown.filter(name => name !== relativePath);
  }
  if (unknown.length) blockers.push({ code: "unknown-library-files", source, count: unknown.length });
  const evidence = { source, sha256, snapshotId: manifest.snapshotId, createdAt: manifest.createdAtUtc,
    ...(archiveOnlyIndex ? { archiveOnlyIndex } : {}),
    repoSha: manifest.repoSha, catalogSha256: manifest.catalogSha256, indexSha256: indexFile?.sha256 ?? null,
    approvalsSha256: approvalsFile?.sha256 ?? null, studyContextSha256: context?.sha256 ?? null,
    files: verified.totals.files, bytes: verified.totals.bytes,
    deletedIndexRows: index.filter(r => r.deletedAt).map(r => r.lessonId) };
  for (const {lessonId: localId, activeVersionId, previousVersionId} of library.versions) {
    const groups = new Map();
    const prefix = `${localId}/`;
    const row = indexRows.get(localId);
    for (const f of libraryFiles.filter(e => e.relativePath.startsWith(prefix))) {
      const rel = f.relativePath.slice(prefix.length);
      if (rel === "package-versions.json") continue;
      if (rel === "cloud-library-owned") {
        // A staged/previously committed cloud save is not proof of a new local import.
        blockers.push({ code: "local-cloud-owned-marker", source, localId, markerSha256: f.sha256 });
        continue;
      }
      const parts = rel.split("/");
      const versioned = parts[0] === "versions";
      if (versioned && (!matches(uuid, parts[1]) || parts.length < 3)) {
        blockers.push({ code: "unknown-version-files", source, localId }); continue;
      }
      const version = versioned ? parts[1] : "initial", name = versioned ? parts.slice(2).join("/") : rel;
      if (!groups.has(version)) groups.set(version, []);
      groups.get(version).push({ name, f });
    }
    // Include empty/damaged unreferenced version directories observed by #140, too.
    const versions = new Set([activeVersionId, previousVersionId, ...groups.keys(),
      ...library.unreferencedVersions.filter(v => v.startsWith(prefix)).map(v => v.slice(prefix.length))].filter(Boolean));
    for (const version of versions) {
      if (version !== "initial" && !matches(uuid, version)) {
        blockers.push({ code: "unknown-retained-version", source, localId }); continue;
      }
      const position = version === activeVersionId ? "active" : version === previousVersionId ? "previous" : "retained";
      const locator = { source, localId, version, position };
      const descriptors = groups.get(version) || [];
      if (descriptors.some(f => !original(f.name))) {
        blockers.push({ code: "unclassified-package-files", ...locator }); continue;
      }
      if (descriptors.length > 255 || descriptors.some(({f}) => f.size > MAX_OBJECT_BYTES) ||
        descriptors.reduce((n, {f}) => n + f.size, 0) > 128 * 1024 * 1024) {
        blockers.push({ code: "package-too-large", ...locator }); continue;
      }
      const files = new Map();
      for (const {name, f} of descriptors) files.set(name, await read(f));
      let record;
      try {
        need(ORIGINAL_FILES.every(name => files.has(name)), "Incomplete originals.");
        ({ record } = parseCloudLibraryPackage(localId, files, { includeSourceDataUrls: false }));
        need(record.metadata.lessonId === localId, "Package identity mismatch.");
      } catch {
        blockers.push({ code: "incomplete-or-unsupported-original", ...locator }); continue;
      }
      const indexTitle = position === "active" || row?.hasCustomDisplayName ? row?.displayName : null;
      const title = indexTitle || record.validationMeta.displayTitle || record.generationResult.episode.title;
      entries.push({ ...locator, files, title, audioSha256: hash(record.audioBuffer), metadata: record.metadata,
        index: row, approval: approvals?.[localId] ?? null, provenance: { snapshotId: manifest.snapshotId,
          sha256, indexSha256: evidence.indexSha256, approvalsSha256: evidence.approvalsSha256 } });
    }
  }
  return evidence;
}

async function cloudSource({ archive, sha256 }, blockers) {
  await outside(archive);
  const bytes = await readFile(archive, "snapshot.json", sha256);
  const verified = await verifyLibraryExport(archive, sha256);
  need(verified.fullRevisionInventory, "A v3 full-revision #142 recovery export is required for cutover.");
  const snap = parse(bytes), cloudEntries = [], pendingEntries = [];
  async function load(episodeId, version, manifestSha256, position, op) {
    need(matches(hex, manifestSha256), "Invalid recovery manifest digest.");
    const manifest = parse(await readFile(archive, `blobs/${manifestSha256}`, manifestSha256));
    verifyManifest(manifest, episodeId, version);
    const files = new Map();
    for (const f of manifest.files) {
      if (f.relativePath !== "transcript.json") {
        need(original(f.relativePath), "Unexpected recovery original.");
        files.set(f.relativePath, await readFile(archive, `blobs/${f.sha256}`, f.sha256, f.size));
      }
    }
    const metadata = parse(files.get("metadata.json"));
    need(matches(uuid, metadata.lessonId) && (!op || metadata.lessonId === op.localLessonId), "Recovery original lesson identity mismatch.");
    return { source: "cloud", localId: episodeId, version, position, files, title: manifest.title,
      audioSha256: manifest.audioSha256, metadata, episodeId, provenance: { sha256, manifestSha256,
        originalLessonId: metadata.lessonId, operationId: op?.operationId ?? null } };
  }
  for (const r of snap.revisions) {
    const row = snap.catalog.find(c => c.episode_id === r.episodeId);
    const position = row?.active_revision === r.revision ? "active" : row?.previous_revision === r.revision ? "previous" : "retained";
    const e = await load(r.episodeId, r.revision, r.sha256, position);
    e.listenerVisible = position === "active" && row.listener_visible === true;
    if (!row) blockers.push({ code: "uncatalogued-cloud-revision", localId: r.episodeId, version: r.revision });
    if (position === "active") {
      need(row.active_revision !== row.previous_revision && (row.audio_sha256 === undefined ||
        (row.audio_sha256 === e.audioSha256 && row.audio_bytes === e.files.get("audio.mp3").length)),
      "Recovery catalog audio disagrees with active package.");
    }
    cloudEntries.push(e);
  }
  for (const op of snap.pending) {
    blockers.push({ code: "pending-operation", operationId: op.operationId, kind: op.kind, state: op.state });
    if (op.kind === "upload") pendingEntries.push(await load(op.episodeId, op.revisionId, op.manifestSha256, "retained", op));
  }
  return { catalog: snap.catalog, pending: snap.pending, revisions: snap.revisions, cloudEntries, pendingEntries, binding: snap.binding,
    evidence: { sha256, binding: snap.binding, createdAt: snap.timestamp, episodes: verified.episodes, pending: verified.pending,
      bytes: verified.committedBytes, pendingBytes: verified.pendingBytes, manifestBytes: verified.manifestBytes,
      transcriptBytes: verified.transcriptBytes, revisions: verified.revisions, indexBytes: bytes.length } };
}

function transcriptMatches(entry, legacy) {
  if (!legacy.transcript) return true;
  const { record } = parseCloudLibraryPackage(entry.localId, entry.files, { includeSourceDataUrls: false });
  const payload = buildTranscriptPayload({ storageKind: record.storageKind, episode: record.generationResult.episode, sync: record.sync });
  const clean = core.sanitizeTranscriptPayload(payload);
  if (!clean.ok || !equal(clean.episode, legacy.transcript.episode)) return false;
  const hasSync = payload.hasSync && !clean.syncDamaged && core.sanitizeSyncInstances(record.sync.instances).valid &&
    clean.instances.length > 0 && legacy.catalog.duration_sec > 0 && core.timingsFitAudio(clean.instances, legacy.catalog.duration_sec);
  return equal(legacy.transcript.sync, hasSync ? { durationMs: clean.durationMs, instances: clean.instances } : null);
}

async function loadSources(config) {
  const { snapshots, legacy, cloud, mappings = [] } = config || {};
  need(Array.isArray(snapshots) && snapshots.length === 2 && snapshots.every(s =>
    matches(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/, s?.source) && s.source.toLowerCase() !== "cloud") &&
    new Set(snapshots.map(s => s.source.toLowerCase())).size === 2 && snapshots[0].sha256 !== snapshots[1].sha256 &&
    [...snapshots, legacy, cloud].every(s => typeof s?.archive === "string" && matches(hex, s.sha256)),
  "Two distinct pinned #140 snapshots, a legacy export and a #142 archive are required.");
  need(Array.isArray(mappings) && mappings.every(m => exact(m, ["legacyId","source","localId","version"])),
    "Invalid explicit legacy mapping.");
  const entries = [], blockers = [], snapshotEvidence = [], contexts = new Map();
  const { archiveOnlyIndex } = config;
  if (archiveOnlyIndex !== undefined) {
    need(exact(archiveOnlyIndex, ["source","snapshotSha256","relativePath","sha256"]) &&
      matches(/^index\.json\.backup-[0-9]{13}$/, archiveOnlyIndex.relativePath) && matches(hex, archiveOnlyIndex.sha256) &&
      snapshots.some(s => s.source === archiveOnlyIndex.source && s.sha256 === archiveOnlyIndex.snapshotSha256),
    "Invalid archive-only index disposition.");
  }
  for (const s of snapshots) snapshotEvidence.push(await localSource(s, entries, blockers, contexts,
    archiveOnlyIndex?.source === s.source ? archiveOnlyIndex : undefined));
  let contextSource = config.studyContextSource;
  if (contextSource !== undefined) need(contexts.has(contextSource), "Selected snapshot has no saved study context.");
  else if (new Set([...contexts.values()].map(bytes => hash(bytes))).size > 1) {
    blockers.push({code:"select-study-context-source"});
  } else contextSource = contexts.keys().next().value;
  const contextBytes = contexts.get(contextSource) ?? null;
  need(snapshotEvidence[0].snapshotId !== snapshotEvidence[1].snapshotId, "A copied #140 snapshot is not a second source.");
  const l = await verifyLegacy(legacy.archive, legacy.sha256);
  need(l.version === 2, "Re-export legacy audio for complete retained-object evidence.");
  const c = await cloudSource(cloud, blockers);
  need(equal(l.binding, c.binding), "Legacy and #142 owner/project bindings differ.");
  const published = l.published;
  need(mappings.every(m => published.some(p => p.legacyId === m.legacyId)), "Unknown legacy publication mapping.");
  for (const p of published) {
    const links = mappings.filter(m => m.legacyId === p.legacyId);
    const m = links.length === 1 && links[0];
    const e = m && [...entries, ...c.cloudEntries].find(e => e.source === m.source && e.localId === m.localId && e.version === m.version);
    p.mapping = null;
    if (e?.position === "active" && (e.source !== "cloud" || e.listenerVisible === true) &&
      p.audioSha256 === e.audioSha256 && transcriptMatches(e, p)) p.mapping = { ...m };
    else blockers.push({ code: "unproven-legacy-mapping", legacyId: p.legacyId });
  }
  const { retainedMappings = [], keepHidden = [] } = config;
  need(Array.isArray(retainedMappings) && retainedMappings.every(m=>exact(m,["path","source","localId","version"]) &&
    l.retained.some(o=>o.path === m.path)), "Unknown retained object mapping.");
  const retained = l.retained.map(o => {
    const links = retainedMappings.filter(m=>m.path === o.path);
    const m = links[0];
    if (links.length !== 1 || ![...entries,...c.cloudEntries].some(e=>e.source === m.source && e.localId === m.localId &&
      e.version === m.version && e.audioSha256 === o.sha256)) {
      blockers.push({code:"unproven-retained-original",path:o.path});
      return {...o,mapping:null};
    }
    return {...o,mapping:m};
  });
  const hidden = c.catalog.filter(r=>r.listener_visible === false).map(r=>r.episode_id).sort();
  need(Array.isArray(keepHidden) && new Set(keepHidden).size === keepHidden.length &&
    keepHidden.every(id=>hidden.includes(id)), "Unknown hidden episode disposition.");
  for (const id of hidden) if (!keepHidden.includes(id)) blockers.push({code:"confirm-keep-hidden",episodeId:id});
  return { entries, blockers, contextBytes, published, publishedOnly: published, cloudEntries: c.cloudEntries, pendingEntries: c.pendingEntries,
    catalog: c.catalog, pending: c.pending, revisions: c.revisions, binding: c.binding,
    evidence: { snapshots: snapshotEvidence, studyContext:{source:contextSource ?? null,sha256:contextBytes && hash(contextBytes)},
      baselineBytes: c.evidence.bytes + l.totals.bytes,
      legacy: { sha256: legacy.sha256, fenceSha256: l.fenceSha256, listingSha256:l.listingSha256, binding: l.binding, createdAt: l.createdAt, retained, ...l.totals },
      cloud: {...c.evidence,hidden,keepHidden:[...keepHidden].sort()} } };
}

module.exports = { loadSources, exportLegacy, legacyFence, verifyLegacy, restoreLegacy };
