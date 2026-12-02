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
const { fixtureProject, claimFixture, assertGatewayBindings } = require("./disposable-supabase");
const { classify } = require("./storage-response");
const { denial, errorSummary, onlyOtherBucketDeletes, checkPreConsent, checkStorageWrites } = require("./storage-write-check");

test("Storage denial requires a recognized response and the correct actor", () => {
  const hidden = { statusCode: "404", error: "not_found", message: "Object not found" };
  const missing = { statusCode: "400", error: "Bad Request", message: "headers must have required property 'authorization'" };
  assert.equal(classify("stranger", 400, hidden), "hidden-object");
  assert.equal(classify("anon", 400, missing), "missing-authorization");
  for (const [status, payload] of [[400, missing], [200, hidden], [503, hidden], [400, { ...hidden, signedURL: "fixture" }],
    [400, { statusCode: "403", error: "Unauthorized", message: "Invalid JWT" }],
    [404, { statusCode: 404, error: "Not Found", message: "Route missing" }]]) {
    assert.equal(classify("stranger", status, payload), "unexpected");
  }
});

test("Storage denial for a write must explain the case under test", () => {
  const bucket = { statusCode: "404", error: "Bucket not found", message: "Bucket not found" };
  const hidden = { statusCode: "404", error: "not_found", message: "Object not found" };
  const missing = { statusCode: "400", error: "Bad Request", message: "headers must have required property 'authorization'" };
  const fence = message => ({ statusCode: "403", error: "Unauthorized", message });
  assert.equal(denial("owner", 400, bucket, "new"), "unexpected");
  assert.equal(denial("stranger", 400, hidden, "new"), "unexpected");
  assert.equal(denial("stranger", 400, hidden, "existing"), "hidden-object");
  assert.equal(denial("owner", 400, hidden, "existing"), "unexpected");
  assert.equal(denial("owner", 400, fence("LIBRARY_REVISION_SEALED"), "new"), "unexpected");
  assert.equal(denial("owner", 400, fence("LIBRARY_UPLOAD_NOT_AUTHORIZED"), "existing"), "unexpected");
  assert.equal(denial("owner", 400, fence("LIBRARY_UPLOAD_NOT_AUTHORIZED"), "new"), "upload-not-authorized");
  assert.equal(denial("owner", 403, fence("LIBRARY_REVISION_SEALED"), "existing"), "revision-sealed");
  assert.equal(denial("anon", 400, missing, "new"), "missing-authorization");
  assert.equal(denial("stranger", 400, missing, "new"), "unexpected");
});

test("Storage denial: hidden owner object only explains DELETE with independent RLS evidence", () => {
  const listening = "((bucket_id = 'listening-audio'::text) AND (EXISTS ( SELECT 1\n FROM app_owner o\n WHERE (o.user_id = ( SELECT auth.uid() AS uid)))))";
  assert.equal(onlyOtherBucketDeletes([listening]), true);
  assert.equal(onlyOtherBucketDeletes([]), true);
  for (const q of [null, "true", listening.replace(" AND ", " OR "), `${listening} OR auth.jwt() IS NOT NULL`,
    "(auth.jwt()->>'role' = 'authenticated')", listening.replace("listening-audio", "private-library")]) {
    assert.equal(onlyOtherBucketDeletes([listening, q]), false);
  }
  const hidden = { statusCode: "404", error: "not_found", message: "Object not found" };
  const checked = { method: "DELETE", deleteRuledOut: true };
  assert.equal(denial("owner", 400, hidden, "existing", checked), "hidden-from-delete");
  for (const [status, payload, target, proof] of [
    [400, hidden, "existing", { ...checked, deleteRuledOut: false }],
    [400, hidden, "existing", { ...checked, method: "PUT" }],
    [400, hidden, "new", checked],
    [400, { ...hidden, error: "NoSuchBucket", message: "Bucket not found" }, "existing", checked],
    [500, { statusCode: "500", error: "DatabaseError", code: "DatabaseError", message: "other" }, "existing", checked]
  ]) assert.equal(denial("owner", status, payload, target, proof), "unexpected");
});

