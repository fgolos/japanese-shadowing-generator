"use strict";

// Orchestration of the owner-run cloud publisher (issue #45): sign in as the owner, build a plan
// (read-only), save it, and later apply exactly that reviewed plan. The single mutation gate is
// `apply`: it recomputes the plan from the current local and cloud state, refuses unless it is
// identical to the saved plan, shows it again, and needs the plan id typed back.
//
// Security boundary, stated plainly: this tool and the phone listener sign in with the SAME owner
// account, so both hold the same Supabase row-level-security permissions. The phone page is built
// without upload, edit or delete controls, but that is a UI precaution; it is not an authorisation
// boundary, and a copy of the phone's session token could call the same write APIs. The controls
// that stop an accident are the approvals, the plan, the confirmation and the preconditions in this tool.

const fsp = require("node:fs/promises");
const crypto = require("node:crypto");
const path = require("node:path");

const { CODES, PublishError, PLAN_MAX_AGE_MS, planIdOf, formatBytes, sha256Hex } = require("./common");
const {
  computeSyncPlan, computeUnpublishPlan, computeGcPlan, parsePlanFile, describePlan, rowDiffs
} = require("./plan");
const { executeSync, executeUnpublish, executeGc, operationCount } = require("./apply");
const { buildEntryTranscript } = require("./transcript");

// Signs in, proves the account is the project's owner, and returns the target. The caller owns the session
// from then on and must sign out (the desktop screen keeps it in memory for one reviewed publication).
async function openOwnerSession({ remote, email, password }) {
  if (typeof email !== "string" || !email.includes("@")) throw new PublishError(CODES.CONFIG, "Set CLOUD_PUBLISH_EMAIL to the owner's e-mail address.");
  if (typeof password !== "string" || password.length === 0) throw new PublishError(CODES.AUTH, "No password was entered.");
  try {
    const { userId } = await remote.signIn(email, password);
    await remote.assertOwner(userId);
    return { origin: remote.baseUrl, ownerUserId: userId };
  } catch (error) {
    await remote.signOut({ clearPersistent: false });
    throw error;
  }
}

// Signs in, proves the account is the project's owner, runs `fn(target)`, and always signs out. With an
// already opened `session` (see openOwnerSession) it only re-proves ownership and leaves the session open.
async function withOwnerSession({ remote, email, promptPassword, session }, fn) {
  if (session) {
    await remote.assertOwner(session.ownerUserId);
    return fn({ origin: remote.baseUrl, ownerUserId: session.ownerUserId });
  }
  if (typeof email !== "string" || !email.includes("@")) throw new PublishError(CODES.CONFIG, "Set CLOUD_PUBLISH_EMAIL to the owner's e-mail address.");
  const password = await promptPassword();
  if (typeof password !== "string" || password.length === 0) throw new PublishError(CODES.AUTH, "No password was entered.");
  try {
    const { userId } = await remote.signIn(email, password);
    await remote.assertOwner(userId);
    return await fn({ origin: remote.baseUrl, ownerUserId: userId });
  } finally {
    await remote.signOut();
  }
}

