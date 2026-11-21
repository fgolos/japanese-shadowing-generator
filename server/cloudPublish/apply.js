"use strict";

// Applying a reviewed plan (issue #45). Everything here runs only after the caller has recomputed the
// plan from the CURRENT local and cloud state, found it identical to the plan the owner reviewed,
// and obtained the owner's typed confirmation. Nothing is atomic across Storage and Postgres, so
// the order is chosen so every interruption is harmless and every retry safe:
//
//   sync:      all audio objects are uploaded and read back (size and SHA-256) FIRST; only then are
//              catalog rows inserted or switched, each with a precondition on the row's current
//              state. A catalog row therefore never points at missing or unverified bytes. The text of a
//              new audio revision is its own row (episode + revision): it is written before the catalog
//              switches to that revision, and the text of the earlier revisions is removed only after.
//              Old audio revisions are kept (garbage collection is a separate, explicit, later step).
//   unpublish: the catalog row is removed FIRST (the database removes its text with it), then its
//              objects through the Storage API, so the catalog never points at a removed object.
//              Leftover objects are found by gc.
//   gc:        removes only objects no catalog row points at, older than the grace period.
//
// A retry starts again with plan, which sees what already happened (an object that is already there,
// a row that is already switched) and plans only what is left.

const {
  CODES, PublishError, MAX_OBJECT_BYTES, sha256Hex, looksLikeMp3, objectPathOf
} = require("./common");
const { entryToRow, rowDiffs } = require("./plan");
const { readPackageAudio, assertProvenance } = require("./provenance");
const { buildEntryTranscript, transcriptRow } = require("./transcript");

const noop = () => {};

async function readBack(remote, path, entry) {
  const bytes = await remote.downloadObject(path, entry.audio.bytes + 1);
  if (bytes.length !== entry.audio.bytes || sha256Hex(bytes) !== entry.audio.sha256) {
    throw new PublishError(CODES.VERIFY_FAILED, `The object ${path} does not match the approved recording (size or SHA-256). The catalog was NOT switched to it. It was not overwritten or deleted; remove it in the dashboard (Storage) or investigate, then plan again.`);
  }
}

const textIsPublished = (item) => item.transcript && (item.transcript.action === "new" || item.transcript.action === "replace");

// The text is read again from the library now, after the owner confirmed: what is sent must be exactly the text the
// reviewed plan described (same stored version as the audio, same hash), or nothing is sent.
async function prepareTexts({ work, byId, libraryStore }) {
  const texts = new Map();
  for (const item of work.filter(textIsPublished)) {
    const entry = byId.get(item.id);
    const text = await buildEntryTranscript({ libraryStore, entry });
    if (text.state !== "ready" || text.sha256 !== item.transcript.sha256) {
      throw new PublishError(CODES.PRECONDITION, `The text of ${item.id} changed in the library since the plan was made. Nothing was changed; run plan again.`);
    }
    texts.set(item.id, text);
  }
  return texts;
}

async function confirmTextMatches(remote, entry, text, message) {
  const row = (await remote.listTranscripts()).rows.find((r) => r.episode_id === entry.id && r.revision === entry.revision);
  if (!row || row.body_sha256 !== text.sha256 || Boolean(row.has_sync) !== text.hasSync) {
    throw new PublishError(CODES.PRECONDITION, `${message} Nothing further was changed; run plan again.`);
  }
}

// Writes the text of the NEW audio revision. It is a row of its own, so the text of the revision the phone may still
// be reading is not touched until `removeSupersededTexts`, which runs only after the catalog points at the new one.
async function publishText({ remote, entry, item, text, result, log }) {
  if (item.transcript.action === "new") {
    const done = await remote.insertTranscript(transcriptRow(entry, text));
    if (done.inserted) {
      result.textPublished.push(entry.id);
      log(`text added: ${entry.id}`);
    } else {
      await confirmTextMatches(remote, entry, text, "A text for this episode appeared meanwhile and differs from the plan.");
      log(`text already present: ${entry.id}`);
    }
  } else {
    const patch = transcriptRow(entry, text);
    delete patch.episode_id;
    delete patch.revision;
    const done = await remote.patchTranscript({ episode_id: entry.id, revision: entry.revision, body_sha256: item.transcript.remoteSha256 }, patch);
    if (done.changed === 1) {
      result.textUpdated.push(entry.id);
      log(`text replaced: ${entry.id}`);
    } else {
      await confirmTextMatches(remote, entry, text, "The text changed in the cloud since the plan.");
      log(`text already up to date: ${entry.id}`);
    }
  }
}

