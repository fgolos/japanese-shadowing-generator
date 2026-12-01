"use strict";

// Offline publication package (issue #39): the local, non-destructive "what would be
// published" boundary. It decides which saved episodes are eligible, records the owner's
// explicit approval, and writes a self-contained package folder (manifest + MP3 files) that a
// LATER, separately approved step could upload. This module never uploads, never opens a
// network connection and never changes the library.
//
// What a package contains: the listener-facing facts of each approved study-ready episode (id,
// title, goal, requested topic ids, duration) and its MP3. An approval covers the recording AND
// exactly these facts: changing either one needs a new approval. What it never contains: the
// episode's source inputs (they may hold the owner's textbook images), the generation result
// and transcript, diagnostics, request ids, play counts, favourites, local paths or any
// setting. The manifest is built from an allow-list, so a new library field cannot leak into
// it by accident.

const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { pipeline } = require("node:stream/promises");
const { Transform, Writable } = require("node:stream");

const { toLibraryRecord } = require("../generation/libraryEpisodeView");
const { PUBLICATION_ERROR_CODES, LESSON_ID_PATTERN, publicationError } = require("./approvalStore");
const { LISTENER_METADATA_KEYS, listenerMetadata, changedMetadataFields, isPlainObject } = require("./listenerMetadata");

const PUBLICATION_SCHEMA_VERSION = 1;
const PUBLICATION_KIND = "japanese-shadowing-publication";
const MANIFEST_FILE = "manifest.json";
const AUDIO_DIR = "audio";
const REVISION_LENGTH = 16;

const STATUS = Object.freeze({
  NOT_STUDY_READY: "not_study_ready",
  AUDIO_MISSING: "audio_missing",
  NOT_APPROVED: "not_approved",
  APPROVED: "approved",
  NEEDS_REAPPROVAL: "needs_reapproval"
});

const MANIFEST_EPISODE_KEYS = Object.freeze(["id", "revision", ...LISTENER_METADATA_KEYS, "audio"]);
const MANIFEST_AUDIO_KEYS = Object.freeze(["file", "contentType", "bytes", "sha256"]);
const MANIFEST_COVERAGE_KEYS = Object.freeze(["basis", "verified"]);
const GOALS = new Set(["speak", "grammar", "shadow", "dialogue", null]);

const isTopicIdList = (value) => Array.isArray(value) && value.every((id) => typeof id === "string" && /^mn-\d{1,2}-[a-z0-9-]+$/.test(id));
const sameKeys = (value, allowed) => Boolean(value) && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).length === allowed.length && allowed.every((key) => key in value);

async function hashFile(filePath) {
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  await pipeline(
    fs.createReadStream(filePath),
    new Transform({
      transform(chunk, _encoding, callback) {
        hash.update(chunk);
        bytes += chunk.length;
        callback(null, chunk);
      }
    }),
    new Writable({ write(_chunk, _encoding, callback) { callback(); } })
  );
  return { sha256: hash.digest("hex"), bytes };
}

const revisionOf = (sha256) => String(sha256).slice(0, REVISION_LENGTH);

