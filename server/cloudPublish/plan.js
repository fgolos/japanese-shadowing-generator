"use strict";

// Plans for the cloud publisher (issue #45). A plan is a complete, canonical description of what
// WOULD change in the cloud, computed from the verified local package and a full read of the
// remote catalog. Planning never uploads audio, never writes and never deletes. Its hash is its
// identity: apply recomputes the plan from the current state and refuses to run unless the new
// plan is byte-for-byte the one the owner reviewed (so a stale or edited plan fails).
//
// Three kinds: "sync" (publish the package), "unpublish" (remove exact chosen episodes) and "gc"
// (remove superseded objects that no catalog row points at, after a grace period). A plan for an
// omitted catalog row is a WARNING, never a delete: nothing is ever unpublished implicitly.

const {
  BUCKET, CODES, PublishError, MAX_OBJECT_BYTES, FREE_STORAGE_BYTES, QUOTA_WARN_RATIO, PLAN_KIND, PLAN_SCHEMA_VERSION,
  isManagedId, hashOf, planIdOf, objectPathOf, formatBytes, UUID_PATTERN
} = require("./common");
const { loadVerifiedPackage, assertProvenance, readPackageAudio } = require("./provenance");
const { buildEntryTranscript } = require("./transcript");

const GOALS = new Set(["speak", "grammar", "shadow", "dialogue"]);
const MAX_UNPUBLISH_IDS = 50;
const DEFAULT_GC_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

// ---- catalog rows <-> package entries -----------------------------------------------------------------

function entryToRow(entry) {
  const m = entry.metadata;
  return {
    id: entry.id,
    revision: entry.revision,
    title: m.title,
    goal: m.goal,
    intent: m.intent,
    lesson_number: m.lessonNumber,
    current_topic_ids: m.currentTopicIds,
    review_topic_ids: m.reviewTopicIds,
    requested_topic_ids: m.requestedTopicIds,
    coverage_basis: m.coverage.basis,
    coverage_verified: m.coverage.verified,
    duration_sec: m.durationSec,
    created_at: m.createdAt,
    audio_path: objectPathOf(entry.id, entry.revision),
    audio_bytes: entry.audio.bytes,
    audio_sha256: entry.audio.sha256
  };
}

const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
const sameNumber = (a, b) => (a === null || a === undefined ? b === null || b === undefined : Number(a) === Number(b));

// The names of what differs between a remote row and what the package says it should be. "audio" covers
// the recording (revision, size, hash, path); the rest are the allow-listed listener details.
function rowDiffs(row, entry) {
  const want = entryToRow(entry);
  const diffs = [];
  if (row.revision !== want.revision || row.audio_sha256 !== want.audio_sha256 || Number(row.audio_bytes) !== want.audio_bytes || row.audio_path !== want.audio_path) diffs.push("audio");
  if (row.title !== want.title) diffs.push("title");
  if ((row.goal ?? null) !== (want.goal ?? null)) diffs.push("goal");
  if (row.intent !== want.intent) diffs.push("intent");
  if (!sameNumber(row.lesson_number, want.lesson_number)) diffs.push("lessonNumber");
  if (!sameList(row.current_topic_ids, want.current_topic_ids)) diffs.push("currentTopicIds");
  if (!sameList(row.review_topic_ids, want.review_topic_ids)) diffs.push("reviewTopicIds");
  if (!sameList(row.requested_topic_ids, want.requested_topic_ids)) diffs.push("requestedTopicIds");
  if (row.coverage_basis !== want.coverage_basis || row.coverage_verified !== want.coverage_verified) diffs.push("coverage");
  if (!sameNumber(row.duration_sec, want.duration_sec)) diffs.push("durationSec");
  if (Date.parse(row.created_at) !== Date.parse(want.created_at)) diffs.push("createdAt");
  return diffs;
}

