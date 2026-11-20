"use strict";

// Owner-run checks for the private-listening proof of concept. They exercise a REAL Supabase
// project over HTTPS exactly as a browser (or an attacker) could: with the publishable key only,
// as an anonymous caller, as a signed-in stranger and as the owner. Nothing here uses a secret or
// service-role key, so a pass really does describe what the public key can reach.
//
// The tests run this same code against a local mock of the Supabase HTTP API (with deliberately
// leaky variants), so the checks themselves are known to notice a hole. Secrets never reach the
// output: results carry status codes and short facts only, and `scrub` removes any credential
// that slipped into an error message.

const crypto = require("node:crypto");
const lite = require("../../cloud-poc/supabase-lite.js");

const { BUCKET } = lite;
const SYNTHETIC_ID = "poc-synthetic-tone";
const DEFAULT_EXPIRY_SECONDS = 6;

function pathForEpisode(id, revision) {
  return `episodes/${id}/${revision}.mp3`;
}

const encodePath = (p) => String(p).split("/").map(encodeURIComponent).join("/");

// A synthetic episode row for the catalog. Topic lists stay empty on purpose: no invented grammar claims.
function syntheticRow({ sha256, bytes, durationSec }) {
  const revision = sha256.slice(0, 16);
  return {
    id: SYNTHETIC_ID,
    revision,
    title: "Тестовый тон (синтетика, не урок)",
    goal: null,
    intent: "free_practice",
    lesson_number: null,
    current_topic_ids: [],
    review_topic_ids: [],
    requested_topic_ids: [],
    coverage_basis: "synthetic",
    coverage_verified: false,
    duration_sec: durationSec || null,
    created_at: new Date().toISOString(),
    audio_path: pathForEpisode(SYNTHETIC_ID, revision),
    audio_bytes: bytes,
    audio_sha256: sha256
  };
}

