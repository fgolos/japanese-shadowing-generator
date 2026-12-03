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

async function startMockSupabase(options = {}) {
  const { leaks = {}, publishableKey = "sb_publishable_mock_0123456789", audioBytes = 5000, accessTokenSeconds = 3600 } = options; // short access tokens make the client refresh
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
  const transcripts = new Map(); // `${episode_id}|${revision}` -> row (the text of one audio revision)
  const objects = new Map();
  const objectMeta = new Map(); // path -> { createdAt }
  const writes = []; // every mutating request: { method, path, upsert }
  const faults = []; // { match(method, path), status, times, drop, hold } injected failures; `hold` is a promise the request waits for, then continues normally
  const maxObjectBytes = options.maxObjectBytes || 52428800;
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

  // PostgREST-style "?column=eq.value" filters (only equality, the one the publisher uses).
  function filterRows(rows, params) {
    let result = rows;
    for (const [name, value] of params) {
      if (["select", "order", "limit", "offset"].includes(name) || !String(value).startsWith("eq.")) continue;
      result = result.filter((row) => String(row[name]) === decodeURIComponent(String(value).slice(3)));
    }
    return result;
  }

  // The table constraints of supabase/migrations, so a row the database would refuse is refused here too.
  function rowViolation(row) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(String(row.id))) return "id";
    if (!/^[0-9a-f]{64}$/.test(String(row.audio_sha256))) return "audio_sha256";
    if (row.revision !== String(row.audio_sha256).slice(0, 16)) return "episodes_revision_matches_hash";
    if (row.audio_path !== `episodes/${row.id}/${row.revision}.mp3`) return "episodes_audio_path_matches";
    if (typeof row.title !== "string" || row.title.length < 1 || row.title.length > 200) return "title";
    if (row.goal !== null && row.goal !== undefined && !["speak", "grammar", "shadow", "dialogue"].includes(row.goal)) return "goal";
    for (const other of episodes.values()) if (other.id !== row.id && other.audio_path === row.audio_path) return "audio_path unique";
    return null;
  }

  // The table constraints of supabase/migrations/20261121000100_episode_transcripts.sql (the text row).
  function transcriptViolation(row) {
    if (!episodes.has(row.episode_id)) return "episode_transcripts_episode_id_fkey";
    if (!/^[0-9a-f]{16}$/.test(String(row.revision))) return "revision";
    if (typeof row.body !== "string" || row.body.length < 2 || row.body.length > 1000000) return "body";
    if (row.body_bytes !== Buffer.byteLength(row.body, "utf8")) return "episode_transcripts_bytes_match";
    if (row.body_sha256 !== crypto.createHash("sha256").update(row.body, "utf8").digest("hex")) return "episode_transcripts_hash_matches";
    return null;
  }
  const transcriptKey = (row) => `${row.episode_id}|${row.revision}`;
  const project = (rows, select) => {
    const columns = String(select || "").split(",").filter(Boolean);
    return columns.length === 0 || columns.includes("*") ? rows : rows.map((row) => Object.fromEntries(columns.map((c) => [c, row[c]])));
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://mock");
    const who = actor(req);
    const isOwner = who.kind === "user" && who.user.owner;
    const p = url.pathname;
    log.push(`${req.method} ${p}`);
    rawUrls.push(req.url);
    if (req.method !== "GET" && req.method !== "HEAD" && !p.startsWith("/auth/") && !p.includes("/object/list/") && !p.includes("/object/sign/")) {
      writes.push({ method: req.method, path: p, upsert: req.headers["x-upsert"] || null });
    }
    const fault = faults.find((f) => f.times > 0 && f.match(req.method, p));
    if (fault) {
      fault.times -= 1;
      if (fault.hold) {
        fault.entered = true;
        await fault.hold;
        if (fault.drop) { req.socket.destroy(); return; }
        if (fault.status || fault.body) return send(res, fault.status || 500, fault.body || { error: "injected failure" });
      } else if (fault.drop) { req.socket.destroy(); return; }
      if (!fault.hold) return send(res, fault.status || 500, fault.body || { error: "injected failure" });
    }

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
        return send(res, 200, issue(user, { expiresIn: accessTokenSeconds }));
      }
      const entry = refreshTokens.get(body.refresh_token);
      if (!entry || entry.revoked) return send(res, 400, { error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
      entry.revoked = true;
      return send(res, 200, issue(entry.user, { expiresIn: accessTokenSeconds }));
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
        if (table !== "episodes") return send(res, 200, [{ user_id: users.get("owner@example.test").id }]);
        // PostgREST-style filters, order, paging and a Content-Range total (Prefer: count=exact).
        let all = filterRows([...episodes.values()], url.searchParams);
        const orderBy = (url.searchParams.get("order") || "").split(".")[0];
        if (orderBy) all = all.sort((a, b) => String(a[orderBy]).localeCompare(String(b[orderBy])) * (url.searchParams.get("order").endsWith(".desc") ? -1 : 1));
        const offset = Number(url.searchParams.get("offset") || 0);
        let limit = url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : all.length;
        if (leaks.listCap) limit = Math.min(limit, leaks.listCap);
        const page = all.slice(offset, offset + limit);
        const headers = {};
        if (!leaks.noContentRange) headers["Content-Range"] = `${page.length ? `${offset}-${offset + page.length - 1}` : "*"}/${leaks.wrongTotal ? all.length + leaks.wrongTotal : all.length}`;
        return send(res, 200, page, headers);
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
        const violation = rowViolation(row);
        if (violation) return send(res, 400, { code: "23514", message: violation });
        episodes.set(row.id, row);
        return /return=representation/.test(req.headers.prefer || "") ? send(res, 201, [row]) : send(res, 201);
      }
      if (req.method === "PATCH" && table === "episodes") {
        if (who.kind === "anon") return send(res, 401, { code: "42501", message: "permission denied for table episodes" });
        const targets = filterRows([...episodes.values()], url.searchParams);
        if (targets.length === 0 || !(isOwner || strangerMayWrite)) return send(res, 200, []); // RLS hides the row, or a precondition failed: zero rows changed
        const patch = await readJson(req);
        const changed = [];
        for (const target of targets) {
          const next = { ...target, ...patch };
          const violation = rowViolation(next);
          if (violation) return send(res, 400, { code: "23514", message: violation });
          episodes.set(target.id, next);
          changed.push(next);
        }
        return send(res, 200, changed);
      }
      if (req.method === "DELETE" && table === "episodes") {
        if (!isOwner) return send(res, 403, { code: "42501" });
        const doomed = filterRows([...episodes.values()], url.searchParams);
        for (const row of doomed) {
          episodes.delete(row.id);
          for (const [key, text] of [...transcripts]) if (text.episode_id === row.id && !leaks.noCascade) transcripts.delete(key);
        }
        return /return=representation/.test(req.headers.prefer || "") ? send(res, 200, doomed) : send(res, 204);
      }
    }

    // ---- The text of an episode over REST (owner only, like the catalog) ----
    if (p === "/rest/v1/episode_transcripts") {
      if (options.noTranscriptTable) return send(res, 404, { code: "PGRST205", message: "Could not find the table 'public.episode_transcripts' in the schema cache" });
      const mayRead = isOwner || (who.kind === "user" && leaks.strangerReadsText);
      if (req.method === "GET") {
        if (who.kind === "anon") return send(res, 401, { code: "42501", message: "permission denied for table episode_transcripts" });
        if (!mayRead) return send(res, 200, []);
        let all = filterRows([...transcripts.values()], url.searchParams).sort((a, b) => transcriptKey(a).localeCompare(transcriptKey(b)));
        const offset = Number(url.searchParams.get("offset") || 0);
        const limit = url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : all.length;
        const page = all.slice(offset, offset + limit);
        return send(res, 200, project(page, url.searchParams.get("select")), { "Content-Range": `${page.length ? `${offset}-${offset + page.length - 1}` : "*"}/${all.length}` });
      }
      if (who.kind === "anon") return send(res, 401, { code: "42501", message: "permission denied for table episode_transcripts" });
      if (!isOwner) return send(res, req.method === "POST" ? 403 : 200, req.method === "POST" ? { code: "42501", message: "new row violates row-level security policy" } : []);
      if (req.method === "POST") {
        const row = await readJson(req);
        const violation = transcriptViolation(row);
        if (violation) return send(res, violation.endsWith("_fkey") ? 409 : 400, { code: violation.endsWith("_fkey") ? "23503" : "23514", message: violation });
        if (transcripts.has(transcriptKey(row))) return send(res, 409, { code: "23505", message: "duplicate key value" });
        transcripts.set(transcriptKey(row), { ...row, published_at: new Date(clock.now).toISOString() });
        return /return=representation/.test(req.headers.prefer || "") ? send(res, 201, [row]) : send(res, 201);
      }
      if (req.method === "PATCH") {
        const targets = filterRows([...transcripts.values()], url.searchParams);
        if (targets.length === 0) return send(res, 200, []);
        const patch = await readJson(req);
        const changed = [];
        for (const target of targets) {
          const next = { ...target, ...patch };
          const violation = transcriptViolation(next);
          if (violation) return send(res, 400, { code: "23514", message: violation });
          transcripts.set(transcriptKey(target), next);
          changed.push(next);
        }
        return send(res, 200, changed);
      }
      if (req.method === "DELETE") {
        const doomed = filterRows([...transcripts.values()], url.searchParams);
        for (const row of doomed) transcripts.delete(transcriptKey(row));
        return /return=representation/.test(req.headers.prefer || "") ? send(res, 200, doomed) : send(res, 204);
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
      const body = await readJson(req);
      if (!body.prefix) return send(res, 200, isOwner ? [...objects.keys()].map((name) => ({ name })) : []);
      if (!isOwner) return send(res, 200, []);
      // Real-shaped listing: the immediate children of the prefix (folders have id null).
      const prefix = `${String(body.prefix).replace(/\/$/, "")}/`;
      const children = new Map();
      for (const [name, bytes] of objects) {
        if (!name.startsWith(prefix)) continue;
        const rest = name.slice(prefix.length);
        const [head, ...tail] = rest.split("/");
        if (tail.length > 0) children.set(head, { name: head, id: null });
        else children.set(head, { name: head, id: `obj-${head}`, created_at: (objectMeta.get(name) || {}).createdAt || new Date(clock.now).toISOString(), metadata: { size: bytes.length } });
      }
      const sorted = [...children.values()].sort((a, b) => a.name.localeCompare(b.name));
      const offset = Number(body.offset || 0);
      const limit = Math.min(Number(body.limit || 100), leaks.listCap || 100);
      return send(res, 200, sorted.slice(offset, offset + limit));
    }
    const direct = /^\/storage\/v1\/object\/(?:(authenticated|public)\/)?([^/]+)\/(.+)$/.exec(p);
    if (direct && direct[2] === BUCKET) {
      const objectPath = decodeURIComponent(direct[3]);
      if (req.method === "GET") {
        if (direct[1] === "public") return leaks.publicBucket ? serveObject(req, res, undefined, objects.get(objectPath)) : send(res, 400, { error: "Bucket not found" });
        if (!isOwner || !objects.has(objectPath)) return send(res, 400, { statusCode: "404", error: "not_found", message: "Object not found" });
        const stored = objects.get(objectPath);
        const served = leaks.corruptDownload && stored.length > 8 ? Buffer.concat([stored.subarray(0, stored.length - 1), Buffer.from([stored[stored.length - 1] ^ 0xff])]) : stored;
        return serveObject(req, res, req.headers.range, served);
      }
      if (req.method === "POST") {
        if (!isOwner && !(who.kind === "user" && leaks.strangerWrites)) return send(res, 403, { error: "new row violates row-level security policy" });
        const upsert = String(req.headers["x-upsert"]) === "true";
        if (objects.has(objectPath) && !upsert) return send(res, 400, { statusCode: "409", error: "Duplicate", message: "The resource already exists" });
        if (!/^audio\/mpeg/.test(req.headers["content-type"] || "")) return send(res, 415, { statusCode: "415", error: "invalid_mime_type", message: "mime type not supported" });
        const body = await readBody(req);
        if (body.length > maxObjectBytes) return send(res, 413, { statusCode: "413", error: "Payload too large" });
        objects.set(objectPath, body);
        objectMeta.set(objectPath, { createdAt: new Date(clock.now).toISOString() });
        return send(res, 200, { Key: `${BUCKET}/${objectPath}` });
      }
      if (req.method === "DELETE") {
        if (!isOwner) return send(res, 403, { error: "forbidden" });
        if (!objects.has(objectPath)) return send(res, 400, { statusCode: "404", error: "not_found", message: "Object not found" });
        objects.delete(objectPath);
        objectMeta.delete(objectPath);
        return send(res, 200, { message: "Successfully deleted" });
      }
    }
    return send(res, 404, { error: "not found" });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  selfUrl = url;
  return {
    url, publishableKey, clock, log, episodes, transcripts, objects, object: fallback, users, leaks,
    recoveries, allowedRedirects, siteUrl, recoveryFragment, refreshTokens, rawUrls, objectMeta, writes, faults,
    config: { url, publishableKey, ownerEmail: "owner@example.test", ownerPassword: "owner-password-1", strangerEmail: "stranger@example.test", strangerPassword: "stranger-password-1" },
    // Time passes for the mock only; the checks' `sleep` hook calls this instead of waiting.
    sleep: async (ms) => clock.advance(ms),
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); })
  };
}

module.exports = { startMockSupabase };
