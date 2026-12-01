"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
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
  let migrated;
  for (const source of ["first","second"]) {
    const local = path.join(root,"cutover-"+source), libraryRoot = path.join(local,"library");
    const library = createLibraryStore({libraryRoot});
    const {lessonId} = await library.saveLessonPackage(input,{lessonId:randomUUID()});
    if (!migrated) migrated = lessonId;
    if (source === "first") await library.replaceLessonPackage(lessonId,{...input,scriptText:"second synthetic script"});
    const archive = local+"-archive";
    const live = {source,libraryRoot,publicationRoot:path.join(local,"publication"),studyContextPath:path.join(local,"study.json")};
    localRoots.push(live);
    const backup = await createBackup({...live,destination:archive,confirmedWritersStopped:true});
    snapshots.push({source,archive,sha256:backup.verified.manifestSha256});
  }
  const bounded = path.join(root,"first-desktop");
  const consent = createCloudLibraryConsentStore({consentPath:path.join(bounded,"consent.json")});
  const {ownerId,projectId} = await consent.read();
  const spool = createCloudLibrarySpoolStore({spoolRoot:path.join(bounded,"spool")});
  const legacy = {archive:path.join(root,"legacy-export")}, cloud = {archive:path.join(root,"cloud-export")};
  ({sha256:legacy.sha256} = await exportLegacy(remote,legacy.archive,[bounded]));
  ({sha256:cloud.sha256} = await exportLibrary(recoverySource(remote,spool,[bounded]),cloud.archive));
  const q = {used:0,limit:1_000_000_000};
  const file = path.join(root,"sources.json"), dir = path.join(root,"plan");
  await fs.writeFile(file,JSON.stringify({snapshots,legacy,cloud,localRoots,ownerId,projectId,
    consentPath:path.join(bounded,"consent.json"),spoolRoot:path.join(bounded,"spool"),cacheRoot:path.join(bounded,"cache"),
    protectedRoots:[],quota:{storage:q,egress:q,database:q},quotaObservedAt:new Date().toISOString()}),{flag:"wx"});
  const {sha256,blockers,revisions} = await main(["plan","--sources",file,"--out",dir]);
  assert.equal(blockers,0); assert.equal(revisions,3);
  const args = cmd=>[cmd,"--sources",file,"--plan",dir,"--sha256",sha256];
  const session = cb=>cb(remote);
  await assert.rejects(main(args("apply"),{},cb=>cb({...remote,async commitCloudLibraryOperation(...a) {
    await remote.commitCloudLibraryOperation(...a); throw Error("synthetic lost ACK");
  }})), /synthetic lost ACK/);
  await main(args("resume"),{},session);
  assert.equal((await main(args("verify"),{},session)).verified,true);
  const reader = await desktop(path.join(root,"migrated-reader"),remote,{canonicalOnly:true});
  try {
    const row = (await remote.listCloudLibraryCatalog()).find(r=>r.episode_id===migrated);
    assert.ok(row.previous_revision);
    const audio = await reader.request(`/api/library/lessons/cloud-${migrated}/audio?rev=${row.active_revision}`);
    assert.ok(Buffer.from(await audio.arrayBuffer()).equals(input.audioBuffer));
  } finally { await reader.close(); }
}
module.exports = { rehearse };
