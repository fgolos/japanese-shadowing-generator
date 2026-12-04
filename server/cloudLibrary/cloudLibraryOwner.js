"use strict";

const { createRemote } = require("./cloudLibraryRemote");
const { CODES, CloudLibraryError } = require("./cloudLibraryCommon");
const { createBrowserSessionStore } = require("./cloudLibraryBrowserSession");

const OWNER_IDLE_MS = 30 * 60 * 1000;
const OWNER_MAX_MS = 8 * 60 * 60 * 1000;
const MAX_PASSWORD_ATTEMPTS = 5;
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;

function readConfig(env) {
  const url = String((env && env.SUPABASE_URL) || "").trim();
  const key = String((env && env.SUPABASE_PUBLISHABLE_KEY) || "").trim();
  const email = String((env && env.CLOUD_LIBRARY_OWNER_EMAIL) || "").trim();
  const missing = [["SUPABASE_URL", url], ["SUPABASE_PUBLISHABLE_KEY", key], ["CLOUD_LIBRARY_OWNER_EMAIL", email]]
    .filter(([, value]) => !value).map(([name]) => name);
  return { url, key, email, missing };
}

async function openOwnerSession({ remote, email, password }) {
  if (typeof email !== "string" || !email.includes("@")) {
    throw new CloudLibraryError(CODES.CONFIG, "Set CLOUD_LIBRARY_OWNER_EMAIL to the owner's e-mail address.");
  }
  if (typeof password !== "string" || password.length === 0) {
    throw new CloudLibraryError(CODES.AUTH, "No password was entered.");
  }
  try {
    const { userId } = await remote.signIn(email, password);
    await remote.assertOwner(userId);
    return { origin: remote.baseUrl, ownerUserId: userId };
  } catch (error) {
    await remote.signOut({ clearPersistent: false });
    throw error;
  }
}

