"use strict";

// The desktop "publish to iPhone" service (issue #46). It is a thin, in-memory layer over the existing
// reviewed pieces and adds NO publication logic of its own:
//
//   approval   -> publication/approvalStore + approveEpisode (the same explicit approval as the CLI)
//   package    -> publication/exportPackage, narrowed to the ONE episode the owner chose
//   plan/apply -> cloudPublish/publisher (planOperation, applyPlanFile, verifyRemote): provenance, hash,
//                 stale-plan, immutable-object and confirmation rules are exactly the CLI's
//
// What it adds: ONE signed-in owner session per app run, held in memory and optionally restored for 30 days from
// current-user DPAPI storage, so several episodes can be published or verified after one sign-in. The password is
// used once and never kept, logged, returned or written; the browser never receives the Supabase tokens.
// Temporary sign-in ends by logout, idle time, an absolute lifetime or server stop, but never under a running job.
// It also keeps the last cloud catalog read (in memory) to show which local episodes are published.
// Sync never deletes. The one removal is "unpublish ONE episode" (issue #52): the same reviewed `unpublish` plan
// and `applyPlanFile` as the CLI (exact UUID selection, stale-plan check, catalog row first, then only that
// episode's objects, last-episode guard), behind its own plan, typed confirmation and job. The local library and the
// approvals are never touched, and the synthetic test fixture is never a target.

const crypto = require("node:crypto");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { inspectEpisodes, approveEpisode, exportPackage, STATUS } = require("../publication/publicationPackage");
const { LESSON_ID_PATTERN } = require("../publication/approvalStore");
const { createRemote } = require("./remote");
const { CODES, PublishError, hashOf, formatBytes, objectPathOf, UUID_PATTERN } = require("./common");
const { openOwnerSession, planOperation, applyPlanFile, verifyRemote } = require("./publisher");
const { buildEntryTranscript } = require("./transcript");
const { rowDiffs, computeUnpublishPlan } = require("./plan");
const { createPersistentSessionStore } = require("./persistentSession");

// The owner sign-in: idle and absolute lifetimes. A plan that is reviewed but not run keeps its package copy for OPERATION_TTL_MS.
const OWNER_IDLE_MS = 30 * 60 * 1000;
const OWNER_MAX_MS = 8 * 60 * 60 * 1000;
const OPERATION_TTL_MS = 15 * 60 * 1000;
const JOB_KEEP_MS = 10 * 60 * 1000;
const MAX_PASSWORD_ATTEMPTS = 5;
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const DEFAULT_LISTENER_URL = "https://japanese-shadowing-listener.vercel.app";
const UI_DIR = "ui";
// What the owner types to start a removal. The screen shows it; the server insists on it.
const REMOVE_CONFIRMATION = "УДАЛИТЬ";
// How many of an episode's cloud files the removal plan names one by one (the count and total size cover all of them).
const MAX_LISTED_FILES = 50;