// One row per saved episode with its publication status. Reads only: the library store is used
// through its listing and audio-location calls, and the audio is hashed from where it is.
// `onlyIds` (optional) narrows it to those episodes, so a single-episode screen does not hash the whole library.
async function inspectEpisodes({ libraryStore, approvalStore, onlyIds }) {
  const approvals = (await approvalStore.read()).approvals;
  const wanted = Array.isArray(onlyIds) ? new Set(onlyIds) : null;
  const entries = (await libraryStore.listLessons({ localOnly: true })).filter((entry) => !wanted || wanted.has(entry.lessonId));
  const rows = [];
  for (const entry of entries) {
    const record = toLibraryRecord(entry);
    const approval = approvals[record.id] || null;
    const metadata = listenerMetadata(record);
    const row = { id: record.id, record, metadata, status: null, reason: null, changes: [], revision: null, sha256: null, bytes: null, approval };

    if (!record.studyReady) {
      row.status = STATUS.NOT_STUDY_READY;
      row.reason = record.audioKind === "test_audio" ? "test_audio" : "no_audio";
      rows.push(row);
      continue;
    }
    let located;
    try {
      located = await libraryStore.getLessonAudioFile(record.id);
    } catch (_error) {
      row.status = STATUS.AUDIO_MISSING;
      row.reason = "audio_file_missing";
      rows.push(row);
      continue;
    }
    const hashed = await hashFile(located.filePath);
    row.sha256 = hashed.sha256;
    row.bytes = hashed.bytes;
    row.revision = revisionOf(hashed.sha256);
    row.filePath = located.filePath;
    if (!approval) {
      row.status = STATUS.NOT_APPROVED;
    } else {
      // What changed since the approval: the recording, and/or which listener details. An approval
      // from before details were recorded has no snapshot to compare, so it must be given again.
      if (approval.revision !== row.revision) row.changes.push("audio");
      if (!approval.metadata) {
        row.changes.push("details_not_recorded");
      } else {
        row.changes.push(...changedMetadataFields(approval.metadata, metadata));
      }
      row.status = row.changes.length === 0 ? STATUS.APPROVED : STATUS.NEEDS_REAPPROVAL;
      row.reason = row.changes.length === 0 ? null : `changed since approval: ${row.changes.join(", ")}`;
    }
    rows.push(row);
  }
  return rows;
}

// The explicit approval. Only a study-ready episode with its audio on disk can be approved, and
// the approval names the exact recording (revision) the owner approved.
// `beforeApprove(row)` (optional) sees the exact inspection the approval is made from and may throw to refuse it,
// so a caller can bind the approval to what its user reviewed with no gap in between.
async function approveEpisode({ libraryStore, approvalStore, lessonId, note, beforeApprove }) {
  if (!LESSON_ID_PATTERN.test(String(lessonId || ""))) {
    throw publicationError(PUBLICATION_ERROR_CODES.INVALID_ID, "The episode id is not a valid library id.");
  }
  const row = (await inspectEpisodes({ libraryStore, approvalStore })).find((candidate) => candidate.id === lessonId);
  if (!row) {
    throw publicationError(PUBLICATION_ERROR_CODES.EPISODE_NOT_FOUND, `No saved episode ${lessonId}.`);
  }
  if (row.status === STATUS.NOT_STUDY_READY) {
    throw publicationError(
      PUBLICATION_ERROR_CODES.NOT_STUDY_READY,
      row.reason === "test_audio"
        ? "This episode is test audio (a mock tone). Only real-speech, study-ready episodes can be published."
        : "This episode has no audio. Only real-speech, study-ready episodes can be published."
    );
  }
  if (row.status === STATUS.AUDIO_MISSING) {
    throw publicationError(PUBLICATION_ERROR_CODES.AUDIO_MISSING, "The audio file of this episode is missing from the library.");
  }
  if (typeof beforeApprove === "function") beforeApprove(row);
  const approval = await approvalStore.approve(lessonId, { revision: row.revision, metadata: row.metadata }, note);
  return { id: lessonId, revision: row.revision, metadata: row.metadata, approval };
}

// True when child is parent or lies below it. A ".." SEGMENT means outside; a folder that merely
// starts with two dots (for example "..out") is a normal child.
function isInside(parent, child) {
  const relative = path.relative(parent, child);
  if (relative === "") return true;
  const first = relative.split(path.sep)[0];
  return first !== ".." && !path.isAbsolute(relative);
}

