"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { createRemote } = require("../../server/cloudPublish/remote");
const { canonicalJson, sha256Hex: hash } = require("../../server/cloudPublish/common");
const { createBackup } = require("../../server/libraryBackup");
const { exportLibrary } = require("../../server/cloudLibrary/recovery");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { buildLibraryPackage } = require("../../server/cloudLibrary/libraryPackageBuilder");
const { buildTranscriptPayload } = require("../../server/generation/transcriptView");
const core = require("../../learning-app/scripts/transcript-core");
const { loadSources, exportLegacy, legacyFence, verifyLegacy, restoreLegacy } = require("../../server/cloudLibrary/cutoverSources");

const binding = { projectId: "https://synthetic.supabase.co", ownerId: "00000000-0000-4000-8000-000000000001" };
const timestamp = "2026-01-01T00:00:00.000Z";
function episode(audio, title) {
  return { storageKind: "episode_real_package", formatVersion: "episode_v1", episodeType: "podcast_drill",
    generationResult: { kind: "episode_v1_podcast_drill_real", formatVersion: "episode_v1",
      episode: { format: "podcast_drill", episode_type: "own_text_memorization", title, topic: "自分の文章", language: "ja",
        sections: [{ id: "section-1", type: "setup", steps: [{ id: "a", role: "narrator_en", text: title,
          repeatCount: 1, pauseAfterMs: 0 }] }] } },
    settings: {}, diagnostics: { generationMode: "mock", speechMode: "mock" }, validationMeta: {},
    scriptText: title, requestId: "synthetic", audioBuffer: audio,
    sourceInputs: { input: { text: title, images: [] }, practiceFormat: "auto", practiceLength: "short" },
    sync: { durationMs: 1000, instances: [{ sourceStepId: "a", startMs: 0, speechEndMs: 900, endMs: 1000 }] } };
}

// Actual remote transport code with an in-memory fetch; no reachable URL, socket or service.
async function transport({ audio = Buffer.from("ID3synthetic"), title = "first" } = {}) {
  const legacyId = randomUUID(), audioHash = hash(audio), revision = audioHash.slice(0,16);
  const pkg = episode(audio, title);
  const clean = core.sanitizeTranscriptPayload(buildTranscriptPayload({ storageKind: pkg.storageKind,
    episode: pkg.generationResult.episode, sync: pkg.sync }));
  const body = canonicalJson({ status: "ok", kind: "real", revision, hasSync: true, episode: clean.episode,
    sync: { durationMs: clean.durationMs, instances: clean.instances } });
  const row = { id: legacyId, revision, title, intent: "", goal: null, lesson_number: null, current_topic_ids: [],
    review_topic_ids: [], requested_topic_ids: [], coverage_basis: "unknown", coverage_verified: false, duration_sec: 1,
    created_at: timestamp, published_at: timestamp, audio_path: `episodes/${legacyId}/${revision}.mp3`,
    audio_bytes: audio.length, audio_sha256: audioHash };
  const tr = { episode_id: legacyId, revision, body_bytes: Buffer.byteLength(body), body_sha256: hash(body), has_sync: true,
    published_at: timestamp };
  const root = [{ name: "episodes", id: null }], files = [{ name: `${revision}.mp3`, id: "object",
    created_at: timestamp, metadata: { size: audio.length } }];
  const state = { audio, row, tr, body, root, files, retained: new Map(), downloads: 0, textDownloads: 0 };
  const response = (v, headers = {}) => new Response(JSON.stringify(v), { headers });
  const remote = createRemote({ url: binding.projectId, publishableKey: "sb_publishable_cutover_fixture", fetchImpl: async (target, init) => {
    const url = new URL(target);
    if (url.pathname === "/auth/v1/token") return response({ access_token: "mock-access", refresh_token: "mock-refresh",
      expires_in: 3600, user: { id: binding.ownerId } });
    if (url.pathname.endsWith("/app_owner")) return response([{ user_id: binding.ownerId }]);
    if (url.pathname.endsWith("/episodes")) return response([state.row], { "content-range": "0-0/1" });
    if (url.pathname.endsWith("/episode_transcripts")) {
      if (url.searchParams.has("episode_id")) {
        state.textDownloads++;
        return response([{ body: state.body, body_sha256: state.tr.body_sha256, has_sync: state.tr.has_sync }]);
      }
      return response([state.tr], { "content-range": "0-0/1" });
    }
    if (url.pathname.includes("/object/list/")) {
      const { prefix, offset } = JSON.parse(init.body);
      const items = prefix === "" ? root : prefix === "episodes" ? [{ name: legacyId, id: null }] : files;
      return response(items.slice(offset, offset + 1)); // server-side cap below requested limit
    }
    state.downloads++;
    const name = url.pathname.split("/").pop();
    if (state.retained.has(name)) return new Response(state.retained.get(name));
    assert.ok(url.pathname.endsWith(`/${row.audio_path}`));
    return new Response(state.audio);
  } });
  await remote.signIn("fixture@example.invalid", "synthetic-only");
  return { remote, state, legacyId };
}