// The same rules the database enforces, so a bad row is a plan blocker, not a half-done apply.
function rowProblems(row) {
  const problems = [];
  if (!UUID_PATTERN.test(row.id)) problems.push("the id is not a library episode id");
  if (typeof row.title !== "string" || row.title.length < 1 || row.title.length > 200) problems.push("the title must be 1 to 200 characters");
  if (row.goal !== null && !GOALS.has(row.goal)) problems.push("the goal is not allowed");
  if (typeof row.intent !== "string" || row.intent.length > 100) problems.push("the intent is longer than 100 characters");
  if (typeof row.coverage_basis !== "string" || row.coverage_basis.length > 100) problems.push("the coverage basis is longer than 100 characters");
  if (row.lesson_number !== null && !(Number.isInteger(row.lesson_number) && row.lesson_number >= 1 && row.lesson_number <= 50)) problems.push("the lesson number is out of range");
  if (!(Number.isInteger(row.audio_bytes) && row.audio_bytes > 0)) problems.push("the recording is empty");
  if (row.audio_bytes > MAX_OBJECT_BYTES) problems.push(`the recording is larger than the bucket limit (${formatBytes(MAX_OBJECT_BYTES)})`);
  return problems;
}

const byId = (a, b) => a.id.localeCompare(b.id);

// What to do with the text of one episode (issue #62). `text` is the result of buildEntryTranscript, `remoteTexts` the
// listing of the text table (without bodies). The text table is keyed by episode and audio revision, so replacing
// the audio never overwrites the text a phone may still be reading: the new revision gets its own row, and the rows
// of earlier revisions ("superseded") are removed only after the catalog points at the new one.
function planText(entry, text, remoteTexts, blockers, warnings) {
  const mine = remoteTexts.rows.filter((row) => row.episode_id === entry.id);
  const superseded = mine.filter((row) => row.revision !== entry.revision).map((row) => row.revision).sort();
  if (!text || text.state !== "ready") {
    // Without a verified local text for THIS recording nothing is cleaned up: an older text may be the only copy left in
    // the cloud, and a routine sync must not delete data it cannot replace. It is kept, and the plan says so.
    if (superseded.length > 0) {
      warnings.push({ id: entry.id, kind: "older_text_kept", detail: `a text of ${superseded.length} earlier recording(s) is kept: there is no verified text for the current recording to replace it` });
    }
    const published = mine.find((row) => row.revision === entry.revision);
    if (published) {
      // The cloud already has a text for this very recording, but the library cannot confirm it any more. It is neither
      // kept silently as "verified" nor removed behind the owner's back: the plan says so, and verify and the status do too.
      warnings.push({ id: entry.id, kind: "text_unverifiable", detail: `a text is already published for this recording, but it cannot be checked against the library (${text ? text.detail : "it was not prepared"}); it is left as it is` });
      return { action: "unverifiable", reason: text ? text.reason : "not_prepared", remoteSha256: published.body_sha256, superseded: [] };
    }
    warnings.push({ id: entry.id, kind: "no_text", detail: `no text will be published: ${text ? text.detail : "it was not prepared"}` });
    return { action: "none", reason: text ? text.reason : "not_prepared", superseded: [] };
  }
  for (const warning of text.warnings) warnings.push({ id: entry.id, kind: warning.kind, detail: warning.detail });
  if (!remoteTexts.available) {
    blockers.push({ id: entry.id, kind: "text_table_missing", detail: "the text table is not in Supabase yet: apply supabase/migrations/20261121000100_episode_transcripts.sql in the SQL editor" });
  }
  const current = mine.find((row) => row.revision === entry.revision);
  let action = "new";
  if (current) action = current.body_sha256 === text.sha256 && Boolean(current.has_sync) === text.hasSync ? "unchanged" : "replace";
  return {
    action,
    lines: text.lines,
    hasSync: text.hasSync,
    bytes: text.bytes,
    sha256: text.sha256,
    remoteSha256: current ? current.body_sha256 : null,
    superseded
  };
}

