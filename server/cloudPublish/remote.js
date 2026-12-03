"use strict";

// The publisher's whole view of the Supabase project, over plain HTTPS with the publishable key and
// the owner's own short-lived session. There is no other credential: no service-role or secret key,
// no database password. The same account, and therefore the same row-level-security permissions,
// is used on the PC and on the phone; this module is what makes the PC side able to write.
//
// Every request refuses redirects (a redirect could carry the token elsewhere), has a timeout, and
// reads at most a known number of bytes. Error messages never contain a URL, a token or a body.

const lite = require("../../listener/js/supabase-lite.js");
const { createHash, randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { ORIGINAL_FILES } = require("../cloudLibrary/cloudLibraryPackage");
const { validPointer, hasExpectedPointer, catalogConflict, preflight } = require("../cloudLibrary/catalogPointer");
const {
  BUCKET, CODES, PublishError, isManagedId, sha256Hex
} = require("./common");

const CATALOG_COLUMNS = Object.freeze([
  "id", "revision", "title", "goal", "intent", "lesson_number", "current_topic_ids", "review_topic_ids", "requested_topic_ids",
  "coverage_basis", "coverage_verified", "duration_sec", "created_at", "published_at", "audio_path", "audio_bytes", "audio_sha256"
]);
const TRANSCRIPT_COLUMNS = Object.freeze(["episode_id", "revision", "body_sha256", "body_bytes", "has_sync"]);
const PAGE_SIZE = 100;
const MAX_PAGES = 200;
const JSON_MAX_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 60 * 1000;
const TRANSFER_TIMEOUT_MS = 10 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const REV = /^[0-9a-f]{64}$/;
const FILE_LIMIT = 50 * 1024 * 1024;
const PACKAGE_LIMIT = 128 * 1024 * 1024;
const invalidLibrary = () => { throw new PublishError(CODES.PRECONDITION, "Cloud library package failed verification."); };
function libraryResponseError(r, commit = false) {
  const body = r.json();
  if (r.status === 401 || r.status === 403) return new PublishError(CODES.DENIED, "Cloud library access denied.");
  if ([402, 413, 429, 507].includes(r.status) || (body?.code === "23514" && body.message === "LIBRARY_PACKAGE_TOO_LARGE")) {
    return new PublishError(CODES.TOO_LARGE, "Cloud library quota or transfer limit reached.");
  }
  // PostgREST maps SQLSTATE to HTTP status. A generic serialization error (or
  // a generic HTTP 409) is not evidence that the catalog changed.
  if (commit && r.status === 409 && body?.code === "PT409" && body.message === "LIBRARY_CATALOG_STALE") return catalogConflict();
  if (commit && r.status === 409 && body?.code === "PT409" &&
      ["LIBRARY_OPERATION_CONFLICT", "LIBRARY_REVISION_CONFLICT", "LIBRARY_TRANSCRIPT_CONFLICT", "LIBRARY_CATALOG_CONFLICT"].includes(body.message)) {
    return Object.assign(new Error("Immutable cloud library data conflicts with this operation."), { code: "CLOUD_LIBRARY_IMMUTABLE_CONFLICT" });
  }
  if (r.status >= 500) return new PublishError(CODES.NETWORK, "Cloud library service unavailable.");
  return null;
}
function safeLibraryFile(name) {
  if (typeof name !== "string" || name.length > 240 || name.split("/").some(part =>
    !/^[a-z0-9][a-z0-9._-]{0,99}$/.test(part) || part.endsWith(".") ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/.test(part))) invalidLibrary();
  if (!ORIGINAL_FILES.includes(name) && !["study.json", "manifest.json", "transcript.json", "source-inputs/manifest.json"].includes(name) &&
    !/^source-inputs\/image-[0-9]{3,}\.(png|jpg|webp)$/.test(name)) invalidLibrary();
  return name;
}

function verifyManifest(manifest, episodeId, revisionId) {
  if (!UUID.test(episodeId) || !REV.test(revisionId) || manifest?.schemaVersion !== 1 ||
    manifest.episodeId !== episodeId || manifest.packageRevision !== revisionId ||
    !REV.test(manifest.packageSha256) || typeof manifest.title !== "string" ||
    !manifest.title.length || Array.from(manifest.title).length > 200 ||
    !Array.isArray(manifest.files) || manifest.files.length > 256) invalidLibrary();
  const entries = new Map();
  let total = 0;
  for (const file of manifest.files) {
    const name = safeLibraryFile(file?.relativePath);
    if (name === "manifest.json" || entries.has(name) || !REV.test(file.sha256) ||
      !Number.isSafeInteger(file.size) || file.size < 0 || file.size > FILE_LIMIT) invalidLibrary();
    total += file.size;
    entries.set(name, file);
  }
  const audio = entries.get("audio.mp3");
  if (ORIGINAL_FILES.some(name => !entries.get(name)?.size) ||
    ([...entries.keys()].some(n => n.startsWith("source-inputs/")) && !entries.get("source-inputs/manifest.json")?.size) ||
    total > PACKAGE_LIMIT || !audio?.size || audio.sha256 !== manifest.audioSha256 ||
    audio.size !== manifest.audioSize || !entries.get("transcript.json")?.size) invalidLibrary();
  const inventory = [...entries.values()].filter(f => f.relativePath !== "transcript.json")
    .map(f => [f.relativePath, f.sha256]).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
  if (sha256Hex(Buffer.from(JSON.stringify([1, episodeId, inventory]))) !== revisionId) invalidLibrary();
  return entries;
}

const encodePath = (p) => String(p).split("/").map(encodeURIComponent).join("/");

// Reads a response body, never more than maxBytes (a hostile or broken server cannot make us buffer without limit).
async function readLimited(response, maxBytes) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    try { await response.body.cancel(); } catch { /* already closed */ }
    throw new PublishError(CODES.TOO_LARGE, "The server sent more data than expected.");
  }
  if (!response.body) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw new PublishError(CODES.TOO_LARGE, "The server sent more data than expected.");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