test("legacy live fence independently downloads both payloads and refuses inconsistent or incomplete listings", async () => {
  const { remote, state } = await transport();
  const baseline = await legacyFence(remote);
  assert.equal(await legacyFence(remote), baseline);
  assert.equal(state.downloads, 2);
  assert.equal(state.textDownloads, 2);
  state.row.title = "changed";
  assert.notEqual(await legacyFence(remote), baseline);
  state.body += " ";
  await assert.rejects(legacyFence(remote), /digest/);
  state.body = state.body.trimEnd();
  state.audio = Buffer.from("ID3different");
  await assert.rejects(legacyFence(remote), /digest/);
  state.root.push({ name: "stray", id: "file" });
  await assert.rejects(legacyFence(remote), /listEpisodeObjects/);
  state.root.pop();
  state.files.push({ name: "nested", id: null });
  await assert.rejects(legacyFence(remote), /listEpisodeObjects/);
  state.files.pop();
  state.files.push({ ...state.files[0] });
  await assert.rejects(legacyFence(remote), /duplicate/i);
  state.files.pop();
  state.tr.revision = "bbbbbbbbbbbbbbbb";
  await assert.rejects(legacyFence(remote), /Stray/);
  await assert.rejects(legacyFence({ getCloudLibraryIdentity() { throw new Error("private-token-content"); } }),
    e => !e.message.includes("private-token-content"));
});

test("cutover always requires independently pinned archives, not an inline inventory", async () => {
  await assert.rejects(loadSources({ snapshots: [{ source: "a", verified: true, entries: [] }, {}],
    legacy: {}, cloud: {} }), /pinned/);
});

test("prepared owner identity is required before login can enable catalog or consent", async () => {
  const { openOwnerSession } = require("../../server/cloudPublish/publisher");
  const requests = [], other = randomUUID();
  const remote = createRemote({ url:binding.projectId,publishableKey:"sb_publishable_cutover_fixture",preparedIdentity:binding,
    fetchImpl:async target=>{
      const path = new URL(target).pathname;
      requests.push(path);
      if (path === "/auth/v1/token") return Response.json({user:{id:other},access_token:"fixture",refresh_token:"fixture",expires_in:3600});
      if (path === "/rest/v1/app_owner") return Response.json([{user_id:other}]);
      assert.equal(path,"/auth/v1/logout"); return new Response(null,{status:204});
    }});
  await assert.rejects(openOwnerSession({remote,email:"fixture@example.invalid",password:"synthetic"}),/owner/i);
  await assert.rejects(remote.getCloudLibraryIdentity(),/owner session/);
  assert.deepEqual(requests,["/auth/v1/token","/rest/v1/app_owner","/auth/v1/logout"]);
});

async function fixtureRoot(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "jsg-cutover-sources-"));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  return root;
}

