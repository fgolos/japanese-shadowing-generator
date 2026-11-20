"use strict";

// The desktop "publish to iPhone" service (issue #46). It is a thin, in-memory layer over the existing
// reviewed pieces and adds NO publication logic of its own:
//
//   approval   -> publication/approvalStore + approveEpisode (the same explicit approval as the CLI)
//   package    -> publication/exportPackage, narrowed to the ONE episode the owner chose
//   plan/apply -> cloudPublish/publisher (planOperation, applyPlanFile, verifyRemote): provenance, hash,
//                 stale-plan, immutable-object and confirmation rules are exactly the CLI's
//
// What it adds: one signed-in owner session held IN MEMORY for one reviewed publication. The password is
// used once to sign in and is never kept, logged, returned or written; the session (and the package copy
// it made) is dropped when the publication succeeds, is cancelled, or after SESSION_TTL_MS of inactivity.
// Sync never deletes: there is no unpublish here, and the synthetic test fixture is never touched.

const crypto = require("node:crypto");
const fsp = require("node:fs/promises");
const path = require("node:path");

const { inspectEpisodes, approveEpisode, exportPackage, STATUS } = require("../publication/publicationPackage");
const { LESSON_ID_PATTERN } = require("../publication/approvalStore");
const { createRemote } = require("./remote");
const { CODES, PublishError, hashOf, formatBytes, UUID_PATTERN } = require("./common");
const { openOwnerSession, planOperation, applyPlanFile, verifyRemote } = require("./publisher");

const SESSION_TTL_MS = 15 * 60 * 1000;
const JOB_KEEP_MS = 10 * 60 * 1000;
const MAX_PASSWORD_ATTEMPTS = 5;
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const DEFAULT_LISTENER_URL = "https://japanese-shadowing-listener.vercel.app";
const UI_DIR = "ui";

// Progress steps, from the lines the shared apply code logs. Only fixed step names leave this module.
const STEP_PATTERNS = Object.freeze([
  [/^uploaded: /, "uploaded"],
  [/^already present: /, "already_present"],
  [/^verified size and SHA-256/, "verified_upload"],
  [/^catalog row added/, "catalog_added"],
  [/^catalog switched/, "catalog_switched"],
  [/^catalog details updated/, "details_updated"],
  [/^catalog (row|details) already/, "catalog_unchanged"]
]);

const isInside = (parent, child) => {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};

function readConfig(env) {
  const url = String((env && env.SUPABASE_URL) || "").trim();
  const key = String((env && env.SUPABASE_PUBLISHABLE_KEY) || "").trim();
  const email = String((env && env.CLOUD_PUBLISH_EMAIL) || "").trim();
  const missing = [["SUPABASE_URL", url], ["SUPABASE_PUBLISHABLE_KEY", key], ["CLOUD_PUBLISH_EMAIL", email]].filter(([, value]) => !value).map(([name]) => name);
  let listenerUrl = DEFAULT_LISTENER_URL;
  const wanted = String((env && env.CLOUD_LISTENER_URL) || "").trim();
  if (wanted) {
    try {
      const parsed = new URL(wanted);
      if (["https:", "http:"].includes(parsed.protocol) && !parsed.username && !parsed.password) listenerUrl = parsed.origin;
    } catch { /* keep the default */ }
  }
  return { url, key, email, missing, listenerUrl };
}

