"use strict";

const { isDeepStrictEqual: equal } = require("node:util");
const { UUID, preflight } = require("./catalogPointer");
const { buildLibraryPackage } = require("./libraryPackageBuilder");
const { verifyManifest } = require("../cloudPublish/remote");
const { exactCategories, sameGrant, sha256Hex: hash } = require("./cloudLibraryStore");

function need(value, message) { if (!value) throw new Error(message); }
function stableId(values) {
  const h = hash(JSON.stringify(values));
  return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}
const compare = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const key = (source, id) => JSON.stringify([source, id]);
const serialize = value => JSON.stringify(value, null, 2) + "\n";
const pointer = r => [r.episode_id, r.active_revision, r.previous_revision, r.switch_id, r.manifest_sha256, r.listener_visible];
const pointers = rows => rows.map(pointer).sort((a,b) => compare(a[0], b[0]));

// Work only from pinned independently verified snapshot bytes. The cutover work
// directory is not the application's spool: it cannot race the normal worker.
async function prepare(inputs, { mapping = [], publishedLinks = [], quota, binding, baseline }) {
  need(sameGrant(binding, binding), "Explicit owner/project consent binding required.");
  const blockers = [...inputs.blockers];
  const refs = new Map(), payloads = new Map(), groups = new Map();
  for (const row of mapping) {
    const ref = key(row.source, row.localId);
    need(!refs.has(ref) && UUID.test(row.episodeId), "Invalid or duplicate explicit episode mapping.");
    refs.set(ref, row.episodeId);
  }
  const activeRefs = new Set(inputs.entries.map(e => key(e.source, e.localId)));
  need([...refs.keys()].every(r => activeRefs.has(r)), "Unknown source in mapping.");
  for (const entry of inputs.entries) {
    const ref = key(entry.source, entry.localId);
    const id = refs.get(ref) || entry.localId;
    if (!UUID.test(id) || !["active","previous","retained"].includes(entry.position)) {
      blockers.push("Invalid target ID or version position."); continue;
    }
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push({ entry, ref });
  }
  const operations = [], expected = [], matches = [...(inputs.cloudEntries || [])];
  for (const [id, group] of [...groups].sort(([a],[b]) => compare(a,b))) {
    if (new Set(group.map(g => g.ref)).size !== 1 || baseline.some(p => p[0] === id)) {
      blockers.push(`Conflicting episode ID ${id}; use distinct reviewed target IDs.`); continue;
    }
    if (group.filter(g => g.entry.position === "active").length !== 1 ||
        group.filter(g => g.entry.position === "previous").length > 1 ||
        (group.length > 1 && !group.some(g => g.entry.position === "previous"))) {
      blockers.push(`Unresolved active/previous pointers for ${id}.`); continue;
    }
    const rank = { retained:0, previous:1, active:2 };
    group.sort((a,b) => rank[a.entry.position] - rank[b.entry.position] || compare(a.entry.version,b.entry.version));
    let active = null, previous = null, sw = null, manifestHash;
    const seen = new Set();
    for (const { entry } of group) {
      const { manifest, files } = await buildLibraryPackage(entry.localId, id, entry.files, undefined, entry.title);
      const rev = manifest.packageRevision;
      verifyManifest(manifest, id, rev);
      if (seen.has(rev)) { blockers.push(`Repeated package revision ${id}; resolve explicitly.`); continue; }
      seen.add(rev);
      const operationId = stableId(["cutover-v1", binding, entry.source, id, rev, active, sw]);
      const inventory = files.map(f => ({ relativePath:f.relativePath, size:f.bytes.length, sha256:hash(f.bytes) }));
      manifestHash = inventory.find(f => f.relativePath === "manifest.json").sha256;
      operations.push({ source:entry.source, localId:entry.localId, version:entry.version, position:entry.position,
        episodeId:id, revisionId:rev, operationId, expectedCatalogRevision:active, expectedSwitchId:sw, files:inventory });
      payloads.set(operationId, { manifest, files:new Map(files.map(f => [f.relativePath, f.bytes])) });
      matches.push({ source:entry.source, localId:entry.localId, version:entry.version, audioSha256:manifest.audioSha256 });
      previous = active; active = rev; sw = operationId;
    }
    if (active) expected.push([id,active,previous,sw,manifestHash,true]);
  }
  const legacy = inputs.published || [];
  for (const p of legacy) {
    const links = publishedLinks.filter(l => l.legacyId === p.legacyId);
    const link = links[0];
    if (links.length !== 1 || !matches.some(m => m.source === link.source && m.localId === link.localId &&
      m.version === link.version && m.audioSha256 === p.audioSha256)) {
      blockers.push(`Published ${p.legacyId}: matching original and explicit mapping required.`);
    }
  }
  need(publishedLinks.every(l => legacy.some(p => p.legacyId === l.legacyId)), "Unknown published episode link.");
  const bytes = operations.flatMap(o => o.files).reduce((n,f) => n + f.size, 0);
  const legacyBytes = inputs.evidence.legacy?.bytes ?? 0;
  const baselinePackages = (inputs.cloudEntries || []).map(e => ({
    episodeId:e.episodeId, revisionId:e.version, manifestSha256:e.provenance.manifestSha256,
    originalBytes:[...e.files.values()].reduce((n,b)=>n+b.length,0)
  }));
  const baselineBytes = inputs.evidence.cloud?.bytes ?? 0;
  need(Number.isSafeInteger(legacyBytes) && legacyBytes >= 0 && (!legacy.length || legacyBytes > 0) &&
    Number.isSafeInteger(baselineBytes) && baselineBytes >= 0 && (!baselinePackages.length || baselineBytes > 0),
    "Missing pinned inventory sizes.");
  const traffic = bytes * 2 + baselineBytes + 2 * legacyBytes;
  const limits = Object.fromEntries(["storage","egress","database"].map(k=>[k,quota?.[k]?.limit]));
  const plan = { schemaVersion:1, binding, evidence:inputs.evidence, baseline, publishedLinks, mapping, limits,
    uploadBytes:bytes, readbackBudgetBytes:traffic, baselinePackages, operations, expected, blockers };
  return { plan, payloads, quota, budgetIssues:budgetIssues(plan,operations,quota), sha256:hash(serialize(plan)) };
}