test("retained legacy audio survives exact restore, contributes to quota, and is fenced live", async t => {
  const root = await fixtureRoot(t), archive = path.join(root,"export"), restore = path.join(root,"restore");
  const { remote, state } = await transport();
  const bytes = Buffer.from("ID3previous synthetic revision"), sha256 = hash(bytes);
  const name = sha256.slice(0,16)+".mp3", key = `episodes/${state.row.id}/${name}`;
  state.retained.set(name,bytes);
  state.files.push({...state.files[0],name,metadata:{size:bytes.length}});
  const exported = await exportLegacy(remote,archive);
  const verified = await restoreLegacy(archive,exported.sha256,restore);
  assert.equal(verified.totals.audioBytes,state.audio.length+bytes.length);
  assert.equal(verified.retained[0].sha256,sha256);
  assert.equal(verified.retained[0].path,key);
  assert.deepEqual(await fs.readFile(path.join(restore,"objects",key)),bytes);
  await fs.writeFile(path.join(restore,"objects",key),Buffer.alloc(bytes.length));
  await assert.rejects(verifyLegacy(restore,exported.sha256),/digest/i);
  state.retained.set(name,Buffer.alloc(bytes.length,"x"));
  await assert.rejects(legacyFence(remote),/digest|format/i);
  state.files.pop();
  const before = [state.downloads,state.textDownloads];
  await assert.rejects(legacyFence(remote,verified.listingSha256),/listing changed/);
  assert.deepEqual([state.downloads,state.textDownloads],before);
});

test("owner CLI lost-ACK rehearsal exercises production fences and reads migrated canonical audio", async t => {
  const root = await fixtureRoot(t);
  const { createCloudLibraryConsentStore, CONSENT_CATEGORIES } = require("../../server/cloudLibrary/cloudLibraryStore");
  await createCloudLibraryConsentStore({consentPath:path.join(root,"first-desktop","consent.json")})
    .accept(CONSENT_CATEGORIES,binding,timestamp);
  const packages = new Map(), catalog = new Map(), receipts = new Set();
  const legacyRows = [], legacyObjects = new Map();
  const identity = {...binding,sessionEpoch:"fixture",expiresAt:Date.now()+3600_000};
  const remote = {
    getCloudLibraryIdentity:async()=>identity,
    readCloudLibraryConsent:async()=>({user_id:binding.ownerId,accepted_at:timestamp,revoked_at:null,schema_version:1,categories:CONSENT_CATEGORIES}),
    uploadObject:async(key,bytes)=>{legacyObjects.set(key,bytes); return {created:true};},
    insertRow:async row=>{legacyRows.push(row);return {inserted:true};},
    listCatalog:async()=>legacyRows,
    listEpisodeObjects:async()=>({strict:true,skippedFolders:[],objects:[...legacyObjects].map(([path,b])=>({path,size:b.length,createdAt:timestamp}))}),
    downloadObject:async key=>legacyObjects.get(key),
    listTranscripts:async()=>({available:true,rows:[]}),
    listCloudLibraryCatalog:async()=>[...catalog.values()],
    listCloudLibraryRevisions:async()=>[...packages.values()].map(p=>({owner_id:binding.ownerId,episode_id:p.manifest.episodeId,
      revision:p.manifest.packageRevision,manifest_sha256:p.manifestSha256})),
    reconcileCloudLibraryOperation:async o=>({committed:receipts.has(o.operationId)}),
    readCloudLibraryCatalogPointer:async id=>catalog.get(id)||null,
    readCloudLibraryPackage:async (id,rev)=>packages.get(id+"/"+rev),
    readCloudLibraryRevision:async (id,rev)=>packages.get(id+"/"+rev),
    async commitCloudLibraryOperation(op,read) {
      const files = new Map();
      for (const f of op.files) files.set(f.relativePath,await read(f.relativePath));
      const manifestBytes = files.get("manifest.json"), manifestSha256 = hash(manifestBytes);
      packages.set(op.episodeId+"/"+op.revisionId,{...identity,manifest:op.manifest,manifestBytes,manifestSha256,files});
      catalog.set(op.episodeId,{owner_id:binding.ownerId,episode_id:op.episodeId,active_revision:op.revisionId,
        previous_revision:op.expectedCatalogRevision,switch_id:op.operationId,listener_visible:true,manifest_sha256:manifestSha256});
      receipts.add(op.operationId);
      return {committed:true};
    }
  };
  const audio = execFileSync("ffmpeg", ["-v","error","-f","lavfi","-i","sine=duration=1","-codec:a","libmp3lame","-f","mp3","pipe:1"]);
  await require("../integration/cutover-rehearsal").rehearse(root,remote,episode(audio,"Synthetic"));
});