const parseJson = (bytes) => {
  if (!bytes.length) return null;
  try { return JSON.parse(bytes.toString("utf8")); } catch { return null; }
};

// "0-99/250", "*/0" or the object form "bytes 0-0/3000" -> { from, to, total }, or null when absent or unreadable.
function parseContentRange(value) {
  const m = /^(?:bytes )?(?:(\d+)-(\d+)|\*)\/(\d+)$/.exec(String(value || "").trim());
  return m ? { from: m[1] === undefined ? null : Number(m[1]), to: m[2] === undefined ? null : Number(m[2]), total: Number(m[3]) } : null;
}

function createRemote({ url, publishableKey, fetchImpl, scrub, requestTimeoutMs, transferTimeoutMs, preparedIdentity, persistentStore, now }) {
  let base;
  let key;
  try {
    base = lite.normalizeProjectUrl(url);
    key = lite.assertPublishableKey(publishableKey);
  } catch (error) {
    const messages = {
      secret_key: "That is a secret or service-role key. This tool accepts only the project's publishable key (sb_publishable_...).",
      no_key: "SUPABASE_PUBLISHABLE_KEY is empty.",
      unknown_key: "SUPABASE_PUBLISHABLE_KEY does not look like a Supabase publishable key (sb_publishable_...).",
      bad_url: "SUPABASE_URL must be the project's https://<ref>.supabase.co address, with nothing after it."
    };
    throw new PublishError(CODES.CONFIG, messages[error && error.code] || "The Supabase connection settings are not valid.");
  }
  if (preparedIdentity && base !== preparedIdentity.projectId) throw new PublishError(CODES.CONFIG, "Project differs from the verified runtime.");
  const rawFetch = fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  if (!rawFetch) throw new PublishError(CODES.CONFIG, "fetch is not available (Node 18 or newer is required).");
  const clean = typeof scrub === "function" ? scrub : (text) => String(text);
  const shortTimeout = requestTimeoutMs || REQUEST_TIMEOUT_MS;
  const longTimeout = transferTimeoutMs || TRANSFER_TIMEOUT_MS;

  // Every call to the server goes through here: no redirects, a timeout, and network failures
  // reduced to one fixed message (the underlying error text is not trusted to be free of URLs).
  const guarded = (target, init, timeoutMs) => rawFetch(target, { ...init, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
  const newClient = (store) => lite.createClient({ url: base, publishableKey: key, fetchImpl: (target, init) => guarded(target, init, shortTimeout), store, now });
  let client = newClient();
  let memorySession = null;
  let persistenceVerified = false;
  const memoryStore = {
    get: () => memorySession,
    set: async (session) => {
      const previous = memorySession;
      if (persistentStore && persistenceVerified && previous &&
        (previous.access_token !== session.access_token || previous.refresh_token !== session.refresh_token)) {
        let persisted;
        try {
          persisted = await persistentStore.set(session, { refresh: true });
        } catch {
          throw new PublishError(CODES.STORAGE, "The remembered sign-in could not be updated in protected storage.");
        }
        if (persisted === false) throw new PublishError(CODES.AUTH, "The remembered sign-in has expired.");
      }
      memorySession = session;
    },
    clear: () => { memorySession = null; }
  };
  let sessionEpoch = randomUUID();
  const checkEpoch = epoch => {
    if (epoch !== sessionEpoch) throw new PublishError(CODES.AUTH, "The owner session changed.");
  };

  async function currentSession() {
    try {
      return await client.getSession();
    } catch (error) {
      if (error instanceof PublishError) throw error;
      if (error && (error.code === "network" || [408, 425, 429].includes(error.status) || error.status >= 500)) {
        throw new PublishError(CODES.NETWORK, "Supabase is temporarily unavailable; the remembered sign-in was kept.");
      }
      if (error && [400, 401, 403].includes(error.status)) {
        throw new PublishError(CODES.AUTH, "The Supabase sign-in is no longer valid.");
      }
      throw new PublishError(CODES.HTTP, "The Supabase sign-in could not be checked.");
    }
  }

  async function token() {
    const session = await currentSession();
    if (!session) throw new PublishError(CODES.AUTH, "The sign-in session is not available. Run the command again.");
    return session.access_token;
  }

  async function call(method, path, { headers, body, maxBytes = JSON_MAX_BYTES, long = false, epoch = sessionEpoch } = {}) {
    checkEpoch(epoch);
    const finalHeaders = { apikey: key, Authorization: `Bearer ${await token()}`, ...(headers || {}) };
    checkEpoch(epoch);
    let response;
    try {
      response = await guarded(`${base}${path}`, { method, headers: finalHeaders, body }, long ? longTimeout : shortTimeout);
    } catch {
      throw new PublishError(CODES.NETWORK, "The connection to Supabase failed or timed out. Nothing was lost: run plan again, then apply.");
    }
    let bytes;
    try {
      bytes = await readLimited(response, maxBytes);
    } catch (error) {
      if (error instanceof PublishError) throw error;
      throw new PublishError(CODES.NETWORK, "The connection to Supabase was interrupted while reading the answer.");
    }
    checkEpoch(epoch);
    return { status: response.status, ok: response.ok, headers: response.headers, bytes, json: () => parseJson(bytes) };
  }

  const reason = (r) => {
    const body = r.json();
    const code = body && (body.code || body.error_code || body.statusCode || body.error);
    return `${r.status}${code ? ` ${String(code).slice(0, 40)}` : ""}`;
  };
  const denied = (r) => r.status === 401 || r.status === 403;
  const fail = (what, r) => {
    if (denied(r)) return new PublishError(CODES.DENIED, `Supabase refused ${what} (${r.status}). Is this the owner account, and are the migrations applied?`);
    return new PublishError(CODES.HTTP, `Supabase could not ${what} (${clean(reason(r))}).`);
  };
  const looksMissing = (r) => {
    const body = r.json() || {};
    return r.status === 404 || String(body.statusCode) === "404" || /not.?found/i.test(String(body.error || body.message || ""));
  };
  const looksDuplicate = (r) => {
    const body = r.json() || {};
    return r.status === 409 || String(body.statusCode) === "409" || /duplicate|already exists/i.test(String(body.error || body.message || ""));
  };

  async function signIn(email, password) {
    const epoch = sessionEpoch = randomUUID();
    memorySession = null;
    client = newClient(memoryStore);
    try {
      const session = await client.signIn(email, password);
      checkEpoch(epoch);
      return { userId: session.user && session.user.id };
    } catch (error) {
      if (error && error.status === 400) throw new PublishError(CODES.AUTH, "Sign-in was refused: wrong e-mail address or password.");
      if (error && error.code === "network") throw new PublishError(CODES.NETWORK, "Cannot reach Supabase to sign in. Check SUPABASE_URL and the connection.");
      throw new PublishError(CODES.AUTH, `Sign-in failed (${(error && (error.status || error.code)) || "error"}).`);
    }
  }

  async function persistVerifiedSession({ explicitSignIn = false, previousSession = null } = {}) {
    const session = await currentSession();
    if (!session) throw new PublishError(CODES.AUTH, "The sign-in session is not available.");
    if (persistentStore) {
      const unchanged = previousSession &&
        previousSession.access_token === session.access_token &&
        previousSession.refresh_token === session.refresh_token;
      if (!unchanged) {
        let persisted;
        try {
          persisted = await persistentStore.set(session, { explicitSignIn, refresh: !explicitSignIn });
        } catch {
          throw new PublishError(CODES.STORAGE, "The remembered sign-in could not be saved in protected storage.");
        }
        if (persisted === false) throw new PublishError(CODES.STORAGE, "The remembered sign-in could not be saved in protected storage.");
      }
      persistenceVerified = true;
    }
    return session;
  }

  const signOut = async ({ clearPersistent = true } = {}) => {
    const old = client;
    client = newClient(memoryStore);
    sessionEpoch = randomUUID();
    let clearError = null;
    if (persistentStore && clearPersistent) {
      try { await persistentStore.clear(); } catch { clearError = true; }
    }
    let remoteError = null;
    try { await old.signOut(); } catch (error) { remoteError = error; }
    memorySession = null;
    if (clearError && remoteError) {
      throw new PublishError(CODES.LOGOUT_INCOMPLETE, "The remembered sign-in could not be removed from protected storage, and Supabase did not confirm remote sign-out.");
    }
    if (clearError) throw new PublishError(CODES.STORAGE, "The remembered sign-in could not be removed from protected storage.");
    if (remoteError) {
      throw new PublishError(CODES.REMOTE_SIGNOUT, "Local sign-in credentials were cleared, but Supabase did not confirm remote sign-out.");
    }
  };

  const restoreSession = (session) => {
    memorySession = session;
    persistenceVerified = false;
    client = newClient(memoryStore);
    sessionEpoch = randomUUID();
  };

  const getSession = () => currentSession();

  // The signed-in user must be THE owner: the only visible app_owner row is their own.
  async function assertOwner(userId) {
    const r = await call("GET", "/rest/v1/app_owner?select=user_id");
    if (!r.ok) {
      if (r.status === 408 || r.status === 425 || r.status === 429 || r.status >= 500) {
        throw new PublishError(CODES.NETWORK, "The project owner could not be checked because Supabase is temporarily unavailable.");
      }
      throw fail("check the owner record", r);
    }
    const rows = r.json();
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0].user_id !== userId ||
      (preparedIdentity && preparedIdentity.ownerId !== userId)) {
      throw new PublishError(CODES.NOT_OWNER, "This account is not the project's owner (public.app_owner). Nothing was changed.");
    }
  }

  // A whole table, page by page. Completeness is PROVEN from the server's own total, never assumed: a short page,
  // a server-side row cap or a table that changes while it is read all end in an error, so a diff can never be
  // computed from a partial list. `noun` only words the error messages.
  async function listAllRows(resource, columns, order, noun, keyOf, { allowMissing = false } = {}) {
    const rows = [];
    let total = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const r = await call("GET", `/rest/v1/${resource}?select=${columns.join(",")}&order=${order}&limit=${PAGE_SIZE}&offset=${rows.length}`, { headers: { Prefer: "count=exact" } });
      if (!r.ok && allowMissing && tableMissing(r)) return null;
      if (!r.ok) throw fail(`read the ${noun}`, r);
      const batch = r.json();
      const range = parseContentRange(r.headers.get("content-range"));
      if (!Array.isArray(batch) || !range) {
        throw new PublishError(CODES.INCOMPLETE_LISTING, `Supabase did not report the ${noun} size, so completeness cannot be proven. Nothing was changed.`);
      }
      if (total !== null && range.total !== total) throw new PublishError(CODES.INCOMPLETE_LISTING, `The ${noun} changed while it was being read. Run the command again.`);
      total = range.total;
      rows.push(...batch);
      if (rows.length === total) break;
      if (batch.length === 0 || rows.length > total) {
        throw new PublishError(CODES.INCOMPLETE_LISTING, `The ${noun} listing stopped before its reported size. Nothing was changed.`);
      }
    }
    if (total === null || rows.length !== total || new Set(rows.map((row) => row && keyOf(row))).size !== rows.length) {
      throw new PublishError(CODES.INCOMPLETE_LISTING, `The ${noun} listing is incomplete or inconsistent. Nothing was changed.`);
    }
    return rows;
  }

  async function listCatalog() {
    const rows = await listAllRows("episodes", CATALOG_COLUMNS, "id.asc", "catalog", (row) => row.id);
    for (const row of rows) {
      if (!row || typeof row.id !== "string" || typeof row.revision !== "string" || typeof row.audio_path !== "string") {
        throw new PublishError(CODES.BAD_RESPONSE, "A catalog row has an unexpected shape.");
      }
    }
    return rows;
  }

  // The table of texts is created by its own migration. Not being there is an answer, not a failure: the caller
  // decides whether that matters (it does when a text would be published).
  const tableMissing = (r) => looksMissing(r) || /PGRST205|42P01/.test(String((r.json() || {}).code || ""));

  // What texts exist, WITHOUT their bodies: episode, revision, size, hash, whether it carries timings.
  async function listTranscripts({ backup = false } = {}) {
    const columns = backup ? [...TRANSCRIPT_COLUMNS, "published_at"] : TRANSCRIPT_COLUMNS;
    const rows = await listAllRows("episode_transcripts", columns, "episode_id.asc,revision.asc", "text list", (row) => `${row.episode_id}|${row.revision}`, { allowMissing: true });
    if (rows === null) return { available: false, rows: [] };
    for (const row of rows) {
      if (!row || typeof row.episode_id !== "string" || typeof row.revision !== "string" || typeof row.body_sha256 !== "string") {
        throw new PublishError(CODES.BAD_RESPONSE, "A text row has an unexpected shape.");
      }
    }
    return { available: true, rows };
  }

  // One text with its body, to prove what is stored is what was approved.
  async function downloadTranscript(episodeId, revision) {
    const r = await call("GET", `/rest/v1/episode_transcripts?select=body,body_sha256,has_sync&${filterQuery({ episode_id: episodeId, revision })}`);
    if (!r.ok) throw fail("read a text back for verification", r);
    const rows = r.json();
    return Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  }

  // Does the object exist, and how big is it? One byte is requested, never the file.
  async function statObject(path) {
    const r = await call("GET", `/storage/v1/object/authenticated/${BUCKET}/${encodePath(path)}`, { headers: { Range: "bytes=0-0" }, maxBytes: 4096 }).catch((error) => {
      // A server that ignores Range sends the whole file: the size is in its header, the body is not needed.
      if (error instanceof PublishError && error.code === CODES.TOO_LARGE) return { tooLarge: true };
      throw error;
    });
    if (r.tooLarge) return { exists: true, size: null };
    if (r.status === 206) {
      const range = parseContentRange(r.headers.get("content-range"));
      if (!range) throw new PublishError(CODES.BAD_RESPONSE, "The object answered a range request without a size.");
      return { exists: true, size: range.total };
    }
    if (r.ok) return { exists: true, size: r.bytes.length };
    if (looksMissing(r)) return { exists: false, size: null };
    throw fail("look at an object", r);
  }

  async function downloadObject(path, maxBytes) {
    const r = await call("GET", `/storage/v1/object/authenticated/${BUCKET}/${encodePath(path)}`, { maxBytes, long: true });
    if (r.ok) return r.bytes;
    if (looksMissing(r)) throw new PublishError(CODES.VERIFY_FAILED, "The uploaded object cannot be read back.");
    throw fail("download an object for verification", r);
  }

  // Never an upsert: an existing object is reported, not overwritten.
  async function uploadObject(path, bytes) {
    const r = await call("POST", `/storage/v1/object/${BUCKET}/${encodePath(path)}`, {
      headers: { "Content-Type": "audio/mpeg", "x-upsert": "false" }, body: bytes, long: true
    });
    if (r.ok) return { created: true };
    if (looksDuplicate(r)) return { created: false };
    throw fail("accept the upload", r);
  }

  const jsonHeaders = { "Content-Type": "application/json", Prefer: "return=representation" };
  const filterQuery = (filters) => Object.entries(filters).map(([name, value]) => `${encodeURIComponent(name)}=eq.${encodeURIComponent(value)}`).join("&");

  async function insertRow(row) {
    const r = await call("POST", "/rest/v1/episodes", { headers: jsonHeaders, body: JSON.stringify(row) });
    if (r.ok) return { inserted: true };
    if (looksDuplicate(r)) return { inserted: false };
    throw fail("insert the catalog row", r);
  }

  // A write that must match the row's current state (the filters). Zero matching rows is not an
  // error of the request but a failed precondition: somebody else changed the row.
  async function patchRow(filters, patch) {
    const r = await call("PATCH", `/rest/v1/episodes?${filterQuery(filters)}`, { headers: jsonHeaders, body: JSON.stringify(patch) });
    if (!r.ok) throw fail("update the catalog row", r);
    const rows = r.json();
    return { changed: Array.isArray(rows) ? rows.length : 0 };
  }

  async function deleteRow(filters) {
    const r = await call("DELETE", `/rest/v1/episodes?${filterQuery(filters)}`, { headers: { Prefer: "return=representation" } });
    if (!r.ok) throw fail("delete the catalog row", r);
    const rows = r.json();
    return { changed: Array.isArray(rows) ? rows.length : 0 };
  }

  // The text table. A missing table here is a migration that was not applied, said so in plain words.
  const textFail = (what, r) => (tableMissing(r)
    ? new PublishError(CODES.MIGRATION, "The text table does not exist in Supabase. Apply supabase/migrations/20261121000100_episode_transcripts.sql in the SQL editor, then plan again. Nothing was changed.")
    : fail(what, r));

  async function insertTranscript(row) {
    const r = await call("POST", "/rest/v1/episode_transcripts", { headers: jsonHeaders, body: JSON.stringify(row) });
    if (r.ok) return { inserted: true };
    if (looksDuplicate(r)) return { inserted: false };
    throw textFail("insert the text", r);
  }

  async function patchTranscript(filters, patch) {
    const r = await call("PATCH", `/rest/v1/episode_transcripts?${filterQuery(filters)}`, { headers: jsonHeaders, body: JSON.stringify(patch) });
    if (!r.ok) throw textFail("update the text", r);
    const rows = r.json();
    return { changed: Array.isArray(rows) ? rows.length : 0 };
  }

  async function deleteTranscripts(filters) {
    const r = await call("DELETE", `/rest/v1/episode_transcripts?${filterQuery(filters)}`, { headers: { Prefer: "return=representation" } });
    if (!r.ok) throw textFail("delete the text", r);
    const rows = r.json();
    return { changed: Array.isArray(rows) ? rows.length : 0 };
  }

  // Immediate children of a prefix: folders (id null) and files with their size and creation time.
  async function listChildren(prefix, strict = false) {
    const items = [];
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const r = await call("POST", `/storage/v1/object/list/${BUCKET}`, {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prefix, limit: PAGE_SIZE, offset: items.length, sortBy: { column: "name", order: "asc" } })
      });
      if (!r.ok) throw fail("list storage objects", r);
      const batch = r.json();
      if (!Array.isArray(batch)) throw new PublishError(CODES.BAD_RESPONSE, "The storage listing has an unexpected shape.");
      for (const item of batch) {
        if (!item || typeof item.name !== "string") throw new PublishError(CODES.BAD_RESPONSE, "A storage listing entry has an unexpected shape.");
        items.push(item);
      }
      // Strict inventory requires an empty final page, even if a server caps page size below our request.
      if (batch.length === 0 || (!strict && batch.length < PAGE_SIZE)) return items;
    }
    throw new PublishError(CODES.INCOMPLETE_LISTING, "The storage listing is too long to be read completely.");
  }

  // Every object under episodes/<id>/ for each managed id folder, plus the unmanaged folders that were skipped.
  async function listEpisodeObjects({ strict = false } = {}) {
    const incomplete = () => { throw new PublishError(CODES.INCOMPLETE_LISTING, "Unexpected entry in legacy audio bucket."); };
    let hasEpisodes;
    if (strict) {
      const root = await listChildren("", true);
      if (root.length > 1 || root.some(item => item.name !== "episodes" || item.id !== null)) incomplete();
      hasEpisodes = root.length === 1;
    }
    const folders = await listChildren("episodes", strict);
    if (strict && hasEpisodes !== (folders.length > 0)) incomplete();
    const objects = [];
    const skippedFolders = [];
    const seenFolders = new Set();
    for (const folder of folders) {
      if (strict && (!isManagedId(folder.name) || folder.id !== null || seenFolders.has(folder.name))) incomplete();
      seenFolders.add(folder.name);
      if (!isManagedId(folder.name)) {
        skippedFolders.push(folder.name);
        continue;
      }
      const files = await listChildren(`episodes/${folder.name}`, strict);
      if (strict && !files.length) incomplete();
      for (const file of files) {
        if (strict && (!file.id || !/^[a-f0-9]{16}\.mp3$/.test(file.name))) incomplete();
        if (file.id === null || file.id === undefined) continue; // a nested folder is not ours
        objects.push({
          path: `episodes/${folder.name}/${file.name}`,
          size: Number(file.metadata && file.metadata.size),
          createdAt: file.created_at || null
        });
      }
    }
    return { objects, skippedFolders, ...(strict ? { strict: true } : {}) };
  }

  // Removing a storage object always goes through the Storage API (a SQL delete would orphan the file). A
  // missing object counts as already removed, so a retry is harmless.
  async function deleteObject(path) {
    const r = await call("DELETE", `/storage/v1/object/${BUCKET}/${encodePath(path)}`);
    if (r.ok || looksMissing(r)) return;
    throw fail("delete an object", r);
  }

  async function getCloudLibraryIdentity(binding) {
    const epoch = sessionEpoch;
    const session = await currentSession();
    if (!session?.user?.id) throw new PublishError(CODES.AUTH, "Cloud library requires an owner session.");
    const r = await call("GET", "/rest/v1/app_owner?select=user_id", { epoch });
    if (!r.ok) throw libraryResponseError(r) || fail("check the CloudLibrary owner", r);
    const rows = r.json();
    const ownerId = session.user.id;
    if (!UUID.test(ownerId) || !Array.isArray(rows) || rows.length !== 1 || rows[0].user_id !== ownerId ||
      (preparedIdentity && preparedIdentity.ownerId !== ownerId) ||
      (binding && (binding.ownerId !== ownerId || binding.projectId !== base))) {
      throw new PublishError(CODES.NOT_OWNER, "The session does not match the cloud library owner and project.");
    }
    return { ownerId, projectId: base, sessionEpoch: epoch, expiresAt: session.expires_at * 1000 };
  }

  function libraryObjectPath(ownerId, episodeId, revisionId, relativePath) {
    if (!UUID.test(ownerId) || !UUID.test(episodeId) || !REV.test(revisionId)) invalidLibrary();
    return encodePath(`${ownerId}/${episodeId}/${revisionId}/${safeLibraryFile(relativePath)}`);
  }

  async function uploadCloudLibraryObject(identity, episodeId, revisionId, relativePath, bytes) {
    const objectPath = libraryObjectPath(identity.ownerId, episodeId, revisionId, relativePath);
    const mime = relativePath === "audio.mp3" ? "audio/mpeg"
      : /\.(png|jpe?g|webp)$/i.test(relativePath) ? "application/octet-stream"
      : relativePath.endsWith(".json") ? "application/json"
      : "text/plain";
    const r = await call("POST", `/storage/v1/object/private-library/${objectPath}`, {
      headers: { "Content-Type": mime, "x-upsert": "false" }, body: bytes, long: true, epoch: identity.sessionEpoch
    });
    if (!r.ok) {
      const error = libraryResponseError(r);
      if (error || !looksDuplicate(r)) throw error || fail("upload a CloudLibrary object", r);
    }
    const readback = await call("GET", `/storage/v1/object/authenticated/private-library/${objectPath}`, { maxBytes: bytes.length, long: true, epoch: identity.sessionEpoch });
    if (!readback.ok) throw libraryResponseError(readback) || fail("verify a cloud library upload", readback);
    if (readback.bytes.length !== bytes.length || sha256Hex(readback.bytes) !== sha256Hex(bytes)) {
      throw new PublishError(CODES.VERIFY_FAILED, "CloudLibrary object readback did not match size and SHA-256.");
    }
  }

  async function libraryRows(resource, columns, filters, epoch) {
    const r = await call("GET", `/rest/v1/${resource}?select=${columns}&${filterQuery(filters)}`, { epoch });
    if (!r.ok) throw libraryResponseError(r) || fail("read the cloud library", r);
    const rows = r.json();
    if (!Array.isArray(rows) || rows.length > 1 || (rows.length === 1 && (!rows[0] || typeof rows[0] !== "object" || Array.isArray(rows[0])))) invalidLibrary();
    return rows[0] ?? null;
  }

  async function readCloudLibraryConsent(binding) {
    const id = await getCloudLibraryIdentity(binding);
    return libraryRows("library_consents", "user_id,categories,accepted_at,revoked_at,schema_version", { user_id: id.ownerId }, id.sessionEpoch);
  }

  async function requireCloudGrant(id, binding) {
    const consent = await libraryRows("library_consents", "accepted_at,revoked_at",
      { user_id: id.ownerId }, id.sessionEpoch);
    if (!consent || consent.revoked_at !== null || consent.accepted_at !== binding.acceptedAt) {
      throw new PublishError(CODES.PRECONDITION, "The cloud library consent changed.");
    }
  }

  async function listCloudLibraryCatalog() {
    const id = await getCloudLibraryIdentity();
    const columns = ["episode_id","owner_id","switch_id","active_revision","previous_revision","manifest_sha256","listener_visible",
      ...CATALOG_COLUMNS.filter(c => !["id","revision"].includes(c)), "updated_at"];
    const rows = await listAllRows("library_catalog", columns, "episode_id.asc", "cloud library", row => row.episode_id);
    checkEpoch(id.sessionEpoch);
    for (const row of rows) {
      if (row.owner_id !== id.ownerId || !UUID.test(row.episode_id) || !validPointer(row.active_revision, row.switch_id, false) ||
        !REV.test(row.manifest_sha256) || (row.previous_revision !== null && !REV.test(row.previous_revision)) ||
        row.audio_path !== `${id.ownerId}/${row.episode_id}/${row.active_revision}/audio.mp3`) invalidLibrary();
    }
    return rows;
  }

  async function readLibraryBlob(identity, episodeId, revisionId, name, limit) {
    const object = libraryObjectPath(identity.ownerId, episodeId, revisionId, name);
    const r = await call("GET", `/storage/v1/object/authenticated/private-library/${object}`, {
      maxBytes: limit, long: true, epoch: identity.sessionEpoch
    });
    if (!r.ok) throw libraryResponseError(r) || fail("read an immutable cloud library file", r);
    return r.bytes;
  }

  async function listCloudLibraryRevisions() {
    const id = await getCloudLibraryIdentity();
    const rows = await listAllRows("library_revisions", ["episode_id","revision","owner_id","manifest_sha256"],
      "episode_id.asc,revision.asc", "cloud revisions", r => `${r.episode_id}/${r.revision}`);
    checkEpoch(id.sessionEpoch);
    if (rows.some(r => r.owner_id !== id.ownerId || !UUID.test(r.episode_id) || !REV.test(r.revision) ||
      !REV.test(r.manifest_sha256))) invalidLibrary();
    return rows;
  }

  async function readCloudLibraryRevision(episodeId, revisionId) {
    if (!UUID.test(episodeId) || !REV.test(revisionId)) invalidLibrary();
    const id = await getCloudLibraryIdentity();
    const row = await libraryRows("library_revisions", "manifest_sha256,package_sha256,package_bytes,audio_sha256,audio_bytes",
      { owner_id: id.ownerId, episode_id: episodeId, revision: revisionId }, id.sessionEpoch);
    if (!row) throw new PublishError(CODES.PRECONDITION, "Cloud library revision not found.");
    const manifestBytes = await readLibraryBlob(id, episodeId, revisionId, "manifest.json", JSON_MAX_BYTES);
    const manifestSha256 = sha256Hex(manifestBytes);
    if (manifestSha256 !== row.manifest_sha256) invalidLibrary();
    const manifest = parseJson(manifestBytes);
    verifyManifest(manifest, episodeId, revisionId);
    const packageBytes = manifest.files.reduce((sum, f) => sum + f.size, manifestBytes.length);
    if (row.package_bytes !== packageBytes || row.package_sha256 !== manifest.packageSha256 ||
      row.audio_sha256 !== manifest.audioSha256 || row.audio_bytes !== manifest.audioSize) invalidLibrary();
    return { ...id, manifestBytes, manifestSha256, manifest, packageBytes };
  }

  async function verifiedFile(id, episodeId, revisionId, file) {
    const bytes = await readLibraryBlob(id, episodeId, revisionId, file.relativePath, file.size);
    if (bytes.length !== file.size || sha256Hex(bytes) !== file.sha256) invalidLibrary();
    return bytes;
  }

  async function downloadCloudLibraryFile(ownerId, episodeId, revisionId, relativePath) {
    safeLibraryFile(relativePath);
    const id = await readCloudLibraryRevision(episodeId, revisionId);
    if (id.ownerId !== ownerId) invalidLibrary();
    if (relativePath === "manifest.json") return id.manifestBytes;
    const file = id.manifest.files.find(f => f.relativePath === relativePath);
    if (!file) invalidLibrary();
    return verifiedFile(id, episodeId, revisionId, file);
  }

  async function readCloudLibraryPackage(episodeId, revisionId) {
    const id = await readCloudLibraryRevision(episodeId, revisionId);
    const files = new Map([["manifest.json", id.manifestBytes]]);
    const digest = createHash("sha256").update(`${episodeId}:${revisionId}:`);
    for (const file of id.manifest.files) {
      const bytes = await verifiedFile(id, episodeId, revisionId, file);
      files.set(file.relativePath, bytes);
      digest.update(file.relativePath).update(Buffer.from(file.sha256, "hex")).update(bytes);
    }
    if (digest.digest("hex") !== id.manifest.packageSha256) invalidLibrary();
    const transcript = await libraryRows("library_transcripts", "body_sha256,body_bytes,has_sync",
      { owner_id: id.ownerId, episode_id: episodeId, revision: revisionId }, id.sessionEpoch);
    const bytes = files.get("transcript.json");
    if (!transcript?.has_sync || transcript.body_sha256 !== sha256Hex(bytes) ||
      transcript.body_bytes !== bytes.length || parseJson(bytes)?.revision !== revisionId) invalidLibrary();
    return { ...id, files };
  }

  async function commitCloudLibraryOperation(operation, readFile) {
    const invalid = invalidLibrary;
    const manifest = operation.manifest;
    const entries = verifyManifest(manifest, operation.episodeId, operation.revisionId);
    if (!UUID.test(operation.operationId) || !operation.binding?.acceptedAt || entries.size + 1 !== operation.files.length) invalid();
    const identity = await getCloudLibraryIdentity(operation.binding);
    const manifestBytes = await readFile("manifest.json");
    const manifestSha256 = sha256Hex(manifestBytes);
    if (manifestBytes.length > JSON_MAX_BYTES || !isDeepStrictEqual(manifest, parseJson(manifestBytes))) invalid();
    const expected = new Map(entries);
    expected.set("manifest.json", { size: manifestBytes.length, sha256: manifestSha256 });
    for (const file of operation.files) {
      const match = expected.get(file.relativePath);
      if (!match || match.size !== file.size || match.sha256 !== file.sha256) invalid();
      expected.delete(file.relativePath);
    }
    const digest = createHash("sha256").update(`${operation.episodeId}:${operation.revisionId}:`);
    for (const file of manifest.files) {
      const bytes = await readFile(file.relativePath);
      if (bytes.length !== file.size || sha256Hex(bytes) !== file.sha256) invalid();
      if (file.relativePath === "audio.mp3" && (!bytes.length || manifest.audioSize !== bytes.length
        || manifest.audioSha256 !== file.sha256)) invalid();
      if (file.relativePath === "transcript.json" && parseJson(bytes)?.revision !== operation.revisionId) invalid();
      digest.update(file.relativePath).update(Buffer.from(file.sha256, "hex")).update(bytes);
    }
    if (digest.digest("hex") !== manifest.packageSha256) invalid();
    const prior = await preflight(operation, reconcileCloudLibraryOperation, readCloudLibraryCatalogPointer);
    checkEpoch(identity.sessionEpoch);
    if (prior.committed) return prior;
    try {
      for (const file of operation.files) {
        const bytes = await readFile(file.relativePath);
        if (bytes.length !== file.size || sha256Hex(bytes) !== file.sha256) invalid();
        await requireCloudGrant(identity, operation.binding);
        await uploadCloudLibraryObject(identity, operation.episodeId, operation.revisionId, file.relativePath, bytes);
      }
    } catch (error) {
      // Another copy of this exact operation may have sealed the prefix
      // between our initial receipt check and the last Storage request.
      checkEpoch(identity.sessionEpoch);
      const concurrent = await reconcileCloudLibraryOperation(operation);
      checkEpoch(identity.sessionEpoch);
      if (concurrent.committed) return concurrent;
      throw error;
    }
    return switchRevision(identity, operation, manifestBytes, await readFile("transcript.json"), false);
  }

  async function switchRevision(identity, operation, manifestBytes, transcriptBytes, rollback) {
    const manifestSha256 = sha256Hex(manifestBytes);
    const rpc = await call("POST", "/rest/v1/rpc/commit_library_operation", {
      headers: jsonHeaders, epoch: identity.sessionEpoch,
      body: JSON.stringify({
        p_operation_id: operation.operationId,
        p_episode_id: operation.episodeId,
        p_expected_revision: operation.revisionId,
        p_expected_catalog_revision: operation.expectedCatalogRevision,
        p_expected_switch_id: operation.expectedSwitchId,
        p_manifest_body: manifestBytes.toString("utf8"),
        p_sync_body: transcriptBytes.toString("utf8"),
        p_accepted_at: operation.binding.acceptedAt,
        p_rollback: rollback
      })
    });
    if (!rpc.ok) throw libraryResponseError(rpc, true) || fail("commit CloudLibrary operation", rpc);
    const receipt = rpc.json();
    if (!Array.isArray(receipt) || receipt.length !== 1 || receipt[0].state !== "committed"
      || receipt[0].operation_id !== operation.operationId || receipt[0].receipt_manifest_sha256 !== manifestSha256) {
      throw new PublishError(CODES.PRECONDITION, "CloudLibrary commit receipt is missing or inconsistent.");
    }
    return { committed: true, receipt };
  }

  async function rollbackCloudLibraryOperation(operation) {
    if (!UUID.test(operation.operationId) || operation.isRollback !== true || !hasExpectedPointer(operation) || !operation.binding?.acceptedAt) invalidLibrary();
    const prior = await preflight(operation, reconcileCloudLibraryOperation, readCloudLibraryCatalogPointer);
    if (prior.committed) return prior;
    const revision = await readCloudLibraryPackage(operation.episodeId, operation.revisionId);
    if (revision.ownerId !== operation.binding.ownerId || revision.projectId !== operation.binding.projectId) invalidLibrary();
    if (operation.manifestSha256 !== undefined && operation.manifestSha256 !== revision.manifestSha256) invalidLibrary();
    return switchRevision(revision, operation, revision.manifestBytes, revision.files.get("transcript.json"), true);
  }

  async function readCloudLibraryCatalogPointer(episodeId, binding) {
    if (!UUID.test(episodeId)) invalidLibrary();
    const id = await getCloudLibraryIdentity(binding);
    const row = await libraryRows("library_catalog", "active_revision,switch_id", {owner_id:id.ownerId, episode_id:episodeId}, id.sessionEpoch);
    if (row !== null && !validPointer(row.active_revision, row.switch_id, false)) invalidLibrary();
    return row;
  }

  async function readCloudLibraryCatalogActive(episodeId, binding) {
    return (await readCloudLibraryCatalogPointer(episodeId, binding))?.active_revision ?? null;
  }

  async function acceptCloudLibraryConsent(categories, binding) {
    const id = await getCloudLibraryIdentity(binding);
    const r = await call("POST", "/rest/v1/rpc/accept_library_consent", {
      headers: jsonHeaders, epoch: id.sessionEpoch,
      body: JSON.stringify({ p_categories: categories })
    });
    if (!r.ok) throw fail("save CloudLibrary consent", r);
    const rows = r.json();
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0].schema_version !== 1 || !rows[0].accepted_at) invalidLibrary();
    return { accepted: true, acceptedAt: rows[0].accepted_at };
  }

  async function revokeCloudLibraryConsent(binding) {
    if (!binding?.acceptedAt) invalidLibrary();
    const id = await getCloudLibraryIdentity(binding);
    const r = await call("POST", "/rest/v1/rpc/revoke_library_consent", {
      headers: jsonHeaders, epoch: id.sessionEpoch,
      body: JSON.stringify({ p_accepted_at: binding.acceptedAt })
    });
    if (!r.ok) {
      const error = fail("revoke CloudLibrary consent", r);
      if (r.status === 409 && r.json()?.code === "PT409" && r.json()?.message === "LIBRARY_CONSENT_CHANGED") error.code = "LIBRARY_CONSENT_CHANGED";
      throw error;
    }
    if (r.json() !== true) invalidLibrary();
    return { revoked: true };
  }

  async function reconcileCloudLibraryOperation(operation) {
    if (!UUID.test(operation.operationId) || !operation.binding?.acceptedAt || !hasExpectedPointer(operation)) invalidLibrary();
    const id = await getCloudLibraryIdentity(operation.binding);
    await requireCloudGrant(id, operation.binding);
    const row = await libraryRows("library_operations", "state,episode_id,expected_revision,expected_catalog_revision,expected_switch_id,manifest_sha256,updated_at,is_rollback,consent_accepted_at",
      { operation_id: operation.operationId, owner_id: id.ownerId }, id.sessionEpoch);
    if (!row) return { committed: false };
    const manifestFile = Array.isArray(operation.files)
      ? operation.files.find((file) => file.relativePath === "manifest.json")
      : null;
    const rollback = operation.isRollback === true;
    const manifestSha256 = rollback ? operation.manifestSha256 : manifestFile?.sha256;
    if (!REV.test(manifestSha256)) invalidLibrary();
    if (row.episode_id !== operation.episodeId || row.expected_revision !== operation.revisionId ||
      row.expected_catalog_revision !== operation.expectedCatalogRevision ||
      row.expected_switch_id !== operation.expectedSwitchId || row.is_rollback !== rollback ||
      row.consent_accepted_at !== operation.binding.acceptedAt ||
      row.manifest_sha256 !== manifestSha256) invalidLibrary();
    return { committed: row.state === "committed", committedAt: row.updated_at };
  }

  return {
    baseUrl: base, signIn, signOut, restoreSession, getSession, persistVerifiedSession, assertOwner, listCatalog, statObject, downloadObject, uploadObject,
    insertRow, patchRow, deleteRow, listEpisodeObjects, deleteObject,
    listTranscripts, downloadTranscript, insertTranscript, patchTranscript, deleteTranscripts,
    getCloudLibraryIdentity, listCloudLibraryCatalog, listCloudLibraryRevisions, readCloudLibraryConsent, readCloudLibraryRevision,
    downloadCloudLibraryFile, readCloudLibraryPackage, rollbackCloudLibraryOperation,
    commitCloudLibraryOperation, reconcileCloudLibraryOperation, readCloudLibraryCatalogPointer, readCloudLibraryCatalogActive, acceptCloudLibraryConsent, revokeCloudLibraryConsent
  };
}

module.exports = { createRemote, verifyManifest, libraryResponseError, parseContentRange, CATALOG_COLUMNS, TRANSCRIPT_COLUMNS, PAGE_SIZE };