// Progress steps, from the lines the shared apply code logs. Only fixed step names leave this module.
const STEP_PATTERNS = Object.freeze([
  [/^catalog row removed/, "row_removed"],
  [/^object removed/, "object_removed"],
  [/^uploaded: /, "uploaded"],
  [/^already present: /, "already_present"],
  [/^verified size and SHA-256/, "verified_upload"],
  [/^catalog row added/, "catalog_added"],
  [/^catalog switched/, "catalog_switched"],
  [/^catalog details updated/, "details_updated"],
  [/^catalog (row|details) already/, "catalog_unchanged"],
  [/^text (added|replaced)/, "text_published"],
  [/^text already/, "text_unchanged"],
  [/^older text removed/, "text_older_removed"],
  [/^text removed/, "text_removed"]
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

// The *Ms options exist so tests can use short timers; the defaults are the real values.
function createPublishService({ libraryStore, approvalStore, env, fetchImpl, now, preparedIdentity, ownerIdleMs = OWNER_IDLE_MS, ownerMaxMs = OWNER_MAX_MS, operationTtlMs = OPERATION_TTL_MS, jobKeepMs = JOB_KEEP_MS, persistentStore: injectedPersistentStore }) {
  const clock = typeof now === "function" ? now : () => Date.now();
  const publicationRoot = path.dirname(approvalStore.filePath);
  const uiRoot = path.join(publicationRoot, UI_DIR);
  const planDir = path.join(publicationRoot, "plans");
  const cfgForStore = readConfig(env);
  const localAppData = String((env && env.LOCALAPPDATA) || process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"));
  const sessionScope = crypto.createHash("sha256")
    .update(`${path.resolve(process.cwd())}\u0000${cfgForStore.url}\u0000${cfgForStore.email}`)
    .digest("hex");
  const persistentStore = injectedPersistentStore || createPersistentSessionStore({
    filePath: path.join(localAppData, "JapaneseShadowingGenerator", "sessions", `${sessionScope}.dpapi`),
    projectUrl: cfgForStore.url,
    ownerEmail: cfgForStore.email,
    now: clock
  });
  const operations = new Map();
  const jobs = new Map();
  let owner = null; // { remote, target, email, openedAt, lastUsedAt, busy, dead, timer }: the one signed-in owner
  let signingIn = false;
  let loginFence = 0;
  let epochs = 0; // numbers each sign-in, so a catalog read is known to belong to one of them
  let snapshot = null; // the last live catalog read: { rows, at, epoch }
  let snapshotError = null;
  let refreshing = null;
  let failures = [];
  let planning = false;
  let restorePromise = null;
  let logoutEpoch = 0;
  let signingOut = false;
  let restoreUnavailable = false;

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

  // ---- the owner's cloud sign-in: temporary per app run or remembered for 30 days ---------------------
  //
  // The password signs in once; active tokens stay in `owner.remote`. A remembered copy is DPAPI protected.
  // Temporary sign-in ends by explicit logout, idle period, absolute lifetime or server stop. A plan, upload,
  // verification or catalog refresh keeps
  // it busy: logout is refused and expiry waits until the work is over, so a publication in progress never
  // loses its sign-in or its package copy. Token refresh is done by the shared client before each call.

  const alive = (o) => Boolean(o) && !o.dead && (!o.rememberedUntil || clock() < o.rememberedUntil) && (o.remembered
    || (clock() - o.openedAt < ownerMaxMs && (o.busy > 0 || clock() - o.lastUsedAt < ownerIdleMs)));
  const isoAt = (ms) => new Date(ms).toISOString();
  const ownerDeadline = (o) => o.remembered
    ? o.rememberedUntil
    : Math.min(o.openedAt + ownerMaxMs, o.busy > 0 ? Infinity : o.lastUsedAt + ownerIdleMs);

  function armOwnerTimer(o) {
    clearTimeout(o.timer);
    o.timer = null;
    if (owner !== o || o.busy > 0) return;
    const due = ownerDeadline(o);
    o.timer = setTimeout(() => {
      o.timer = null;
      if (owner !== o || o.busy > 0) return;
      if (alive(o)) armOwnerTimer(o); else closeOwner(o).catch(() => null);
    }, Math.min(2147483647, Math.max(10, due - clock())));
    if (o.timer.unref) o.timer.unref();
  }

  async function closeOwner(o) {
    if (!o || owner !== o) return;
    owner = null;
    clearTimeout(o.timer);
    await Promise.all([...operations.keys()].map(removeOperation));
    await o.remote.signOut();
  }

  // Work on this sign-in has ended: start the idle clock again, or end the sign-in if it is no longer valid.
  function afterBusy(o) {
    if (owner !== o || o.busy > 0) return;
    o.lastUsedAt = clock();
    if (o.dead || (!o.remembered && clock() - o.openedAt >= ownerMaxMs)) { closeOwner(o).catch(() => null); return; }
    armOwnerTimer(o);
  }

  function liveOwner() {
    const o = owner;
    if (alive(o)) return o;
    if (o && o.busy === 0) closeOwner(o).catch(() => null);
    throw new PublishError(CODES.SESSION, "The cloud sign-in has ended. Sign in again.");
  }

  // Runs `fn` with the owner session, counting it as busy meanwhile. A lost Supabase session (the refresh failed)
  // ends the sign-in once the work is over and is reported as an ended sign-in, never as a password problem.
  async function useOwner(fn) {
    if (!owner) await restorePersistentOwner();
    const o = liveOwner();
    o.busy += 1;
    clearTimeout(o.timer);
    o.timer = null;
    try {
      return await fn(o);
    } catch (error) {
      throw noteAuthLoss(o, error);
    } finally {
      o.busy -= 1;
      afterBusy(o);
    }
  }

  function noteAuthLoss(o, error) {
    if (error && error.code === CODES.AUTH) {
      o.dead = true;
      return new PublishError(CODES.SESSION, "The cloud sign-in is no longer valid.");
    }
    return error;
  }

  function sessionView() {
    if (!alive(owner)) return { signedIn: false, email: null, busy: false, idleExpiresAt: null, maxExpiresAt: null, restoreUnavailable };
    const busy = owner.busy > 0;
    return {
      signedIn: true,
      email: owner.email,
      busy,
      restoreUnavailable: false,
      idleExpiresAt: busy || owner.remembered ? null : isoAt(owner.lastUsedAt + ownerIdleMs),
      maxExpiresAt: isoAt(owner.remembered ? owner.rememberedUntil : owner.openedAt + ownerMaxMs)
    };
  }

  function checkAttempts() {
    failures = failures.filter((at) => clock() - at < ATTEMPT_WINDOW_MS);
    if (failures.length >= MAX_PASSWORD_ATTEMPTS) throw new PublishError(CODES.LOCKED, "Too many failed sign-ins.");
  }

  async function restorePersistentOwner() {
    if (owner || signingOut || signingIn) return;
    if (!restorePromise) {
      const fence = loginFence;
      const logoutAtStart = logoutEpoch;
      restorePromise = (async () => {
        let cfg;
        try {
          cfg = requireConfig();
        } catch {
          return;
        }
        const session = await persistentStore.get();
        if (!session) restoreUnavailable = false;
        if (!session || fence !== loginFence || logoutAtStart !== logoutEpoch) return;
        const remote = createRemote({
          url: cfg.url,
          publishableKey: cfg.key,
          fetchImpl,
          preparedIdentity,
          persistentStore,
          now: clock
        });
        const validRememberedUntil = () => {
          const until = persistentStore.getRememberUntil();
          return Number.isFinite(until) && until > clock() ? until : null;
        };
        const discardExpiredRestore = async () => {
          await persistentStore.clear();
          await remote.signOut({ clearPersistent: false });
          restoreUnavailable = false;
        };
        remote.restoreSession(session);
        let refreshedSession;
        try {
          refreshedSession = await remote.getSession();
          if (!refreshedSession || !refreshedSession.user || !refreshedSession.user.id) {
            throw new PublishError(CODES.AUTH, "The remembered sign-in is no longer valid.");
          }
          await remote.assertOwner(refreshedSession.user.id);
        } catch (error) {
          if (fence !== loginFence || logoutAtStart !== logoutEpoch) {
            await remote.signOut({ clearPersistent: false });
            return;
          }
          if (error && error.code === CODES.NETWORK) {
            if (!validRememberedUntil()) {
              await discardExpiredRestore();
              return;
            }
            if (refreshedSession && session.user?.id && refreshedSession.user?.id === session.user.id) {
              try {
                await remote.persistVerifiedSession({ previousSession: session });
              } catch (persistenceError) {
                if (!validRememberedUntil()) {
                  await discardExpiredRestore();
                  return;
                }
                throw persistenceError;
              }
              if (!validRememberedUntil()) {
                await discardExpiredRestore();
                return;
              }
            }
            restoreUnavailable = true;
            return;
          }
          if (error && error.code !== CODES.NETWORK) {
            try {
              await remote.signOut({ clearPersistent: false });
            } finally {
              await persistentStore.clear();
              restoreUnavailable = false;
            }
            return;
          }
        }
        let rememberedUntil = validRememberedUntil();
        if (!rememberedUntil) {
          await discardExpiredRestore();
          return;
        }
        if (fence !== loginFence || logoutAtStart !== logoutEpoch || owner) {
          await remote.signOut({ clearPersistent: false });
          return;
        }
        try {
          await remote.persistVerifiedSession({ previousSession: session });
        } catch (error) {
          if (!validRememberedUntil()) {
            await discardExpiredRestore();
            return;
          }
          throw error;
        }
        if (fence !== loginFence || logoutAtStart !== logoutEpoch || owner) {
          await remote.signOut({ clearPersistent: false });
          return;
        }
        rememberedUntil = validRememberedUntil();
        if (!rememberedUntil) {
          await discardExpiredRestore();
          return;
        }
        restoreUnavailable = false;
        owner = {
          epoch: (epochs += 1),
          remote,
          target: { origin: remote.baseUrl, ownerUserId: refreshedSession.user.id },
          email: cfg.email,
          openedAt: clock(),
          lastUsedAt: clock(),
          busy: 0,
          dead: false,
          remembered: true,
          rememberedUntil,
          timer: null
        };
        armOwnerTimer(owner);
      })().finally(() => { restorePromise = null; });
    }
    await restorePromise;
  }

  // The password is used for this one sign-in and dropped. Signed in already: nothing to do.
  async function login({ password, remember = false }) {
    const cfg = requireConfig();
    if (signingOut) throw new PublishError(CODES.BUSY, "A sign-out is still in progress.");
    const fence = loginFence;
    try {
      await restorePersistentOwner();
    } catch (error) {
      if (!error || error.code !== CODES.STORAGE) throw error;
      await persistentStore.clear();
      restoreUnavailable = false;
    }
    if (fence !== loginFence || signingOut) throw new PublishError(CODES.AUTH, "Sign-in was cancelled.");
    if (alive(owner)) return sessionView();
    if (owner?.busy) throw new PublishError(CODES.BUSY, "Previous owner session is still in use.");
    if (signingIn) throw new PublishError(CODES.BUSY, "A sign-in is already in progress.");
    checkAttempts();
    signingIn = true;
    try {
      if (owner && owner.busy === 0) await closeOwner(owner);
      if (remember !== true) await persistentStore.clear();
      else if (typeof persistentStore.enable === "function") persistentStore.enable();
      const remote = createRemote({
        url: cfg.url,
        publishableKey: cfg.key,
        fetchImpl,
        preparedIdentity,
        persistentStore: remember === true ? persistentStore : null,
        now: clock
      });
      let target;
      try {
        target = await openOwnerSession({ remote, email: cfg.email, password });
      } catch (error) {
        if (error && (error.code === CODES.AUTH || error.code === CODES.NOT_OWNER)) failures.push(clock());
        throw error;
      }
      if (fence !== loginFence) {
        await remote.signOut({ clearPersistent: false });
        throw new PublishError(CODES.AUTH, "Sign-in was cancelled.");
      }
      if (remember === true) {
        try {
          await remote.persistVerifiedSession({ explicitSignIn: true });
        } catch (error) {
          await remote.signOut();
          throw error;
        }
      }
      if (fence !== loginFence) {
        await remote.signOut({ clearPersistent: false });
        throw new PublishError(CODES.AUTH, "Sign-in was cancelled.");
      }
      restoreUnavailable = false;
      owner = {
        epoch: (epochs += 1),
        remote,
        target,
        email: cfg.email,
        openedAt: clock(),
        lastUsedAt: clock(),
        busy: 0,
        dead: false,
        remembered: remember === true,
        rememberedUntil: remember === true ? persistentStore.getRememberUntil() : null,
        timer: null
      };
      armOwnerTimer(owner);
      return sessionView();
    } finally {
      signingIn = false;
    }
  }

  async function logout() {
    loginFence++;
    logoutEpoch++;
    signingOut = true;
    try {
      await restorePersistentOwner();
      if (!owner) {
        await persistentStore.clear();
        restoreUnavailable = false;
        return sessionView();
      }
      if (owner.busy > 0) throw new PublishError(CODES.BUSY, "A publication is in progress; sign out when it has finished.");
      await closeOwner(owner);
      restoreUnavailable = false;
      return sessionView();
    } finally {
      signingOut = false;
    }
  }

  const closeAll = async () => {
    loginFence++;
    if (owner) {
      const o = owner;
      owner = null;
      clearTimeout(o.timer);
      if (!o.remembered) await o.remote.signOut();
    }
    await Promise.all([...operations.keys()].map(removeOperation));
  };

  // ---- cloud status of the local episodes ---------------------------------------------------------------
  //
  // One catalog read (remote.listCatalog pages through the whole catalog and proves it is complete) per refresh,
  // compared with every local episode in memory. The last read is kept in memory only: after sign-out, expiry
  // or a failed refresh it is still shown, but marked as historical with its time, never as live truth.

  async function refreshSnapshot(o) {
    const rows = await o.remote.listCatalog();
    const texts = await o.remote.listTranscripts();
    snapshot = {
      rows: new Map(rows.map((row) => [row.id, row])),
      texts: { available: texts.available, byKey: new Map(texts.rows.map((row) => [`${row.episode_id}|${row.revision}`, row])) },
      at: clock(),
      epoch: o.epoch
    };
    snapshotError = null;
  }

  async function refreshStatuses() {
    await restorePersistentOwner();
    if (!refreshing) {
      refreshing = useOwner(refreshSnapshot)
        .catch((error) => {
          // Not being signed in is not a failed check: the status simply stays as it was (and is shown as historical).
          if (error && error.code !== CODES.SESSION) snapshotError = { code: (error && error.code) || "PUBLISH_UNEXPECTED", at: clock() };
        })
        .finally(() => { refreshing = null; });
    }
    await refreshing;
    return cloudStatus();
  }

  async function cloudStatus() {
    await restorePersistentOwner();
    const locals = await inspectEpisodes({ libraryStore, approvalStore });
    const snap = snapshot; // a refresh may replace it while the texts below are read
    const episodes = {};
    for (const local of locals) {
      if (local.status === STATUS.NOT_STUDY_READY) {
        episodes[local.id] = { state: "not_publishable", differs: [] };
      } else if (local.status === STATUS.AUDIO_MISSING) {
        const cloud = snap && snap.rows.get(local.id);
        episodes[local.id] = cloud
          ? { state: "different", differs: ["audio_unverified"] }
          : { state: "not_publishable", differs: [] };
      } else if (!snap) {
        episodes[local.id] = { state: "unknown", differs: [] };
      } else {
        const cloud = snap.rows.get(local.id);
        if (!cloud) {
          episodes[local.id] = { state: "not_published", differs: [] };
        } else {
          const entry = { id: local.id, revision: local.revision, metadata: local.metadata, audio: { bytes: local.bytes, sha256: local.sha256 } };
          const differs = rowDiffs(cloud, entry);
          // The text on the phone must be the text this recording has locally. Without the text table there is no text at all.
          if (differs.length === 0) {
            const text = await buildEntryTranscript({ libraryStore, entry });
            const stored = snap.texts.byKey.get(`${local.id}|${local.revision}`);
            if (text.state === "ready" && (!snap.texts.available || !stored || stored.body_sha256 !== text.sha256 || Boolean(stored.has_sync) !== text.hasSync)) differs.push("text");
            // A published text the library can no longer vouch for is not "published and matching".
            else if (text.state !== "ready" && stored) differs.push("text_unverified");
          }
          episodes[local.id] = { state: differs.length === 0 ? "published" : "different", differs };
        }
      }
    }
    // Judged after the slow part: the sign-in may have ended while the texts were read.
    const fresh = Boolean(snap && alive(owner) && snap.epoch === owner.epoch && !snapshotError);
    return {
      session: sessionView(),
      check: { fresh, at: snap ? isoAt(snap.at) : null, error: snapshotError ? snapshotError.code : null },
      episodes
    };
  }

  // ---- operations: one reviewed plan for one chosen episode ------------------------------------------------
  //
  // An operation owns the package copy and the saved plan of ONE episode. It is bound to that episode and to its
  // reviewed plan id, not to the sign-in, so the owner can move on to another episode without signing in again.

  async function removePackage(dir) {
    if (!dir || !isInside(uiRoot, dir)) return; // only a folder this service made
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => null);
  }

  async function removeOperation(id) {
    const op = operations.get(id);
    if (!op) return;
    operations.delete(id);
    clearTimeout(op.timer);
    await removePackage(op.packageDir);
  }

  // An idle operation (reviewed but not run, or failed and waiting for a retry) drops its package copy after a while.
  function armOperation(op) {
    clearTimeout(op.timer);
    op.timer = null;
    if (op.running || op.planning || operations.get(op.id) !== op) return;
    op.timer = setTimeout(() => { if (!op.running && !op.planning) removeOperation(op.id); }, operationTtlMs);
    if (op.timer.unref) op.timer.unref();
  }

  // `kind` ("sync" | "unpublish") keeps a publication plan and a removal plan from ever being mistaken for each other.
  function operationFor(operationId, lessonId, kind) {
    const op = operations.get(String(operationId || ""));
    if (!op || (lessonId && op.lessonId !== lessonId) || (kind && op.kind !== kind)) {
      throw new PublishError(CODES.SESSION, "This plan is no longer available. Make a new plan.");
    }
    return op;
  }

  const anyRunning = () => [...operations.values()].some((op) => op.running);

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
      // The text of the episode: what the phone will show and follow. `leavesPc` is true when text will be sent now.
      text: entry && entry.transcript && {
        action: entry.transcript.action,
        reason: entry.transcript.reason || null,
        lines: entry.transcript.lines || 0,
        hasSync: Boolean(entry.transcript.hasSync),
        sizeText: formatBytes(entry.transcript.bytes || 0),
        olderRemoved: Array.isArray(entry.transcript.superseded) ? entry.transcript.superseded.length : 0,
        leavesPc: entry.transcript.action === "new" || entry.transcript.action === "replace"
      },
      timingsNotVerified: plan.warnings.some((w) => w.kind === "timings_not_verified" || w.kind === "timings_missing"),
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

  // Needs the owner to be signed in (login). `operationId` (optional) re-plans an earlier operation of the same episode,
  // which is how a retry works. One plan at a time: overlapping requests (a second tab, a double click) are refused.
  async function plan(request) {
    if (planning) throw new PublishError(CODES.BUSY, "Another plan is being prepared.");
    planning = true;
    try {
      return await planOnce(request);
    } finally {
      planning = false;
    }
  }

  async function planOnce({ lessonId, operationId }) {
    requireLessonId(lessonId);
    const cfg = requireConfig();
    liveOwner(); // not signed in: nothing else is looked at
    const row = await inspectOne(lessonId);
    if (row.status !== STATUS.APPROVED) {
      throw new PublishError(CODES.NEEDS_APPROVAL, "This episode is not approved in its current form.");
    }
    return useOwner(async (o) => {
      if (anyRunning()) throw new PublishError(CODES.BUSY, "A publication is already running.");
      let op = operationId ? operationFor(operationId, lessonId, "sync") : null;
      const created = !op;
      if (created) {
        // One reviewed plan at a time: an earlier idle one (another episode, or a closed dialog) is dropped.
        await Promise.all([...operations.keys()].map(removeOperation));
        op = { id: crypto.randomBytes(24).toString("hex"), kind: "sync", lessonId, packageDir: null, planFile: null, planId: null, running: false, planning: false, timer: null };
        operations.set(op.id, op);
      }
      op.planning = true;
      op.planFile = null;
      op.planId = null; // an old plan can no longer be started while a new one is being made
      clearTimeout(op.timer);
      try {
        await removePackage(op.packageDir);
        op.packageDir = path.join(uiRoot, `${lessonId}-${clock()}-${crypto.randomBytes(3).toString("hex")}`);
        await exportPackage({ libraryStore, approvalStore, outDir: op.packageDir, onlyIds: [lessonId] });
        const planned = await planOperation({
          kind: "sync", remote: o.remote, email: cfg.email, session: o.target, libraryStore, approvalStore,
          packageDir: op.packageDir, planDir, now: clock
        });
        op.planFile = planned.file;
        op.planId = planned.plan.planId;
        return { operationId: op.id, ...planView(planned.plan, o.target) };
      } catch (error) {
        if (created) await removeOperation(op.id);
        throw error;
      } finally {
        op.planning = false;
        armOperation(op);
      }
    });
  }

  // ---- unpublish plan (read-only on the cloud): ONE episode, the CLI's own `unpublish` plan -------------------------

  function removalView(plan, target, local) {
    const entry = plan.entries[0] || null;
    const currentPath = entry && entry.revision ? objectPathOf(entry.id, entry.revision) : null;
    const objects = entry ? entry.objects : [];
    const known = objects.filter((object) => Number.isFinite(object.size));
    const bytes = known.reduce((sum, object) => sum + object.size, 0);
    const emptiesCatalog = [...plan.blockers, ...plan.warnings].some((item) => item.kind === "empties_catalog");
    return {
      planId: plan.planId,
      destination: new URL(target.origin).host,
      id: local.id,
      title: (entry && entry.title) || local.record.title,
      revision: entry ? entry.revision : null,
      hasCatalogRow: Boolean(entry && entry.deleteRow),
      textCount: entry ? entry.textRevisions.length : 0,
      audio: {
        total: objects.length,
        current: objects.filter((object) => object.path === currentPath).length,
        old: objects.filter((object) => object.path !== currentPath).length,
        bytes,
        sizeText: formatBytes(bytes),
        sizeKnown: known.length === objects.length,
        // Exactly what would be removed, by name: after an interrupted removal the catalog row is gone and only these say what is left.
        files: objects.slice(0, MAX_LISTED_FILES).map((object) => ({
          name: path.posix.basename(object.path),
          sizeText: Number.isFinite(object.size) ? formatBytes(object.size) : null,
          current: object.path === currentPath
        }))
      },
      emptiesCatalog,
      allowEmptyCatalog: Boolean(plan.request.allowEmptyCatalog),
      blockers: plan.blockers.map((b) => ({ kind: b.kind, detail: String(b.detail).slice(0, 300) })),
      nothingToDo: plan.entries.length === 0
    };
  }

  // Needs the owner to be signed in. `operationId` (optional) re-plans an earlier removal of the same episode, which is
  // how a retry after a failure or a stale plan works. `allowEmptyCatalog` is the owner's separate, explicit choice to
  // remove the LAST published episode; it is never assumed. The local episode must exist and is only read.
  // It does not depend on the episode's cloud status: an episode with no catalog row ("not published") may still have
  // audio left by an interrupted removal, and this same plan is how the screen checks for it and resumes (a server
  // restart loses nothing, because the plan is made from the live cloud each time).
  async function planUnpublish(request) {
    if (planning) throw new PublishError(CODES.BUSY, "Another plan is being prepared.");
    planning = true;
    try {
      return await planUnpublishOnce(request);
    } finally {
      planning = false;
    }
  }

  async function planUnpublishOnce({ lessonId, operationId, allowEmptyCatalog }) {
    requireLessonId(lessonId);
    const cfg = requireConfig();
    liveOwner();
    const local = await inspectOne(lessonId);
    if (local.status === STATUS.NOT_STUDY_READY) throw new PublishError(CODES.USAGE, "A test recording is never in the cloud.");
    return useOwner(async (o) => {
      if (anyRunning()) throw new PublishError(CODES.BUSY, "A publication is already running.");
      let op = operationId ? operationFor(operationId, lessonId, "unpublish") : null;
      const created = !op;
      if (created) {
        await Promise.all([...operations.keys()].map(removeOperation));
        op = { id: crypto.randomBytes(24).toString("hex"), kind: "unpublish", lessonId, packageDir: null, planFile: null, planId: null, running: false, planning: false, timer: null };
        operations.set(op.id, op);
      }
      op.planning = true;
      op.planFile = null;
      op.planId = null;
      clearTimeout(op.timer);
      try {
        const planned = await planOperation({
          kind: "unpublish", remote: o.remote, email: cfg.email, session: o.target, libraryStore, approvalStore,
          ids: [lessonId], allowEmptyCatalog: allowEmptyCatalog === true, planDir, now: clock
        });
        // Fail closed: the plan must name exactly the chosen episode and nothing else.
        const { plan: made } = planned;
        if (made.operation !== "unpublish" || made.request.ids.length !== 1 || made.request.ids[0] !== lessonId || made.entries.some((e) => e.id !== lessonId)) {
          throw new PublishError(CODES.BLOCKED, "The removal plan does not name exactly the chosen episode.");
        }
        op.planFile = planned.file;
        op.planId = made.planId;
        return { operationId: op.id, ...removalView(made, o.target, local) };
      } catch (error) {
        if (created) await removeOperation(op.id);
        throw error;
      } finally {
        op.planning = false;
        armOperation(op);
      }
    });
  }

  // ---- apply / verify / unpublish (the only things that can change the cloud, and only for a reviewed plan) -----

  const confirmedRemoval = (typed) => String(typed || "").trim().toUpperCase() === REMOVE_CONFIRMATION;

  function startJob({ operationId, planId, kind, confirmation }) {
    const o = liveOwner();
    const op = operationFor(operationId);
    if (!["apply", "verify", "unpublish"].includes(kind)) throw new PublishError(CODES.USAGE, "Unknown operation.");
    if ((kind === "unpublish") !== (op.kind === "unpublish")) throw new PublishError(CODES.USAGE, "This plan is not for that operation.");
    if (op.running || op.planning || planning || anyRunning()) throw new PublishError(CODES.BUSY, "A publication or plan is already in progress.");
    if (!op.planId || planId !== op.planId) {
      throw new PublishError(CODES.STALE_PLAN, "This is not the plan that was reviewed.");
    }
    if (kind === "unpublish" && !confirmedRemoval(confirmation)) {
      throw new PublishError(CODES.NOT_CONFIRMED, "The removal was not confirmed.");
    }
    const cfg = requireConfig();
    op.running = true;
    clearTimeout(op.timer);
    o.busy += 1; // the sign-in cannot end, and logout is refused, until this job has finished
    clearTimeout(o.timer);
    o.timer = null;
    const job = { id: crypto.randomBytes(12).toString("hex"), operationId: op.id, kind, state: "running", steps: [], result: null, error: null };
    jobs.set(job.id, job);

    const common = { remote: o.remote, email: cfg.email, session: o.target, libraryStore, approvalStore, packageDir: op.packageDir, now: clock };
    (async () => {
      // The final state is published only after the sign-in and the operation have been released (see `finally`), so a
      // client that sees "done" or "error" can immediately log out, switch episode or retry.
      let outcome = "error";
      try {
        const logStep = (line) => {
          const hit = STEP_PATTERNS.find(([pattern]) => pattern.test(String(line)));
          if (hit) job.steps.push(hit[1]);
        };
        // The cloud has just been read and possibly changed: the status of every episode is refreshed from the live catalog.
        const rereadCatalog = () => refreshSnapshot(o).catch((error) => { snapshotError = { code: (error && error.code) || "PUBLISH_UNEXPECTED", at: clock() }; });
        if (kind === "unpublish") {
          // The CLI's own apply: it re-plans from the live cloud, refuses a plan that is no longer identical to the reviewed
          // one, and removes the catalog row first. The typed confirmation was checked before this job started.
          const applied = await applyPlanFile({ ...common, planFile: op.planFile, confirm: async () => planId, log: logStep });
          // Read the cloud again: the episode must have no catalog row and no stored audio left.
          const after = await computeUnpublishPlan({ ids: [op.lessonId], allowEmptyCatalog: true, remote: o.remote, target: { origin: o.remote.baseUrl, ownerUserId: o.target.ownerUserId } });
          const gone = after.plan.entries.length === 0;
          if (gone) job.steps.push("final_check");
          job.result = {
            removed: applied.applied, nothingToDo: !applied.applied, verified: gone,
            rowsRemoved: applied.result ? applied.result.rowsRemoved.length : 0,
            objectsRemoved: applied.result ? applied.result.objectsRemoved.length : 0
          };
          await rereadCatalog();
          if (gone) await removeOperation(op.id);
        } else {
          if (kind === "apply") {
            const applied = await applyPlanFile({
              ...common, planFile: op.planFile,
              // The owner's explicit click carried exactly the plan id that was shown: that is the typed confirmation.
              confirm: async () => planId,
              log: logStep
            });
            job.result = {
              applied: applied.applied, nothingToDo: !applied.applied,
              textPublished: applied.result ? applied.result.textPublished.length + applied.result.textUpdated.length : 0
            };
          }
          const audit = await verifyRemote(common);
          job.steps.push("final_check");
          job.result = { ...(job.result || { applied: false, nothingToDo: false }), verified: audit.problems.length === 0 && audit.checked.length > 0, checked: audit.checked.length, problems: audit.problems.slice(0, 5) };
          await rereadCatalog();
          if (job.result.verified && kind === "apply") await removeOperation(op.id);
        }
        outcome = "done";
      } catch (error) {
        const lost = noteAuthLoss(o, error);
        // The cloud may have been changed before the failure: re-read it, or else mark the old status as no longer live.
        if (!(lost && lost.code === CODES.SESSION)) {
          await refreshSnapshot(o).catch((refreshError) => { snapshotError = { code: (refreshError && refreshError.code) || "PUBLISH_UNEXPECTED", at: clock() }; });
        }
        job.error = { code: (lost && lost.code) || "PUBLISH_UNEXPECTED", detail: String((lost && lost.message) || "").slice(0, 400) };
      } finally {
        op.running = false;
        armOperation(op); // a failed job keeps its operation for a retry, subject to the normal idle timeout
        o.busy -= 1;
        afterBusy(o);
        job.state = outcome;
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

  // Ends one idle operation (closing the dialog) and removes its package copy. Refused while it is planning or running.
  async function cancel(operationId) {
    const op = operations.get(String(operationId || ""));
    if (op && (op.running || op.planning)) throw new PublishError(CODES.BUSY, "A publication is in progress and cannot be cancelled.");
    await removeOperation(String(operationId || ""));
  }

  function commitCloudLibraryOperation(operation, readFile) {
    return useOwner((o) => o.remote.commitCloudLibraryOperation(operation, readFile));
  }

  function reconcileCloudLibraryOperation(operation) {
    return cloudRead("reconcileCloudLibraryOperation", operation);
  }

  function readCloudLibraryActive(episodeId, binding) {
    return cloudRead("readCloudLibraryCatalogActive", episodeId, binding);
  }

  // Reads (including the background worker's consent/status checks) must not extend idle expiry.
  async function cloudRead(method, ...args) {
    if (!owner) await restorePersistentOwner();
    const o = liveOwner();
    let result;
    try {
      result = await o.remote[method](...args);
    } catch (error) {
      if (error && error.code === CODES.AUTH) {
        o.dead = true;
        closeOwner(o).catch(() => null);
      }
      throw noteAuthLoss(o, error);
    }
    if (o !== liveOwner()) throw new PublishError(CODES.SESSION, "Owner session changed.");
    if (method === "getCloudLibraryIdentity") return { ...result,
      expiresAt: Math.min(result.expiresAt, ownerDeadline(o)) };
    return result;
  }
  function acceptCloudLibraryConsent(categories, binding) {
    return useOwner((o) => o.remote.acceptCloudLibraryConsent(categories, binding));
  }
  function revokeCloudLibraryConsent(binding) {
    return useOwner((o) => o.remote.revokeCloudLibraryConsent(binding));
  }

  return { describeConfig, episodeStatus, approve, login, logout, session: sessionView, cloudStatus, refreshStatuses, plan, planUnpublish, startJob, job, cancel, closeAll,
    commitCloudLibraryOperation, reconcileCloudLibraryOperation, readCloudLibraryActive, acceptCloudLibraryConsent, revokeCloudLibraryConsent,
    getCloudLibraryIdentity: (...args) => cloudRead("getCloudLibraryIdentity", ...args),
    readCloudLibraryConsent: (...args) => cloudRead("readCloudLibraryConsent", ...args),
    readCloudLibraryCatalogPointer: (...args) => cloudRead("readCloudLibraryCatalogPointer", ...args),
    listCloudLibraryCatalog: () => cloudRead("listCloudLibraryCatalog"),
    readCloudLibraryRevision: (...args) => cloudRead("readCloudLibraryRevision", ...args),
    readCloudLibraryPackage: (...args) => cloudRead("readCloudLibraryPackage", ...args),
    rollbackCloudLibraryOperation: op => useOwner(o => o.remote.rollbackCloudLibraryOperation(op)),
    STATUS, UUID_PATTERN
  };
}

module.exports = { createPublishService, readConfig, DEFAULT_LISTENER_URL, OWNER_IDLE_MS, OWNER_MAX_MS, REMOVE_CONFIRMATION };
