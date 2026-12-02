"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { prepare, run } = require("../../server/cloudLibrary/cutover");
const { CONSENT_CATEGORIES } = require("../../server/cloudLibrary/cloudLibraryStore");

function entry(localId, position, audio) {
  const episode = { format:"podcast_drill",episode_type:"active_production_drill",title:"Synthetic",topic:"Fixture",language:"ja",
    sections:[{id:"s",type:"setup",steps:[{id:"a",role:"speaker_female_ja",text:"こんにちは",repeatCount:1,pauseAfterMs:0}]}] };
  const json = x => Buffer.from(JSON.stringify(x));
  const files = new Map([
    ["audio.mp3",audio],["metadata.json",json({ lessonId:localId, storageKind:"episode_real_package",formatVersion:"episode_v1",episodeType:"podcast_drill" })],
    ["generation-result.json",json({kind:"episode_v1",formatVersion:"episode_v1",episode})],
    ["settings.json",json({})],["sync.json",json({ sampleRate:8000,durationMs:1000,instances:[{sourceStepId:"a",startMs:0,speechEndMs:900,endMs:1000}] })],
    ["script.txt",Buffer.from(position)],["diagnostics.json",json({ generationMode:"mock",speechMode:"mock" })],
    ["validation-meta.json",json({requestedTopic:"Synthetic",calculatedEstimatedDurationSec:1})]
  ]);
  return {source:"first",localId,version:position,position,files};
}

test("pinned revisions survive a lost ACK, replay and an intervening new lesson", async () => {
  const audio = execFileSync("ffmpeg", ["-v","error","-f","lavfi","-i","sine=duration=1","-codec:a","libmp3lame","-f","mp3","pipe:1"]);
  const id = randomUUID();
  const binding = { projectId:"https://synthetic.invalid",ownerId:randomUUID(),consentId:randomUUID(),acceptedAt:"2026-01-02T03:04:05Z" };
  const q = {used:0,limit:10_000_000};
  const options = { binding, baseline:[], quota:{storage:q,egress:q,database:q} };
  const inputs = {entries:[entry(id,"active",audio),entry(id,"previous",audio)],published:[],blockers:[],evidence:["fixture"]};
  const prepared = await prepare(inputs, options);
  assert.deepEqual(prepared.plan.blockers, []);
  assert.equal((await prepare(inputs, options)).sha256, prepared.sha256);
  const rows = new Map(), receipts = new Map(), packages = new Map();
  const context = { prepared, consent:{isAccepted:async()=>true}, checkpoint:async()=>{}, checkSources:async()=>{},
    remote:{
      async getCloudLibraryIdentity() { return binding; },
      async readCloudLibraryConsent() { return {user_id:binding.ownerId,schema_version:1,categories:CONSENT_CATEGORIES,accepted_at:binding.acceptedAt,revoked_at:null}; },
      async listCloudLibraryCatalog() { return [...rows.values()]; },
      async readCloudLibraryCatalogPointer() { return rows.get(id) || null; },
      async reconcileCloudLibraryOperation(op) { return {committed:receipts.has(op.operationId)}; },
      async commitCloudLibraryOperation(op,read) {
        assert.ok(!receipts.has(op.operationId));
        const files = new Map();
        for (const f of op.files) files.set(f.relativePath,await read(f.relativePath));
        packages.set(op.revisionId,{...binding,files});
        rows.set(id,{episode_id:id,active_revision:op.revisionId,previous_revision:op.expectedCatalogRevision,switch_id:op.operationId,
          manifest_sha256:op.files.find(f=>f.relativePath==="manifest.json").sha256,listener_visible:true});
        receipts.set(op.operationId,true);
        if (receipts.size === 1) throw Error("lost ACK");
        return {committed:true};
      },
      async readCloudLibraryPackage(_,rev) { return packages.get(rev); }
    } };
  await assert.rejects(run(context),/lost ACK/);
  assert.equal((await run(context)).verified,true);
  const updated = {...options,quota:{...options.quota,storage:{limit:q.limit,used:Math.ceil(.8*q.limit)-1}}};
  const afterUpload = await prepare(inputs,updated);
  assert.equal(afterUpload.sha256,prepared.sha256,"measured usage cannot change the approved plan");
  assert.ok(afterUpload.budgetIssues.length,"a new upload would exceed the cap");
  await run({...context,prepared:afterUpload,verifyOnly:true}); // no storage debit for reading unchanged bytes
  assert.equal((await run({...context,verifyOnly:true})).revisions,2);
  const before = rows.get(id);
  rows.set("new",{...before,episode_id:randomUUID()});
  await assert.rejects(run(context),/Catalog changed/);
  assert.equal(rows.size,2);
  assert.equal(rows.get(id),before);
  packages.get(before.active_revision).files.set("script.txt",Buffer.from("damage"));
  rows.delete("new");
  await assert.rejects(run({...context,verifyOnly:true}),/byte reconciliation/);
  const incomplete = await prepare({...inputs,evidence:{legacy:{bytes:100}},published:[{legacyId:"only-cloud",audioSha256:"a".repeat(64),catalog:{audio_bytes:100}}]}, options);
  await assert.rejects(run({...context,prepared:incomplete}),/blockers/);
  const legacyBudget = await prepare({entries:[],blockers:[],published:[],evidence:{legacy:{bytes:4_000_000}}},options);
  assert.ok(legacyBudget.budgetIssues.includes("Unknown or insufficient egress headroom."));
  const pkg = packages.get(before.active_revision);
  const manifestBytes = pkg.files.get("manifest.json");
  Object.assign(pkg,{manifestBytes,manifest:JSON.parse(manifestBytes)});
  const baseline = await prepare({entries:[],blockers:[],published:[],evidence:{cloud:{bytes:30000}},
    cloudEntries:[{episodeId:id,version:before.active_revision,files:pkg.files,provenance:{manifestSha256:before.manifest_sha256}}]},
  {...options,baseline:[[id,before.active_revision,before.previous_revision,before.switch_id,before.manifest_sha256,true]]});
  await assert.rejects(run({...context,prepared:baseline,verifyOnly:true}),/Existing cloud bytes/);
});

test("two printable labels cannot stand for one physical library", async t => {
  const fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path");
  const { rootBindings } = require("../../scripts/library-cutover");
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"cutover-root-fence-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const a = path.join(root,"a"), b = path.join(root,"b"), nested = path.join(a,"nested");
  await fs.mkdir(nested,{recursive:true}); await fs.mkdir(b);
  const roots = other=>[{source:"one",libraryRoot:a},{source:"two",libraryRoot:other}];
  for (const other of [a,nested]) await assert.rejects(rootBindings(roots(other)),/nonoverlapping/);
  assert.notEqual(...(await rootBindings(roots(b))).map(r=>r.locationSha256));
});

test("round-trip selects its inputs, not styles or unrelated generation tooling", () => {
  const {required} = require("../../scripts/cloud-library-ci-scope");
  assert.equal(required(["listener/style.css","docs/NOTES.md","scripts/show-guided-trace.js"]),false);
  for (const file of ["server/cloudLibrary/recovery.js","server/cloudPublish/remote.js","listener/js/supabase-lite.js",
    "server/generation/libraryStore.js","server/generation/schema/episode-v1.schema.json","supabase/migrations/new.sql",
    "listener/js/player.js","learning-app/app/cloud-library.js","scripts/library-cutover.js",
    "package-lock.json",".github/workflows/test-cloud-library.yml"]) assert.ok(required([file]),file);
});
