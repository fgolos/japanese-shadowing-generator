"use strict";

// Explicit synthetic cloud dependency injection for HTTP tests. Never used by
// production startup; no provider credentials, network or owner data.
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { buildTranscriptPayload } = require("../../../server/generation/transcriptView");
const { toLibraryRecord } = require("../../../server/generation/libraryEpisodeView");
const { createMockCloudLibrary } = require("../../../evaluation/src/mockCloudLibrary");
const { createCloudLibraryService } = require("../../../server/cloudLibrary/cloudLibraryService");
const { CONSENT_CATEGORIES } = require("../../../server/cloudLibrary/cloudLibraryStore");

async function createCloudFixture(base, libraryStore, { remote = createMockCloudLibrary(), studyContextPath = path.join(base, "study-context.json") } = {}) {
  const service = createCloudLibraryService({
    env: {}, libraryStore, remote,
    spoolRoot: path.join(base, "spool"), cacheRoot: path.join(base, "cache"),
    consentPath: path.join(base, "consent.json"),
    protectedRoots: [path.join(base, "artifacts"), studyContextPath]
  });
  await service.acceptConsent(CONSENT_CATEGORIES);
  return { remote, service, cloudLibraryRemote: remote, cloudLibraryService: service };
}

// Use node:http so provider-network probes can intercept global fetch without
// intercepting this same-origin test request. Only explicit callers get a token.
function getJson(port, route) {
  return new Promise((resolve, reject) => {
    const request = http.get({ host: "127.0.0.1", port, path: route }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => {
        try {
          assert.equal(response.statusCode, 200);
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (error) { reject(error); }
      });
    });
    request.on("error", reject);
  });
}
async function ownerHeaders(port) {
  const { token } = await getJson(port, "/api/cloud-library/status");
  assert.match(token, /^[a-f0-9]{64}$/);
  return { Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json", "X-Cloud-Library-Token": token };
}
async function studyHeaders(port) {
  return new Promise((resolve, reject) => {
    const request = http.get({ host: "127.0.0.1", port, path: "/api/study-context" }, response => {
      response.resume();
      response.on("end", () => {
        try {
          const token = response.headers["x-study-context-token"];
          assert.match(token, /^[a-f0-9]{64}$/);
          resolve({ Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json", "X-Study-Context-Token": token });
        } catch (error) { reject(error); }
      });
    });
    request.on("error", reject);
  });
}
// Deterministic completion of a staged operation in tests, not in application code.
// A real commit must actually have reached the mock catalog, or the test fails.
async function commitPending(service) {
  const deadline = Date.now() + 10000;
  for (;;) {
    const operations = (await service.listOperations()).filter(op => op.state !== "committed");
    if (!operations.length) return;
    for (const op of operations) {
      try {
        const result = await service.retryOperation(op.operationId);
        assert.equal(result.state, "committed");
      } catch (error) {
        // The real background worker may already be processing the same intent.
        if (error.code !== "CLOUD_LIBRARY_BUSY" || Date.now() >= deadline) throw error;
      }
    }
    if (Date.now() >= deadline) throw new Error("Synthetic cloud commit did not complete.");
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

async function seedCloudEpisode(remote, store, lessonId, episodeId = lessonId) {
  const current = await remote.readCloudLibraryCatalogPointer(episodeId);
  const record = await store.readLesson(lessonId);
  const files = await store.readCloudLibraryOriginals(lessonId);
  const hash = bytes => createHash("sha256").update(bytes).digest("hex");
  const originals = [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const inventory = originals.map(([name, bytes]) => [name, hash(bytes)]);
  const revision = hash(JSON.stringify([1, episodeId, inventory]));
  const transcript = buildTranscriptPayload({
    lessonId: episodeId, revision, storageKind: record.storageKind,
    episode: record.generationResult.episode, sync: record.sync,
    customDisplayName: record.customDisplayName || record.validationMeta.displayTitle
  });
  files.set("transcript.json", Buffer.from(JSON.stringify(transcript)));
  const packageFiles = [...originals, ["transcript.json", files.get("transcript.json")]];
  const packageHash = createHash("sha256").update(`${episodeId}:${revision}:`);
  const entries = packageFiles.map(([relativePath, bytes]) => {
    const sha256 = hash(bytes);
    packageHash.update(relativePath).update(Buffer.from(sha256, "hex")).update(bytes);
    const role = relativePath === "audio.mp3" ? "audio" : relativePath === "transcript.json" ? "transcript"
      : relativePath === "sync.json" ? "sync" : relativePath === "generation-result.json" ? "episode"
      : relativePath.startsWith("source-inputs/") ? "source_input" : "metadata";
    return { relativePath, role, size: bytes.length, sha256 };
  });
  const summary = toLibraryRecord({
    lessonId, storageKind: record.storageKind, study: record.study,
    title: record.generationResult.episode.title, displayName: record.customDisplayName || record.validationMeta.displayTitle,
    canonicalEpisodeType: record.generationResult.episode.episode_type, episodeStats: record.diagnostics
  });
  const manifest = {
    schemaVersion: 1, episodeId, packageRevision: revision,
    packageSha256: packageHash.digest("hex"), audioRevision: hash(record.audioBuffer),
    audioSize: record.audioBuffer.length, audioSha256: hash(record.audioBuffer), title: summary.title,
    studyReady: summary.studyReady, audioKind: summary.audioKind, durationSec: record.sync.durationMs / 1000,
    format: summary.format, goal: summary.goal, intent: summary.intent, lessonNumber: summary.lessonNumber,
    currentTopicIds: summary.currentTopicIds, reviewTopicIds: summary.reviewTopicIds,
    requestedTopicIds: summary.requestedTopicIds, files: entries
  };
  files.set("manifest.json", Buffer.from(JSON.stringify(manifest)));
  await remote.commitCloudLibraryOperation({
    operationId: randomUUID(), episodeId, revisionId: revision,
    expectedCatalogRevision: current?.active_revision || null, expectedSwitchId: current?.switch_id || null,
    createdAt: new Date().toISOString(), manifest,
    files: [...files].map(([relativePath]) => ({ relativePath }))
  }, name => files.get(name));
  return { id: `cloud-${episodeId}`, revision };
}

// Seed/replace a package in the synthetic cloud, not in the application's local catalog.
// This helper uses deterministic fake media for HTTP/DOM checks, not a provider.
async function replaceCloudEpisode(remote, store, id, input) {
  const { lessonId } = await store.saveLessonPackage(input);
  return seedCloudEpisode(remote, store, lessonId, id.replace(/^cloud-/, ""));
}
async function restoreCloudEpisode(service, remote, id) {
  const episodeId = id.replace(/^cloud-/, "");
  const row = await remote.readCloudLibraryCatalogPointer(episodeId);
  assert.ok(row.previous_revision);
  const previous = await remote.readCloudLibraryRevision(episodeId, row.previous_revision);
  const result = await service.executeRollback({ operationId: randomUUID(), episodeId,
    expectedCatalogRevision: row.active_revision, expectedSwitchId: row.switch_id,
    revisionId: row.previous_revision, manifestSha256: previous.manifestSha256,
    binding: await service.requireLiveBinding() });
  assert.equal(result.state, "committed");
  return row.previous_revision;
}
module.exports = { createCloudFixture, getJson, ownerHeaders, studyHeaders, commitPending, seedCloudEpisode, replaceCloudEpisode, restoreCloudEpisode };