const textChanges = (transcript) => transcript.action === "new" || transcript.action === "replace" || transcript.superseded.length > 0;

function quotaOf(remoteRows, uploadBytes) {
  const catalogBytes = remoteRows.reduce((sum, row) => sum + (Number(row.audio_bytes) || 0), 0);
  const projected = catalogBytes + uploadBytes;
  return {
    limitBytes: FREE_STORAGE_BYTES,
    catalogBytes,
    uploadBytes,
    projectedBytes: projected,
    usedPercent: Math.round((projected / FREE_STORAGE_BYTES) * 1000) / 10,
    // The catalog counts only the current revisions: retained old revisions and anything outside the catalog also use space.
    note: "a lower bound: retained old revisions and unlisted objects also count against the 1 GB"
  };
}

function seal(core) {
  const planHash = hashOf(core);
  return { ...core, planHash, planId: planIdOf(planHash) };
}

// ---- sync ---------------------------------------------------------------------------------------------

// Pure: from verified entries, the whole remote catalog and the state of the objects a sync would need.
function buildSyncPlan({ entries, remoteRows, objectStates, target, packageHash, texts = new Map(), remoteTexts = { available: true, rows: [] } }) {
  const remoteById = new Map(remoteRows.map((row) => [row.id, row]));
  const planned = [];
  const blockers = [];
  const warnings = [];
  let uploadBytes = 0;
  let verifyBytes = 0;

  for (const entry of entries) {
    const row = remoteById.get(entry.id);
    const want = entryToRow(entry);
    const issues = rowProblems(want);
    for (const issue of issues) blockers.push({ id: entry.id, kind: "invalid_row", detail: issue });

    let action;
    let changes = [];
    if (!row) {
      action = "new";
    } else {
      changes = rowDiffs(row, entry);
      if (changes.length === 0) action = "unchanged";
      else if (changes.includes("audio")) action = "revised";
      else action = "metadata_only";
    }
    if (row && row.revision === entry.revision && row.audio_sha256 !== entry.audio.sha256) {
      blockers.push({ id: entry.id, kind: "revision_conflict", detail: "the catalog has this revision with different audio" });
    }

    const transcript = planText(entry, texts.get(entry.id), remoteTexts, blockers, warnings);
    if (textChanges(transcript)) {
      changes = [...changes, "text"];
      if (action === "unchanged") action = "text_only";
    }

    const needsObject = action === "new" || action === "revised";
    let object = null;
    if (needsObject) {
      const state = objectStates.get(entry.id) || { exists: false, size: null };
      if (!state.exists) {
        object = { state: "absent" };
        uploadBytes += entry.audio.bytes;
        verifyBytes += entry.audio.bytes;
      } else if (state.size !== null && state.size !== entry.audio.bytes) {
        object = { state: "conflict", size: state.size };
        blockers.push({ id: entry.id, kind: "object_conflict", detail: `an object already exists at ${want.audio_path} with a different size; it is never overwritten` });
      } else {
        object = { state: "present", size: state.size };
        verifyBytes += entry.audio.bytes;
      }
    }
    planned.push({
      id: entry.id,
      title: entry.metadata.title,
      action,
      changes,
      revision: entry.revision,
      remoteRevision: row ? row.revision : null,
      bytes: entry.audio.bytes,
      sha256: entry.audio.sha256,
      object,
      transcript
    });
  }

  const inPackage = new Set(entries.map((e) => e.id));
  for (const row of remoteRows.slice().sort(byId)) {
    if (inPackage.has(row.id)) continue;
    if (isManagedId(row.id)) warnings.push({ id: row.id, kind: "missing_in_snapshot", title: row.title, detail: "published, but not in this package; it is NOT removed" });
    else warnings.push({ id: row.id, kind: "unmanaged", title: row.title, detail: "not a library episode; protected, never touched by this tool" });
  }
  if (entries.length === 0) {
    warnings.push({ id: null, kind: "empty_snapshot", detail: "the package is empty; an empty package publishes nothing and never deletes anything" });
  }

  const quota = quotaOf(remoteRows, uploadBytes);
  if (quota.projectedBytes > FREE_STORAGE_BYTES) {
    blockers.push({ id: null, kind: "quota", detail: `the upload would exceed the 1 GB free storage (${formatBytes(quota.projectedBytes)})` });
  } else if (quota.projectedBytes >= FREE_STORAGE_BYTES * QUOTA_WARN_RATIO) {
    warnings.push({ id: null, kind: "quota", detail: `storage would reach ${quota.usedPercent}% of the 1 GB free limit` });
  }

  const counts = { new: 0, revised: 0, metadata_only: 0, text_only: 0, unchanged: 0 };
  for (const item of planned) counts[item.action] += 1;
  const objectsToUpload = planned.filter((p) => p.object && p.object.state === "absent").length;
  const textsToPublish = planned.filter((p) => p.transcript.action === "new" || p.transcript.action === "replace");
  const textBytes = textsToPublish.reduce((sum, p) => sum + p.transcript.bytes, 0);

  const remoteState = {
    rows: remoteRows.slice().sort(byId),
    objects: planned.filter((p) => p.object).map((p) => ({ id: p.id, revision: p.revision, state: p.object.state, size: p.object.size ?? null })),
    texts: { available: remoteTexts.available, rows: remoteTexts.rows.slice().sort((a, b) => `${a.episode_id}|${a.revision}`.localeCompare(`${b.episode_id}|${b.revision}`)) }
  };
  return seal({
    schemaVersion: PLAN_SCHEMA_VERSION,
    kind: PLAN_KIND,
    operation: "sync",
    target,
    packageHash,
    remoteStateHash: hashOf(remoteState),
    request: {},
    entries: planned,
    warnings,
    blockers,
    totals: { ...counts, objectsToUpload, uploadBytes, downloadVerifyBytes: verifyBytes, textsToPublish: textsToPublish.length, textBytes, deletes: 0 },
    quota
  });
}

