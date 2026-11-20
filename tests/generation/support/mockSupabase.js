"use strict";

// A local stand-in for the parts of the Supabase HTTP API the proof of concept uses (Auth, the
// catalog table over REST, and Storage with signed URLs and Range). It exists so the owner-run
// checks and the static client can be tested offline. `leaks` switches on deliberate security
// holes, so the tests can show that the checks notice them. This is NOT a model of Supabase's
// internals, only of the documented HTTP behaviour the checks rely on.

const http = require("node:http");
const crypto = require("node:crypto");

const BUCKET = "listening-audio";
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const unb64 = (text) => { try { return JSON.parse(Buffer.from(text, "base64url").toString("utf8")); } catch { return null; } };

async function startMockSupabase({ leaks = {}, publishableKey = "sb_publishable_mock_0123456789", audioBytes = 5000 } = {}) {
  // Real time plus whatever the tests fast-forward, so a child process sees a normal clock.
  const clock = { offset: 0, get now() { return Date.now() + clock.offset; }, advance(ms) { clock.offset += ms; } };
  const audio = crypto.createHash("sha512").update("synthetic").digest();
  const fallback = Buffer.concat(Array.from({ length: Math.ceil(audioBytes / audio.length) }, () => audio)).subarray(0, audioBytes);
  const users = new Map([
    ["owner@example.test", { id: "11111111-1111-4111-8111-111111111111", email: "owner@example.test", password: "owner-password-1", owner: true }],
    ["stranger@example.test", { id: "22222222-2222-4222-8222-222222222222", email: "stranger@example.test", password: "stranger-password-1", owner: false }]
  ]);
  const refreshTokens = new Map(); // refresh token -> { user, revoked }
  const episodes = new Map();
  const objects = new Map();
  const served = new Set(); // signed URLs already used once (for the CDN-copy leak)
  const log = [];
  const rawUrls = []; // full request targets (path and query), for "no token in any URL" checks
  const header = b64({ alg: "HS256", typ: "JWT" });
  const jwt = (payload) => `${header}.${b64(payload)}.mocksig`;
  const unixNow = () => Math.floor(clock.now / 1000);
  let selfUrl = "";
  const siteUrl = "http://localhost:3000"; // Supabase's default "Site URL"
  const allowedRedirects = []; // the dashboard's Redirect URLs allow-list
  const recoveries = []; // every recovery e-mail "sent": { email, redirectTo, link }

  function issue(user, { expiresIn = 3600, iss } = {}) {
    const rt = crypto.randomBytes(8).toString("hex");
    refreshTokens.set(rt, { user, revoked: false });
    const exp = unixNow() + expiresIn;
    return {
      access_token: jwt({ sub: user.id, role: "authenticated", aud: "authenticated", iss: iss || `${selfUrl}/auth/v1`, exp, rt }),
      refresh_token: rt, expires_in: expiresIn, expires_at: exp, user: { id: user.id, email: user.email }
    };
  }

  // The URL fragment Supabase puts on the redirect after verifying a recovery link.
  function recoveryFragment(email, options = {}) {
    const session = issue(users.get(email), options);
    const params = new URLSearchParams({
      access_token: session.access_token, expires_at: String(session.expires_at), expires_in: String(session.expires_in),
      refresh_token: session.refresh_token, token_type: "bearer", type: options.type || "recovery"
    });
    return { fragment: `#${params}`, session };
  }

  // Who is calling: the user behind a valid bearer token, or anonymous.
  function actor(req) {
    const auth = req.headers.authorization || "";
    if (!auth.startsWith("Bearer ")) return { kind: "anon" };
    const parts = auth.slice(7).split(".");
    const payload = parts.length === 3 && parts[2] === "mocksig" ? unb64(parts[1]) : null;
    if (!payload || payload.exp < unixNow()) return { kind: "anon", invalid: true };
    const user = [...users.values()].find((u) => u.id === payload.sub);
    const session = refreshTokens.get(payload.rt);
    return user ? { kind: "user", user, rt: payload.rt, sessionEnded: Boolean(session && session.revoked) } : { kind: "anon" };
  }

  const send = (res, status, body, headers = {}) => {
    const data = Buffer.isBuffer(body) ? body : Buffer.from(body === undefined ? "" : JSON.stringify(body));
    res.writeHead(status, { "Content-Length": data.length, ...(Buffer.isBuffer(body) ? {} : { "Content-Type": "application/json" }), ...headers });
    res.end(data);
  };
  const readBody = (req) => new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
  const readJson = async (req) => { try { return JSON.parse((await readBody(req)).toString("utf8")); } catch { return {}; } };

  function serveObject(req, res, range, body) {
    const object = body || fallback;
    const total = object.length;
    if (leaks.noRange || !range) return send(res, 200, object, { "Content-Type": "audio/mpeg", "Accept-Ranges": "bytes" });
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m || (m[1] === "" && m[2] === "")) return send(res, 416, { error: "bad range" });
    let from; let to;
    if (m[1] === "") { from = Math.max(total - Number(m[2]), 0); to = total - 1; }
    else { from = Number(m[1]); to = m[2] === "" ? total - 1 : Math.min(Number(m[2]), total - 1); }
    if (from >= total || from > to) return send(res, 416, { error: "unsatisfiable" }, { "Content-Range": `bytes */${total}` });
    const reportedTotal = leaks.wrongContentRange ? total + 1 : total;
    return send(res, 206, object.subarray(from, to + 1), { "Content-Type": "audio/mpeg", "Accept-Ranges": "bytes", "Content-Range": `bytes ${from}-${to}/${reportedTotal}` });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://mock");
    const who = actor(req);
    const isOwner = who.kind === "user" && who.user.owner;
    const p = url.pathname;
    log.push(`${req.method} ${p}`);
    rawUrls.push(req.url);

    // ---- Auth ----
    if (p === "/auth/v1/signup" && req.method === "POST") {
      if (!leaks.signup) return send(res, 422, { error_code: "signup_disabled", msg: "Signups not allowed for this instance" });
      return send(res, 200, { id: crypto.randomUUID() });
    }
    if (p === "/auth/v1/token" && req.method === "POST") {
      const body = await readJson(req);
      if (url.searchParams.get("grant_type") === "password") {
        const user = users.get(String(body.email));
        if (!user || user.password !== body.password) return send(res, 400, { error_code: "invalid_credentials", msg: "Invalid login credentials" });
        return send(res, 200, issue(user));
      }
      const entry = refreshTokens.get(body.refresh_token);
      if (!entry || entry.revoked) return send(res, 400, { error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
      return send(res, 200, issue(entry.user));
    }
    if (p === "/auth/v1/logout" && req.method === "POST") {
      if (who.kind !== "user") return send(res, 401, { msg: "no session" });
      if (!leaks.logoutKeepsRefresh) {
        if (url.searchParams.get("scope") === "global") {
          for (const entry of refreshTokens.values()) if (entry.user === who.user) entry.revoked = true;
        } else if (refreshTokens.get(who.rt)) {
          refreshTokens.get(who.rt).revoked = true;
        }
      }
      return send(res, 204);
    }
    if (p.startsWith("/auth/v1/admin")) return send(res, 403, { error_code: "not_admin", msg: "User not allowed" });

    // ---- Password recovery (the documented e-mail flow) ----
    if (p === "/auth/v1/recover" && req.method === "POST") {
      const body = await readJson(req);
      if (leaks.recoveryRateLimited) return send(res, 429, { error_code: "over_email_send_rate_limit", msg: "email rate limit exceeded" });
      if (leaks.recoveryMailDown) return send(res, 500, { error_code: "unexpected_failure", msg: "Error sending recovery email" });
      const user = users.get(String(body.email));
      const redirectTo = url.searchParams.get("redirect_to") || "";
      if (user) {
        // An address that is not on the allow-list silently falls back to the Site URL.
        const target = allowedRedirects.includes(redirectTo) ? redirectTo : siteUrl;
        recoveries.push({ email: user.email, redirectTo, link: `${target}${recoveryFragment(user.email).fragment}` });
      }
      return send(res, 200, {}); // the same answer whether or not the address has an account
    }
    if (p === "/auth/v1/user") {
      if (who.kind !== "user") return send(res, 401, { error_code: "bad_jwt", msg: "invalid JWT" });
      if (who.sessionEnded) return send(res, 403, { error_code: "session_not_found", msg: "Session from session_id claim in JWT does not exist" });
      if (req.method === "GET") return send(res, 200, { id: who.user.id, email: who.user.email });
      if (req.method === "PUT") {
        const body = await readJson(req);
        const password = String(body.password || "");
        if (leaks.passwordUpdateFails) return send(res, 500, { error_code: "unexpected_failure", msg: "Database error updating user" });
        if (password === who.user.password) return send(res, 422, { error_code: "same_password", msg: "New password should be different from the old password." });
        if (password.length < 6 || (leaks.weakList || []).includes(password)) return send(res, 422, { error_code: "weak_password", msg: "Password is known to be weak" });
        who.user.password = password;
        return send(res, 200, { id: who.user.id, email: who.user.email });
      }
    }

    // ---- Catalog over REST (row-level security as the policies define it) ----
    if (p === "/rest/v1/episodes" || p === "/rest/v1/app_owner") {
      const table = p.endsWith("episodes") ? "episodes" : "app_owner";
      if (req.method === "GET") {
        const visible = isOwner || (who.kind === "user" && leaks.strangerSees) || (who.kind === "anon" && leaks.anonCatalog);
        if (who.kind === "anon" && !leaks.anonCatalog) return send(res, 401, { code: "42501", message: "permission denied for table " + table });
        if (!visible) return send(res, 200, []);
        return send(res, 200, table === "episodes" ? [...episodes.values()] : [{ user_id: users.get("owner@example.test").id }]);
      }
      const strangerMayWrite = who.kind === "user" && !who.user.owner && (leaks.strangerWrites || leaks.strangerWritesMasked);
      if (req.method === "POST" && table === "app_owner") {
        // No API role may write the owner table, owner included.
        if (strangerMayWrite && leaks.strangerWrites) return send(res, 201);
        if (strangerMayWrite) return send(res, 409, { code: "23505", message: "duplicate key value violates unique constraint" });
        return send(res, who.kind === "anon" ? 401 : 403, { code: "42501", message: "permission denied for table app_owner" });
      }
      if (req.method === "POST" && table === "episodes") {
        if (strangerMayWrite && leaks.strangerWritesMasked) return send(res, 409, { code: "23505", message: "duplicate key value" });
        if (!isOwner && !strangerMayWrite) return send(res, who.kind === "anon" ? 401 : 403, { code: "42501", message: "new row violates row-level security policy" });
        const row = await readJson(req);
        if (episodes.has(row.id)) return send(res, 409, { code: "23505" });
        episodes.set(row.id, row);
        return send(res, 201);
      }
      if (req.method === "PATCH" && table === "episodes") {
        if (who.kind === "anon") return send(res, 401, { code: "42501", message: "permission denied for table episodes" });
        const target = episodes.get(decodeURIComponent((url.searchParams.get("id") || "").replace(/^eq\./, "")));
        if (!target || !(isOwner || strangerMayWrite)) return send(res, 200, []); // RLS hides the row: zero rows changed
        Object.assign(target, await readJson(req));
        return send(res, 200, [target]);
      }
      if (req.method === "DELETE" && table === "episodes") {
        if (!isOwner) return send(res, 403, { code: "42501" });
        episodes.delete(decodeURIComponent((url.searchParams.get("id") || "").replace(/^eq\./, "")));
        return send(res, 204);
      }
    }

    // ---- Storage ----
    const sign = /^\/storage\/v1\/object\/sign\/([^/]+)\/(.+)$/.exec(p);
    if (sign && req.method === "POST") {
      const allowed = isOwner || (who.kind === "user" && leaks.strangerSigns) || (who.kind === "anon" && leaks.anonSigns);
      if (!allowed) return send(res, who.kind === "anon" ? 400 : 403, { error: "Object not found", message: "Object not found", statusCode: "404" });
      const body = await readJson(req);
      const exp = unixNow() + Number(body.expiresIn || 60);
      const objectPath = decodeURIComponent(sign[2]);
      return send(res, 200, { signedURL: `/object/sign/${BUCKET}/${sign[2]}?token=${jwt({ url: `${BUCKET}/${objectPath}`, exp })}` });
    }
    if (sign && req.method === "GET") {
      const token = (url.searchParams.get("token") || "").split(".");
      const payload = token.length === 3 && token[2] === "mocksig" ? unb64(token[1]) : null;
      if (!payload || payload.url !== `${BUCKET}/${decodeURIComponent(sign[2])}`) return send(res, 400, { error: "InvalidJWT", message: "invalid signature" });
      const key = req.url;
      const expired = !leaks.noExpiry && payload.exp <= unixNow();
      if (expired && !(leaks.cdnCopy && served.has(key))) return send(res, 400, { error: "InvalidJWT", message: '"exp" claim timestamp check failed' });
      served.add(key);
      return serveObject(req, res, req.headers.range, objects.get(decodeURIComponent(sign[2])));
    }
    const list = /^\/storage\/v1\/object\/list\/([^/]+)$/.exec(p);
    if (list && req.method === "POST") {
      if (who.kind === "anon") return send(res, 400, { error: "Unauthorized" });
      return send(res, 200, isOwner ? [...objects.keys()].map((name) => ({ name })) : []);
    }
    const direct = /^\/storage\/v1\/object\/(?:(authenticated|public)\/)?([^/]+)\/(.+)$/.exec(p);
    if (direct && direct[2] === BUCKET) {
      const objectPath = decodeURIComponent(direct[3]);
      if (req.method === "GET") {
        if (direct[1] === "public") return leaks.publicBucket ? serveObject(req, res, undefined, objects.get(objectPath)) : send(res, 400, { error: "Bucket not found" });
        if (!isOwner || !objects.has(objectPath)) return send(res, 400, { error: "Object not found" });
        return serveObject(req, res, req.headers.range, objects.get(objectPath));
      }
      if (req.method === "POST") {
        if (!isOwner && !(who.kind === "user" && leaks.strangerWrites)) return send(res, 403, { error: "new row violates row-level security policy" });
        if (objects.has(objectPath)) return send(res, 409, { error: "Duplicate", message: "The resource already exists" });
        objects.set(objectPath, await readBody(req));
        return send(res, 200, { Key: `${BUCKET}/${objectPath}` });
      }
      if (req.method === "DELETE") {
        if (!isOwner) return send(res, 403, { error: "forbidden" });
        objects.delete(objectPath);
        return send(res, 200, {});
      }
    }
    return send(res, 404, { error: "not found" });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  selfUrl = url;
  return {
    url, publishableKey, clock, log, episodes, objects, object: fallback, users,
    recoveries, allowedRedirects, siteUrl, recoveryFragment, refreshTokens, rawUrls,
    config: { url, publishableKey, ownerEmail: "owner@example.test", ownerPassword: "owner-password-1", strangerEmail: "stranger@example.test", strangerPassword: "stranger-password-1" },
    // Time passes for the mock only; the checks' `sleep` hook calls this instead of waiting.
    sleep: async (ms) => clock.advance(ms),
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); })
  };
}

module.exports = { startMockSupabase };