test("Storage denial: mapped 42501 for verified sealed replacement and upsert only", () => {
  const mapped = { statusCode: "403", error: "Unauthorized", code: "AccessDenied", message: "new row violates row-level security policy" };
  const put = { method: "PUT", sealedAudioVerified: true };
  const upsert = { method: "POST", upsert: true, sealedAudioVerified: true };
  const { code, ...legacy } = mapped;
  for (const actor of ["owner", "stranger"]) {
    assert.equal(denial(actor, 400, mapped, "existing", put), "sealed-write-denied");
    assert.equal(denial(actor, 403, legacy, "existing", upsert), "sealed-write-denied");
  }
  for (const [status, payload, proof] of [
    [400, mapped, { ...put, sealedAudioVerified: false }], [400, mapped, { ...upsert, upsert: false }],
    [400, mapped, { ...put, method: "DELETE" }], [400, { ...mapped, error: "AccessDenied" }, put],
    [400, { ...mapped, code: "DatabaseError" }, put], [400, { ...mapped, statusCode: 500 }, put],
    [400, { ...mapped, message: 'new row violates row-level security policy for table "objects"' }, put],
    [500, { statusCode: "500", code: "DatabaseError", error: "DatabaseError", message: "LIBRARY_REVISION_SEALED" }, put]
  ]) assert.equal(denial("owner", status, payload, "existing", proof), "unexpected");
  assert.equal(denial("anon", 400, mapped, "existing", put), "unexpected");
});

test("Storage denial for a write rejects contradictory or incomplete error envelopes", () => {
  const rls = { statusCode: "403", error: "Unauthorized", message: "new row violates row-level security policy" };
  for (const [status, patch] of [[400, { statusCode: "500" }], [404, {}], [403, { code: "InternalError" }],
    [400, { error: "not_found" }], [400, { statusCode: undefined }], [400, { statusCode: [403] }],
    [400, { signedURL: "fixture" }], [200, {}], [503, {}]]) {
    assert.equal(denial("owner", status, { ...rls, ...patch }, "new"), "unexpected");
  }
  assert.equal(denial("owner", 400, rls, "new"), "rls-denied");
  assert.equal(denial("owner", 403, { ...rls, statusCode: 403, code: "AccessDenied" }, "new"), "rls-denied");
  assert.equal(denial("stranger", 403, { ...rls, message: ["Access denied"] }, "existing"), "unexpected");
  assert.equal(denial("owner", 403, { ...rls, message: "permission denied for table objects" }, "new"), "unexpected");
  assert.equal(denial("owner", 403, rls, "existing"), "unexpected");
});

test("Storage denial diagnostics separate known error fields from the verdict without logging response data", () => {
  const sealed = { statusCode: "500", error: "DatabaseError", message: "LIBRARY_REVISION_SEALED" };
  assert.equal(errorSummary(sealed), "inner=500 error=DatabaseError code=absent messageTag=sealed");
  assert.equal(denial("owner", 500, sealed, "existing"), "unexpected");
  const hidden = { statusCode: 404, code: "NoSuchKey", error: "not_found", message: "Object not found" };
  assert.equal(errorSummary(hidden), "inner=404 error=not_found code=NoSuchKey messageTag=object-not-found");
  assert.equal(denial("owner", 400, hidden, "existing"), "unexpected");
  const privateText = "synthetic-private-marker";
  assert.equal(errorSummary({ statusCode: ["500"], code: privateText, error: [privateText],
    message: `LIBRARY_REVISION_SEALED ${privateText}`, resource: privateText }),
  "inner=other error=other code=other messageTag=other");
  assert.equal(errorSummary(null), "inner=absent error=absent code=absent messageTag=other");
});

