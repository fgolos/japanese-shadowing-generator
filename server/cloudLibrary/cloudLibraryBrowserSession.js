"use strict";

const { AsyncLocalStorage } = require("node:async_hooks");
const { createHash } = require("node:crypto");
const { CODES, CloudLibraryError } = require("./cloudLibraryCommon");

const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;
const COOKIE_PATH = "/api/cloud-library/";
const attributes = `; Path=${COOKIE_PATH}; HttpOnly; SameSite=Strict; Secure`;

// The browser, not the Node process or a file in AppData, keeps the remembered
// session. Only the refresh token and fixed deadline travel in the cookie;
// restoration must exchange the token with Supabase and recheck the owner.
function createBrowserSessionStore({ projectUrl, ownerEmail, now = Date.now }) {
  const name = "shadowing_session_" + createHash("sha256")
    .update(JSON.stringify([projectUrl, ownerEmail])).digest("hex").slice(0, 24);
  const context = new AsyncLocalStorage();
  let record = null;
  let previousValue = null;
  let suspended = false;

  function incoming(req) {
    const values = String(req.headers.cookie || "").split(";")
      .map(value => value.trim()).filter(value => value.startsWith(name + "="));
    return values.length === 1 ? values[0].slice(name.length + 1) : null;
  }
  function active() {
    const request = context.getStore();
    return request && !request.res.headersSent && !request.res.destroyed ? request : null;
  }
  function write(value, until) {
    const request = active();
    if (!request) return;
    const age = Math.max(0, Math.floor((until - now()) / 1000));
    request.res.setHeader("Set-Cookie", `${name}=${value}${attributes}; Max-Age=${age}`);
  }
  function validToken(token) {
    return typeof token === "string" && /^[A-Za-z0-9._~-]{1,2048}$/.test(token);
  }
  function decode(value) {
    if (!value || value.length > 3000 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
    try {
      const [until, refresh_token] = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
      if (!Number.isSafeInteger(until) || until <= now() || until > now() + REMEMBER_MS || !validToken(refresh_token)) return null;
      return { value, until, session: { refresh_token, access_token: "", expires_at: 0, user: null } };
    } catch { return null; }
  }
  function withBrowserSession(req, res, work) {
    return context.run({ res, value: incoming(req) }, () => {
      const value = active()?.value;
      if (value && suspended) write("", 0);
      else if (value && record && value === previousValue) write(record.value, record.until);
      return work();
    });
  }
  async function get() {
    const request = active();
    if (!request || suspended) return null;
    if (!record) {
      record = decode(request.value);
      if (!record && request.value) write("", 0);
    }
    if (!record) return null;
    if (record.until <= now()) { await clear(); return null; }
    return request.value === record.value || request.value === previousValue ? record.session : null;
  }
  async function set(session, { explicitSignIn = false } = {}) {
    const until = explicitSignIn ? now() + REMEMBER_MS : record?.until;
    if (suspended || !Number.isSafeInteger(until) || until <= now()) return false;
    if (!validToken(session?.refresh_token)) throw new CloudLibraryError(CODES.STORAGE, "Invalid browser session token.");
    const value = Buffer.from(JSON.stringify([until, session.refresh_token]), "utf8").toString("base64url");
    if (record?.value !== value) previousValue = record?.value || null;
    record = { value, until, session };
    write(value, until);
    return true;
  }
  async function clear() {
    record = null;
    previousValue = null;
    suspended = true;
    write("", 0);
  }
  function enable() { record = null; previousValue = null; suspended = false; }
  return {
    withBrowserSession, get, set, clear, enable,
    canRestore: () => Boolean(active()),
    // Do not rotate a remembered refresh token from a background worker, or
    // rotate a second time before the browser has acknowledged the new cookie.
    canRefresh: () => Boolean(active() && record && !suspended && active().value === record.value),
    getRememberUntil: () => record?.until > now() ? record.until : null
  };
}

module.exports = { createBrowserSessionStore, REMEMBER_MS };