function budgetIssues(plan,pending,quota) {
  const storage = pending.flatMap(o=>o.files).reduce((n,f)=>n+f.size,0);
  const database = pending.reduce((n,o)=>n+2*o.files.find(f=>f.relativePath==="transcript.json").size+16384,0);
  const egress = plan.readbackBudgetBytes - plan.uploadBytes + storage;
  return Object.entries({storage,database,egress}).filter(([kind,extra])=>{
    const q = quota?.[kind];
    return !Number.isSafeInteger(q?.used) || q.used < 0 || !Number.isSafeInteger(q.limit) ||
      q.limit !== plan.limits[kind] || q.limit <= 0 || q.used + extra >= q.limit * 0.8;
  }).map(([kind])=>`Unknown or insufficient ${kind} headroom.`);
}

async function run({ prepared, remote, consent, checkpoint, verifyOnly = false, checkSources }) {
  const { plan, payloads } = prepared;
  need(!plan.blockers.length, "Unresolved cutover blockers; nothing authorized.");
  const { binding, operations } = plan;
  async function checkGrant() {
    need(await consent.isAccepted(binding), "Local consent is no longer active.");
    await remote.getCloudLibraryIdentity(binding);
    const row = await remote.readCloudLibraryConsent(binding);
    need(row?.user_id === binding.ownerId && row.schema_version === 1 && exactCategories(row.categories) &&
      row.accepted_at === binding.acceptedAt && row.revoked_at === null, "Live consent no longer matches plan.");
  }
  await checkGrant();
  const actual = async () => pointers(await remote.listCloudLibraryCatalog());
  const expected = [...plan.baseline];
  let gap = false;
  const pending = [];
  for (const op of operations) {
    const receipt = await remote.reconcileCloudLibraryOperation({ ...op, binding });
    need(typeof receipt?.committed === "boolean" && !(gap && receipt.committed), "Receipt sequence conflict.");
    if (!receipt.committed) { gap = true; pending.push(op); continue; }
    const manifestHash = op.files.find(f => f.relativePath === "manifest.json").sha256;
    const i = expected.findIndex(p => p[0] === op.episodeId);
    if (i !== -1) expected.splice(i,1);
    expected.push([op.episodeId,op.revisionId,op.expectedCatalogRevision,op.operationId,manifestHash,true]);
  }
  need(equal(await actual(), expected.sort((a,b) => compare(a[0],b[0]))), "Catalog changed; freeze writers and reconcile, do not overwrite.");
  need(!verifyOnly || !pending.length, "Uncommitted planned revision.");
  const issues = budgetIssues(plan,pending,prepared.quota);
  need(!issues.length,issues.join(" "));
  await checkSources();
  for (const op of pending) {
    await checkGrant();
    const pkg = payloads.get(op.operationId);
    const operation = { ...op, binding, manifest:pkg.manifest };
    await preflight(operation, remote.reconcileCloudLibraryOperation, remote.readCloudLibraryCatalogPointer);
    const receipt = await remote.commitCloudLibraryOperation(operation, async name => {
      need(await consent.isAccepted(binding), "Consent revoked; stop transfer.");
      return pkg.files.get(name);
    });
    need(receipt?.committed === true, "Missing commit receipt; resume using the same pinned plan.");
    await checkpoint(op.operationId);
  }
  for (const op of operations) {
    const pkg = await remote.readCloudLibraryPackage(op.episodeId, op.revisionId);
    need(pkg.ownerId === binding.ownerId && pkg.projectId === binding.projectId && pkg.files.size === op.files.length &&
      op.files.every(f => pkg.files.get(f.relativePath)?.length === f.size && hash(pkg.files.get(f.relativePath)) === f.sha256),
    "Final byte reconciliation failed.");
  }
  for (const p of plan.baselinePackages) {
    const pkg = await remote.readCloudLibraryPackage(p.episodeId,p.revisionId);
    need(pkg.ownerId === binding.ownerId && pkg.projectId === binding.projectId &&
      Buffer.isBuffer(pkg.manifestBytes) && hash(pkg.manifestBytes) === p.manifestSha256,
    "Existing cloud package no longer matches backup.");
    const entries = verifyManifest(pkg.manifest,p.episodeId,p.revisionId);
    need(equal(pkg.manifest,JSON.parse(pkg.manifestBytes)) && pkg.files.size === entries.size + 1 &&
      [...entries.values()].every(f=>pkg.files.get(f.relativePath)?.length === f.size &&
        hash(pkg.files.get(f.relativePath)) === f.sha256),"Existing cloud bytes no longer match backup.");
  }
  await checkSources();
  await checkGrant();
  need(equal(await actual(), [...plan.baseline,...plan.expected].sort((a,b) => compare(a[0],b[0]))),
    "Final catalog mismatch; do not activate.");
  return { episodes:plan.expected.length, revisions:operations.length, verified:true };
}
module.exports = { prepare, run, pointers, serialize };