// Reads everything a sync plan needs. Read-only on the cloud; no audio leaves this PC.
async function computeSyncPlan({ packageDir, libraryStore, approvalStore, remote, target }) {
  const loaded = await loadVerifiedPackage(packageDir);
  await assertProvenance({ episodes: loaded.episodes, libraryStore, approvalStore });
  // Every file is read and checked now, so a plan is never built for bytes that could not be uploaded.
  for (const entry of loaded.episodes) await readPackageAudio(loaded.root, entry);
  const remoteRows = await remote.listCatalog();
  const remoteById = new Map(remoteRows.map((row) => [row.id, row]));
  const objectStates = new Map();
  for (const entry of loaded.episodes) {
    const row = remoteById.get(entry.id);
    const unchanged = row && rowDiffs(row, entry).includes("audio") === false;
    if (unchanged) continue; // the object is already what the row points at
    objectStates.set(entry.id, await remote.statObject(objectPathOf(entry.id, entry.revision)));
  }
  // The text of each episode comes from the same stored version as its audio (see transcript.js).
  const texts = new Map();
  for (const entry of loaded.episodes) texts.set(entry.id, await buildEntryTranscript({ libraryStore, entry }));
  const remoteTexts = await remote.listTranscripts();
  return { loaded, remoteRows, plan: buildSyncPlan({ entries: loaded.episodes, remoteRows, objectStates, target, packageHash: loaded.packageHash, texts, remoteTexts }) };
}

// ---- unpublish ----------------------------------------------------------------------------------------

function normaliseIds(ids) {
  const list = Array.isArray(ids) ? ids : [];
  if (list.length === 0) throw new PublishError(CODES.USAGE, "Name at least one episode id to unpublish. There is no 'everything' option.");
  if (list.length > MAX_UNPUBLISH_IDS) throw new PublishError(CODES.USAGE, `Too many ids at once (limit ${MAX_UNPUBLISH_IDS}).`);
  for (const id of list) {
    if (typeof id !== "string" || !UUID_PATTERN.test(id)) {
      throw new PublishError(CODES.USAGE, `"${String(id).slice(0, 60)}" is not an episode id (ids are lower-case UUIDs). Protected and unmanaged records cannot be unpublished with this tool.`);
    }
  }
  return [...new Set(list)].sort();
}