test("legacy export, offline verification and new-target restore preserve actual bytes and detect drift", async t => {
  const root = await fixtureRoot(t), archive = path.join(root, "export"), restored = path.join(root, "restored");
  const { remote, state } = await transport();
  const { sha256, fenceSha256 } = await exportLegacy(remote, archive, []);
  assert.equal(state.downloads, 2);
  assert.equal(state.textDownloads, 2);
  assert.equal(fenceSha256, await legacyFence(remote));
  assert.equal((await verifyLegacy(archive, sha256)).published[0].catalog.title, state.row.title);
  await restoreLegacy(archive, sha256, restored, []);
  const audioFile = path.join("objects", state.row.audio_path);
  assert.deepEqual(await fs.readFile(path.join(restored, audioFile)), state.audio);
  assert.deepEqual(await fs.readFile(path.join(restored, "transcripts", state.row.id, `${state.tr.revision}.json`)), Buffer.from(state.body));
  await assert.rejects(restoreLegacy(archive, sha256, restored, []), /exists/);
  await fs.writeFile(path.join(restored, "unlisted-file"), "unexpected");
  await assert.rejects(verifyLegacy(restored, sha256), /Unexpected/);
  await fs.writeFile(path.join(archive, audioFile), Buffer.alloc(state.audio.length));
  await assert.rejects(verifyLegacy(archive, sha256), /digest/);
  let number = 0;
  const changing = { ...remote, listCatalog: async () => (await remote.listCatalog()).map(r => ({ ...r, title: `pass ${number++}` })) };
  await assert.rejects(exportLegacy(changing, path.join(root, "changed"), []), /changed/);
  await assert.rejects(fs.access(path.join(root, "changed")), { code: "ENOENT" });
});

