"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { isDeepStrictEqual: equal } = require("node:util");
const { prepare, run, pointers, serialize } = require("../server/cloudLibrary/cutover");
const { loadSources, exportLegacy, restoreLegacy, legacyFence } = require("../server/cloudLibrary/cutoverSources");
const { recoverySource, exportLibrary, verifyLibraryExport, restoreLibrary } = require("../server/cloudLibrary/recovery");
const { createRemote } = require("../server/cloudPublish/remote");
const { createCloudLibraryConsentStore, createCloudLibrarySpoolStore, sameIdentity, sha256Hex } = require("../server/cloudLibrary/cloudLibraryStore");
const { noLinks, withDiskLock } = require("../server/cloudLibrary/cloudLibraryDisk");
const { inventory, assertAbsolute, assertSafeDestination, assertSourcesOutsideRepository } = require("../server/libraryBackup");
const { promptHidden } = require("./cloud-publish");
const { initializeCanonicalRuntime } = require("../server/config/canonicalRuntime");
const repo = path.resolve(__dirname, "..");
const pin = /^[a-f0-9]{64}$/;
function check(v, m) { if (!v) throw Object.assign(new Error(m), { cutoverMessage:m }); }
async function safe(name) {
  const file = noLinks(assertAbsolute("cutover path", name));
  await assertSourcesOutsideRepository([file], repo);
  return file;
}
async function readJson(file) {
  const stat = await fs.lstat(await safe(file));
  check(stat.isFile() && stat.nlink === 1 && stat.size <= 16 * 1024 * 1024, "Invalid cutover descriptor.");
  try { return JSON.parse(await fs.readFile(file,"utf8")); }
  catch { throw new Error("Unreadable cutover descriptor."); }
}
async function rootBindings(localRoots) {
  const resolved = [], identities = new Set(), bindings = [];
  for (const {source,libraryRoot} of localRoots) {
    let dir = await fs.realpath(await safe(libraryRoot));
    if (process.platform === "win32") dir = dir.toLowerCase();
    const stat = await fs.stat(dir, {bigint:true});
    const identity = `${stat.dev}:${stat.ino}`;
    const contains = (a,b) => {
      const rel = path.relative(a,b);
      return !rel || (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".."+path.sep));
    };
    check(stat.isDirectory() && !identities.has(identity) && !resolved.some(other=>contains(other,dir)||contains(dir,other)),
      "Local libraries must be two distinct nonoverlapping physical directories.");
    resolved.push(dir); identities.add(identity);
    bindings.push({source, locationSha256:sha256Hex(serialize([dir,identity]))});
  }
  return bindings;
}
function args(argv) {
  const commands = { "export-legacy":["sources","out"], "restore-legacy":["sources","out"],
    "export-cloud":["sources","out"], "restore-cloud":["sources","out"], plan:["sources","out"],
    apply:["sources","plan","sha256"],resume:["sources","plan","sha256"],verify:["sources","plan","sha256"],
    "prepare-runtime":["sources","plan","sha256","out"] };
  const [cmd,...rest] = argv;
  const opts = {};
  check(Object.hasOwn(commands,cmd),"Choose export-legacy, restore-legacy, export-cloud, restore-cloud, plan, apply, resume, verify or prepare-runtime.");
  for (let i=0;i<rest.length;i+=2) {
    const key = rest[i].slice(2);
    check(rest[i] === "--"+key && commands[cmd].includes(key) && !opts[key] && rest[i+1],"Invalid cutover argument.");
    opts[key] = rest[i+1];
  }
  check(commands[cmd].every(k=>opts[k]),"Missing required cutover arguments.");
  return {cmd,opts};
}
async function main(argv, env = process.env, existingSession) {
  const {cmd,opts} = args(argv);
  const config = await readJson(opts.sources);
  const { legacy, cloud, snapshots } = config;
  const worksheet = [opts.sources, config.spoolRoot, config.consentPath, config.cacheRoot, ...config.protectedRoots,
    ...config.localRoots.flatMap(r=>Object.entries(r).filter(([k])=> k !== "source").map(([,v])=>v))];
  const archives = [...snapshots,legacy,cloud];
  const roots = [...worksheet, ...archives.map(a=>a.archive)];
  for (const root of roots) await safe(root);
  const target = cmd === "export-legacy" ? legacy : cmd === "export-cloud" ? cloud : null;
  const protectedRoots = [...worksheet,...archives.filter(a=>a !== target).map(a=>a.archive)];
  if (opts.out) {
    if (target) check(path.resolve(opts.out) === path.resolve(target.archive),"Export destination differs from worksheet.");
    await assertSafeDestination(await safe(opts.out),opts.plan ? [...protectedRoots,await safe(opts.plan)] : protectedRoots);
  }
  const consent = createCloudLibraryConsentStore({ consentPath:config.consentPath });
  const spool = createCloudLibrarySpoolStore({ spoolRoot:config.spoolRoot });
  if (cmd === "restore-legacy") return restoreLegacy(config.legacy.archive,config.legacy.sha256,opts.out,roots);
  if (cmd === "restore-cloud") return restoreLibrary(config.cloud.archive,config.cloud.sha256,opts.out);
  const ownerSession = existingSession || (async work => {
    check(env.SUPABASE_URL === config.projectId && env.SUPABASE_PUBLISHABLE_KEY && env.CLOUD_PUBLISH_EMAIL,
      "Set the reviewed project URL, publishable key and owner email in this shell.");
    const remote = createRemote({ url:env.SUPABASE_URL,publishableKey:env.SUPABASE_PUBLISHABLE_KEY });
    const password = await promptHidden("Owner password (hidden): ");
    try {
      await remote.signIn(env.CLOUD_PUBLISH_EMAIL,password);
      await remote.getCloudLibraryIdentity(config);
      return await work(remote);
    } finally { await remote.signOut(); }
  });
  if (cmd === "export-legacy") return ownerSession(r=>exportLegacy(r,opts.out,protectedRoots));
  if (cmd === "export-cloud") return ownerSession(async r=>{
    const result = await exportLibrary(recoverySource(r,spool,protectedRoots),opts.out);
    await verifyLibraryExport(opts.out,result.sha256);
    return result;
  });
  const inputs = await loadSources(config);
  inputs.evidence.rootBindings = await rootBindings(config.localRoots);
  const checkLocalSources = async () => {
    check(config.localRoots.length === snapshots.length,"Both distinct local root sets are required.");
    check(equal(await rootBindings(config.localRoots),inputs.evidence.rootBindings),"Local directory identity changed.");
    for (const s of snapshots) {
      const live = config.localRoots.filter(r=>r.source === s.source);
      check(live.length === 1,"Missing or duplicate local source.");
      const manifestFile = await safe(path.join(s.archive,"manifest.json"));
      const bytes = await fs.readFile(manifestFile);
      check(sha256Hex(bytes) === s.sha256,"Local manifest pin mismatch.");
      const manifest = JSON.parse(bytes);
      const current = await inventory({...live[0],repoRoot:repo,includeArtifacts:
        manifest.roots.some(r=>r.alias==="artifacts" && !r.excluded)});
      check(equal(current.entries,manifest.entries) && equal(current.roots.map(r=>[r.alias,r.exists,Boolean(r.excluded)]),
        manifest.roots.map(r=>[r.alias,r.exists,r.excluded])), "Local source changed since its backup.");
    }
  };
  await checkLocalSources();
  const grant = await consent.read();
  check(sameIdentity(config,grant) && !grant.revokedAt,"Active local standing consent for the reviewed project and owner required.");
  const binding = {projectId:grant.projectId,ownerId:grant.ownerId,consentId:grant.consentId,acceptedAt:grant.acceptedAt};
  check(sameIdentity(inputs.binding,binding),"Wrong cloud snapshot identity.");
  const prepared = await prepare(inputs,{binding,baseline:pointers(inputs.catalog),mapping:config.targets,
    publishedLinks:config.mappings,quota:config.quota});
  if (cmd === "plan") {
    await fs.mkdir(opts.out,{mode:0o700});
    await fs.writeFile(path.join(opts.out,"plan.json"),serialize(prepared.plan),{flag:"wx",mode:0o600});
    return {sha256:prepared.sha256,revisions:prepared.plan.operations.length,blockers:prepared.plan.blockers.length+prepared.budgetIssues.length};
  }
  const dir = await safe(opts.plan);
  // The working directory must never be able to put a lock or journal in a source.
  await assertSafeDestination(path.join(dir,".path-guard"),roots);
  check(pin.test(opts.sha256) && sha256Hex(await fs.readFile(await safe(path.join(dir,"plan.json")))) === opts.sha256 &&
    prepared.sha256 === opts.sha256,"Plan pin or independently rebuilt inventory differs. Do not apply.");
  check(!prepared.plan.blockers.length,"Plan has unresolved blockers. Do not apply.");
  const age = Date.now() - Date.parse(config.quotaObservedAt);
  check(age >= 0 && age <= 60*60*1000,"Refresh actual quota usage and quotaObservedAt before each transfer or verification.");
  return withDiskLock(dir,"cutover",()=>ownerSession(async remote=>{
    const source = recoverySource(remote,spool,roots);
    const checkSources = async () => {
      await checkLocalSources();
      check(await legacyFence(remote,inputs.evidence.legacy.listingSha256) === inputs.evidence.legacy.fenceSha256,"Legacy cloud source changed.");
      const byId = list => [...list].sort((a,b)=>a.operationId.localeCompare(b.operationId));
      check(equal(byId(await source.pending()),byId(inputs.pending)),"Pending source changed.");
      // An earlier committed revision may no longer be active or previous.
      // Never accept an archive which cannot account for the immutable revision set.
      const known = new Map(inputs.revisions.map(r=>[`${r.episodeId}/${r.revision}`,r.sha256]));
      const planned = new Map(prepared.plan.operations.map(o=>[`${o.episodeId}/${o.revisionId}`,
        o.files.find(f=>f.relativePath==="manifest.json").sha256]));
      const live = new Map((await remote.listCloudLibraryRevisions()).map(r=>[`${r.episode_id}/${r.revision}`,r.manifest_sha256]));
      check([...known].every(([k,h])=>live.get(k)===h) && [...live].every(([k,h])=>(known.get(k)||planned.get(k))===h),
        "Unaccounted or changed immutable revision.");
    };
    const result = await run({prepared,remote,consent,checkSources,verifyOnly:cmd==="verify" || cmd==="prepare-runtime",checkpoint: async operationId=>{
      // Receipt is authoritative even when power is lost before this local append.
      await fs.appendFile(noLinks(path.join(dir,"progress.jsonl")),JSON.stringify({sha256:prepared.sha256,operationId})+"\n",{mode:0o600});
    }});
    if (cmd === "prepare-runtime") initializeCanonicalRuntime(opts.out,[repo,dir,...roots],inputs.contextBytes,binding);
    return result;
  }));
}
if (require.main === module) main(process.argv.slice(2)).then(r=>{
  // Never print paths, titles, manifests, owner identifiers or remote errors.
  const summary = Object.fromEntries(Object.entries(r || {}).filter(([k])=>["sha256","episodes","revisions","blockers","verified"].includes(k)));
  console.log(JSON.stringify(summary)); if (summary.blockers) process.exitCode = 2;
}).catch(error=>{
  console.error("Cutover stopped; preserve all inputs and the journal. No activation authorized.");
  if (error.cutoverMessage) console.error(error.cutoverMessage);
  // Underlying filesystem, JSON parser and network errors can contain private material.
  process.exitCode = 1;
});
module.exports = { main, args, rootBindings };