function buildUnpublishPlan({ ids, allowEmptyCatalog, remoteRows, episodeObjects, target, remoteTexts = { available: true, rows: [] } }) {
  const remoteById = new Map(remoteRows.map((row) => [row.id, row]));
  const blockers = [];
  const warnings = [];
  const entries = [];
  let bytes = 0;
  for (const id of ids) {
    const row = remoteById.get(id);
    const objects = episodeObjects.objects.filter((o) => o.path.startsWith(`episodes/${id}/`)).sort((a, b) => a.path.localeCompare(b.path));
    const texts = remoteTexts.rows.filter((t) => t.episode_id === id).map((t) => t.revision).sort();
    if (!row && objects.length === 0 && texts.length === 0) {
      warnings.push({ id, kind: "not_found", detail: "no catalog row and no objects: nothing to remove" });
      continue;
    }
    const size = objects.reduce((sum, o) => sum + (Number.isFinite(o.size) ? o.size : 0), 0);
    bytes += size;
    entries.push({
      id,
      title: row ? row.title : null,
      deleteRow: Boolean(row),
      revision: row ? row.revision : null,
      objects: objects.map((o) => ({ path: o.path, size: Number.isFinite(o.size) ? o.size : null })),
      // The database removes the text with its catalog row; the apply step checks that none is left.
      textRevisions: texts
    });
  }
  const managedRows = remoteRows.filter((row) => isManagedId(row.id));
  const wouldEmpty = managedRows.length > 0 && managedRows.every((row) => ids.includes(row.id));
  if (wouldEmpty && !allowEmptyCatalog) {
    blockers.push({ id: null, kind: "empties_catalog", detail: "this would remove every published episode; add --allow-empty-catalog if that is really what you want" });
  }
  if (wouldEmpty) warnings.push({ id: null, kind: "empties_catalog", detail: "after this, no episode is published" });
  const remoteState = {
    rows: remoteRows.slice().sort(byId),
    objects: episodeObjects.objects.slice().sort((a, b) => a.path.localeCompare(b.path)),
    texts: remoteTexts.rows.filter((t) => ids.includes(t.episode_id)).map((t) => `${t.episode_id}|${t.revision}`).sort()
  };
  return seal({
    schemaVersion: PLAN_SCHEMA_VERSION,
    kind: PLAN_KIND,
    operation: "unpublish",
    target,
    packageHash: null,
    remoteStateHash: hashOf(remoteState),
    request: { ids, allowEmptyCatalog: Boolean(allowEmptyCatalog) },
    entries,
    warnings,
    blockers,
    totals: { rows: entries.filter((e) => e.deleteRow).length, objects: entries.reduce((n, e) => n + e.objects.length, 0), texts: entries.reduce((n, e) => n + e.textRevisions.length, 0), bytes, uploadBytes: 0, deletes: entries.length },
    quota: null
  });
}

async function computeUnpublishPlan({ ids, allowEmptyCatalog, remote, target }) {
  const list = normaliseIds(ids);
  const remoteRows = await remote.listCatalog();
  const episodeObjects = await remote.listEpisodeObjects();
  const remoteTexts = await remote.listTranscripts();
  return { remoteRows, plan: buildUnpublishPlan({ ids: list, allowEmptyCatalog, remoteRows, episodeObjects, target, remoteTexts }) };
}

// ---- garbage collection -------------------------------------------------------------------------------