test("local fixture gate refuses ambient hosts, CI and remote Docker", () => {
  const opted = { CLOUD_LIBRARY_LOCAL_FIXTURE: "isolated-disposable-vm" };
  assert.equal(fixtureProject(opted, "linux"), "cloud-library-local-test");
  for (const env of [{}, { ...opted, CI: "true" }, { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" },
    { ...opted, DOCKER_HOST: "ssh://example.invalid" }, { ...opted, DOCKER_CONTEXT: "shared" }]) {
    assert.throws(() => fixtureProject(env, "linux"));
  }
  assert.throws(() => fixtureProject(opted, "win32"));
});

test("local fixture gate refuses wildcard or mixed gateway bindings even on a hosted runner", () => {
  for (const bindings of [["0.0.0.0:54321"], ["127.0.0.1:54321", "[::]:54321"], [], ["127.0.0.1:54322"]]) {
    assert.throws(() => assertGatewayBindings(bindings), /exclusively to loopback/);
  }
  assertGatewayBindings(["127.0.0.1:54321"]);
  assertGatewayBindings(["127.0.0.1:54321", "[::1]:54321"]);
});

test("owner session changes invalidate an in-flight catalog read", async () => {
  const ownerId = randomUUID();
  const url = "http://127.0.0.1:54321";
  let release, started;
  const hold = new Promise(resolve => { release = resolve; });
  const reading = new Promise(resolve => { started = resolve; });
  const remote = createRemote({ url, publishableKey: "sb_publishable_fixture", fetchImpl: async (target) => {
    const path = new URL(target).pathname;
    if (path === "/auth/v1/token") return Response.json({ user: { id: ownerId }, access_token: "fixture",
      refresh_token: "fixture", expires_in: 3600 });
    if (path === "/auth/v1/logout") return new Response(null, { status: 204 });
    if (path === "/rest/v1/app_owner") return Response.json([{ user_id: ownerId }]);
    assert.equal(path, "/rest/v1/library_catalog");
    started();
    await hold;
    return Response.json([], { headers: { "content-range": "*/0" } });
  } });
  await remote.signIn("owner@example.test", "synthetic");
  const first = await remote.getCloudLibraryIdentity();
  const pending = remote.listCloudLibraryCatalog();
  await reading;
  await remote.signOut();
  await remote.signIn("owner@example.test", "synthetic");
  release();
  await assert.rejects(pending, /session changed/i);
  const second = await remote.getCloudLibraryIdentity();
  assert.equal(first.ownerId, second.ownerId);
  assert.equal(first.projectId, url);
  assert.notEqual(first.sessionEpoch, second.sessionEpoch);
});

// No configurable URL, production config or service key.
test("private audio and transcript survive the real Auth, Storage and RPC round trip", async (t) => {
  const url = "http://127.0.0.1:54321";
  fixtureProject(process.env);
  const publishableKey = assertPublishableKey(process.env.TEST_SUPABASE_PUBLIC_KEY);
  const sql = claimFixture();
  async function signup(role) {
    const email = `${role}-${randomUUID()}@example.test`, password = randomUUID();
    const response = await fetch(`${url}/auth/v1/signup`, {
      method: "POST", redirect: "error", headers: { apikey: publishableKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password })
    });
    assert.equal(response.ok, true, `local ${role} signup: ${response.status}`);
    const { user } = await response.json();
    assert.match(user.id, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
    return { email, password, id: user.id };
  }
  const { email, password, id: ownerId } = await signup("owner");
  const beforeEnrollment = createClient({ url, publishableKey });
  await assert.rejects(beforeEnrollment.request("GET", "/rest/v1/library_catalog?select=episode_id"),
    error => [401, 403].includes(error.status), "anonymous catalog access must be denied");
  const ordinary = await beforeEnrollment.signIn(email, password);
  await assert.rejects(beforeEnrollment.request("POST", "/rest/v1/rpc/accept_library_consent", {
    token: ordinary.access_token, body: { p_categories: CONSENT_CATEGORIES }
  }), /LIBRARY_OWNER_REQUIRED/);
  await beforeEnrollment.signOut();
  sql(`insert into public.app_owner(user_id) values ('${ownerId}');`);

  const remote = createRemote({ url, publishableKey });
  await remote.signIn(email, password);
  await remote.assertOwner(ownerId);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cloud-library-roundtrip-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const libraryStore = createLibraryStore({ libraryRoot: path.join(root, "library") });
  const service = createCloudLibraryService({ env: { CLOUD_LIBRARY_ENABLED: "1" }, libraryStore, remote,
    spoolRoot: path.join(root, "spool"), cacheRoot: path.join(root, "cache"),
    consentPath: path.join(root, "consent.json") });
  const mp3 = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
    "-codec:a", "libmp3lame", "-f", "mp3", "pipe:1"]);
  const preConsentClient = createClient({ url, publishableKey });
  const preConsentSession = await preConsentClient.signIn(email, password);
  assert.equal(preConsentSession.user.id, ownerId);
  try {
    await checkPreConsent(t, { sql, publishableKey, token: preConsentSession.access_token, ownerId, mp3 });
  } finally { await preConsentClient.signOut(); }
  await service.acceptConsent(CONSENT_CATEGORIES);
  const text = "こんにちは";
  const episode = { format: "podcast_drill", episode_type: "active_production_drill", title: "Synthetic",
    topic: "Synthetic", language: "ja", sections: [{ id: "s", type: "setup", steps: [{
      id: "a", role: "speaker_female_ja", text, repeatCount: 1, pauseAfterMs: 0 }] }] };
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZsAAAAASUVORK5CYII=", "base64");
  const input = {
    storageKind: "episode_real_package", formatVersion: "episode_v1", episodeType: "podcast_drill",
    generationResult: { kind: "episode_v1", formatVersion: "episode_v1", episode }, settings: {},
    diagnostics: { generationMode: "mock", speechMode: "mock" },
    validationMeta: { requestedTopic: "Synthetic", calculatedEstimatedDurationSec: 1 },
    sync: { sampleRate: 8000, durationMs: 1000, instances: [{ sourceStepId: "a", startMs: 0, speechEndMs: 900, endMs: 1000 }] },
    sourceInputs: { input: { text, images: [{ mimeType: "image/png", dataUrl: `data:image/png;base64,${image.toString("base64")}` }] },
      practiceFormat: "auto", practiceLength: "short" },
    scriptText: text, audioBuffer: mp3, requestId: "req-synthetic"
  };
  const lessonId = randomUUID();
  async function stage(localId, expectedCatalogRevision, scriptText, expectedSwitchId = null) {
    const binding = await service.prepareEpisodeIntent(localId, { episodeId: lessonId, expectedCatalogRevision, expectedSwitchId });
    await libraryStore.saveLessonPackage({ ...input, scriptText }, { lessonId: localId, cloudLibraryOwned: true, cloudLibraryBinding: binding });
    return service.stageEpisode({ lessonId: localId });
  }
  const op = await stage(lessonId, null, text);
  // Use the ordinary authenticated adapter, interrupt only the upload phase. The RPC
  // itself is real and must refuse to expose a revision whose bytes are not in Storage.
  const ownerClient = createClient({ url, publishableKey });
  const ownerSession = await ownerClient.signIn(email, password);
  const rpcBody = {
      p_operation_id: op.operationId, p_episode_id: lessonId, p_expected_revision: op.revisionId,
      p_expected_catalog_revision: null,
      p_accepted_at: op.binding.acceptedAt,
      p_manifest_body: (await service.spoolStore.readFile(op.operationId, "manifest.json")).toString("utf8"),
      p_sync_body: (await service.spoolStore.readFile(op.operationId, "transcript.json")).toString("utf8")
  };
  const rpc = body => ownerClient.request("POST", "/rest/v1/rpc/commit_library_operation", { token: ownerSession.access_token, body });
  await assert.rejects(rpc(rpcBody), /LIBRARY_STORAGE_MISMATCH/);
  assert.equal(await remote.readCloudLibraryCatalogActive(lessonId), null);
  assert.equal((await service.retryOperation(op.operationId)).state, "committed");
  assert.equal((await service.reconcileOperation(op.operationId)).state, "committed");
  assert.equal((await rpc(rpcBody))[0].operation_id, op.operationId);
  const descriptor = await remote.readCloudLibraryRevision(lessonId, op.revisionId);
  assert.equal(descriptor.ownerId, ownerId);
  assert.equal(descriptor.projectId, url);
  assert.deepEqual(descriptor.manifest, op.manifest);
  const restored = await remote.readCloudLibraryPackage(lessonId, op.revisionId);
  for (const { relativePath } of op.files) {
    assert.deepEqual(restored.files.get(relativePath), await service.spoolStore.readFile(op.operationId, relativePath));
  }
  assert.equal(JSON.parse(restored.files.get("source-inputs/manifest.json")).input.text, text);
  assert.deepEqual(await remote.downloadCloudLibraryFile(ownerId, lessonId, op.revisionId, "source-inputs/image-001.png"), image);

  const listener = createClient({ url, publishableKey, cloudLibraryEnabled: true, cloudLibraryCutoverApproved: true });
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

  // Two independent saves approved against the same active revision. Exactly
  // one can switch the pointer; its competitor must not replace the winner.
  const proposals = [await stage(randomUUID(), op.revisionId, "one", op.operationId), await stage(randomUUID(), op.revisionId, "two", op.operationId)];
  const attempts = await Promise.allSettled(proposals.map(p => service.retryOperation(p.operationId)));
  assert.equal(attempts.filter(r => r.status === "fulfilled").length, 1);
  const winner = proposals[attempts.findIndex(r => r.status === "fulfilled")];
  const loserIndex = attempts.findIndex(r => r.status === "rejected");
  assert.equal(attempts[loserIndex].reason?.code, "CLOUD_LIBRARY_CONFLICT");
  const loser = await service.spoolStore.readOperation(proposals[loserIndex].operationId);
  assert.equal(loser.state, "conflict");
  assert.equal(loser.nextAttemptAt, null);
  assert.equal(await remote.readCloudLibraryCatalogActive(lessonId), winner.revisionId);
  assert.equal((await rpc(rpcBody))[0].operation_id, op.operationId, "lost acknowledgement replays the old receipt only");
  assert.equal(await remote.readCloudLibraryCatalogActive(lessonId), winner.revisionId);
  const undo = { operationId: randomUUID(), episodeId: lessonId, binding: op.binding,
    expectedCatalogRevision: winner.revisionId, expectedSwitchId: winner.operationId, revisionId: op.revisionId, isRollback: true, manifestSha256: descriptor.manifestSha256 };
  async function assertRolledBack(step) {
    const pointer = await remote.readCloudLibraryCatalogActive(lessonId);
    if (pointer !== op.revisionId) {
      // Distinguish a stale REST read from an uncommitted switch on the disposable primary.
      // Report only booleans, never account IDs, object paths, or package contents.
      const state = sql(`
        select json_build_object('activeIsTarget', c.active_revision = '${op.revisionId}',
          'activeIsWinner', c.active_revision = '${winner.revisionId}',
          'previousIsWinner', c.previous_revision = '${winner.revisionId}',
          'receiptMatches', exists(select from public.library_operations o where o.operation_id = '${undo.operationId}'
            and o.episode_id = c.episode_id and o.is_rollback and o.expected_revision = '${op.revisionId}'
            and o.state = 'committed'))
          from public.library_catalog c where c.episode_id = '${lessonId}';`);
      assert.fail(`${step}: wrong targeted catalog revision; primary=${state}`);
    }
    const matches = (await remote.listCloudLibraryCatalog()).filter(r => r.episode_id === lessonId);
    assert.equal(matches.length, 1, `${step}: rolled-back episode must occur exactly once`);
    const [active] = matches;
    assert.equal(active.active_revision, op.revisionId, `${step}: active revision`);
    assert.equal(active.switch_id, undo.operationId, `${step}: active switch`);
    assert.equal(active.previous_revision, winner.revisionId, `${step}: previous revision`);
    assert.equal(active.manifest_sha256, descriptor.manifestSha256, `${step}: active manifest`);
  }
  assert.equal((await remote.rollbackCloudLibraryOperation(undo)).committed, true);
  await assertRolledBack("initial rollback");
  const delayed = proposals.find(p => p !== winner);
  const delayedFile = path => service.spoolStore.readFile(delayed.operationId, path);
  const receipts = () => ownerClient.request("GET",
    `/rest/v1/library_operations?episode_id=eq.${lessonId}&select=*&order=operation_id`, { token: ownerSession.access_token });
  const beforeStale = await receipts();
  assert.equal(beforeStale.length, 3);
  const stale = await fetch(`${url}/rest/v1/rpc/commit_library_operation`, { method: "POST", redirect: "error",
    headers: { apikey: publishableKey, Authorization: `Bearer ${ownerSession.access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...rpcBody, p_operation_id: delayed.operationId, p_expected_revision: delayed.revisionId,
    p_expected_catalog_revision: op.revisionId, p_expected_switch_id: op.operationId,
    p_manifest_body: (await delayedFile("manifest.json")).toString("utf8"),
    p_sync_body: (await delayedFile("transcript.json")).toString("utf8") }) });
  const staleBody = await stale.json().catch(() => null);
  t.diagnostic(`delayed ABA: HTTP ${stale.status}, SQLSTATE ${/^[A-Z0-9]{5}$/.test(staleBody?.code) ? staleBody.code : "unavailable"}`);
  assert.ok(stale.status === 409 && staleBody?.code === "PT409" && staleBody.message === "LIBRARY_CATALOG_STALE",
    "Expected an exact stale-catalog response");
  const receiptsUnchanged = async () => assert.ok(require("node:util").isDeepStrictEqual(await receipts(), beforeStale), "Receipt set changed");
  await receiptsUnchanged();
  await assertRolledBack("rejected delayed operation");
  for (const committed of [op, winner]) {
    const pkg = await remote.readCloudLibraryPackage(lessonId, committed.revisionId);
    const textRows = await ownerClient.request("GET", `/rest/v1/library_transcripts?episode_id=eq.${lessonId}&revision=eq.${committed.revisionId}&select=body`, { token: ownerSession.access_token });
    assert.ok(textRows.length === 1 && Buffer.from(textRows[0].body).equals(await service.spoolStore.readFile(committed.operationId, "transcript.json")),
      "Listener transcript bytes changed");
    for (const file of committed.files) {
      assert.ok(pkg.files.get(file.relativePath)?.equals(await service.spoolStore.readFile(committed.operationId, file.relativePath)),
        "immutable package bytes changed");
    }
  }
  assert.equal((await remote.reconcileCloudLibraryOperation(undo)).committed, true);
  assert.equal((await remote.rollbackCloudLibraryOperation(undo)).committed, true);
  await assert.rejects(remote.rollbackCloudLibraryOperation({ ...undo, operationId: randomUUID() }));
  await assertRolledBack("receipt replay and rejected stale rollback");
  await t.test("a hidden baseline retains its pointer and an acknowledged receipt stays replayable", async () => {
    sql(`update public.library_catalog set listener_visible=false where episode_id='${lessonId}';`);
    try {
      assert.equal((await remote.rollbackCloudLibraryOperation(undo)).committed,true);
      const restore = { ...undo,operationId:randomUUID(),expectedCatalogRevision:op.revisionId,
        expectedSwitchId:undo.operationId,revisionId:winner.revisionId,
        manifestSha256:(await remote.readCloudLibraryRevision(lessonId,winner.revisionId)).manifestSha256 };
      await assert.rejects(remote.rollbackCloudLibraryOperation(restore),{code:"CLOUD_LIBRARY_CONFLICT"});
      const row = (await remote.listCloudLibraryCatalog()).find(r=>r.episode_id===lessonId);
      assert.equal(row.listener_visible,false);
      assert.equal(row.switch_id,undo.operationId);
      await receiptsUnchanged();
    } finally { sql(`update public.library_catalog set listener_visible=true where episode_id='${lessonId}';`); }
  });
  await service.revokeConsent();
  await assert.rejects(rpc(rpcBody), /LIBRARY_CONSENT_REQUIRED/);
  assert.equal(await remote.readCloudLibraryCatalogActive(lessonId), op.revisionId, "revocation keeps committed data");
  await remote.signOut();
  await assert.rejects(remote.readCloudLibraryRevision(lessonId, op.revisionId));

  // Production HTTP create route, mock providers, real FFmpeg, automatic worker.
  // The reader has fresh paths and cannot fall back to the writer's originals.
  await remote.signIn(email, password);
  const { desktop, generateThroughDesktop } = require("./library-desktop-scenario");
  const generated = await generateThroughDesktop(path.join(root, "first-desktop"), remote);
  const reader = await desktop(path.join(root, "clean-desktop"), remote, { canonicalOnly:true });
  try {
    const url = `/api/library/lessons/cloud-${generated.row.episode_id}`;
    const audio = Buffer.from(await (await reader.request(`${url}/audio?rev=${generated.row.active_revision}`)).arrayBuffer());
    const { createHash } = require("node:crypto");
    assert.equal(createHash("sha256").update(audio).digest("hex"), generated.row.audio_sha256);
    const source = await (await reader.request(`${url}/source-inputs?rev=${generated.row.active_revision}`)).json();
    assert.equal(source.sourceInputs.input.text, generated.request.input.text);
  } finally { await reader.close(); }
  await t.test("owner imports two verified backups, resumes and verifies all catalog bytes", async () => {
    await require("./cutover-rehearsal").rehearse(root,remote,input);
  });
  await remote.signOut();

  // Verify isolation against populated tables and a known existing object while the owner stays enrolled.
  const acl = createClient({ url, publishableKey });
  const token = (await acl.signIn(email, password)).access_token;
  const tables = ["library_catalog", "library_revisions", "library_transcripts", "library_operations"];
  const rows = (table, token) => acl.request("GET",
    `/rest/v1/${table}?select=episode_id&episode_id=eq.${lessonId}&limit=1`, { token });
  for (const table of tables) {
    assert.deepEqual(await rows(table, token), [{ episode_id: lessonId }], `owner: ${table}`);
    await assert.rejects(rows(table), error => [401, 403].includes(error.status), `anonymous: ${table}`);
  }
  const prefix = `${ownerId}/${lessonId}/${op.revisionId}`;
  const files = auth => acl.request("POST", "/storage/v1/object/list/private-library",
    { token: auth, body: { prefix, limit: 100 } });
  assert.ok((await files(token)).some(file => file.name === "audio.mp3"));
  const stranger = await signup("stranger");
  assert.notEqual(stranger.id, ownerId);
  const otherClient = createClient({ url, publishableKey });
  const other = await otherClient.signIn(stranger.email, stranger.password);
  assert.equal(other.user.id, stranger.id);
  assert.ok(other.access_token && other.access_token !== token, "independent authenticated session");
  for (const table of tables) assert.deepEqual(await rows(table, other.access_token), [], `stranger: ${table}`);
  assert.deepEqual(await files(other.access_token), [], "stranger cannot list owner audio");
  const consentRows = auth => acl.request("GET", `/rest/v1/library_consents?select=user_id&user_id=eq.${ownerId}`, { token: auth });
  assert.deepEqual(await consentRows(token), [{ user_id: ownerId }]);
  assert.deepEqual(await consentRows(other.access_token), []);
  await assert.rejects(consentRows(), e => [401, 403].includes(e.status));
  for (const [command, body] of [["accept_library_consent", { p_categories: CONSENT_CATEGORIES }],
    ["commit_library_operation", rpcBody]]) {
    await assert.rejects(otherClient.request("POST", `/rest/v1/rpc/${command}`, { token: other.access_token, body }),
      e => e.status === 403 && e.code === "42501" && e.message === "LIBRARY_OWNER_REQUIRED");
  }
  const object = `private-library/${prefix}/audio.mp3`;
  assert.equal(sql("select (not public) from storage.buckets where id='private-library';"), "t");
  assert.equal(sql("select relrowsecurity from pg_class where oid='storage.objects'::regclass;"), "t");
  t.diagnostic(`storage.objects policy command counts: ${sql("select string_agg(cmd||':'||n, ',' order by cmd) from (select cmd,count(*) n from pg_policies where schemaname='storage' and tablename='objects' group by cmd) p;")}`);
  async function checkStorage(actor, auth, subject) {
    if (auth) {
      const live = await acl.request("GET", "/auth/v1/user", { token: auth }).catch(() => { throw new Error("Cannot verify fixture Auth subject"); });
      assert.equal(live.id === subject, true, "wrong live Auth subject");
    }
    const role = actor === "anon" ? "anon" : "authenticated";
    await t.test(`${actor}: SQL visibility of committed object`, () => {
      const visible = sql(`begin; set local role ${role};
        set local request.jwt.claim.sub = '${subject || ""}';
        select exists(select from storage.objects where bucket_id='private-library' and name='${prefix}/audio.mp3'); rollback;`);
      assert.equal(visible, actor === "owner" ? "t" : "f");
    });
    for (const route of ["authenticated", "sign"]) await t.test(`${actor}: ${route}`, async () => {
      const signing = route === "sign", method = signing ? "POST" : "GET";
      const res = await fetch(`${url}/storage/v1/object/${route}/${object}`, {
        method, redirect: "error", headers: { apikey: publishableKey, ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
          ...(signing ? { "Content-Type": "application/json" } : {}) },
        body: signing ? JSON.stringify({ expiresIn: 60 }) : undefined
      }).catch(() => { throw new Error("Storage transport failed"); });
      const bytes = Buffer.from(await res.arrayBuffer());
      const type = (res.headers.get("content-type") || "").split(";")[0];
      let payload;
      if (type === "application/json") {
        try { payload = JSON.parse(bytes.toString("utf8")); } catch { assert.fail("Malformed Storage JSON"); }
      }
      const matchesAudio = bytes.equals(mp3), hasSignature = typeof payload?.signedURL === "string" && payload.signedURL.length > 0;
      const result = classify(actor, res.status, payload);
      const errorTag = [payload?.code, payload?.error].find(v =>
        ["NoSuchKey", "AccessDenied", "NoSuchBucket", "not_found", "Unauthorized", "Bucket not found", "Bad Request", "InvalidJWT", "InternalError", "FastifyError"].includes(v)) || "none-or-other";
      t.diagnostic(`${actor} ${method} ${route}: HTTP ${res.status} ${["application/json","audio/mpeg"].includes(type) ? type : "other"} tag=${errorTag} result=${result} audioMatch=${matchesAudio} signature=${hasSignature}`);
      if (actor === "owner") {
        assert.ok(res.status === 200 && (signing ? hasSignature : matchesAudio), "Owner control failed");
        if (signing) {
          assert.ok(payload.signedURL.startsWith(`/object/sign/${object}?token=`), "Unexpected owner signature");
          const signed = await fetch(`${url}/storage/v1${payload.signedURL}`, { redirect: "error" })
            .catch(() => { throw new Error("Owner signed read failed"); });
          assert.ok(signed.ok && Buffer.from(await signed.arrayBuffer()).equals(mp3), "Owner signed bytes changed");
        }
      }
      else assert.ok(!res.ok && !matchesAudio && !hasSignature && result !== "unexpected", "Unconfirmed Storage denial");
    });
  }
  await checkStorage("owner", token, ownerId);
  await checkStorage("stranger", other.access_token, stranger.id);
  await checkStorage("anon");
  await checkStorageWrites(t, { sql, publishableKey, ownerId, strangerId: stranger.id,
    token, strangerToken: other.access_token, lessonId, revisionId: op.revisionId, mp3 });
  for (const auth of [other.access_token, undefined]) {
    await assert.rejects(acl.request("PATCH", `/rest/v1/library_catalog?episode_id=eq.${lessonId}`,
      { token: auth, body: { title: "Synthetic policy check" } }),
    e => [401, 403].includes(e.status) && e.code === "42501");
    assert.ok((await acl.request("GET", `/rest/v1/library_catalog?episode_id=eq.${lessonId}&select=title`,
      { token }))[0].title === op.manifest.title, "catalog survived denied writes");
    await receiptsUnchanged();
  }
  assert.deepEqual(await rows("library_catalog", token), [{ episode_id: lessonId }], "owner remains authorized");
  await checkStorage("owner", token, ownerId);
  await otherClient.signOut();
  sql(`delete from public.app_owner where user_id = '${ownerId}';`);
  assert.equal(sql(`select count(*) from storage.objects where bucket_id='private-library' and name='${prefix}/audio.mp3';`), "1");
  await checkStorage("unenrolled", token, ownerId);
  for (const table of tables) assert.deepEqual(await rows(table, token), [], `unenrolled: ${table}`);
  assert.deepEqual(await files(token), [], "unenrolled session cannot list the committed audio");
  await acl.signOut();
});