async function removeSupersededTexts({ remote, entry, item, result, log }) {
  for (const revision of item.transcript.superseded) {
    const done = await remote.deleteTranscripts({ episode_id: entry.id, revision });
    if (done.changed > 0) {
      result.textRemoved.push(`${entry.id}/${revision}`);
      log(`older text removed: ${entry.id} ${revision}`);
    }
  }
}

async function executeSync({ plan, loaded, libraryStore, approvalStore, remote, log = noop }) {
  const byId = new Map(loaded.episodes.map((entry) => [entry.id, entry]));
  const result = { uploaded: [], alreadyThere: [], inserted: [], switched: [], detailsUpdated: [], retainedOldObjects: [], textPublished: [], textUpdated: [], textRemoved: [] };
  const work = plan.entries.filter((e) => e.action !== "unchanged");

  // Nothing leaves the PC unless the approvals and the library still say so right now: the owner may have
  // revoked or changed something while the confirmation prompt was open.
  await assertProvenance({ episodes: loaded.episodes, libraryStore, approvalStore });
  const texts = await prepareTexts({ work, byId, libraryStore });

  // Phase 1: bytes first.
  for (const item of work.filter((e) => e.object)) {
    const entry = byId.get(item.id);
    const path = objectPathOf(entry.id, entry.revision);
    const bytes = await readPackageAudio(loaded.root, entry);
    if (bytes.length > MAX_OBJECT_BYTES || !looksLikeMp3(bytes.subarray(0, 4))) {
      throw new PublishError(CODES.PROVENANCE, `The recording ${entry.id} is not acceptable audio.`);
    }
    if (item.object.state === "absent") {
      const sent = await remote.uploadObject(path, bytes);
      (sent.created ? result.uploaded : result.alreadyThere).push(path);
      log(`${sent.created ? "uploaded" : "already present"}: ${path}`);
    } else {
      result.alreadyThere.push(path);
      log(`already present: ${path}`);
    }
    await readBack(remote, path, entry);
    log(`verified size and SHA-256 of ${path}`);
  }

  // Between the uploads and the catalog switch, make sure nothing was revoked or changed locally.
  await assertProvenance({ episodes: loaded.episodes, libraryStore, approvalStore });

  // Phase 2: catalog pointers, each guarded by the state it was planned against. The text of a revision is written
  // after its catalog row exists (the table points at it) and, for a new revision, before the catalog switches to it.
  for (const item of work) {
    const entry = byId.get(item.id);
    const row = entryToRow(entry);
    const text = texts.get(item.id);
    if (item.action === "new") {
      const done = await remote.insertRow(row);
      if (done.inserted) {
        result.inserted.push(entry.id);
        log(`catalog row added: ${entry.id}`);
      } else {
        await confirmRowMatches(remote, entry, "A catalog row for this episode appeared meanwhile and differs from the plan.");
        log(`catalog row already present: ${entry.id}`);
      }
      if (text) await publishText({ remote, entry, item, text, result, log });
    } else if (item.action === "revised") {
      if (text) await publishText({ remote, entry, item, text, result, log });
      const patch = { ...row };
      delete patch.id;
      const done = await remote.patchRow({ id: entry.id, revision: item.remoteRevision }, patch);
      if (done.changed === 1) {
        result.switched.push(entry.id);
        result.retainedOldObjects.push(objectPathOf(entry.id, item.remoteRevision));
        log(`catalog switched to the new revision: ${entry.id}`);
      } else {
        await confirmRowMatches(remote, entry, "The catalog row changed since the plan.");
        log(`catalog row already switched: ${entry.id}`);
      }
      await removeSupersededTexts({ remote, entry, item, result, log });
    } else {
      if (item.action === "metadata_only") {
        const patch = { ...row };
        delete patch.id;
        const done = await remote.patchRow({ id: entry.id, revision: entry.revision, audio_sha256: entry.audio.sha256 }, patch);
        if (done.changed === 1) {
          result.detailsUpdated.push(entry.id);
          log(`catalog details updated: ${entry.id}`);
        } else {
          await confirmRowMatches(remote, entry, "The catalog row changed since the plan.");
          log(`catalog details already up to date: ${entry.id}`);
        }
      } else {
        await confirmRowMatches(remote, entry, "The catalog row changed since the plan.");
      }
      if (text) await publishText({ remote, entry, item, text, result, log });
      await removeSupersededTexts({ remote, entry, item, result, log });
    }
  }

  // Phase 3: read the catalog back and confirm every planned episode is exactly what was approved.
  const rows = await remote.listCatalog();
  const rowsById = new Map(rows.map((r) => [r.id, r]));
  for (const item of work) {
    const row = rowsById.get(item.id);
    if (!row || rowDiffs(row, byId.get(item.id)).length > 0) {
      throw new PublishError(CODES.VERIFY_FAILED, `After publishing, the catalog row for ${item.id} does not match the approved episode. Run plan again.`);
    }
  }
  // The same for the text: the database proves its stored body has the stored hash, so equal hashes mean equal text.
  if (texts.size > 0 || work.some((item) => item.transcript && item.transcript.superseded.length > 0)) {
    const stored = (await remote.listTranscripts()).rows;
    for (const item of work) {
      const text = texts.get(item.id);
      const current = stored.find((r) => r.episode_id === item.id && r.revision === item.revision);
      if (text && (!current || current.body_sha256 !== text.sha256)) {
        throw new PublishError(CODES.VERIFY_FAILED, `After publishing, the text for ${item.id} does not match the approved text. Run plan again.`);
      }
      if (item.transcript && item.transcript.superseded.some((revision) => stored.some((r) => r.episode_id === item.id && r.revision === revision))) {
        throw new PublishError(CODES.VERIFY_FAILED, `After publishing, an older text of ${item.id} is still stored. Run plan again.`);
      }
    }
  }
  return result;
}