function buildGcPlan({ olderThanDays, nowMs, remoteRows, episodeObjects, target }) {
  const referenced = new Set(remoteRows.map((row) => row.audio_path));
  const cutoff = nowMs - olderThanDays * DAY_MS;
  const entries = [];
  const warnings = [];
  for (const object of episodeObjects.objects.slice().sort((a, b) => a.path.localeCompare(b.path))) {
    if (referenced.has(object.path)) continue;
    const created = Date.parse(object.createdAt);
    if (!Number.isFinite(created)) {
      warnings.push({ id: null, kind: "age_unknown", detail: `${object.path}: creation time unknown, kept` });
      continue;
    }
    if (created > cutoff) {
      warnings.push({ id: null, kind: "within_grace_period", detail: `${object.path}: unreferenced but newer than ${olderThanDays} day(s), kept` });
      continue;
    }
    entries.push({ path: object.path, size: Number.isFinite(object.size) ? object.size : null, createdAt: object.createdAt });
  }
  for (const folder of episodeObjects.skippedFolders) {
    warnings.push({ id: null, kind: "unmanaged_folder", detail: `episodes/${folder}/ is not a library episode folder; protected, never touched` });
  }
  const bytes = entries.reduce((sum, e) => sum + (e.size || 0), 0);
  const remoteState = { rows: remoteRows.map((r) => ({ id: r.id, audio_path: r.audio_path })).sort(byId), objects: episodeObjects.objects.slice().sort((a, b) => a.path.localeCompare(b.path)) };
  return seal({
    schemaVersion: PLAN_SCHEMA_VERSION,
    kind: PLAN_KIND,
    operation: "gc",
    target,
    packageHash: null,
    remoteStateHash: hashOf(remoteState),
    request: { olderThanDays },
    entries,
    warnings,
    blockers: [],
    totals: { objects: entries.length, bytes, uploadBytes: 0, deletes: entries.length },
    quota: null
  });
}

async function computeGcPlan({ olderThanDays, nowMs, remote, target }) {
  const days = olderThanDays === undefined ? DEFAULT_GC_DAYS : Number(olderThanDays);
  if (!Number.isFinite(days) || days < 1 || days > 365) throw new PublishError(CODES.USAGE, "--older-than-days must be between 1 and 365 (a grace period is required).");
  const remoteRows = await remote.listCatalog();
  const episodeObjects = await remote.listEpisodeObjects();
  return { remoteRows, plan: buildGcPlan({ olderThanDays: days, nowMs, remoteRows, episodeObjects, target }) };
}

// ---- reading and presenting plans ---------------------------------------------------------------------

const PLAN_CORE_KEYS = ["schemaVersion", "kind", "operation", "target", "packageHash", "remoteStateHash", "request", "entries", "warnings", "blockers", "totals", "quota"];

// A plan file is untrusted text. It is only ever COMPARED with a freshly computed plan, never executed;
// this checks it is well formed and has not been edited (its hash matches its content).
function parsePlanFile(text, nowMs, maxAgeMs) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw new PublishError(CODES.PLAN_INVALID, "The plan file is not valid JSON.");
  }
  if (!file || typeof file !== "object" || file.kind !== PLAN_KIND || file.schemaVersion !== PLAN_SCHEMA_VERSION) {
    throw new PublishError(CODES.PLAN_INVALID, "This is not a publish plan file.");
  }
  if (!["sync", "unpublish", "gc"].includes(file.operation) || typeof file.planHash !== "string" || !/^[0-9a-f]{64}$/.test(file.planHash)) {
    throw new PublishError(CODES.PLAN_INVALID, "The plan file is malformed.");
  }
  const core = Object.fromEntries(PLAN_CORE_KEYS.map((key) => [key, file[key]]));
  if (hashOf(core) !== file.planHash) throw new PublishError(CODES.PLAN_INVALID, "The plan file was edited after it was created (its hash does not match).");
  const created = Date.parse(file.createdAt);
  if (!Number.isFinite(created)) throw new PublishError(CODES.PLAN_INVALID, "The plan file has no creation time.");
  if (nowMs - created > maxAgeMs) throw new PublishError(CODES.STALE_PLAN, "The plan is more than an hour old. Create a fresh plan and review it again.");
  if (created - nowMs > 5 * 60 * 1000) throw new PublishError(CODES.PLAN_INVALID, "The plan file is dated in the future.");
  return file;
}