function createCloudLibraryOwnerService({
  env,
  fetchImpl,
  now,
  preparedIdentity,
  ownerIdleMs = OWNER_IDLE_MS,
  ownerMaxMs = OWNER_MAX_MS,
  persistentStore: injectedPersistentStore
}) {
  const clock = typeof now === "function" ? now : () => Date.now();
  const cfgForStore = readConfig(env);
  const persistentStore = injectedPersistentStore || createBrowserSessionStore({
    projectUrl: cfgForStore.url,
    ownerEmail: cfgForStore.email,
    now: clock
  });
  let owner = null;
  let signingIn = false;
  let loginFence = 0;
  let epochs = 0;
  let failures = [];
  let restorePromise = null;
  let logoutEpoch = 0;
  let signingOut = false;
  let restoreUnavailable = false;
  let revocationUnconfirmed = false;
  let pendingSignOut = null;

  const config = () => readConfig(env);

  function describeConfig() {
    const cfg = config();
    let host = null;
    let problem = null;
    if (cfg.missing.length === 0) {
      try {
        createRemote({ url: cfg.url, publishableKey: cfg.key, fetchImpl, preparedIdentity });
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
      destinationHost: host
    };
  }

  function requireConfig() {
    const cfg = config();
    if (cfg.missing.length > 0) throw new CloudLibraryError(CODES.CONFIG, `Missing settings: ${cfg.missing.join(", ")}.`);
    return cfg;
  }

  const alive = (session) => Boolean(session) && !session.dead && (!session.rememberedUntil || clock() < session.rememberedUntil) &&
    (session.remembered || (clock() - session.openedAt < ownerMaxMs &&
      (session.busy > 0 || clock() - session.lastUsedAt < ownerIdleMs)));
  const isoAt = (ms) => new Date(ms).toISOString();
  const ownerDeadline = (session) => session.remembered
    ? session.rememberedUntil
    : Math.min(session.openedAt + ownerMaxMs, session.busy > 0 ? Infinity : session.lastUsedAt + ownerIdleMs);

  function armOwnerTimer(session) {
    clearTimeout(session.timer);
    session.timer = null;
    if (owner !== session || session.busy > 0) return;
    const due = ownerDeadline(session);
    session.timer = setTimeout(() => {
      session.timer = null;
      if (owner !== session || session.busy > 0) return;
      if (alive(session)) armOwnerTimer(session); else closeOwner(session).catch(() => null);
    }, Math.min(2147483647, Math.max(10, due - clock())));
    if (session.timer.unref) session.timer.unref();
  }

  async function closeOwner(session) {
    if (!session || owner !== session) return;
    owner = null;
    clearTimeout(session.timer);
    pendingSignOut = session.remote.signOut();
    try {
      await pendingSignOut;
    } catch (error) {
      if ([CODES.REMOTE_SIGNOUT, CODES.LOGOUT_INCOMPLETE].includes(error?.code)) revocationUnconfirmed = true;
      throw error;
    } finally {
      pendingSignOut = null;
    }
  }

  function afterBusy(session) {
    if (owner !== session || session.busy > 0) return;
    session.lastUsedAt = clock();
    if (session.dead || (!session.remembered && clock() - session.openedAt >= ownerMaxMs)) {
      closeOwner(session).catch(() => null);
      return;
    }
    armOwnerTimer(session);
  }

  function liveOwner() {
    const session = owner;
    if (alive(session)) return session;
    if (session && session.busy === 0) closeOwner(session).catch(() => null);
    throw new CloudLibraryError(CODES.SESSION, "The cloud sign-in has ended. Sign in again.");
  }

  function noteAuthLoss(session, error) {
    if (error && error.code === CODES.AUTH) {
      session.dead = true;
      return new CloudLibraryError(CODES.SESSION, "The cloud sign-in is no longer valid.");
    }
    return error;
  }

  async function useOwner(work) {
    if (!owner) await restorePersistentOwner();
    const session = liveOwner();
    session.busy += 1;
    clearTimeout(session.timer);
    session.timer = null;
    try {
      return await work(session);
    } catch (error) {
      throw noteAuthLoss(session, error);
    } finally {
      session.busy -= 1;
      afterBusy(session);
    }
  }

  function sessionView() {
    if (!alive(owner)) return {
      signedIn: false, email: null, busy: false, idleExpiresAt: null, maxExpiresAt: null, restoreUnavailable
    };
    const busy = owner.busy > 0;
    return {
      signedIn: true,
      email: owner.email,
      busy,
      restoreUnavailable: false,
      accessExpiresAt: owner.remembered ? owner.remote.accessExpiresAt() : null,
      idleExpiresAt: busy || owner.remembered ? null : isoAt(owner.lastUsedAt + ownerIdleMs),
      maxExpiresAt: isoAt(owner.remembered ? owner.rememberedUntil : owner.openedAt + ownerMaxMs)
    };
  }

  function checkAttempts() {
    failures = failures.filter((at) => clock() - at < ATTEMPT_WINDOW_MS);
    if (failures.length >= MAX_PASSWORD_ATTEMPTS) throw new CloudLibraryError(CODES.LOCKED, "Too many failed sign-ins.");
  }

  async function restorePersistentOwner() {
    if (owner || signingOut || signingIn || (persistentStore.canRestore && !persistentStore.canRestore())) return;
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
          url: cfg.url, publishableKey: cfg.key, fetchImpl, preparedIdentity, persistentStore, now: clock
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
            throw new CloudLibraryError(CODES.AUTH, "The remembered sign-in is no longer valid.");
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
        } catch (persistenceError) {
          if (!validRememberedUntil()) {
            await discardExpiredRestore();
            return;
          }
          throw persistenceError;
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
          epoch: (epochs += 1), remote, email: cfg.email, openedAt: clock(), lastUsedAt: clock(),
          busy: 0, dead: false, remembered: true, rememberedUntil, timer: null
        };
        armOwnerTimer(owner);
      })().finally(() => { restorePromise = null; });
    }
    await restorePromise;
  }

  async function login({ password, remember = true }) {
    const cfg = requireConfig();
    if (signingOut || pendingSignOut) throw new CloudLibraryError(CODES.BUSY, "A sign-out is still in progress.");
    const fence = loginFence;
    try {
      await restorePersistentOwner();
    } catch (error) {
      if (!error || error.code !== CODES.STORAGE) throw error;
      await persistentStore.clear();
      restoreUnavailable = false;
    }
    if (fence !== loginFence || signingOut) throw new CloudLibraryError(CODES.AUTH, "Sign-in was cancelled.");
    if (alive(owner)) return sessionView();
    if (owner?.busy) throw new CloudLibraryError(CODES.BUSY, "Previous owner session is still in use.");
    if (signingIn) throw new CloudLibraryError(CODES.BUSY, "A sign-in is already in progress.");
    checkAttempts();
    signingIn = true;
    try {
      if (owner && owner.busy === 0) await closeOwner(owner);
      if (remember !== true) await persistentStore.clear();
      else if (typeof persistentStore.enable === "function") persistentStore.enable();
      const remote = createRemote({
        url: cfg.url, publishableKey: cfg.key, fetchImpl, preparedIdentity,
        persistentStore: remember === true ? persistentStore : null, now: clock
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
        throw new CloudLibraryError(CODES.AUTH, "Sign-in was cancelled.");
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
        throw new CloudLibraryError(CODES.AUTH, "Sign-in was cancelled.");
      }
      restoreUnavailable = false;
      owner = {
        epoch: (epochs += 1), remote, email: cfg.email, openedAt: clock(), lastUsedAt: clock(),
        busy: 0, dead: false, remembered: remember === true,
        rememberedUntil: remember === true ? persistentStore.getRememberUntil() : null, timer: null
      };
      revocationUnconfirmed = false;
      armOwnerTimer(owner);
      return sessionView();
    } finally {
      signingIn = false;
    }
  }

  async function logout() {
    if (signingOut || signingIn) throw new CloudLibraryError(CODES.BUSY, "An account operation is still in progress.");
    loginFence += 1;
    logoutEpoch += 1;
    signingOut = true;
    try {
      if (pendingSignOut) await pendingSignOut;
      if (!owner) {
        // A restart may leave only the browser refresh token. Revoke it
        // without restoring a live owner or enabling cloud work during logout.
        let remoteError = revocationUnconfirmed;
        try {
          if (restorePromise) await restorePromise;
          const saved = await persistentStore.get();
          if (saved) {
            const cfg = requireConfig();
            const remote = createRemote({
              url: cfg.url, publishableKey: cfg.key, fetchImpl, preparedIdentity, persistentStore, now: clock
            });
            remote.restoreSession(saved);
            try {
              await remote.getSession();
            } catch (error) {
              if (error?.code !== CODES.AUTH) throw error;
            }
            await remote.signOut({ clearPersistent: false });
            remoteError = false;
          }
        } catch { remoteError = true; }
        try {
          await persistentStore.clear();
        } catch {
          throw new CloudLibraryError(remoteError ? CODES.LOGOUT_INCOMPLETE : CODES.STORAGE, "The remembered browser sign-in could not be cleared.");
        } finally { restoreUnavailable = false; }
        if (remoteError) throw new CloudLibraryError(CODES.REMOTE_SIGNOUT, "Local sign-in ended, but Supabase did not confirm remote sign-out.");
        revocationUnconfirmed = false;
        return sessionView();
      }
      if (owner.busy > 0) throw new CloudLibraryError(CODES.BUSY, "A cloud library operation is in progress; sign out when it has finished.");
      await closeOwner(owner);
      revocationUnconfirmed = false;
      restoreUnavailable = false;
      return sessionView();
    } catch (error) {
      // Do not retain credentials solely to retry an unconfirmed remote logout.
      // Repeating the request in this process must not turn uncertainty into success.
      if ([CODES.REMOTE_SIGNOUT, CODES.LOGOUT_INCOMPLETE].includes(error?.code)) revocationUnconfirmed = true;
      throw error;
    } finally {
      signingOut = false;
    }
  }

  async function refreshStatuses() {
    await restorePersistentOwner();
    if (!alive(owner)) return { catalogVerified: false, checkedAt: isoAt(clock()) };
    const rows = await useOwner((session) => session.remote.listCloudLibraryCatalog());
    return { catalogVerified: true, catalogCount: rows.length, checkedAt: isoAt(clock()) };
  }

  async function closeAll() {
    loginFence += 1;
    if (owner) {
      const session = owner;
      owner = null;
      clearTimeout(session.timer);
      if (!session.remembered) await session.remote.signOut();
    }
  }

  async function cloudRead(method, ...args) {
    return useOwner(async (session) => {
      const result = await session.remote[method](...args);
      if (method === "getCloudLibraryIdentity") {
        return { ...result, expiresAt: Math.min(result.expiresAt, ownerDeadline(session)) };
      }
      return result;
    });
  }

  return {
    describeConfig,
    withBrowserSession: (req, res, work) => persistentStore.withBrowserSession ? persistentStore.withBrowserSession(req, res, work) : work(),
    login: (password, remember = true) => login({ password, remember }),
    logout,
    session: sessionView,
    refreshStatuses,
    closeAll,
    commitCloudLibraryOperation: (operation, readFile) => useOwner((session) => session.remote.commitCloudLibraryOperation(operation, readFile)),
    reconcileCloudLibraryOperation: (...args) => cloudRead("reconcileCloudLibraryOperation", ...args),
    readCloudLibraryActive: (...args) => cloudRead("readCloudLibraryCatalogActive", ...args),
    acceptCloudLibraryConsent: (categories, binding) => useOwner((session) => session.remote.acceptCloudLibraryConsent(categories, binding)),
    revokeCloudLibraryConsent: (binding) => useOwner((session) => session.remote.revokeCloudLibraryConsent(binding)),
    getCloudLibraryIdentity: (...args) => cloudRead("getCloudLibraryIdentity", ...args),
    readCloudLibraryConsent: (...args) => cloudRead("readCloudLibraryConsent", ...args),
    readCloudLibraryCatalogPointer: (...args) => cloudRead("readCloudLibraryCatalogPointer", ...args),
    listCloudLibraryCatalog: () => cloudRead("listCloudLibraryCatalog"),
    readCloudLibraryRevision: (...args) => cloudRead("readCloudLibraryRevision", ...args),
    readCloudLibraryPackage: (...args) => cloudRead("readCloudLibraryPackage", ...args),
    rollbackCloudLibraryOperation: (operation) => useOwner((session) => session.remote.rollbackCloudLibraryOperation(operation))
  };
}

module.exports = { createCloudLibraryOwnerService, readConfig, OWNER_IDLE_MS, OWNER_MAX_MS };
