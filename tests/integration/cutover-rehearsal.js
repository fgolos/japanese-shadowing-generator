"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { objectPathOf, sha256Hex } = require("../../server/cloudPublish/common");
const { SEED_STUDY_CONTEXT } = require("../../server/studyContextStore");
const { createBackup } = require("../../server/libraryBackup");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { exportLibrary, recoverySource } = require("../../server/cloudLibrary/recovery");
const { exportLegacy } = require("../../server/cloudLibrary/cutoverSources");
const { main } = require("../../scripts/library-cutover");
const { desktop } = require("./library-desktop-scenario");
const { createCloudLibrarySpoolStore, createCloudLibraryConsentStore } = require("../../server/cloudLibrary/cloudLibraryStore");

// Called only after the parent test has claimed, populated and signed into its
// one disposable fixture. Reuse its session. Never create an account or project.
async function rehearse(root, remote, input) {
  const snapshots = [], localRoots = [];
  const previousAudio = execFileSync("ffmpeg", ["-v","error","-f","lavfi","-i","sine=frequency=250:duration=1",
    "-codec:a","libmp3lame","-f","mp3","pipe:1"]);
  const selectedContext = {...SEED_STUDY_CONTEXT,currentFocusTopicIds:["mn-25-temo"]};
  let migrated, second;
  for (const source of ["first","second"]) {
    const local = path.join(root,"cutover-"+source), libraryRoot = path.join(local,"library");
    const library = createLibraryStore({libraryRoot});
    const {lessonId} = await library.saveLessonPackage(source === "first" ? {...input,audioBuffer:previousAudio} : input,{lessonId:randomUUID()});
    if (source === "first") {
      migrated = lessonId;
      await library.replaceLessonPackage(lessonId,{...input,scriptText:"second synthetic script"});
    } else second = lessonId;
    const archive = local+"-archive";
    const live = {source,libraryRoot,publicationRoot:path.join(local,"publication"),studyContextPath:path.join(local,"study.json")};
    localRoots.push(live);
    await fs.writeFile(live.studyContextPath,JSON.stringify(source === "first" ? SEED_STUDY_CONTEXT : selectedContext,null,2));
    const backup = await createBackup({...live,destination:archive,confirmedWritersStopped:true});
    snapshots.push({source,archive,sha256:backup.verified.manifestSha256});
  }
  const bounded = path.join(root,"first-desktop");
  const consent = createCloudLibraryConsentStore({consentPath:path.join(bounded,"consent.json")});
  const {ownerId,projectId} = await consent.read();
  const spool = createCloudLibrarySpoolStore({spoolRoot:path.join(bounded,"spool")});
  const legacy = {archive:path.join(root,"legacy-export")}, cloud = {archive:path.join(root,"cloud-export")};
  // The existing fixture owner's normal legacy writer, never elevated SQL or a new identity.
  const legacyId = randomUUID(), audioHash = sha256Hex(input.audioBuffer), revision = audioHash.slice(0,16);
  const retainedPath = objectPathOf(legacyId,sha256Hex(previousAudio).slice(0,16));
  const activePath = objectPathOf(legacyId,revision);
  assert.ok((await remote.uploadObject(retainedPath,previousAudio)).created);
  assert.ok((await remote.uploadObject(activePath,input.audioBuffer)).created);
  assert.ok((await remote.insertRow({id:legacyId,revision,title:"Synthetic",goal:null,intent:"",lesson_number:null,
    current_topic_ids:[],review_topic_ids:[],requested_topic_ids:[],coverage_basis:"unknown",coverage_verified:false,
    duration_sec:1,created_at:new Date().toISOString(),published_at:new Date().toISOString(),audio_path:activePath,
    audio_bytes:input.audioBuffer.length,audio_sha256:audioHash})).inserted);
  ({sha256:legacy.sha256} = await exportLegacy(remote,legacy.archive,[bounded]));
  ({sha256:cloud.sha256} = await exportLibrary(recoverySource(remote,spool,[bounded]),cloud.archive));
  const q = {used:0,limit:1_000_000_000};
  const file = path.join(root,"sources.json"), dir = path.join(root,"plan");
  const worksheet = {snapshots,legacy,cloud,localRoots,ownerId,projectId,
    consentPath:path.join(bounded,"consent.json"),spoolRoot:path.join(bounded,"spool"),cacheRoot:path.join(bounded,"cache"),
    mappings:[{legacyId,source:"second",localId:second,version:"initial"}],
    retainedMappings:[{path:retainedPath,source:"first",localId:migrated,version:"initial"}],studyContextSource:"second",
    protectedRoots:[],quota:{storage:q,egress:q,database:q},quotaObservedAt:new Date().toISOString()};
  await fs.writeFile(file,JSON.stringify({...worksheet,retainedMappings:[],studyContextSource:undefined}),{flag:"wx"});
  const incomplete = path.join(root,"blocked-plan");
  await main(["plan","--sources",file,"--out",incomplete]);
  const blocked = JSON.parse(await fs.readFile(path.join(incomplete,"plan.json"),"utf8"));
  assert.ok(blocked.blockers.some(b=>b.code==="select-study-context-source"));
  assert.ok(blocked.blockers.some(b=>b.code==="unproven-retained-original" && b.path===retainedPath));
  await fs.writeFile(file,JSON.stringify(worksheet));
  const {sha256,blockers,revisions} = await main(["plan","--sources",file,"--out",dir]);
  assert.equal(blockers,0); assert.equal(revisions,3);
  const args = cmd=>[cmd,"--sources",file,"--plan",dir,"--sha256",sha256];
  const session = cb=>cb(remote);
  await assert.rejects(main(args("apply"),{},cb=>cb({...remote,async commitCloudLibraryOperation(...a) {
    await remote.commitCloudLibraryOperation(...a); throw Error("synthetic lost ACK");
  }})), /synthetic lost ACK/);
  await main(args("resume"),{},session);
  const readerPath = path.join(root,"migrated-reader");
  await fs.mkdir(readerPath);
  const initArgs = [...args("prepare-runtime"),"--out",path.join(readerPath,"canonical")];
  assert.equal((await main(initArgs,{},session)).verified,true);
  assert.deepEqual(await fs.readFile(path.join(readerPath,"canonical","study-context.json")),await fs.readFile(localRoots[1].studyContextPath));
  await assert.rejects(main(initArgs,{},session),/exists/);
  const reader = await desktop(readerPath,remote,{canonicalOnly:true,prepared:true});
  try {
    const context = await (await reader.request("/api/study-context")).json();
    assert.deepEqual(context.studyContext.currentFocusTopicIds,selectedContext.currentFocusTopicIds);
    const row = (await remote.listCloudLibraryCatalog()).find(r=>r.episode_id===migrated);
    assert.ok(row.previous_revision);
    const audio = await reader.request(`/api/library/lessons/cloud-${migrated}/audio?rev=${row.active_revision}`);
    assert.ok(Buffer.from(await audio.arrayBuffer()).equals(input.audioBuffer));
  } finally { await reader.close(); }
}
module.exports = { rehearse };
