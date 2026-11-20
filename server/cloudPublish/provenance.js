"use strict";

// Provenance for the cloud publisher (issue #45). A package folder on disk is only a CLAIM about
// what the owner approved. Before anything can leave this PC, every entry is re-derived from the
// two sources of truth that live on this PC and checks out against them:
//
//   1. the package itself verifies (existing verifyPackage: schema, allow-list, hashes, no links);
//   2. each entry is a saved, study-ready, real-speech episode in the CURRENT local library, whose
//      audio still has the entry's hash, and whose explicit approval (recording AND listener
//      details) is current and says exactly what the entry says.
//
// A manifest that is schema-valid but was written by hand, edited after export, built from test
// audio, or approved for a different recording or different details is refused, never repaired.
// Read-only: this module changes neither the library nor the approvals.

const fsp = require("node:fs/promises");
const path = require("node:path");

const { verifyPackage, inspectEpisodes, STATUS, MANIFEST_FILE } = require("../publication/publicationPackage");
const { LISTENER_METADATA_KEYS } = require("../publication/listenerMetadata");
const {
  CODES, PublishError, MAX_OBJECT_BYTES, canonicalJson, sha256Hex, looksLikeMp3
} = require("./common");

const MANIFEST_READ_MAX = 5 * 1024 * 1024;

const metadataOf = (episode) => Object.fromEntries(LISTENER_METADATA_KEYS.map((key) => [key, episode[key]]));

// Verifies the package and returns its entries. Any problem is a PublishError carrying the list.
async function loadVerifiedPackage(dir) {
  const verdict = await verifyPackage(dir);
  if (!verdict.ok) {
    throw new PublishError(CODES.PACKAGE_INVALID, `The package did not verify: ${verdict.problems.join(" ")}`, { problems: verdict.problems });
  }
  const root = path.resolve(dir);
  const manifestPath = path.join(root, MANIFEST_FILE);
  const raw = await fsp.readFile(manifestPath);
  if (raw.length > MANIFEST_READ_MAX) throw new PublishError(CODES.PACKAGE_INVALID, "manifest.json is unreasonably large.");
  const manifest = JSON.parse(raw.toString("utf8"));
  const episodes = manifest.episodes.map((episode) => ({
    id: episode.id,
    revision: episode.revision,
    metadata: metadataOf(episode),
    audio: { file: episode.audio.file, bytes: episode.audio.bytes, sha256: episode.audio.sha256 }
  }));
  episodes.sort((a, b) => a.id.localeCompare(b.id));
  // The identity of the package for a plan: the entries only (not the generation time), so
  // exporting the same approved set again gives the same hash.
  const packageHash = sha256Hex(canonicalJson(episodes));
  return { root, episodes, packageHash };
}

// The package copy of an MP3, read ONCE into memory and re-checked against the manifest's hash and
// size. The bytes returned are the very bytes that were hashed, so nothing can change between the
// check and the upload (a local TOCTOU).
async function readPackageAudio(root, entry) {
  const full = path.join(root, ...entry.audio.file.split("/"));
  const stat = await fsp.lstat(full).catch(() => null);
  if (!stat || !stat.isFile()) throw new PublishError(CODES.PACKAGE_CHANGED, `The package file for ${entry.id} is missing or not a plain file. Export the package again.`);
  const realRoot = await fsp.realpath(root);
  const realFile = await fsp.realpath(full);
  const relative = path.relative(realRoot, realFile);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new PublishError(CODES.UNSAFE_PATH, `The package file for ${entry.id} resolves outside the package.`);
  if (stat.size > MAX_OBJECT_BYTES) throw new PublishError(CODES.TOO_LARGE, `The recording ${entry.id} is larger than the bucket limit of ${MAX_OBJECT_BYTES} bytes.`);
  const bytes = await fsp.readFile(full);
  if (bytes.length !== entry.audio.bytes || sha256Hex(bytes) !== entry.audio.sha256) {
    throw new PublishError(CODES.PACKAGE_CHANGED, `The package file for ${entry.id} changed since it was verified. Export the package again.`);
  }
  if (!looksLikeMp3(bytes.subarray(0, 4))) {
    throw new PublishError(CODES.PROVENANCE, `The recording ${entry.id} does not look like an MP3 file. It will not be uploaded as audio/mpeg.`);
  }
  return bytes;
}

// Compares every entry with the current local library and approvals. Returns the problems (empty: all good).
async function revalidateAgainstLibrary({ episodes, libraryStore, approvalStore }) {
  const rows = await inspectEpisodes({ libraryStore, approvalStore });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const problems = [];
  for (const entry of episodes) {
    const row = byId.get(entry.id);
    const label = entry.id;
    if (!row) {
      problems.push(`${label}: not a saved episode in this library. A manifest cannot invent episodes.`);
      continue;
    }
    if (row.status === STATUS.NOT_STUDY_READY) {
      problems.push(`${label}: ${row.reason === "test_audio" ? "this is test audio (a mock tone)" : "this episode has no real audio"}, so it can never be published.`);
      continue;
    }
    if (row.status === STATUS.AUDIO_MISSING) {
      problems.push(`${label}: the audio file is missing from the library.`);
      continue;
    }
    if (row.status === STATUS.NOT_APPROVED) {
      problems.push(`${label}: no approval (it was revoked or never given).`);
      continue;
    }
    if (row.status === STATUS.NEEDS_REAPPROVAL) {
      problems.push(`${label}: changed since it was approved (${row.changes.join(", ")}); approve it again.`);
      continue;
    }
    if (row.sha256 !== entry.audio.sha256 || row.bytes !== entry.audio.bytes || row.revision !== entry.revision) {
      problems.push(`${label}: the recording in the library is not the one in the package.`);
    }
    if (canonicalJson(row.metadata) !== canonicalJson(entry.metadata)) {
      problems.push(`${label}: the listener details in the package differ from the approved details.`);
    }
    if (row.approval && row.approval.revision !== entry.revision) {
      problems.push(`${label}: the approval names a different recording.`);
    }
  }
  return problems;
}

async function assertProvenance(args) {
  const problems = await revalidateAgainstLibrary(args);
  if (problems.length > 0) {
    throw new PublishError(CODES.PROVENANCE, `The package does not match what you approved: ${problems.join(" ")}`, { problems });
  }
}

module.exports = { loadVerifiedPackage, readPackageAudio, revalidateAgainstLibrary, assertProvenance };
