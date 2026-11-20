"use strict";

// A deliberately tiny Supabase client for the private-listening proof of concept: e-mail/password
// sign-in, the owner's catalog read and one signed audio URL, over plain fetch. No third-party
// code runs in the page, so there is nothing to pin, bundle or audit besides this file.
//
// It holds ONLY the publishable key. Keys that would bypass row-level security are refused on
// sight, so pasting the wrong key into the config can never silently put it in a browser.
// `fetchImpl` and `store` are injectable so the tests (and the owner-run verifier) need no browser.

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

  function createClient({ url, publishableKey, fetchImpl, store, now }) {
    const base = normalizeProjectUrl(url);
    const key = assertPublishableKey(publishableKey);
    const doFetch = fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!doFetch) throw new SupabaseError("fetch недоступен.", 0, "no_fetch");
    const clock = now || (() => Date.now());
    const memory = { value: null };
    const sessionStore = store || { get: () => memory.value, set: (v) => { memory.value = v; }, clear: () => { memory.value = null; } };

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

    async function signIn(email, password) {
      const payload = await request("POST", "/auth/v1/token?grant_type=password", { body: { email: String(email), password: String(password) } });
      const session = toSession(payload);
      sessionStore.set(session);
      return session;
    }

    async function refresh(session) {
      const payload = await request("POST", "/auth/v1/token?grant_type=refresh_token", { body: { refresh_token: session.refresh_token } });
      const next = toSession(payload);
      sessionStore.set(next);
      return next;
    }

    // The current session, refreshed shortly before it expires. Null when signed out.
    async function getSession() {
      const session = sessionStore.get();
      if (!session) return null;
      if (session.expires_at - Math.floor(clock() / 1000) > REFRESH_MARGIN_SECONDS) return session;
      try {
        return await refresh(session);
      } catch (error) {
        sessionStore.clear();
        throw error;
      }
    }

    async function signOut() {
      const session = sessionStore.get();
      sessionStore.clear();
      if (!session) return;
      // Ends this device's session on the server (its refresh token stops working). The short-lived
      // access token itself stays valid until it expires: that is how stateless tokens work.
      try { await request("POST", "/auth/v1/logout?scope=local", { token: session.access_token }); } catch { /* signed out locally either way */ }
    }

    async function requireToken() {
      const session = await getSession();
      if (!session) throw new SupabaseError("Нужно войти.", 401, "not_signed_in");
      return session.access_token;
    }

    // Rows are visible to the owner only (RLS). An empty list also means "not the owner".
    async function listEpisodes() {
      const token = await requireToken();
      const rows = await request("GET", `/rest/v1/episodes?select=${CATALOG_COLUMNS.join(",")}&order=created_at.desc`, { token });
      return Array.isArray(rows) ? rows : [];
    }

    // A short-lived bearer URL for one object. Never store it, log it or show it.
    async function signAudio(audioPath, expiresIn) {
      const seconds = Math.min(Math.max(Math.floor(Number(expiresIn) || DEFAULT_SIGN_SECONDS), 1), MAX_SIGN_SECONDS);
      const token = await requireToken();
      const payload = await request("POST", `/storage/v1/object/sign/${BUCKET}/${encodePath(audioPath)}`, { token, body: { expiresIn: seconds } });
      const signed = payload && (payload.signedURL || payload.signedUrl);
      if (typeof signed !== "string" || !signed.includes("token=")) throw new SupabaseError("Не удалось получить ссылку на аудио.", 0, "bad_sign");
      const relative = signed.startsWith("/storage/v1") ? signed : `/storage/v1${signed.startsWith("/") ? "" : "/"}${signed}`;
      return { url: `${base}${relative}`, expiresAt: clock() + seconds * 1000, expiresIn: seconds };
    }

    return { signIn, signOut, getSession, listEpisodes, signAudio, request, baseUrl: base };
  }

  return { createClient, assertPublishableKey, normalizeProjectUrl, SupabaseError, BUCKET, DEFAULT_SIGN_SECONDS, MAX_SIGN_SECONDS, CATALOG_COLUMNS };
});