// sessionTtlMs and jobKeepMs exist so tests can use short timers; the defaults are the real values.
function createPublishService({ libraryStore, approvalStore, env, fetchImpl, now, sessionTtlMs = SESSION_TTL_MS, jobKeepMs = JOB_KEEP_MS }) {
  const clock = typeof now === "function" ? now : () => Date.now();
  const publicationRoot = path.dirname(approvalStore.filePath);
  const uiRoot = path.join(publicationRoot, UI_DIR);
  const planDir = path.join(publicationRoot, "plans");
  const sessions = new Map();
  const jobs = new Map();
  let failures = [];
  let planning = false;

  const config = () => readConfig(env);

  function describeConfig() {
    const cfg = config();
    let host = null;
    let problem = null;
    if (cfg.missing.length === 0) {
      try {
        createRemote({ url: cfg.url, publishableKey: cfg.key, fetchImpl });
        host = new URL(cfg.url).host;
      } catch (error) {
        problem = error && error.message ? String(error.message) : "invalid";
      }
    }
    return {
      configured: cfg.missing.length === 0 && !problem,
      missing: cfg.missing,
      problem,
      email: cfg.email || null,
      destinationHost: host,
      listenerUrl: cfg.listenerUrl
    };
  }

  function requireConfig() {
    const cfg = config();
    if (cfg.missing.length > 0) throw new PublishError(CODES.CONFIG, `Missing settings: ${cfg.missing.join(", ")}.`);
    return cfg;
  }

  const requireLessonId = (lessonId) => {
    if (!LESSON_ID_PATTERN.test(String(lessonId || ""))) throw new PublishError(CODES.USAGE, "The episode id is not valid.");
    return lessonId;
  };

  async function inspectOne(lessonId) {
    const [row] = await inspectEpisodes({ libraryStore, approvalStore, onlyIds: [lessonId] });
    if (!row) {
      const error = new PublishError(CODES.USAGE, "No saved episode with this id.");
      error.notFound = true;
      throw error;
    }
    return row;
  }

  // What the owner reviews: the listener-facing facts and the recording's identity. Allow-listed metadata only.
  function statusView(row) {
    return {
      id: row.id,
      title: row.record.title,
      state: row.status,
      reason: row.reason,
      changes: row.changes,
      revision: row.revision,
      bytes: row.bytes,
      sizeText: row.bytes ? formatBytes(row.bytes) : null,
      metadata: row.metadata,
      metadataHash: hashOf(row.metadata),
      approvedAt: row.approval ? row.approval.approvedAt : null
    };
  }

  async function episodeStatus(lessonId) {
    requireLessonId(lessonId);
    return statusView(await inspectOne(lessonId));
  }

  // The explicit approval. The request names the recording and details the owner looked at; if the
  // episode changed since, nothing is approved and the screen asks to look again.
  async function approve({ lessonId, revision, metadataHash }) {
    requireLessonId(lessonId);
    const row = await inspectOne(lessonId);
    if (row.status === STATUS.NOT_STUDY_READY || row.status === STATUS.AUDIO_MISSING) {
      await approveEpisode({ libraryStore, approvalStore, lessonId }); // throws the shared, specific error
    }
    const reviewed = (inspected) => {
      if (inspected.revision !== revision || hashOf(inspected.metadata) !== metadataHash) {
        throw new PublishError(CODES.REVIEW_STALE, "The episode changed after you looked at it.");
      }
    };
    reviewed(row);
    // Checked again on the very inspection the approval is written from, so what is approved is what was reviewed.
    await approveEpisode({ libraryStore, approvalStore, lessonId, note: "approved in the desktop app", beforeApprove: reviewed });
    return statusView(await inspectOne(lessonId));
  }

  // ---- sessions -------------------------------------------------------------------------------------

  async function removePackage(dir) {
    if (!dir || !isInside(uiRoot, dir)) return; // only a folder this service made
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => null);
  }

  async function closeSession(id) {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    clearTimeout(session.timer);
    await session.remote.signOut();
    await removePackage(session.packageDir);
  }

  // A session that is planning or publishing is never idle: its sign-in and package copy must outlive the work,
  // however long it takes. The idle clock is stopped while busy and starts again when the work ends.
  const isBusy = (session) => session.running || session.planning;

  function touch(session) {
    clearTimeout(session.timer);
    session.timer = null;
    if (isBusy(session)) return;
    session.expiresAt = clock() + sessionTtlMs;
    session.timer = setTimeout(() => { if (!isBusy(session)) closeSession(session.id); }, sessionTtlMs);
    if (session.timer.unref) session.timer.unref();
  }

  function sessionFor(sessionId, lessonId) {
    const session = sessions.get(String(sessionId || ""));
    if (!session || (!isBusy(session) && session.expiresAt < clock()) || (lessonId && session.lessonId !== lessonId)) {
      throw new PublishError(CODES.SESSION, "The sign-in expired. Enter the password again.");
    }
    return session;
  }

  function checkAttempts() {
    failures = failures.filter((at) => clock() - at < ATTEMPT_WINDOW_MS);
    if (failures.length >= MAX_PASSWORD_ATTEMPTS) throw new PublishError(CODES.LOCKED, "Too many failed sign-ins.");
  }

  const closeAll = async () => { await Promise.all([...sessions.keys()].map(closeSession)); };

  // ---- plan (read-only on the cloud) ------------------------------------------------------------------

  function planView(plan, target) {
    const entry = plan.entries[0] || null;
    const count = (kind) => plan.warnings.filter((w) => w.kind === kind).length;
    return {
      planId: plan.planId,
      destination: new URL(target.origin).host,
      entry: entry && {
        id: entry.id, title: entry.title, action: entry.action, changes: entry.changes, bytes: entry.bytes,
        objectState: entry.object ? entry.object.state : null
      },
      audioLeavesPc: plan.totals.objectsToUpload > 0,
      uploadBytes: plan.totals.uploadBytes,
      uploadText: formatBytes(plan.totals.uploadBytes),
      otherPublished: count("missing_in_snapshot"),
      protectedRecords: count("unmanaged"),
      quota: plan.quota && { usedPercent: plan.quota.usedPercent, projectedText: formatBytes(plan.quota.projectedBytes), limitText: formatBytes(plan.quota.limitBytes) },
      warnings: plan.warnings.filter((w) => w.kind === "quota").map((w) => ({ kind: w.kind })),
      blockers: plan.blockers.map((b) => ({ kind: b.kind, detail: String(b.detail).slice(0, 300) })),
      nothingToDo: plan.entries.every((e) => e.action === "unchanged")
    };
  }

  // password: the first time (it is used for sign-in and dropped). sessionId: a retry within the TTL.
  // One plan at a time: overlapping requests (a second tab, a double click) are refused, never interleaved.
  async function plan(request) {
    if (planning) throw new PublishError(CODES.BUSY, "Another plan is being prepared.");
    planning = true;
    try {
      return await planOnce(request);
    } finally {
      planning = false;
    }
  }

  async function planOnce({ lessonId, password, sessionId }) {
    requireLessonId(lessonId);
    const cfg = requireConfig();
    const row = await inspectOne(lessonId);
    if (row.status !== STATUS.APPROVED) {
      throw new PublishError(CODES.NEEDS_APPROVAL, "This episode is not approved in its current form.");
    }

    let session = null;
    let opened = false;
    if (sessionId) {
      session = sessionFor(sessionId, lessonId);
    } else {
      checkAttempts();
      // A session that is uploading must never be closed by another request, even one with a wrong password.
      if ([...sessions.values()].some((s) => s.running)) {
        throw new PublishError(CODES.BUSY, "A publication is already running.");
      }
      const remote = createRemote({ url: cfg.url, publishableKey: cfg.key, fetchImpl });
      let target;
      try {
        target = await openOwnerSession({ remote, email: cfg.email, password });
      } catch (error) {
        if (error && (error.code === CODES.AUTH || error.code === CODES.NOT_OWNER)) failures.push(clock());
        throw error;
      }
      // Only after a successful sign-in: end any older, idle session (one publication at a time).
      await closeAll();
      session = { id: crypto.randomBytes(24).toString("hex"), lessonId, remote, target, packageDir: null, planFile: null, planId: null, running: false, planning: true, timer: null };
      sessions.set(session.id, session);
      opened = true;
    }
    if (session.running) throw new PublishError(CODES.BUSY, "A publication is already running.");
    session.planning = true;
    touch(session); // stops the idle clock while planning

    try {
      await removePackage(session.packageDir);
      session.packageDir = path.join(uiRoot, `${lessonId}-${clock()}-${crypto.randomBytes(3).toString("hex")}`);
      await exportPackage({ libraryStore, approvalStore, outDir: session.packageDir, onlyIds: [lessonId] });
      const planned = await planOperation({
        kind: "sync", remote: session.remote, email: cfg.email, session: session.target, libraryStore, approvalStore,
        packageDir: session.packageDir, planDir, now: clock
      });
      session.planFile = planned.file;
      session.planId = planned.plan.planId;
      session.planning = false;
      touch(session);
      return { sessionId: session.id, ...planView(planned.plan, session.target) };
    } catch (error) {
      session.planning = false;
      if (opened) await closeSession(session.id);
      else touch(session); // a failed retry keeps the sign-in, subject to the normal idle timeout
      throw error;
    }
  }

  // ---- apply / verify (the only things that can change the cloud, and only for a reviewed plan) -----

  function startJob({ sessionId, planId, kind }) {
    const session = sessionFor(sessionId);
    if (!["apply", "verify"].includes(kind)) throw new PublishError(CODES.USAGE, "Unknown operation.");
    if (session.running || planning) throw new PublishError(CODES.BUSY, "A publication or plan is already in progress.");
    if (!session.planId || planId !== session.planId) {
      throw new PublishError(CODES.STALE_PLAN, "This is not the plan that was reviewed.");
    }
    const cfg = requireConfig();
    session.running = true;
    touch(session);
    const job = { id: crypto.randomBytes(12).toString("hex"), sessionId: session.id, kind, state: "running", steps: [], result: null, error: null };
    jobs.set(job.id, job);

    const common = { remote: session.remote, email: cfg.email, session: session.target, libraryStore, approvalStore, packageDir: session.packageDir, now: clock };
    (async () => {
      try {
        if (kind === "apply") {
          const applied = await applyPlanFile({
            ...common, planFile: session.planFile,
            // The owner's explicit click carried exactly the plan id that was shown: that is the typed confirmation.
            confirm: async () => planId,
            log: (line) => {
              const hit = STEP_PATTERNS.find(([pattern]) => pattern.test(String(line)));
              if (hit) job.steps.push(hit[1]);
            }
          });
          job.result = { applied: applied.applied, nothingToDo: !applied.applied };
        }
        const audit = await verifyRemote(common);
        job.steps.push("final_check");
        job.result = { ...(job.result || { applied: false, nothingToDo: false }), verified: audit.problems.length === 0 && audit.checked.length > 0, checked: audit.checked.length, problems: audit.problems.slice(0, 5) };
        job.state = "done";
        if (job.result.verified && kind === "apply") await closeSession(session.id);
      } catch (error) {
        job.state = "error";
        job.error = { code: (error && error.code) || "PUBLISH_UNEXPECTED", detail: String((error && error.message) || "").slice(0, 400) };
      } finally {
        if (sessions.get(session.id)) {
          session.running = false;
          touch(session); // idle clock restarts, so a failed job can still be retried within the normal timeout
        }
        // The result is kept for polling only from the moment the job has finished, never while it runs.
        const keep = setTimeout(() => jobs.delete(job.id), jobKeepMs);
        if (keep.unref) keep.unref();
      }
    })();
    return { jobId: job.id };
  }

  function job(jobId) {
    const found = jobs.get(String(jobId || ""));
    if (!found) throw new PublishError(CODES.SESSION, "This operation is not known (any more).");
    return { id: found.id, kind: found.kind, state: found.state, steps: found.steps.slice(), result: found.result, error: found.error };
  }

  async function cancel(sessionId) {
    const session = sessions.get(String(sessionId || ""));
    if (session && isBusy(session)) throw new PublishError(CODES.BUSY, "A publication is in progress and cannot be cancelled.");
    await closeSession(String(sessionId || ""));
  }

  return { describeConfig, episodeStatus, approve, plan, startJob, job, cancel, closeAll, STATUS, UUID_PATTERN };
}

module.exports = { createPublishService, readConfig, DEFAULT_LISTENER_URL, SESSION_TTL_MS };