function sha256Of(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function requireEnv(env) {
  const need = {
    url: "SUPABASE_URL",
    publishableKey: "SUPABASE_PUBLISHABLE_KEY",
    ownerEmail: "CLOUD_POC_OWNER_EMAIL",
    ownerPassword: "CLOUD_POC_OWNER_PASSWORD",
    strangerEmail: "CLOUD_POC_STRANGER_EMAIL",
    strangerPassword: "CLOUD_POC_STRANGER_PASSWORD"
  };
  const config = {};
  const missing = [];
  for (const [key, name] of Object.entries(need)) {
    const value = env[name];
    if (!value || !String(value).trim()) missing.push(name);
    else config[key] = String(value).trim();
  }
  if (missing.length > 0) {
    const error = new Error(`Missing environment variables: ${missing.join(", ")}.`);
    error.missing = missing;
    throw error;
  }
  return config;
}

function makeScrubber(secrets) {
  const list = secrets.filter((s) => s && String(s).length >= 6).map(String);
  return (text) => {
    let out = String(text);
    for (const secret of list) out = out.split(secret).join("[redacted]");
    // Signed-URL tokens and bearer tokens, whatever else.
    return out.replace(/token=[^&\s"']+/g, "token=[redacted]").replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[jwt]");
  };
}

async function runChecks({ config, fetchImpl, sleep, expirySeconds = DEFAULT_EXPIRY_SECONDS, onResult }) {
  const doFetch = fetchImpl || fetch.bind(globalThis);
  const wait = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const base = lite.normalizeProjectUrl(config.url);
  const key = lite.assertPublishableKey(config.publishableKey);
  const results = [];
  const scrub = makeScrubber([config.ownerPassword, config.strangerPassword, key]);

  const record = (id, status, detail) => {
    const result = { id, status, detail: scrub(detail || "") };
    results.push(result);
    if (onResult) onResult(result);
  };
  const guard = async (id, fn) => {
    try {
      await fn();
    } catch (error) {
      record(id, "fail", `check could not run: ${error.message}`);
    }
  };

  // A raw request with exactly the headers given: the publishable key as `apikey`, and a bearer
  // token only when the caller supplies one.
  async function http(method, path, { token, headers, body, raw } = {}) {
    const finalHeaders = { apikey: key, ...(headers || {}) };
    if (token) finalHeaders.Authorization = `Bearer ${token}`;
    let payload = body;
    if (body !== undefined && !raw) {
      payload = JSON.stringify(body);
      finalHeaders["Content-Type"] = "application/json";
    }
    const response = await doFetch(`${base}${path}`, { method, headers: finalHeaders, body: payload });
    const bytes = Buffer.from(await response.arrayBuffer());
    return { status: response.status, ok: response.ok, headers: response.headers, bytes, text: bytes.toString("utf8") };
  }
  const json = (response) => { try { return JSON.parse(response.text); } catch { return null; } };
  const rowsOf = (response) => { const data = json(response); return Array.isArray(data) ? data : []; };
  const fetchUrl = (url, headers) => doFetch(url, { headers: headers || {} }).then(async (response) => {
    const bytes = Buffer.from(await response.arrayBuffer());
    return { status: response.status, ok: response.ok, headers: response.headers, bytes };
  });

  const ownerClient = lite.createClient({ url: base, publishableKey: key, fetchImpl: doFetch });
  const strangerClient = lite.createClient({ url: base, publishableKey: key, fetchImpl: doFetch });

  // ---- setup: owner and stranger sign in; the synthetic row must already be seeded -------------
  let ownerSession;
  let strangerSession;
  let row;
  try {
    ownerSession = await ownerClient.signIn(config.ownerEmail, config.ownerPassword);
    strangerSession = await strangerClient.signIn(config.strangerEmail, config.strangerPassword);
  } catch (error) {
    record("setup-sign-in", "fail", `could not sign in the owner and the second test user: ${error.message}`);
    return results;
  }
  if (ownerSession.user && strangerSession.user && ownerSession.user.id === strangerSession.user.id) {
    record("setup-two-users", "fail", "the owner and the second test user are the same account; create a separate throw-away user");
    return results;
  }
  record("setup-sign-in", "pass", "owner and second test user signed in with the publishable key");
  try {
    const rows = await ownerClient.listEpisodes();
    row = rows.find((r) => r.id === SYNTHETIC_ID);
  } catch (error) {
    record("setup-catalog", "fail", `owner could not read the catalog: ${error.message}`);
    return results;
  }
  if (!row) {
    record("setup-catalog", "fail", `the synthetic episode ${SYNTHETIC_ID} is not in the catalog; run "npm run cloud-poc -- seed" first`);
    return results;
  }
  record("setup-catalog", "pass", "owner reads the catalog and sees the synthetic episode");
  const objectPath = row.audio_path;
  const total = Number(row.audio_bytes);
  const objectUrlPath = `/storage/v1/object/${BUCKET}/${encodePath(objectPath)}`;

  // ---- who may do what ---------------------------------------------------------------------------
  const hasRows = (r) => r.ok && rowsOf(r).length > 0;
  // Postgres/PostgREST report a policy or grant refusal as 42501 (401/403); Storage may wrap a 403 in a 400.
  const refusedForAuthorisation = (r) => {
    const body = json(r) || {};
    return !r.ok && (r.status === 401 || r.status === 403 || body.code === "42501" || ["401", "403"].includes(String(body.statusCode))
      || /row-level security|permission denied|unauthorized/i.test(r.text));
  };

  async function checkDenied(who, token) {
    const id = (name) => `${who}-${name}`;
    await guard(id("catalog"), async () => {
      const r = await http("GET", "/rest/v1/episodes?select=id,title,audio_path", { token });
      record(id("catalog"), hasRows(r) ? "fail" : "pass", `GET episodes -> ${r.status}${hasRows(r) ? `, ${rowsOf(r).length} row(s) leaked` : ", no rows"}`);
    });
    await guard(id("owner-table"), async () => {
      const r = await http("GET", "/rest/v1/app_owner?select=user_id", { token });
      record(id("owner-table"), hasRows(r) ? "fail" : "pass", `GET app_owner -> ${r.status}${hasRows(r) ? ", rows leaked" : ", no rows"}`);
    });
    await guard(id("unsigned-object"), async () => {
      const paths = [objectUrlPath, `/storage/v1/object/authenticated/${BUCKET}/${encodePath(objectPath)}`, `/storage/v1/object/public/${BUCKET}/${encodePath(objectPath)}`];
      const outcomes = [];
      for (const p of paths) outcomes.push((await http("GET", p, { token })).ok);
      record(id("unsigned-object"), outcomes.some(Boolean) ? "fail" : "pass", `unsigned object, authenticated and public routes -> ${outcomes.map((ok) => (ok ? "served" : "refused")).join("/")}`);
    });
    await guard(id("list-bucket"), async () => {
      const r = await http("POST", `/storage/v1/object/list/${BUCKET}`, { token, body: { prefix: "", limit: 10 } });
      record(id("list-bucket"), hasRows(r) ? "fail" : "pass", `list bucket -> ${r.status}${hasRows(r) ? ", object names leaked" : ", nothing listed"}`);
    });
    await guard(id("sign-url"), async () => {
      const r = await http("POST", `/storage/v1/object/sign/${BUCKET}/${encodePath(objectPath)}`, { token, body: { expiresIn: 60 } });
      const issued = Boolean(json(r) && (json(r).signedURL || json(r).signedUrl));
      record(id("sign-url"), r.ok && issued ? "fail" : "pass", `request a signed URL -> ${r.status}${r.ok && issued ? ", a URL was issued" : ", none issued"}`);
    });
    await guard(id("write"), async () => {
      // A probe that would be VALID if the policies let it through: a self-consistent row and path.
      // Otherwise a table constraint could reject it and make an open policy look closed. A refusal
      // must look like an authorisation refusal; a constraint error (409/23505, 400/23514) means the
      // write got past row-level security, and is reported as a failure, not a pass.
      const probeId = `poc-probe-${crypto.randomBytes(3).toString("hex")}`;
      const revision = "0".repeat(16);
      const probePath = pathForEpisode(probeId, revision);
      const probeRow = { ...row, id: probeId, revision, audio_sha256: "0".repeat(64), audio_path: probePath };
      const ownId = (token === strangerSession.access_token && strangerSession.user && strangerSession.user.id) || crypto.randomUUID();
      const verdicts = [];
      const judge = (name, r, rowsMeanFail) => {
        const wrote = rowsMeanFail ? hasRows(r) : r.ok;
        if (wrote) verdicts.push(`${name} SUCCEEDED (${r.status})`);
        else if (r.ok || refusedForAuthorisation(r)) verdicts.push(`${name} refused (${r.status})`);
        else verdicts.push(`${name} INCONCLUSIVE (${r.status}${json(r) && json(r).code ? `, ${json(r).code}` : ""}): not an authorisation refusal`);
      };
      judge("insert episode", await http("POST", "/rest/v1/episodes", { token, headers: { Prefer: "return=minimal" }, body: probeRow }), false);
      judge("update episode", await http("PATCH", `/rest/v1/episodes?id=eq.${encodeURIComponent(row.id)}`, { token, headers: { Prefer: "return=representation" }, body: { title: row.title } }), true);
      judge("insert owner row", await http("POST", "/rest/v1/app_owner", { token, headers: { Prefer: "return=minimal" }, body: { user_id: ownId } }), false);
      judge("upload object", await http("POST", `/storage/v1/object/${BUCKET}/${encodePath(probePath)}`, { token, headers: { "Content-Type": "audio/mpeg" }, body: Buffer.from("not audio"), raw: true }), false);
      record(id("write"), verdicts.some((v) => /SUCCEEDED|INCONCLUSIVE/.test(v)) ? "fail" : "pass", verdicts.join("; "));
    });
  }
  await guard("signup-disabled", async () => {
    const probeEmail = `cloud-poc-signup-probe-${crypto.randomBytes(5).toString("hex")}@example.com`;
    const r = await http("POST", "/auth/v1/signup", { body: { email: probeEmail, password: crypto.randomBytes(18).toString("base64url") } });
    const code = json(r) && json(r).error_code;
    // Only the documented "signup_disabled" proves sign-up is closed: a rate limit or an address the
    // service rejects would also be a non-2xx, and must not count as a pass.
    record("signup-disabled", r.ok ? "fail" : code === "signup_disabled" ? "pass" : "fail", r.ok
      ? `public sign-up is OPEN (${r.status}); disable it in the dashboard and delete the user ${probeEmail}`
      : code === "signup_disabled"
        ? `sign-up refused -> ${r.status} (signup_disabled)`
        : `INCONCLUSIVE: sign-up was refused with ${r.status}${code ? ` (${code})` : ""}, not signup_disabled. Wait a minute and run again, and check the dashboard setting`);
  });
  await guard("wrong-password", async () => {
    const r = await http("POST", "/auth/v1/token?grant_type=password", { body: { email: config.ownerEmail, password: `wrong-${crypto.randomBytes(6).toString("hex")}` } });
    record("wrong-password", r.ok ? "fail" : "pass", `sign-in with a wrong password -> ${r.status}`);
  });

  await checkDenied("anonymous", null);
  await checkDenied("stranger", strangerSession.access_token);

  await guard("owner-unsigned-object", async () => {
    const r = await http("GET", `/storage/v1/object/authenticated/${BUCKET}/${encodePath(objectPath)}`, { token: ownerSession.access_token });
    record("owner-unsigned-object", r.ok && r.bytes.length === total ? "pass" : "fail", `owner session reads the private object -> ${r.status}, ${r.bytes.length} of ${total} bytes`);
  });

  // ---- signed URL: Range, bearer behaviour, tampering --------------------------------------------
  let signed;
  await guard("signed-url-issued", async () => {
    signed = await ownerClient.signAudio(objectPath, 120);
    record("signed-url-issued", "pass", "owner session obtained a signed URL (not shown: it is a bearer credential)");
  });
  if (signed) {
    await guard("signed-url-full", async () => {
      const r = await fetchUrl(signed.url);
      record("signed-url-full", r.status === 200 && r.bytes.length === total ? "pass" : "fail", `GET without Range, no session header -> ${r.status}, ${r.bytes.length} of ${total} bytes`);
    });
    const ranges = [
      { id: "range-start", header: "bytes=0-99", from: 0, to: 99 },
      { id: "range-middle", header: "bytes=100-199", from: 100, to: 199 },
      { id: "range-suffix", header: "bytes=-50", from: total - 50, to: total - 1 }
    ];
    for (const range of ranges) {
      await guard(range.id, async () => {
        const r = await fetchUrl(signed.url, { Range: range.header });
        const contentRange = r.headers.get("content-range");
        const expected = `bytes ${range.from}-${range.to}/${total}`;
        const good = r.status === 206 && contentRange === expected && r.bytes.length === range.to - range.from + 1;
        record(range.id, good ? "pass" : "fail", `Range ${range.header} -> ${r.status}, Content-Range ${contentRange || "(none)"} (expected ${expected}), ${r.bytes.length} bytes`);
      });
    }
    await guard("range-headers", async () => {
      const r = await fetchUrl(signed.url, { Range: "bytes=0-9" });
      const type = (r.headers.get("content-type") || "").toLowerCase();
      const acceptRanges = (r.headers.get("accept-ranges") || "").toLowerCase();
      record("range-headers", type.startsWith("audio/mpeg") && acceptRanges === "bytes" ? "pass" : "info", `Content-Type ${type || "(none)"}, Accept-Ranges ${acceptRanges || "(none)"}`);
    });
    await guard("range-unsatisfiable", async () => {
      const r = await fetchUrl(signed.url, { Range: `bytes=${total + 1000}-` });
      record("range-unsatisfiable", r.status === 416 ? "pass" : "info", `a start beyond the end -> ${r.status} (416 expected; not a security property)`);
    });
    await guard("signed-url-tampered", async () => {
      const url = new URL(signed.url);
      const token = url.searchParams.get("token") || "";
      url.searchParams.set("token", token.slice(0, -2) + (token.endsWith("aa") ? "bb" : "aa"));
      const swapped = new URL(signed.url);
      swapped.pathname = swapped.pathname.replace(/[^/]+\.mp3$/, `${"f".repeat(16)}.mp3`);
      const a = await fetchUrl(url.toString(), { Range: "bytes=0-9" });
      const b = await fetchUrl(swapped.toString(), { Range: "bytes=0-9" });
      record("signed-url-tampered", a.ok || b.ok ? "fail" : "pass", `altered token -> ${a.status}, token reused for another object -> ${b.status}`);
    });
  }

  // ---- expiry: a short-lived URL must stop working ------------------------------------------------
  await guard("signed-url-expiry", async () => {
    const unused = await ownerClient.signAudio(objectPath, expirySeconds);
    // One second longer, so the two URLs are different strings even when signed in the same second.
    const used = await ownerClient.signAudio(objectPath, expirySeconds + 1);
    const before = await fetchUrl(used.url, { Range: "bytes=0-9" });
    await wait((expirySeconds + 3) * 1000);
    const afterUnused = await fetchUrl(unused.url, { Range: "bytes=0-9" });
    const afterUsed = await fetchUrl(used.url, { Range: "bytes=0-9" });
    record("signed-url-expiry", before.status === 206 && !afterUnused.ok ? "pass" : "fail",
      `${expirySeconds}s URL: before expiry -> ${before.status}; never-used URL after expiry -> ${afterUnused.status} (must be refused)`);
    record("signed-url-expiry-after-use", afterUsed.ok ? "info" : "pass",
      afterUsed.ok
        ? `an already-used URL was still served after expiry (${afterUsed.status}): a CDN cached copy, as documented. Treat expiry as best effort for content already fetched`
        : `an already-used URL after expiry -> ${afterUsed.status}`);
  });

  // ---- logout last: it ends the owner's session ---------------------------------------------------
  await guard("logout-revokes-refresh", async () => {
    const old = ownerSession;
    await ownerClient.signOut();
    const refreshed = await http("POST", "/auth/v1/token?grant_type=refresh_token", { body: { refresh_token: old.refresh_token } });
    record("logout-revokes-refresh", refreshed.ok ? "fail" : "pass", `refresh token after sign-out -> ${refreshed.status}`);
    const stale = await http("GET", "/rest/v1/episodes?select=id", { token: old.access_token });
    record("logout-access-token", "info", `the old short-lived access token after sign-out -> ${stale.status}${hasRows(stale) ? " (still valid until it expires, as stateless tokens are)" : ""}`);
  });
  await strangerClient.signOut();
  return results;
}

// Owner-session upload of the synthetic fixture and its catalog row. Idempotent: an object or row
// that already exists is left alone.
async function seedSynthetic({ config, fetchImpl, audio, durationSec }) {
  const doFetch = fetchImpl || fetch.bind(globalThis);
  const client = lite.createClient({ url: config.url, publishableKey: config.publishableKey, fetchImpl: doFetch });
  await client.signIn(config.ownerEmail, config.ownerPassword);
  const token = (await client.getSession()).access_token;
  const row = syntheticRow({ sha256: sha256Of(audio), bytes: audio.length, durationSec });
  const headers = { apikey: config.publishableKey, Authorization: `Bearer ${token}` };

  const upload = await doFetch(`${client.baseUrl}/storage/v1/object/${BUCKET}/${encodePath(row.audio_path)}`, {
    method: "POST", headers: { ...headers, "Content-Type": "audio/mpeg", "x-upsert": "false" }, body: audio
  });
  const uploadText = upload.ok ? "" : await upload.text();
  const uploaded = upload.ok ? "uploaded" : (upload.status === 409 || /already exists|Duplicate/i.test(uploadText)) ? "already present" : null;
  if (!uploaded) throw new Error(`Upload was refused (${upload.status}). Is the owner row set and the write migration applied?`);

  const insert = await doFetch(`${client.baseUrl}/rest/v1/episodes`, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify(row)
  });
  const inserted = insert.ok ? "inserted" : insert.status === 409 ? "already present" : null;
  if (!inserted) throw new Error(`Catalog insert was refused (${insert.status}).`);
  await client.signOut();
  return { id: row.id, path: row.audio_path, bytes: row.audio_bytes, object: uploaded, row: inserted };
}

async function cleanupSynthetic({ config, fetchImpl }) {
  const doFetch = fetchImpl || fetch.bind(globalThis);
  const client = lite.createClient({ url: config.url, publishableKey: config.publishableKey, fetchImpl: doFetch });
  await client.signIn(config.ownerEmail, config.ownerPassword);
  const rows = (await client.listEpisodes()).filter((r) => r.id === SYNTHETIC_ID);
  const token = (await client.getSession()).access_token;
  const headers = { apikey: config.publishableKey, Authorization: `Bearer ${token}` };
  let removed = 0;
  for (const row of rows) {
    const object = await doFetch(`${client.baseUrl}/storage/v1/object/${BUCKET}/${encodePath(row.audio_path)}`, { method: "DELETE", headers });
    const catalog = await doFetch(`${client.baseUrl}/rest/v1/episodes?id=eq.${encodeURIComponent(row.id)}`, { method: "DELETE", headers });
    if (!object.ok || !catalog.ok) throw new Error(`Cleanup was refused (object ${object.status}, row ${catalog.status}).`);
    removed += 1;
  }
  await client.signOut();
  return { removed };
}

module.exports = { runChecks, seedSynthetic, cleanupSynthetic, requireEnv, syntheticRow, sha256Of, makeScrubber, SYNTHETIC_ID, DEFAULT_EXPIRY_SECONDS };