test("two actual #140 backups, publication and #142 active/pending packages yield only verified originals", async t => {
  const root = await fixtureRoot(t);
  const audio = execFileSync("ffmpeg", ["-v","error","-f","lavfi","-i","sine=frequency=440:duration=1",
    "-codec:a","libmp3lame","-f","mp3","pipe:1"]);
  const { remote, legacyId } = await transport({ audio });
  const snapshots = [];
  const archivedPath = "index.json.backup-1700000000000", archivedBytes = Buffer.from('{"lessons":[]}');
  let localId, secondLocalId, initialFiles;
  for (const source of ["first-source","second-source"]) {
    const libraryRoot = path.join(root, source, "library");
    const store = createLibraryStore({ libraryRoot });
    const first = await store.saveLessonPackage(episode(audio, "first"));
    if (!localId) {
      localId = first.lessonId;
      await fs.writeFile(path.join(libraryRoot, archivedPath), archivedBytes);
      initialFiles = await store.readCloudLibraryOriginals(localId);
      await store.replaceLessonPackage(localId, episode(audio, "second"));
      // Simulate an interrupted old-version cleanup: #140 reports but does not open this retained package.
      const retained = path.join(libraryRoot, localId, "versions", randomUUID());
      for (const [name, bytes] of initialFiles) {
        const file = path.join(retained, name);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, bytes);
      }
    } else secondLocalId = first.lessonId;
    const archive = path.join(root, `${source}-archive`);
    const b = await createBackup({ libraryRoot, publicationRoot: path.join(root,source,"publication"),
      studyContextPath: path.join(root,source,"study-context.json"), destination: archive, confirmedWritersStopped: true });
    snapshots.push({ archive, source, sha256: b.verified.manifestSha256 });
  }
  const cloudId = randomUUID();
  const pkg = await buildLibraryPackage(localId, cloudId, initialFiles);
  const cf = new Map(pkg.files.map(f => [f.relativePath, f.bytes]));
  const manifestSha256 = hash(cf.get("manifest.json")), revisionId = pkg.manifest.packageRevision;
  const cloudCatalog = [{ episode_id: cloudId, owner_id: binding.ownerId, active_revision: revisionId, previous_revision: null,
    manifest_sha256: manifestSha256, listener_visible: false, switch_id: randomUUID() }];
  const operation = { kind: "upload", episodeId: cloudId, localLessonId: localId, operationId: randomUUID(), revisionId,
    manifestSha256, binding: { ...binding, consentId: randomUUID(), acceptedAt: timestamp }, expectedCatalogRevision: null,
    expectedSwitchId: null, state: "staged", attempts: 0, nextAttemptAt: null, receiptAt: null };
  const cloud = { archive: path.join(root, "cloud") }, legacy = { archive: path.join(root, "legacy") };
  ({ sha256: cloud.sha256 } = await exportLibrary({ binding: async () => binding, catalog: async () => cloudCatalog,
    revisions: async () => [{ episodeId: cloudId, revision: revisionId, sha256: manifestSha256 }],
    pending: async () => [operation], revision: async () => ({ manifest_sha256: manifestSha256 }),
    committedFile: async (_id,_rev,f) => cf.get(f), pendingFile: async (_id,f) => cf.get(f) }, cloud.archive));
  ({ sha256: legacy.sha256 } = await exportLegacy(remote, legacy.archive, []));
  const config = { snapshots, legacy, cloud, keepHidden:[cloudId], mappings: [{ source: snapshots[1].source, localId: secondLocalId, version: "initial", legacyId }] };
  assert.ok((await loadSources(config)).blockers.some(b => b.code === "unknown-library-files"));
  const archiveOnlyIndex = { source: snapshots[0].source, snapshotSha256: snapshots[0].sha256,
    relativePath: archivedPath, sha256: hash(archivedBytes) };
  config.archiveOnlyIndex = archiveOnlyIndex;
  const all = await loadSources(config);
  assert.deepEqual(all.evidence.snapshots[0].archiveOnlyIndex, archiveOnlyIndex);
  for (const change of [{ relativePath:"index.json" }, { relativePath:"nested/"+archivedPath }, { sha256:"0".repeat(64) },
    { source:snapshots[1].source }, { snapshotSha256:snapshots[1].sha256 }]) {
    await assert.rejects(loadSources({...config, archiveOnlyIndex:{...archiveOnlyIndex,...change}}), /archive-only index/i);
  }
  assert.deepEqual(all.entries.map(e => e.position).sort(), ["active","active","previous","retained"]);
  assert.deepEqual(all.entries.find(e => e.position === "retained").files, initialFiles);
  assert.deepEqual(all.cloudEntries[0].files, initialFiles);
  assert.deepEqual(all.pendingEntries[0].files, initialFiles);
  assert.deepEqual(all.catalog, cloudCatalog);
  assert.deepEqual(all.pending, [operation]);
  assert.deepEqual(all.published[0].mapping, config.mappings[0]);
  assert.deepEqual(all.blockers.map(b => b.code), ["pending-operation"]);
  const undecided = await loadSources({...config,keepHidden:[]});
  assert.ok(undecided.blockers.some(b=>b.code==="confirm-keep-hidden" && b.episodeId===cloudId));
  assert.deepEqual(all.evidence.cloud.hidden,[cloudId]);
  assert.equal(all.catalog[0].listener_visible,false);
  const packageBytes = [...cf.values()].reduce((n,b) => n + b.length, 0);
  assert.equal(all.evidence.cloud.bytes, packageBytes);
  assert.equal(all.evidence.cloud.pendingBytes, packageBytes);
  assert.equal(all.evidence.legacy.bytes, audio.length + Buffer.byteLength(canonicalJson(all.published[0].transcript)));
  assert.equal(all.evidence.baselineBytes, packageBytes + all.evidence.legacy.bytes);
  const active = all.entries.find(e => e.localId === localId && e.position === "active");
  for (const e of [active, all.entries.find(e => e.position === "previous"), all.entries.find(e => e.position === "retained"), all.cloudEntries[0]]) {
    const bad = await loadSources({ ...config, mappings: [{ source: e.source, version: e.version, localId: e.localId, legacyId }] });
    assert.ok(bad.blockers.some(b => b.code === "unproven-legacy-mapping"), "requires matching text on a visible active target");
  }
  await assert.rejects(loadSources({ ...config, snapshots: [snapshots[0], { ...snapshots[0], source: "copied" }] }), /distinct/);
  await fs.writeFile(path.join(cloud.archive, "blobs", hash(audio)), Buffer.alloc(audio.length));
  await assert.rejects(loadSources(config), /digest/);
});
