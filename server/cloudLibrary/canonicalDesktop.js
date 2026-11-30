"use strict";

const { createHash, randomUUID } = require("node:crypto");

const UUID = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const HASH = /^[a-f\d]{64}$/;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const keyOf = x => JSON.stringify([x.projectId, x.ownerId, x.sessionEpoch]);
const unavailable = () => Object.assign(new Error("Облачная библиотека недоступна."), { status: 503 });
const changed = () => Object.assign(new Error("Версия изменилась. Обновите список занятий."), { status: 409 });

// No offline authority: even a cache hit requires a live identity and the current catalog pointer.
// Only one verified package is retained in process memory; no private data survives restart.
function createCanonicalDesktop(remote, { now = Date.now, maxBytes = 64 * 1024 * 1024, ttl = 60000 } = {}) {
  let cached, timer;
  function clear() { cached = null; clearTimeout(timer); }
  async function identity() {
    try {
      const id = await remote.getCloudLibraryIdentity();
      if (!id?.projectId || !id.ownerId || !id.sessionEpoch || !Number.isFinite(id.expiresAt) || id.expiresAt <= now()) throw unavailable();
      if (cached && (cached.identity !== keyOf(id) || cached.until <= now())) clear();
      return id;
    } catch { clear(); throw unavailable(); }
  }
  async function same(id) { if (keyOf(await identity()) !== keyOf(id)) throw unavailable(); }
  async function rows(id) {
    const result = await remote.listCloudLibraryCatalog();
    if (!Array.isArray(result) || !result.every(r => r.owner_id === id.ownerId && UUID.test(r.episode_id)
      && HASH.test(r.manifest_sha256) && HASH.test(r.active_revision) && (!r.previous_revision || HASH.test(r.previous_revision)))) throw unavailable();
    await same(id);
    return result;
  }
  async function current(episodeId, revision) {
    const id = await identity();
    const row = (await rows(id)).find(r => r.episode_id === episodeId);
    if (!row || (revision != null && revision !== row.active_revision)) throw changed();
    return { id, row };
  }
  function manifestOf(pkg, row) {
    if (!Buffer.isBuffer(pkg.manifestBytes) || sha(pkg.manifestBytes) !== row.manifest_sha256) throw unavailable();
    const m = JSON.parse(pkg.manifestBytes);
    if (m.episodeId !== row.episode_id || m.packageRevision !== row.active_revision || !Array.isArray(m.files)) throw unavailable();
    return m;
  }
  async function list() {
    const id = await identity();
    const records = [];
    for (const row of await rows(id)) {
      const rev = await remote.readCloudLibraryRevision(row.episode_id, row.active_revision);
      const m = manifestOf(rev, row);
      records.push({
        id: "cloud-" + row.episode_id, cloudOwned: true, title: m.title, audioRevision: row.active_revision,
        previousRevision: row.previous_revision, previousVersionAvailable: Boolean(row.previous_revision),
        createdAt: row.created_at, savedAt: row.updated_at, storage: "audio", playable: true,
        studyReady: m.studyReady === true, audioKind: m.studyReady === true ? "real_speech" : "test_audio",
        goal: m.goal, format: m.format, intent: m.intent, lessonNumber: m.lessonNumber, durationSec: m.durationSec,
        currentTopicIds: m.currentTopicIds || [], reviewTopicIds: m.reviewTopicIds || [], requestedTopicIds: m.requestedTopicIds || [],
        coverage: { basis: "requested_topics", verified: false }, playCount: 0, isFavorite: false,
        sourceInputsAvailable: m.files.some(f => f.relativePath === "source-inputs/manifest.json"),
        transcriptSizeBytes: m.files.find(f => f.relativePath === "transcript.json")?.size || 0
      });
    }
    await same(id);
    return { records, expiresAt: id.expiresAt };
  }
  async function read(episodeId, revision) {
    const { id, row } = await current(episodeId, revision);
    const key = JSON.stringify([keyOf(id), episodeId, row.active_revision, row.manifest_sha256]);
    if (cached?.key === key) return cached.value;
    const pkg = await remote.readCloudLibraryPackage(episodeId, row.active_revision);
    const manifest = manifestOf(pkg, row);
    if (keyOf(pkg) !== keyOf(id)) throw unavailable();
    let size = 0;
    for (const f of manifest.files) {
      const bytes = pkg.files.get(f.relativePath);
      if (!Buffer.isBuffer(bytes) || bytes.length !== f.size || sha(bytes) !== f.sha256) throw unavailable();
      size += bytes.length;
    }
    const after = await current(episodeId, row.active_revision);
    if (keyOf(after.id) !== keyOf(id) || after.row.manifest_sha256 !== row.manifest_sha256) throw changed();
    const value = { files: pkg.files, manifest, revision: row.active_revision, expiresAt: Math.min(id.expiresAt, after.id.expiresAt) };
    clear();
    const until = Math.min(now() + ttl, id.expiresAt, after.id.expiresAt);
    if (size <= maxBytes && until > now()) {
      cached = { key, identity: keyOf(id), until, value };
      timer = setTimeout(clear, until - now());
      timer.unref();
    }
    return value;
  }
  async function rollback(episodeId, revision, previous, binding, execute, operationId = randomUUID()) {
    if (!HASH.test(revision) || !HASH.test(previous) || !UUID.test(operationId)) throw changed();
    const { id, row } = await current(episodeId);
    // A replay after a lost ACK may already see the switched pointers. Only the matching durable
    // receipt (not the pointers) can finish that operation; the worker reconciles before CAS.
    if (!((row.active_revision === revision && row.previous_revision === previous) ||
        (row.active_revision === previous && row.previous_revision === revision)) ||
        binding.ownerId !== id.ownerId || binding.projectId !== id.projectId) throw changed();
    const descriptor = await remote.readCloudLibraryRevision(episodeId, previous);
    if (keyOf(descriptor) !== keyOf(id) || sha(descriptor.manifestBytes) !== descriptor.manifestSha256 ||
        descriptor.manifest?.packageRevision !== previous || descriptor.manifest.episodeId !== episodeId) throw unavailable();
    const result = await execute({ operationId, episodeId, expectedCatalogRevision: revision, revisionId: previous,
      expectedSwitchId: row.active_revision === revision ? row.switch_id : null, manifestSha256: descriptor.manifestSha256, binding });
    if (result?.state !== "committed") throw unavailable();
    clear();
    await same(id);
    if ((await current(episodeId, previous)).row.previous_revision !== revision) throw changed();
    return result;
  }
  return { list, current, read, rollback, clear };
}
module.exports = { createCanonicalDesktop, UUID, HASH };
