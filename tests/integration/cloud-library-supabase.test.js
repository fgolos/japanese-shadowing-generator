"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createRemote } = require("../../server/cloudPublish/remote");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { createCloudLibraryService } = require("../../server/cloudLibrary/cloudLibraryService");
const { CONSENT_CATEGORIES } = require("../../server/cloudLibrary/cloudLibraryStore");
const { createClient, assertPublishableKey } = require("../../listener/js/supabase-lite");

// Only the fresh GitHub-hosted CI project. No configurable host, production config or service key.
test("private audio and transcript survive the real Auth, Storage and RPC round trip", async (t) => {
  assert.equal(process.env.GITHUB_ACTIONS, "true", "requires the disposable CI runner");
  assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
  const url = "http://127.0.0.1:54321";
  const publishableKey = assertPublishableKey(process.env.TEST_SUPABASE_PUBLIC_KEY);
  const email = `lesson-${randomUUID()}@example.test`;
  const password = randomUUID();
  const signup = await fetch(`${url}/auth/v1/signup`, {
    method: "POST", redirect: "error", headers: { apikey: publishableKey, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password })
  });
  assert.equal(signup.ok, true, `local signup: ${signup.status}`);
  const ownerId = (await signup.json()).user.id;
  assert.match(ownerId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
  execFileSync("docker", ["exec", "-i", "supabase_db_cloud-library-ci", "psql", "-X", "-U", "postgres",
    "-d", "postgres", "-v", "ON_ERROR_STOP=1"], {
    input: `insert into public.app_owner(user_id) values ('${ownerId}');`
  });

  const remote = createRemote({ url, publishableKey });
  await remote.signIn(email, password);
  await remote.assertOwner(ownerId);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cloud-library-roundtrip-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const libraryStore = createLibraryStore({ libraryRoot: path.join(root, "library") });
  const service = createCloudLibraryService({ env: { CLOUD_LIBRARY_ENABLED: "1" }, libraryStore, remote,
    spoolRoot: path.join(root, "spool"), cacheRoot: path.join(root, "cache"),
    consentPath: path.join(root, "consent.json") });
  await service.acceptConsent(CONSENT_CATEGORIES);
  const mp3 = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
    "-codec:a", "libmp3lame", "-f", "mp3", "pipe:1"]);
  const text = "こんにちは";
  const episode = { format: "podcast_drill", episode_type: "active_production_drill", title: "Synthetic",
    topic: "Synthetic", language: "ja", sections: [{ id: "s", type: "setup", steps: [{
      id: "a", role: "speaker_female_ja", text, repeatCount: 1, pauseAfterMs: 0 }] }] };
  const { lessonId } = await libraryStore.saveLessonPackage({
    storageKind: "episode_real_package", formatVersion: "episode_v1", episodeType: "podcast_drill",
    generationResult: { kind: "episode_v1", formatVersion: "episode_v1", episode }, settings: {},
    diagnostics: { generationMode: "mock", speechMode: "mock" },
    validationMeta: { requestedTopic: "Synthetic", calculatedEstimatedDurationSec: 1 },
    sync: { sampleRate: 8000, durationMs: 1000, instances: [{ sourceStepId: "a", startMs: 0, speechEndMs: 900, endMs: 1000 }] },
    scriptText: text, audioBuffer: mp3, requestId: "req-synthetic"
  }, { cloudLibraryOwned: await service.shouldOwnNewEpisode() });
  const op = await service.stageEpisode({ lessonId });
  // Use the ordinary authenticated adapter, interrupt only the upload phase. The RPC
  // itself is real and must refuse to expose a revision whose bytes are not in Storage.
  const ownerClient = createClient({ url, publishableKey });
  const ownerSession = await ownerClient.signIn(email, password);
  const emptyCommit = await ownerClient.request("POST", "/rest/v1/rpc/commit_library_operation", {
    token: ownerSession.access_token, body: {
      p_operation_id: op.operationId, p_episode_id: lessonId, p_expected_revision: op.revisionId,
      p_expected_catalog_revision: null, p_manifest_sha256: op.files.find(f => f.relativePath === "manifest.json").sha256,
      p_package_sha256: op.manifest.packageSha256, p_package_bytes: op.files.reduce((n, f) => n + f.size, 0),
      p_audio_sha256: op.manifest.audioSha256, p_audio_bytes: mp3.length, p_title: op.manifest.title
    }
  }).then(() => null, error => error);
  assert.match(emptyCommit?.message ?? "", /LIBRARY_STORAGE_MISMATCH/);
  assert.equal(await remote.readCloudLibraryCatalogActive(lessonId), null);
  assert.equal((await service.retryOperation(op.operationId)).state, "committed");
  assert.equal((await service.reconcileOperation(op.operationId)).state, "committed");

  const listener = createClient({ url, publishableKey, cloudLibraryEnabled: true });
  await listener.signIn(email, password);
  const row = (await listener.listEpisodes()).find(r => r.id === lessonId);
  assert.equal(row?.revision, op.revisionId);
  const transcript = JSON.parse((await listener.getTranscript(lessonId, row.revision)).body);
  assert.equal(transcript.revision, row.revision);
  assert.equal(transcript.episode.sections[0].steps[0].text, text);
  assert.equal(transcript.sync.instances[0].speechEndMs, 900);
  const signed = await listener.signAudio(row.audio_path);
  assert.equal(new URL(signed.url).origin, url);
  const audio = await fetch(signed.url, { redirect: "error" });
  assert.equal(audio.status, 200);
  assert.deepEqual(Buffer.from(await audio.arrayBuffer()), mp3);
});