async function confirmRowMatches(remote, entry, message) {
  const row = (await remote.listCatalog()).find((r) => r.id === entry.id);
  if (!row || rowDiffs(row, entry).length > 0) throw new PublishError(CODES.PRECONDITION, `${message} Nothing further was changed; run plan again.`);
}

// The catalog may have changed while the owner was reading the plan. Immediately before an object is removed,
// the catalog is read again, and a path that any row now points at stops everything (fail closed).
async function assertUnreferenced(remote, path) {
  const rows = await remote.listCatalog();
  if (rows.some((row) => row.audio_path === path)) {
    throw new PublishError(CODES.PRECONDITION, `The catalog now points at ${path}, so it was NOT removed. Nothing further was changed; run plan again.`);
  }
}

async function executeUnpublish({ plan, remote, log = noop }) {
  const result = { rowsRemoved: [], textsRemoved: [], objectsRemoved: [] };
  for (const item of plan.entries) {
    if (item.deleteRow) {
      const done = await remote.deleteRow({ id: item.id, revision: item.revision });
      if (done.changed !== 1) {
        const stillThere = (await remote.listCatalog()).some((r) => r.id === item.id);
        if (stillThere) throw new PublishError(CODES.PRECONDITION, `The catalog row ${item.id} changed since the plan. Nothing further was changed; run plan again.`);
      } else {
        result.rowsRemoved.push(item.id);
        log(`catalog row removed: ${item.id}`);
      }
    } else if ((await remote.listCatalog()).some((r) => r.id === item.id)) {
      // A resumed removal: the row was already gone when the plan was made, and it is back now.
      throw new PublishError(CODES.PRECONDITION, `The catalog now has a row for ${item.id}, so its text and objects were NOT removed. Nothing further was changed; run plan again.`);
    }
    // The database removes the text with the catalog row. This is the proof, and the fallback if that ever did not
    // happen (text must never outlive the episode it belongs to).
    const listing = await remote.listTranscripts();
    for (const left of listing.rows.filter((t) => t.episode_id === item.id)) {
      await remote.deleteTranscripts({ episode_id: item.id, revision: left.revision });
      result.textsRemoved.push(`${item.id}/${left.revision}`);
      log(`text removed: ${item.id} ${left.revision}`);
    }
    for (const object of item.objects) {
      await assertUnreferenced(remote, object.path);
      await remote.deleteObject(object.path);
      result.objectsRemoved.push(object.path);
      log(`object removed: ${object.path}`);
    }
  }
  return result;
}

async function executeGc({ plan, remote, log = noop }) {
  const result = { objectsRemoved: [] };
  for (const item of plan.entries) {
    await assertUnreferenced(remote, item.path);
    await remote.deleteObject(item.path);
    result.objectsRemoved.push(item.path);
    log(`object removed: ${item.path}`);
  }
  return result;
}

const operationCount = (plan) => (plan.operation === "sync"
  ? plan.entries.filter((e) => e.action !== "unchanged").length
  : plan.entries.length);

module.exports = { executeSync, executeUnpublish, executeGc, operationCount };
