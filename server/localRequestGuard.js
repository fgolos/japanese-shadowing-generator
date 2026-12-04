"use strict";

// Who may call the desktop cloud-library write endpoints. These endpoints can send data to the cloud,
// so they are reachable only by the page of this very app, in a browser on
// this very PC, and they fail closed: anything that cannot be proven to be that is refused.
//
//   1. The TCP peer must be a loopback address (the server itself may listen on every interface).
//   2. The Host header must be localhost, 127.0.0.1 or [::1]: this stops DNS rebinding, where a
//      hostile site resolves its own name to 127.0.0.1 and talks to the app as if it were local.
//   3. No proxy headers (X-Forwarded-For and friends): a forwarded request is not a local one.
//   4. Browsers state where a request comes from. Sec-Fetch-Site must say same-origin (or none), and an
//      Origin header must equal http://<Host> exactly, so a page on another site or another localhost
//      port is refused. A state-changing request MUST carry the Origin header.
//   5. A state-changing request must be JSON (a plain HTML form cannot send that without a preflight)
//      and must carry the per-process token the page got from GET /api/cloud-library/status. A different
//      origin cannot read that response, so it cannot learn the token.
// The token is random for each server start, lives only in memory and is never written or logged.

const crypto = require("node:crypto");

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const HOST_PATTERN = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;
const PROXY_HEADERS = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded", "x-real-ip", "via"];
const CLOUD_LIBRARY_TOKEN_HEADER = "x-cloud-library-token";

function newToken() {
  return crypto.randomBytes(32).toString("hex");
}

function sameToken(expected, given) {
  if (typeof expected !== "string" || typeof given !== "string" || expected.length !== given.length) return false;
  const left = Buffer.from(expected), right = Buffer.from(given);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

// -> { ok: true } or { ok: false, reason } where reason is a short code for logs and tests.
function checkLocalRequest(req, { needsToken, token, isWrite, tokenHeader = CLOUD_LIBRARY_TOKEN_HEADER }) {
  const peer = req && req.socket ? req.socket.remoteAddress : undefined;
  if (!peer || !LOOPBACK_ADDRESSES.has(peer)) return { ok: false, reason: "not_loopback" };
  const headers = (req && req.headers) || {};
  const host = String(headers.host || "");
  if (!HOST_PATTERN.test(host)) return { ok: false, reason: "bad_host" };
  if (PROXY_HEADERS.some((name) => headers[name] !== undefined)) return { ok: false, reason: "proxied" };

  const site = headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && !(site === "none" && !isWrite)) return { ok: false, reason: "cross_site" };
  const origin = headers.origin;
  if (origin !== undefined && String(origin).toLowerCase() !== `http://${host}`.toLowerCase()) return { ok: false, reason: "bad_origin" };

  if (isWrite) {
    if (origin === undefined) return { ok: false, reason: "no_origin" };
    if (!/^application\/json(\s*;|$)/i.test(String(headers["content-type"] || ""))) return { ok: false, reason: "not_json" };
  }
  if (needsToken && !sameToken(token, headers[tokenHeader])) return { ok: false, reason: "bad_token" };
  return { ok: true };
}

module.exports = { checkLocalRequest, newToken, sameToken, CLOUD_LIBRARY_TOKEN_HEADER, LOOPBACK_ADDRESSES, HOST_PATTERN };