function describePlan(plan) {
  const lines = [];
  const t = plan.totals;
  lines.push(`Plan ${plan.planId} (${plan.operation}) for ${plan.target.origin}`);
  if (plan.operation === "sync") {
    lines.push(`  ${t.new} new, ${t.revised} revised, ${t.metadata_only} details-only, ${t.text_only} text-only, ${t.unchanged} unchanged`);
    for (const e of plan.entries) {
      const text = e.transcript && e.transcript.action !== "none" && e.transcript.action !== "unchanged"
        ? (e.transcript.action === "unverifiable"
          ? `; published text NOT CHECKABLE (${e.transcript.reason})`
          : `; text ${e.transcript.action}: ${e.transcript.lines} line(s), ${e.transcript.hasSync ? "with timings" : "NO timings"}, ${formatBytes(e.transcript.bytes)}`)
        : "";
      const detail = e.action === "unchanged" ? "" : ` [${e.object ? `object ${e.object.state}` : "catalog only"}${e.changes.length ? `; changes: ${e.changes.join(", ")}` : ""}${text}]`;
      lines.push(`  - ${e.action.padEnd(13)} ${e.id}  ${e.title}  (${formatBytes(e.bytes)})${detail}`);
    }
    lines.push(`  Audio that would leave this PC: ${t.objectsToUpload} file(s), ${formatBytes(t.uploadBytes)}`);
    lines.push(`  Text that would leave this PC: ${t.textsToPublish} episode(s), ${formatBytes(t.textBytes)} (Japanese lines with furigana, and timings)`);
    lines.push(`  Read back for verification (counts as download): about ${formatBytes(t.downloadVerifyBytes)}`);
    lines.push(`  Deletes: none, except the text of replaced recordings (older text of the same episode). Sync never deletes anything else.`);
    if (plan.quota) lines.push(`  Free storage: ${formatBytes(plan.quota.projectedBytes)} of ${formatBytes(plan.quota.limitBytes)} (${plan.quota.usedPercent}%), ${plan.quota.note}`);
  } else if (plan.operation === "unpublish") {
    lines.push(`  ${t.rows} catalog row(s), ${t.objects} object(s), ${formatBytes(t.bytes)}, and ${t.texts} text(s) would be REMOVED:`);
    for (const e of plan.entries) lines.push(`  - ${e.id}  ${e.title || "(no catalog row)"}  ${e.deleteRow ? "row" : "no row"} + ${e.objects.length} object(s) + ${e.textRevisions.length} text(s)`);
  } else {
    lines.push(`  ${t.objects} unreferenced object(s), ${formatBytes(t.bytes)}, would be REMOVED (the grace period of ${plan.request.olderThanDays} day(s) counts from UPLOAD, not from when a revision was replaced):`);
    for (const e of plan.entries) lines.push(`  - ${e.path}  (${e.size === null ? "?" : formatBytes(e.size)}, created ${e.createdAt})`);
  }
  for (const w of plan.warnings) lines.push(`  warning: ${w.kind}${w.id ? ` ${w.id}` : ""}: ${w.detail}${w.title ? ` (${w.title})` : ""}`);
  for (const b of plan.blockers) lines.push(`  BLOCKED: ${b.kind}${b.id ? ` ${b.id}` : ""}: ${b.detail}`);
  return lines;
}

module.exports = {
  BUCKET, DEFAULT_GC_DAYS, MAX_UNPUBLISH_IDS, entryToRow, rowDiffs, rowProblems, buildSyncPlan, computeSyncPlan,
  normaliseIds, buildUnpublishPlan, computeUnpublishPlan, buildGcPlan, computeGcPlan, parsePlanFile, describePlan
};
