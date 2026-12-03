"use strict";

// A deliberately tiny Supabase client for the private iPhone listener: e-mail/password
// sign-in, the owner's catalog read and one signed audio URL, over plain fetch. No third-party
// code runs in the page, so there is nothing to pin, bundle or audit besides this file.
//
// It holds ONLY the publishable key. Keys that would bypass row-level security are refused on
// sight, so pasting the wrong key into the config can never silently put it in a browser.
// `fetchImpl` and `store` are injectable so the tests (and the publisher) need no browser.

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.SupabaseLite = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  const BUCKET = "listening-audio";
  const DEFAULT_SIGN_SECONDS = 600; // one listening session; the player signs again on an error
  const MAX_SIGN_SECONDS = 3600;
  const REFRESH_MARGIN_SECONDS = 30;
  const CATALOG_COLUMNS = [
    "id", "revision", "title", "goal", "intent", "lesson_number", "current_topic_ids", "review_topic_ids",
    "requested_topic_ids", "coverage_basis", "coverage_verified", "duration_sec", "created_at", "audio_path", "audio_bytes"
  ];

  class SupabaseError extends Error {
    constructor(message, status, code) {
      super(message);
      this.name = "SupabaseError";
      this.status = status || 0;
      this.code = code || "";
    }
  }

  function isTransientSessionError(error) {
    if (!error) return false;
    const status = Number(error.status) || 0;
    return error.code === "network" || error.code === "refresh_lock"
      || status === 408 || status === 429 || (status >= 500 && status <= 599);
  }

  function decodeJwtRole(token) {
    try {
      const payload = String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      const json = typeof atob === "function" ? atob(payload) : Buffer.from(payload, "base64").toString("utf8");
      return JSON.parse(json).role || null;
    } catch {
      return null;
    }
  }

  // Throws unless the key is one that is meant for browsers: the new publishable format, or a
  // legacy "anon" JWT. Secret keys and service-role JWTs bypass RLS and must never reach a page.
  function assertPublishableKey(key) {
    const text = String(key || "").trim();
    if (!text) throw new SupabaseError("Не задан публичный (publishable) ключ.", 0, "no_key");
    if (/^sb_secret_/i.test(text)) throw new SupabaseError("Это секретный ключ. В браузере допустим только публичный (publishable) ключ.", 0, "secret_key");
    if (/^sb_publishable_/i.test(text)) return text;
    const role = decodeJwtRole(text);
    if (role === "anon") return text;
    if (role === "service_role") throw new SupabaseError("Это ключ service_role. В браузере допустим только публичный ключ.", 0, "secret_key");
    throw new SupabaseError("Ключ не похож на публичный ключ Supabase (sb_publishable_... или anon).", 0, "unknown_key");
  }

  // https only, except a loopback host (a local test server). Returns the URL without a trailing slash.
  function normalizeProjectUrl(value) {
    let url;
    try {
      url = new URL(String(value || "").trim());
    } catch {
      throw new SupabaseError("Адрес проекта Supabase задан неверно.", 0, "bad_url");
    }
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) {
      throw new SupabaseError("Адрес проекта должен начинаться с https://.", 0, "bad_url");
    }
    if (url.username || url.password || url.search || url.hash) throw new SupabaseError("Адрес проекта не должен содержать учётные данные или параметры.", 0, "bad_url");
    return url.origin;
  }

  const encodePath = (path) => String(path).split("/").map(encodeURIComponent).join("/");

  // ---- password recovery (the documented e-mail flow: implicit, client-only) -------------------
  // Supabase e-mails a link; opening it verifies the one-time token on Supabase's side and redirects
  // the browser to the allow-listed redirect URL with the session in the URL FRAGMENT
  // (#access_token=...&type=recovery). Fragments are never sent to a server, and the page removes
  // it from the address bar as its first action.
  const RECOVERY_PATH = "/reset-password.html";
  const MIN_PASSWORD_LENGTH = 12;
  const MAX_PASSWORD_BYTES = 72; // bcrypt's limit
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // Where the e-mail link may send the browser: this app's own reset page, over https (or loopback
  // http for a local test), with nothing else attached. Never built from user input.
  function assertRecoveryRedirect(value) {
    let url;
    try {
      url = new URL(String(value));
    } catch {
      throw new SupabaseError("Адрес возврата задан неверно.", 0, "bad_redirect");
    }
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    const schemeOk = url.protocol === "https:" || (loopback && url.protocol === "http:");
    if (!schemeOk || url.username || url.password || url.search || url.hash || url.pathname !== RECOVERY_PATH) {
      throw new SupabaseError("Адрес возврата не разрешён.", 0, "bad_redirect");
    }
    return url.origin + url.pathname;
  }

  const recoveryRedirectUrl = (origin) => assertRecoveryRedirect(`${origin}${RECOVERY_PATH}`);

  function decodeJwtPayload(token) {
    try {
      const parts = String(token).split(".");
      if (parts.length !== 3 || !parts.every((p) => /^[A-Za-z0-9_-]+$/.test(p))) return null;
      const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      const json = typeof atob === "function" ? atob(payload) : Buffer.from(payload, "base64").toString("binary");
      const data = JSON.parse(json);
      return data && typeof data === "object" ? data : null;
    } catch {
      return null;
    }
  }

  // Reads the recovery session from the URL fragment. Pure: returns { ok: true, accessToken, userId }
  // or { ok: false, reason } with reason "missing" | "expired" | "invalid". The refresh token is
  // deliberately dropped here: it is not needed to change the password and must not be kept.
  // `projectOrigin` (optional) pins the token's issuer, so a link from another project is refused.
  function parseRecoveryFragment(hash, search, nowMs, projectOrigin) {
    const fragment = String(hash || "").replace(/^#/, "");
    const query = String(search || "").replace(/^\?/, "");
    if (!fragment) return { ok: false, reason: query ? "invalid" : "missing" };
    let params;
    try {
      params = new URLSearchParams(fragment);
    } catch {
      return { ok: false, reason: "invalid" };
    }
    if (params.has("error") || params.has("error_code") || params.has("error_description")) {
      return { ok: false, reason: params.get("error_code") === "otp_expired" ? "expired" : "invalid" };
    }
    if (query || params.getAll("access_token").length !== 1 || params.getAll("type").length !== 1) return { ok: false, reason: "invalid" };
    if (params.get("type") !== "recovery" || String(params.get("token_type") || "").toLowerCase() !== "bearer") return { ok: false, reason: "invalid" };
    const accessToken = params.get("access_token");
    const claims = decodeJwtPayload(accessToken);
    if (!claims || typeof claims.sub !== "string" || !UUID.test(claims.sub) || claims.role !== "authenticated") return { ok: false, reason: "invalid" };
    if (projectOrigin && claims.iss !== `${projectOrigin}/auth/v1`) return { ok: false, reason: "invalid" };
    if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) return { ok: false, reason: "invalid" };
    if (claims.exp * 1000 <= nowMs) return { ok: false, reason: "expired" };
    return { ok: true, accessToken, userId: claims.sub };
  }

  // null when acceptable, otherwise "short" | "long" | "mismatch". Nothing about the password is returned.
  function passwordProblem(password, confirmation) {
    const text = String(password == null ? "" : password);
    if (text.length < MIN_PASSWORD_LENGTH) return "short";
    const bytes = typeof TextEncoder === "function" ? new TextEncoder().encode(text).length : text.length;
    if (bytes > MAX_PASSWORD_BYTES) return "long";
    if (text !== String(confirmation == null ? "" : confirmation)) return "mismatch";
    return null;
  }

  // Server answers reduced to a fixed vocabulary; the pages show their own text, never the server's.
  function recoveryRequestFailure(error) {
    const code = String(error && error.code || "");
    if ((error && error.status) === 429 || /rate_limit/.test(code)) return "rate_limited";
    if (error && error.code === "network") return "network";
    return "unavailable";
  }

  function passwordUpdateFailure(error) {
    const code = String(error && error.code || "");
    const status = error && error.status;
    if (code === "same_password") return "same_password";
    if (code === "weak_password") return "weak_password";
    if (status === 401 || status === 403) return "expired";
    if (status === 429 || /rate_limit/.test(code)) return "rate_limited";
    return "other";
  }

  function createClient({ url, publishableKey, fetchImpl, store, now, withRefreshLock, cloudLibraryEnabled = false, cloudLibraryCutoverApproved = false }) {
    if (typeof cloudLibraryCutoverApproved !== "boolean") throw new SupabaseError("Некорректный режим библиотеки.", 0, "bad_config");
    const base = normalizeProjectUrl(url);
    const key = assertPublishableKey(publishableKey);
    const doFetch = fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!doFetch) throw new SupabaseError("fetch недоступен.", 0, "no_fetch");
    const clock = now || (() => Date.now());
    const memory = { value: null };
    let cloudAudioPaths = new Set();
    let refreshInFlight = null;
    let sessionEpoch = 0;
    let lastRotatedFrom = null;
    let lastRotatedSession = null;
    let lastRevokedFrom = null;
    const sessionStore = store || { get: () => memory.value, set: (v) => { memory.value = v; }, clear: () => { memory.value = null; } };
    const refreshLock = typeof withRefreshLock === "function" ? withRefreshLock : async (work) => work();

    async function request(method, path, { token, body, headers } = {}) {
      // The publishable key goes in `apikey` only; it is not a JWT, so it is never sent as a bearer token.
      const finalHeaders = { apikey: key, ...(headers || {}) };
      if (token) finalHeaders.Authorization = `Bearer ${token}`;
      if (body !== undefined) finalHeaders["Content-Type"] = "application/json";
      let response;
      try {
        response = await doFetch(`${base}${path}`, { method, headers: finalHeaders, body: body === undefined ? undefined : JSON.stringify(body) });
      } catch {
        throw new SupabaseError("Нет связи с Supabase.", 0, "network");
      }
      let payload = null;
      const text = await response.text();
      if (text) {
        try { payload = JSON.parse(text); } catch { payload = null; }
      }
      if (!response.ok) {
        const message = payload && (payload.msg || payload.message || payload.error_description || payload.error) || `Ошибка ${response.status}`;
        throw new SupabaseError(String(message), response.status, payload && (payload.error_code || payload.code) || "");
      }
      return payload;
    }

    function toSession(payload) {
      if (!payload || !payload.access_token || !payload.refresh_token) throw new SupabaseError("Неожиданный ответ сервера входа.", 0, "bad_session");
      const expiresAt = payload.expires_at || Math.floor(clock() / 1000) + (Number(payload.expires_in) || 3600);
      return { access_token: payload.access_token, refresh_token: payload.refresh_token, expires_at: expiresAt, user: payload.user ? { id: payload.user.id, email: payload.user.email } : null };
    }

    async function revokeRotatedSession(session, sourceRefreshToken) {
      await request("POST", "/auth/v1/logout?scope=local", { token: session.access_token });
      if (session.remembered && typeof sessionStore.markSignOutRevoked === "function") {
        await sessionStore.markSignOutRevoked(session);
      }
      lastRevokedFrom = sourceRefreshToken;
    }

    async function signIn(email, password) {
      const payload = await request("POST", "/auth/v1/token?grant_type=password", { body: { email: String(email), password: String(password) } });
      const session = toSession(payload);
      sessionEpoch += 1;
      refreshInFlight = null;
      cloudAudioPaths.clear();
      try {
        const stored = await sessionStore.set(session, { explicitSignIn: true });
        if (stored === false) throw new SupabaseError("Не удалось сохранить запомненный вход.", 0, "storage");
      } catch (error) {
        sessionEpoch += 1;
        let cleanupFailed = false;
        try { await sessionStore.clear(session); } catch { cleanupFailed = true; }
        try { await request("POST", "/auth/v1/logout?scope=local", { token: session.access_token }); } catch { /* the failed local sign-in is not kept */ }
        if (cleanupFailed) throw new SupabaseError("Не удалось безопасно сохранить вход.", 0, "storage");
        if (error && error.code === "storage") throw error;
        throw new SupabaseError("Не удалось безопасно сохранить вход.", 0, "storage");
      }
      return session;
    }

    async function refresh(session) {
      const payload = await request("POST", "/auth/v1/token?grant_type=refresh_token", { body: { refresh_token: session.refresh_token } });
      const next = toSession(payload);
      if (session.remembered) {
        next.remembered = true;
        next.rememberedSessionId = session.rememberedSessionId;
      }
      lastRotatedFrom = session.refresh_token;
      lastRotatedSession = next;
      // Only the tab that started the refresh and only the still-current session may write it back.
      // A logout or a newer sign-in invalidates this refresh result.
      const current = sessionStore.get();
      if (current && current.refresh_token === session.refresh_token) {
        let stored;
        try { stored = await sessionStore.set(next, { refresh: true }); }
        catch (error) {
          await revokeRotatedSession(next, session.refresh_token);
          throw error;
        }
        if (stored === false) {
          await revokeRotatedSession(next, session.refresh_token);
          return null;
        }
        const latest = sessionStore.get();
        return latest && latest.refresh_token === next.refresh_token ? latest : latest || null;
      }
      if (current) {
        const replacedSession = session.remembered
          ? current.rememberedSessionId !== session.rememberedSessionId
          : current.refresh_token !== next.refresh_token;
        if (replacedSession) {
          await revokeRotatedSession(next, session.refresh_token);
        }
        return current;
      }
      await revokeRotatedSession(next, session.refresh_token);
      return null;
    }

    // The current session, refreshed shortly before it expires. Null when signed out.
    async function getSession() {
      const session = sessionStore.get();
      if (!session) return null;
      if (session.expires_at - Math.floor(clock() / 1000) > REFRESH_MARGIN_SECONDS) return session;
      if (refreshInFlight) return refreshInFlight;
      const epoch = sessionEpoch;
      refreshInFlight = (async () => {
        try {
          const refreshCurrent = async () => {
            if (epoch !== sessionEpoch) return null;
            const latest = sessionStore.get();
            if (!latest) return null;
            if (latest.expires_at - Math.floor(clock() / 1000) > REFRESH_MARGIN_SECONDS) return latest;
            return refresh(latest);
          };
          const result = session.remembered ? await refreshLock(refreshCurrent) : await refreshCurrent();
          return epoch === sessionEpoch ? result : null;
        } catch (error) {
          // A stale tab may get refused after another tab rotated the token. Preserve the newer shared session.
          const current = sessionStore.get();
          if (current && current.refresh_token !== session.refresh_token) return current;
          const definitiveRefusal = error && [400, 401, 403].includes(error.status);
          if (definitiveRefusal && epoch === sessionEpoch && current && current.refresh_token === session.refresh_token) {
            await sessionStore.clear(session);
          }
          throw error;
        } finally {
          if (epoch === sessionEpoch) refreshInFlight = null;
        }
      })();
      return refreshInFlight;
    }

    async function signOut() {
      const pendingRefresh = refreshInFlight;
      sessionEpoch += 1;
      refreshInFlight = null;
      cloudAudioPaths.clear();
      const session = sessionStore.get();
      let signOutId = null;
      let signOutError = null;
      try {
        if (typeof sessionStore.beginSignOut === "function") {
          try { signOutId = await sessionStore.beginSignOut(session); } catch (error) { signOutError = error; }
        } else {
          try { await sessionStore.clear(session); } catch (error) { signOutError = error; }
        }
        try {
          const revoke = async ({ refreshExpiredSession = true } = {}) => {
            if (signOutId && typeof sessionStore.isSignOutRevoked === "function" &&
              await sessionStore.isSignOutRevoked(signOutId)) return;
            let logoutSession = session;
            if (!logoutSession) return;
            if (refreshExpiredSession &&
              logoutSession.expires_at - Math.floor(clock() / 1000) <= REFRESH_MARGIN_SECONDS) {
              try {
                const payload = await request("POST", "/auth/v1/token?grant_type=refresh_token", { body: { refresh_token: logoutSession.refresh_token } });
                logoutSession = toSession(payload);
              } catch { /* The existing access token may still authorize sign-out. */ }
            }
            // Ends this device's session on the server (its refresh token stops working). The short-lived
            // access token itself stays valid until it expires: that is how stateless tokens work.
            await request("POST", "/auth/v1/logout?scope=local", { token: logoutSession.access_token });
          };
          if (session && session.remembered) await refreshLock(revoke);
          else if (pendingRefresh && session) {
            let immediateError = null;
            try { await revoke({ refreshExpiredSession: false }); }
            catch (error) { immediateError = error; }
            if (immediateError) {
              try { await pendingRefresh; } catch { /* Retry with the captured refresh token below. */ }
              if (lastRevokedFrom !== session.refresh_token) {
                let logoutSession;
                if (lastRotatedFrom === session.refresh_token && lastRotatedSession) {
                  logoutSession = lastRotatedSession;
                } else {
                  const payload = await request("POST", "/auth/v1/token?grant_type=refresh_token", {
                    body: { refresh_token: session.refresh_token }
                  });
                  logoutSession = toSession(payload);
                }
                await revokeRotatedSession(logoutSession, session.refresh_token);
              }
            }
          } else await revoke();
        } catch (error) { signOutError = signOutError || error; }
      } finally {
        if (signOutId && typeof sessionStore.finishSignOut === "function") {
          try { await sessionStore.finishSignOut(signOutId); } catch (error) { signOutError = signOutError || error; }
        }
      }
      if (signOutError) throw signOutError;
    }

    async function requireToken() {
      const session = await getSession();
      if (!session) throw new SupabaseError("Нужно войти.", 401, "not_signed_in");
      return session.access_token;
    }

    // Rows are visible to the owner only (RLS). An empty list also means "not the owner".
    async function listEpisodes() {
      if (cloudLibraryCutoverApproved) cloudAudioPaths.clear();
      const token = await requireToken();
      const ownerId = sessionStore.get()?.user?.id;
      const rows = cloudLibraryCutoverApproved ? [] : await request("GET", `/rest/v1/episodes?select=${CATALOG_COLUMNS.join(",")}&order=created_at.desc`, { token });
      let cloudLibraryRows = [];
      if (cloudLibraryCutoverApproved || cloudLibraryEnabled === true) {
        const query = "/rest/v1/library_catalog?listener_visible=eq.true&select=episode_id,active_revision,title,goal,intent,lesson_number,current_topic_ids,review_topic_ids,requested_topic_ids,coverage_basis,coverage_verified,duration_sec,created_at,published_at,audio_path,audio_bytes,audio_sha256";
        const badCatalog = () => new SupabaseError("Не удалось прочитать облачную библиотеку.", 0, "bad_catalog");
        if (cloudLibraryCutoverApproved) {
          // A configured PostgREST row cap is not the end of the catalog.
          let cursor = "";
          for (;;) {
            const page = await request("GET", `${query}&order=episode_id.asc&limit=100${cursor ? `&episode_id=gt.${encodeURIComponent(cursor)}` : ""}`, { token });
            if (!Array.isArray(page) || sessionStore.get()?.access_token !== token) throw badCatalog();
            if (!page.length) break;
            for (const row of page) {
              if (!row || typeof row.episode_id !== "string" || row.episode_id <= cursor) throw badCatalog();
              cursor = row.episode_id;
              cloudLibraryRows.push(row);
            }
          }
          cloudLibraryRows.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
        } else {
          cloudLibraryRows = await request("GET", query + "&order=created_at.desc", { token });
          if (!Array.isArray(cloudLibraryRows)) throw badCatalog();
        }
      }
      const verified = new Set();
      for (const row of cloudLibraryRows) {
        if (!ownerId || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(row.episode_id)
          || !/^[0-9a-f]{64}$/.test(row.active_revision)
          || row.audio_path !== `${ownerId}/${row.episode_id}/${row.active_revision}/audio.mp3`) {
          throw new SupabaseError("Некорректная запись облачной библиотеки.", 0, "bad_catalog");
        }
        verified.add(row.audio_path);
      }
      cloudAudioPaths = verified;
      const publicRows = Array.isArray(rows) ? rows : [];
      const mappedCloudLibrary = Array.isArray(cloudLibraryRows) ? cloudLibraryRows.map((row) => ({
        id: row.episode_id,
        revision: row.active_revision,
        title: row.title,
        goal: row.goal,
        intent: row.intent || "private_cloudLibrary",
        lesson_number: row.lesson_number,
        current_topic_ids: row.current_topic_ids || [],
        review_topic_ids: row.review_topic_ids || [],
        requested_topic_ids: row.requested_topic_ids || [],
        coverage_basis: row.coverage_basis || "cloudLibrary_immutable_package",
        coverage_verified: row.coverage_verified || false,
        duration_sec: row.duration_sec,
        created_at: row.created_at,
        published_at: row.published_at,
        audio_path: row.audio_path,
        audio_bytes: row.audio_bytes,
        audio_sha256: row.audio_sha256
      })) : [];
      return [...mappedCloudLibrary, ...publicRows].filter((row, index, all) => all.findIndex((candidate) => candidate.id === row.id) === index);
    }

    // The text of ONE recording: the row for this episode and exactly this audio revision, or null when none is published.
    // Visible to the owner only (RLS), like the catalog; it is read with the session and never from a link.
    async function getTranscript(episodeId, revision) {
      const token = await requireToken();
      const query = `episode_id=eq.${encodeURIComponent(episodeId)}&revision=eq.${encodeURIComponent(revision)}`;
      const cloudPath = `${sessionStore.get()?.user?.id}/${episodeId}/${revision}/audio.mp3`;
      if (cloudLibraryCutoverApproved && !cloudAudioPaths.has(cloudPath)) throw new SupabaseError("Запись недоступна в каталоге.", 0, "bad_catalog");
      const table = cloudAudioPaths.has(cloudPath) ? "library_transcripts" : "episode_transcripts";
      const rows = await request("GET", `/rest/v1/${table}?select=revision,has_sync,body&${query}&limit=1`, { token });
      return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    }

    // A short-lived bearer URL for one object. Never store it, log it or show it.
    async function signAudio(audioPath, expiresIn) {
      const seconds = Math.min(Math.max(Math.floor(Number(expiresIn) || DEFAULT_SIGN_SECONDS), 1), MAX_SIGN_SECONDS);
      const token = await requireToken();
      const cloud = cloudAudioPaths.has(audioPath) && audioPath.startsWith(`${sessionStore.get()?.user?.id}/`);
      if (!cloud && (cloudLibraryCutoverApproved || !String(audioPath).startsWith("episodes/"))) throw new SupabaseError("Некорректный путь к аудио.", 0, "bad_audio_path");
      const bucket = cloud ? "private-library" : BUCKET;
      const payload = await request("POST", `/storage/v1/object/sign/${bucket}/${encodePath(audioPath)}`, { token, body: { expiresIn: seconds } });
      const signed = payload && (payload.signedURL || payload.signedUrl);
      if (typeof signed !== "string" || !signed.includes("token=")) throw new SupabaseError("Не удалось получить ссылку на аудио.", 0, "bad_sign");
      const relative = signed.startsWith("/storage/v1") ? signed : `/storage/v1${signed.startsWith("/") ? "" : "/"}${signed}`;
      return { url: `${base}${relative}`, expiresAt: clock() + seconds * 1000, expiresIn: seconds };
    }

    // Asks Supabase to e-mail a recovery link. It answers the same whether or not the address has an
    // account (so it cannot be used to find out who is registered), and never creates one.
    async function requestRecovery(email, redirectTo) {
      const target = assertRecoveryRedirect(redirectTo);
      await request("POST", `/auth/v1/recover?redirect_to=${encodeURIComponent(target)}`, { body: { email: String(email).trim() } });
    }

    // The user behind a recovery token, as Supabase Auth sees it: proves the token is live and real.
    async function recoveryUser(token) {
      const user = await request("GET", "/auth/v1/user", { token });
      if (!user || typeof user.id !== "string") throw new SupabaseError("Неожиданный ответ сервера.", 0, "bad_user");
      return { id: user.id };
    }

    // The documented authenticated call for changing a password: PUT /auth/v1/user with the session token.
    async function updatePassword(token, password) {
      const user = await request("PUT", "/auth/v1/user", { token, body: { password: String(password) } });
      return { id: user && user.id };
    }

    // scope "global" ends every session of this user (the recovery one and any older one).
    async function signOutToken(token, scope) {
      const chosen = scope === "global" ? "global" : "local";
      await request("POST", `/auth/v1/logout?scope=${chosen}`, { token });
    }

    return { signIn, signOut, getSession, listEpisodes, getTranscript, signAudio, requestRecovery, recoveryUser, updatePassword, signOutToken, request, baseUrl: base };
  }

  return {
    createClient, assertPublishableKey, normalizeProjectUrl, SupabaseError, BUCKET, DEFAULT_SIGN_SECONDS, MAX_SIGN_SECONDS, CATALOG_COLUMNS,
    assertRecoveryRedirect, recoveryRedirectUrl, parseRecoveryFragment, passwordProblem, recoveryRequestFailure, passwordUpdateFailure,
    isTransientSessionError, RECOVERY_PATH, MIN_PASSWORD_LENGTH, MAX_PASSWORD_BYTES
  };
});