// The real location of a path that may not exist yet: the real path of its nearest existing
// ancestor (links and junctions resolved) plus the missing tail. Lexical comparison alone would
// let a junction point an export into the library.
async function realLocation(target) {
  const tail = [];
  let current = path.resolve(target);
  for (;;) {
    try {
      return path.join(await fsp.realpath(current), ...tail.reverse());
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

// The package folder is created fresh (or must be empty), and must not overlap the library, so
// an export can never overwrite or sit among the owner's episodes.
async function assertSafeOutputDir(outDir, libraryRoot) {
  if (typeof outDir !== "string" || !outDir.trim()) {
    throw publicationError(PUBLICATION_ERROR_CODES.UNSAFE_OUTPUT, "An output folder is required.");
  }
  const resolved = path.resolve(outDir);
  const library = path.resolve(libraryRoot);
  const realOut = await realLocation(resolved);
  const realLibrary = await realLocation(library);
  if (isInside(library, resolved) || isInside(resolved, library) || isInside(realLibrary, realOut) || isInside(realOut, realLibrary)) {
    throw publicationError(PUBLICATION_ERROR_CODES.UNSAFE_OUTPUT, `Refusing ${resolved}: it overlaps the library folder ${library}.`);
  }
  try {
    if ((await fsp.lstat(resolved)).isSymbolicLink()) {
      throw publicationError(PUBLICATION_ERROR_CODES.UNSAFE_OUTPUT, `Refusing ${resolved}: it is a link. Use a real folder.`);
    }
  } catch (error) {
    if (error && error.code && String(error.code).startsWith("PUBLICATION_")) throw error;
  }
  let entries = null;
  try {
    entries = await fsp.readdir(resolved);
  } catch (error) {
    if (!error || error.code !== "ENOENT") {
      throw publicationError(PUBLICATION_ERROR_CODES.UNSAFE_OUTPUT, `Cannot use ${resolved}: ${error && error.message}`);
    }
  }
  if (entries && entries.length > 0) {
    throw publicationError(PUBLICATION_ERROR_CODES.UNSAFE_OUTPUT, `Refusing ${resolved}: the folder is not empty. Export into a new or empty folder.`);
  }
  return { resolved, existed: entries !== null };
}

function manifestEpisode(row, audioFile) {
  return {
    id: row.id,
    revision: row.revision,
    ...row.metadata,
    audio: { file: audioFile, contentType: "audio/mpeg", bytes: row.bytes, sha256: row.sha256 }
  };
}

// Copies the MP3 while hashing it, so the bytes that land in the package are proven to be the
// approved recording (a change between approval and export is caught here, not shipped).
async function copyWithHash(source, destination) {
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  await pipeline(
    fs.createReadStream(source),
    new Transform({
      transform(chunk, _encoding, callback) {
        hash.update(chunk);
        bytes += chunk.length;
        callback(null, chunk);
      }
    }),
    fs.createWriteStream(destination, { flags: "wx" })
  );
  return { sha256: hash.digest("hex"), bytes };
}

// `onlyIds` (optional) exports just those approved episodes: the desktop "publish to iPhone" screen
// publishes the one episode the owner chose, never every approved one.
async function exportPackage({ libraryStore, approvalStore, outDir, now, allowEmpty, onlyIds }) {
  const clock = typeof now === "function" ? now : () => Date.now();
  const { resolved, existed } = await assertSafeOutputDir(outDir, libraryStore.libraryRoot);
  const rows = await inspectEpisodes({ libraryStore, approvalStore, onlyIds });
  const approvals = (await approvalStore.read()).approvals;

  const included = rows.filter((row) => row.status === STATUS.APPROVED);
  const skipped = rows
    .filter((row) => row.status === STATUS.NEEDS_REAPPROVAL || (row.approval && row.status !== STATUS.APPROVED))
    .map((row) => ({ id: row.id, title: row.record.title, status: row.status, reason: row.reason || "not_exportable", changes: row.changes }));
  const knownIds = new Set(rows.map((row) => row.id));
  const orphaned = Array.isArray(onlyIds) ? [] : Object.keys(approvals).filter((id) => !knownIds.has(id));

  if (included.length === 0 && !allowEmpty) {
    throw publicationError(
      PUBLICATION_ERROR_CODES.NOTHING_APPROVED,
      "No approved, up-to-date episode to export. Approve one first, or pass --allow-empty to export an empty set (which means: publish nothing)."
    );
  }

  const written = [];
  const createdDirs = [];
  try {
    if (!existed) {
      await fsp.mkdir(resolved, { recursive: true });
      createdDirs.push(resolved);
    }
    await fsp.mkdir(path.join(resolved, AUDIO_DIR));
    createdDirs.push(path.join(resolved, AUDIO_DIR));

    const episodes = [];
    for (const row of included) {
      const audioFile = `${AUDIO_DIR}/${row.id}-${row.revision}.mp3`;
      const destination = path.join(resolved, ...audioFile.split("/"));
      written.push(destination);
      const copied = await copyWithHash(row.filePath, destination);
      if (copied.sha256 !== row.sha256 || copied.bytes !== row.bytes) {
        throw publicationError(
          PUBLICATION_ERROR_CODES.EXPORT_FAILED,
          `The audio of "${row.record.title}" changed while it was being exported. Nothing was published; run the export again.`
        );
      }
      episodes.push(manifestEpisode(row, audioFile));
    }
    episodes.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || a.id.localeCompare(b.id));

    // The manifest is written last and atomically: a folder with a manifest is a complete package.
    const manifest = {
      schemaVersion: PUBLICATION_SCHEMA_VERSION,
      kind: PUBLICATION_KIND,
      generatedAt: new Date(clock()).toISOString(),
      episodes
    };
    const manifestPath = path.join(resolved, MANIFEST_FILE);
    const tempPath = `${manifestPath}.tmp`;
    written.push(tempPath, manifestPath);
    await fsp.writeFile(tempPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    await fsp.rename(tempPath, manifestPath);

    return { outDir: resolved, manifest, skipped, orphanedApprovals: orphaned };
  } catch (error) {
    // Remove only what this run created, then the folders it created (never a pre-existing one).
    for (const file of written) {
      await fsp.rm(file, { force: true }).catch(() => null);
    }
    for (const dir of createdDirs.reverse()) {
      await fsp.rmdir(dir).catch(() => null);
    }
    if (error && error.code && String(error.code).startsWith("PUBLICATION_")) {
      throw error;
    }
    throw publicationError(PUBLICATION_ERROR_CODES.EXPORT_FAILED, `Export failed and was rolled back: ${error && error.message}`);
  }
}

const MANIFEST_MAX_BYTES = 5 * 1024 * 1024;

// "missing", "link" (symbolic link or Windows junction), "file", "dir" or "other", without following links.
async function kindOf(target) {
  let stat;
  try {
    stat = await fsp.lstat(target);
  } catch (error) {
    if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return "missing";
    throw error;
  }
  if (stat.isSymbolicLink()) return "link";
  if (stat.isFile()) return "file";
  if (stat.isDirectory()) return "dir";
  return "other";
}

// Belt and braces after the link check: the real location must still be inside the package.
async function staysInside(realRoot, target) {
  return isInside(realRoot, await fsp.realpath(target));
}

const fail = (problems) => ({ ok: false, episodes: 0, problems });

// Checks a package folder on its own (also what a future uploader must run before sending anything):
// schema, allow-listed fields and their types, file names, sizes and hashes, no stray files, and no
// links. It reads only plain files inside the package and never follows a link out of it. Hostile or
// malformed input always ends as a structured failure, never an exception.
async function verifyPackage(dir) {
  try {
    return await verifyPackageChecked(dir);
  } catch (error) {
    return fail([`Verification stopped unexpectedly (${(error && (error.code || error.name)) || "error"}): the package was not accepted.`]);
  }
}

async function verifyPackageChecked(dir) {
  if (typeof dir !== "string" || !dir.trim()) return fail(["A package folder is required."]);
  const root = path.resolve(dir);
  const rootKind = await kindOf(root);
  if (rootKind === "missing") return fail(["The package folder does not exist."]);
  if (rootKind === "link") return fail(["The package folder is a link (symbolic link or junction). Use the real folder."]);
  if (rootKind !== "dir") return fail(["The package path is not a folder."]);
  const realRoot = await fsp.realpath(root);

  const manifestPath = path.join(root, MANIFEST_FILE);
  const manifestKind = await kindOf(manifestPath);
  if (manifestKind === "link") return fail(["manifest.json is a link; links are not allowed in a package."]);
  if (manifestKind !== "file") return fail(["manifest.json is missing."]);
  if (!(await staysInside(realRoot, manifestPath))) return fail(["manifest.json resolves outside the package."]);
  if ((await fsp.stat(manifestPath)).size > MANIFEST_MAX_BYTES) return fail(["manifest.json is unreasonably large."]);
  let manifest;
  try {
    manifest = JSON.parse(await fsp.readFile(manifestPath, "utf8"));
  } catch (_error) {
    return fail(["manifest.json is not valid JSON."]);
  }
  if (!isPlainObject(manifest) || manifest.schemaVersion !== PUBLICATION_SCHEMA_VERSION || manifest.kind !== PUBLICATION_KIND || !Array.isArray(manifest.episodes)) {
    return fail(["manifest.json has an unexpected schema, kind or shape."]);
  }

  const problems = [];
  const expectedFiles = new Set();
  const ids = new Set();
  for (const [index, episode] of manifest.episodes.entries()) {
    const label = `episodes[${index}]`;
    if (!isPlainObject(episode)) {
      problems.push(`${label} must be an object.`);
      continue;
    }
    const extraKeys = Object.keys(episode).filter((key) => !MANIFEST_EPISODE_KEYS.includes(key));
    const missingKeys = MANIFEST_EPISODE_KEYS.filter((key) => !(key in episode));
    if (extraKeys.length > 0) problems.push(`${label} has fields that are not allowed: ${extraKeys.join(", ")}.`);
    if (missingKeys.length > 0) problems.push(`${label} is missing: ${missingKeys.join(", ")}.`);
    if (!isPlainObject(episode.audio)) {
      problems.push(`${label} has no audio entry.`);
      continue;
    }
    const extraAudio = Object.keys(episode.audio).filter((key) => !MANIFEST_AUDIO_KEYS.includes(key));
    if (extraAudio.length > 0) problems.push(`${label}.audio has fields that are not allowed: ${extraAudio.join(", ")}.`);
    // Types of every field, so nothing unexpected rides along inside an allowed key.
    if (typeof episode.title !== "string") problems.push(`${label}.title must be text.`);
    if (!GOALS.has(episode.goal)) problems.push(`${label}.goal is not a known goal.`);
    if (typeof episode.intent !== "string") problems.push(`${label}.intent must be text.`);
    if (episode.lessonNumber !== null && !(Number.isInteger(episode.lessonNumber) && episode.lessonNumber >= 1 && episode.lessonNumber <= 50)) problems.push(`${label}.lessonNumber is invalid.`);
    for (const key of ["currentTopicIds", "reviewTopicIds", "requestedTopicIds"]) {
      if (!isTopicIdList(episode[key])) problems.push(`${label}.${key} must be a list of topic ids.`);
    }
    if (!sameKeys(episode.coverage, MANIFEST_COVERAGE_KEYS) || typeof episode.coverage.basis !== "string" || typeof episode.coverage.verified !== "boolean") problems.push(`${label}.coverage must be exactly {basis, verified}.`);
    if (episode.durationSec !== null && !(Number.isFinite(episode.durationSec) && episode.durationSec > 0)) problems.push(`${label}.durationSec is invalid.`);
    if (typeof episode.createdAt !== "string" || Number.isNaN(Date.parse(episode.createdAt))) problems.push(`${label}.createdAt is invalid.`);
    if (episode.audio.contentType !== "audio/mpeg") problems.push(`${label}.audio.contentType must be audio/mpeg.`);
    if (!Number.isInteger(episode.audio.bytes) || !/^[0-9a-f]{64}$/.test(String(episode.audio.sha256))) problems.push(`${label}.audio size or hash is malformed.`);

    const validId = typeof episode.id === "string" && LESSON_ID_PATTERN.test(episode.id);
    const validRevision = typeof episode.revision === "string" && /^[0-9a-f]{16}$/.test(episode.revision);
    if (!validId) problems.push(`${label} has an invalid id.`);
    if (!validRevision) problems.push(`${label} has an invalid revision.`);
    if (!validId || !validRevision) continue; // never build a file path from untrusted text
    if (ids.has(episode.id)) problems.push(`${label} repeats id ${episode.id}.`);
    ids.add(episode.id);
    const expectedName = `${AUDIO_DIR}/${episode.id}-${episode.revision}.mp3`;
    if (episode.audio.file !== expectedName) {
      problems.push(`${label}.audio.file must be ${expectedName}.`);
      continue;
    }
    expectedFiles.add(expectedName);

    const filePath = path.join(root, AUDIO_DIR, `${episode.id}-${episode.revision}.mp3`);
    const audioDirKind = await kindOf(path.join(root, AUDIO_DIR));
    const fileKind = audioDirKind === "dir" ? await kindOf(filePath) : audioDirKind;
    if (audioDirKind === "link" || fileKind === "link") {
      problems.push(`${label}: ${expectedName} is reached through a link; links are not allowed in a package.`);
      continue;
    }
    if (fileKind !== "file") {
      problems.push(`${label}: ${expectedName} is ${fileKind === "missing" ? "missing" : "not a regular file"}.`);
      continue;
    }
    if (!(await staysInside(realRoot, filePath))) {
      problems.push(`${label}: ${expectedName} resolves outside the package.`);
      continue;
    }
    const hashed = await hashFile(filePath);
    if (hashed.bytes !== episode.audio.bytes) problems.push(`${label}: size differs from the manifest.`);
    if (hashed.sha256 !== episode.audio.sha256) problems.push(`${label}: SHA-256 differs from the manifest.`);
    if (revisionOf(hashed.sha256) !== episode.revision) problems.push(`${label}: revision does not match the audio.`);
  }

  for (const name of await fsp.readdir(root)) {
    if (name !== MANIFEST_FILE && name !== AUDIO_DIR) {
      problems.push(`Unexpected ${(await kindOf(path.join(root, name))) === "link" ? "link" : "item"} in the package: ${name}.`);
    }
  }
  const audioDirKind = await kindOf(path.join(root, AUDIO_DIR));
  if (audioDirKind === "link") {
    problems.push(`${AUDIO_DIR} is a link; links are not allowed in a package.`);
  } else if (audioDirKind === "dir") {
    for (const name of await fsp.readdir(path.join(root, AUDIO_DIR))) {
      const kind = await kindOf(path.join(root, AUDIO_DIR, name));
      if (kind === "link") problems.push(`${AUDIO_DIR}/${name} is a link; links are not allowed in a package.`);
      else if (kind !== "file") problems.push(`Unexpected ${kind} in the package: ${AUDIO_DIR}/${name}.`);
      else if (!expectedFiles.has(`${AUDIO_DIR}/${name}`)) problems.push(`Unlisted file in the package: ${AUDIO_DIR}/${name}.`);
    }
  } else if (audioDirKind !== "missing") {
    problems.push(`${AUDIO_DIR} is not a folder.`);
  }
  return { ok: problems.length === 0, episodes: manifest.episodes.length, problems };
}

module.exports = {
  PUBLICATION_SCHEMA_VERSION,
  PUBLICATION_KIND,
  MANIFEST_FILE,
  STATUS,
  inspectEpisodes,
  approveEpisode,
  exportPackage,
  verifyPackage,
  revisionOf
};