const isInside = (parent, child) => {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

// Plan files are written beside the approvals, never inside the library, and never over an existing file.
async function writePlanFile(plan, outPath, { libraryRoot, nowMs }) {
  const resolved = path.resolve(outPath);
  if (libraryRoot && isInside(libraryRoot, resolved)) throw new PublishError(CODES.UNSAFE_PATH, "A plan file must not be written inside the library folder.");
  await fsp.mkdir(path.dirname(resolved), { recursive: true });
  const file = { ...plan, createdAt: new Date(nowMs).toISOString() };
  try {
    await fsp.writeFile(resolved, `${JSON.stringify(file, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (error && error.code === "EEXIST") throw new PublishError(CODES.UNSAFE_PATH, `${resolved} already exists. Plans are never overwritten.`);
    throw error;
  }
  return resolved;
}

// kind: "sync" | "unpublish" | "gc". Read-only on the cloud: nothing is uploaded, written or deleted.
async function planOperation({ kind, remote, email, promptPassword, session, libraryStore, approvalStore, packageDir, ids, allowEmptyCatalog, olderThanDays, now, planDir, outPath }) {
  const clock = typeof now === "function" ? now : () => Date.now();
  return withOwnerSession({ remote, email, promptPassword, session }, async (target) => {
    let plan;
    if (kind === "sync") {
      if (!packageDir) throw new PublishError(CODES.USAGE, "--package <folder> is required.");
      ({ plan } = await computeSyncPlan({ packageDir, libraryStore, approvalStore, remote, target }));
    } else if (kind === "unpublish") {
      ({ plan } = await computeUnpublishPlan({ ids, allowEmptyCatalog, remote, target }));
    } else {
      ({ plan } = await computeGcPlan({ olderThanDays, nowMs: clock(), remote, target }));
    }
    const file = await writePlanFile(plan, outPath || path.join(planDir, `${kind}-${new Date(clock()).toISOString().replace(/[-:.]/g, "").slice(0, 18)}-${plan.planId}-${crypto.randomBytes(2).toString("hex")}.json`), { libraryRoot: libraryStore && libraryStore.libraryRoot, nowMs: clock() });
    return { plan, file, lines: describePlan(plan) };
  });
}

function banner(plan) {
  if (plan.operation === "sync") {
    const files = plan.totals.objectsToUpload;
    const texts = plan.totals.textsToPublish;
    const lines = files > 0
      ? [`REAL AUDIO WILL LEAVE THIS PC: ${files} MP3 file(s), ${formatBytes(plan.totals.uploadBytes)}, to ${plan.target.origin} (private bucket).`,
         "Continue only if you have separately authorised publishing these recordings."]
      : ["No audio will be uploaded; only catalog entries change."];
    if (texts > 0) {
      lines.push(`REAL TEXT WILL LEAVE THIS PC: the Japanese lines with furigana and timings of ${texts} episode(s), ${formatBytes(plan.totals.textBytes)}, to ${plan.target.origin} (private table, owner only).`);
    }
    return lines;
  }
  return ["THESE REMOVALS CANNOT BE UNDONE (the cloud copy is rebuilt from your PC, so no local file is touched)."];
}

// The only mutation path. `confirm(planId, lines)` must resolve to what the owner typed.
async function applyPlanFile({ planFile, remote, email, promptPassword, session, confirm, libraryStore, approvalStore, packageDir, now, log }) {
  const clock = typeof now === "function" ? now : () => Date.now();
  const say = typeof log === "function" ? log : () => {};
  const text = await fsp.readFile(planFile, "utf8").catch(() => { throw new PublishError(CODES.PLAN_INVALID, "The plan file cannot be read."); });
  const saved = parsePlanFile(text, clock(), PLAN_MAX_AGE_MS);

  return withOwnerSession({ remote, email, promptPassword, session }, async (target) => {
    let fresh;
    let loaded = null;
    if (saved.operation === "sync") {
      if (!packageDir) throw new PublishError(CODES.USAGE, "--package <folder> is required to apply a sync plan.");
      ({ plan: fresh, loaded } = await computeSyncPlan({ packageDir, libraryStore, approvalStore, remote, target }));
    } else if (saved.operation === "unpublish") {
      ({ plan: fresh } = await computeUnpublishPlan({ ids: saved.request && saved.request.ids, allowEmptyCatalog: saved.request && saved.request.allowEmptyCatalog, remote, target }));
    } else {
      ({ plan: fresh } = await computeGcPlan({ olderThanDays: saved.request && saved.request.olderThanDays, nowMs: clock(), remote, target }));
    }

    if (fresh.planHash !== saved.planHash) {
      throw new PublishError(CODES.STALE_PLAN, `The plan is stale: the package, the library, the approvals or the cloud changed since plan ${saved.planId || planIdOf(saved.planHash)} was made. Nothing was changed. Create a new plan and review it.`);
    }
    if (fresh.blockers.length > 0) {
      throw new PublishError(CODES.BLOCKED, `The plan is blocked: ${fresh.blockers.map((b) => b.detail).join("; ")}. Nothing was changed.`);
    }
    if (operationCount(fresh) === 0) return { applied: false, plan: fresh, lines: describePlan(fresh), message: "Nothing to do: the cloud already matches the plan." };

    const lines = [...describePlan(fresh), "", ...banner(fresh)];
    const typed = await confirm(fresh.planId, lines);
    if (String(typed || "").trim() !== fresh.planId) {
      throw new PublishError(CODES.NOT_CONFIRMED, "The plan id was not typed correctly. Nothing was changed.");
    }

    let result;
    if (fresh.operation === "sync") result = await executeSync({ plan: fresh, loaded, libraryStore, approvalStore, remote, log: say });
    else if (fresh.operation === "unpublish") result = await executeUnpublish({ plan: fresh, remote, log: say });
    else result = await executeGc({ plan: fresh, remote, log: say });
    return { applied: true, plan: fresh, lines, result };
  });
}

// Read-only audit: the catalog rows that match the package are real, and each one's audio is read back and hashed.
async function verifyRemote({ remote, email, promptPassword, session, libraryStore, approvalStore, packageDir }) {
  return withOwnerSession({ remote, email, promptPassword, session }, async (target) => {
    const { plan, loaded, remoteRows } = await computeSyncPlan({ packageDir, libraryStore, approvalStore, remote, target });
    const byId = new Map(remoteRows.map((row) => [row.id, row]));
    const textTable = await remote.listTranscripts();
    const checked = [];
    const problems = [];
    for (const entry of loaded.episodes) {
      const row = byId.get(entry.id);
      if (!row) { problems.push(`${entry.id}: not published`); continue; }
      // Everything the listener sees must be what was approved: the recording AND every allow-listed detail.
      const diffs = rowDiffs(row, entry);
      if (row.revision !== entry.revision) { problems.push(`${entry.id}: the cloud has revision ${row.revision}, the package ${entry.revision}`); continue; }
      if (diffs.length > 0) { problems.push(`${entry.id}: the published ${diffs.join(", ")} differ from the approved package`); continue; }
      try {
        const bytes = await remote.downloadObject(row.audio_path, entry.audio.bytes + 1);
        if (bytes.length !== entry.audio.bytes || sha256Hex(bytes) !== entry.audio.sha256) {
          problems.push(`${entry.id}: the stored audio differs from the approved recording`);
          continue;
        }
      } catch (error) {
        problems.push(`${entry.id}: ${error.message}`);
        continue;
      }
      // The text, when the library has one for this exact recording: it must be published and be the very text.
      const text = await buildEntryTranscript({ libraryStore, entry });
      if (text.state === "ready") {
        if (!textTable.available) { problems.push(`${entry.id}: the text table is missing in Supabase`); continue; }
        try {
          const stored = await remote.downloadTranscript(entry.id, entry.revision);
          if (!stored) { problems.push(`${entry.id}: the text is not published`); continue; }
          if (stored.body_sha256 !== text.sha256 || sha256Hex(String(stored.body)) !== text.sha256) { problems.push(`${entry.id}: the published text differs from the approved text`); continue; }
        } catch (error) {
          problems.push(`${entry.id}: ${error.message}`);
          continue;
        }
      } else if (textTable.rows.some((r) => r.episode_id === entry.id && r.revision === entry.revision)) {
        // Published, but the library can no longer vouch for it: never reported as verified.
        problems.push(`${entry.id}: the published text cannot be checked against the library (${text.detail})`);
        continue;
      }
      checked.push(entry.id);
    }
    return { plan, checked, problems };
  });
}

module.exports = { openOwnerSession, withOwnerSession, planOperation, applyPlanFile, verifyRemote, writePlanFile, banner };
