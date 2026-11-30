"use strict";

// The publisher's whole view of the Supabase project, over plain HTTPS with the publishable key and
// the owner's own short-lived session. There is no other credential: no service-role or secret key,
// no database password. The same account, and therefore the same row-level-security permissions,
// is used on the PC and on the phone; this module is what makes the PC side able to write.
//
// Every request refuses redirects (a redirect could carry the token elsewhere), has a timeout, and
// reads at most a known number of bytes. Error messages never contain a URL, a token or a body.

const lite = require("../../listener/js/supabase-lite.js");
const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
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

function createRemote({ url, publishableKey, fetchImpl, scrub, requestTimeoutMs, transferTimeoutMs }) {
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
  const rawFetch = fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  if (!rawFetch) throw new PublishError(CODES.CONFIG, "fetch is not available (Node 18 or newer is required).");
  const clean = typeof scrub === "function" ? scrub : (text) => String(text);
  const shortTimeout = requestTimeoutMs || REQUEST_TIMEOUT_MS;
  const longTimeout = transferTimeoutMs || TRANSFER_TIMEOUT_MS;

  // Every call to the server goes through here: no redirects, a timeout, and network failures
  // reduced to one fixed message (the underlying error text is not trusted to be free of URLs).
  const guarded = (target, init, timeoutMs) => rawFetch(target, { ...init, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
  const client = lite.createClient({ url: base, publishableKey: key, fetchImpl: (target, init) => guarded(target, init, shortTimeout) });

  async function token() {
    const session = await client.getSession().catch(() => null);
    if (!session) throw new PublishError(CODES.AUTH, "The sign-in session is not available. Run the command again.");
    return session.access_token;
  }

  async function call(method, path, { headers, body, maxBytes = JSON_MAX_BYTES, long = false } = {}) {
    const finalHeaders = { apikey: key, Authorization: `Bearer ${await token()}`, ...(headers || {}) };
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
    try {
      const session = await client.signIn(email, password);
      return { userId: session.user && session.user.id };
    } catch (error) {
      if (error && error.status === 400) throw new PublishError(CODES.AUTH, "Sign-in was refused: wrong e-mail address or password.");
      if (error && error.code === "network") throw new PublishError(CODES.NETWORK, "Cannot reach Supabase to sign in. Check SUPABASE_URL and the connection.");
      throw new PublishError(CODES.AUTH, `Sign-in failed (${(error && (error.status || error.code)) || "error"}).`);
    }
  }

  const signOut = () => client.signOut().catch(() => null);

  // The signed-in user must be THE owner: the only visible app_owner row is their own.
  async function assertOwner(userId) {
    const r = await call("GET", "/rest/v1/app_owner?select=user_id");
    if (!r.ok) throw fail("check the owner record", r);
    const rows = r.json();
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0].user_id !== userId) {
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
  async function listTranscripts() {
    const rows = await listAllRows("episode_transcripts", TRANSCRIPT_COLUMNS, "episode_id.asc,revision.asc", "text list", (row) => `${row.episode_id}|${row.revision}`, { allowMissing: true });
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
  async function listChildren(prefix) {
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
      if (batch.length < PAGE_SIZE) return items;
    }
    throw new PublishError(CODES.INCOMPLETE_LISTING, "The storage listing is too long to be read completely.");
  }

  // Every object under episodes/<id>/ for each managed id folder, plus the unmanaged folders that were skipped.
  async function listEpisodeObjects() {
    const folders = await listChildren("episodes");
    const objects = [];
    const skippedFolders = [];
    for (const folder of folders) {
      if (!isManagedId(folder.name)) {
        skippedFolders.push(folder.name);
        continue;
      }
      for (const file of await listChildren(`episodes/${folder.name}`)) {
        if (file.id === null || file.id === undefined) continue; // a nested folder is not ours
        objects.push({
          path: `episodes/${folder.name}/${file.name}`,
          size: Number(file.metadata && file.metadata.size),
          createdAt: file.created_at || null
        });
      }
    }
    return { objects, skippedFolders };
  }

  // Removing a storage object always goes through the Storage API (a SQL delete would orphan the file). A
  // missing object counts as already removed, so a retry is harmless.
  async function deleteObject(path) {
    const r = await call("DELETE", `/storage/v1/object/${BUCKET}/${encodePath(path)}`);
    if (r.ok || looksMissing(r)) return;
    throw fail("delete an object", r);
  }

  async function cloudLibraryOwnerId() {
    const r = await call("GET", "/rest/v1/app_owner?select=user_id");
    if (!r.ok) throw fail("check the CloudLibrary owner", r);
    const rows = r.json();
    if (!Array.isArray(rows) || rows.length !== 1) throw new PublishError(CODES.NOT_OWNER, "CloudLibrary has no unique owner.");
    return rows[0].user_id;
  }

  async function uploadCloudLibraryObject(ownerId, episodeId, revisionId, relativePath, bytes) {
    const objectPath = `${ownerId}/${episodeId}/${revisionId}/${encodePath(relativePath)}`;
    const mime = relativePath === "audio.mp3" ? "audio/mpeg"
      : /\.(png|jpe?g|webp)$/i.test(relativePath) ? "application/octet-stream"
      : relativePath.endsWith(".json") ? "application/json"
      : "text/plain";
    const r = await call("POST", `/storage/v1/object/private-library/${objectPath}`, {
      headers: { "Content-Type": mime, "x-upsert": "false" }, body: bytes, long: true
    });
    if (!r.ok && !looksDuplicate(r)) throw fail("upload a CloudLibrary object", r);
    const readback = await call("GET", `/storage/v1/object/authenticated/private-library/${encodePath(`${ownerId}/${episodeId}/${revisionId}/${relativePath}`)}`, { maxBytes: bytes.length + 1, long: true });
    if (!readback.ok || readback.bytes.length !== bytes.length || sha256Hex(readback.bytes) !== sha256Hex(bytes)) {
      throw new PublishError(CODES.VERIFY_FAILED, "CloudLibrary object readback did not match size and SHA-256.");
    }
  }

  async function insertCloudLibraryRow(resource, row) {
    const r = await call("POST", `/rest/v1/${resource}`, { headers: jsonHeaders, body: JSON.stringify(row) });
    if (!r.ok && !looksDuplicate(r)) throw fail(`write CloudLibrary ${resource}`, r);
  }

  async function commitCloudLibraryOperation(operation, readFile) {
    const invalid = () => { throw new PublishError(CODES.PRECONDITION, "Cloud library package failed verification."); };
    const manifest = operation.manifest;
    if (!manifest || manifest.schemaVersion !== 1 || manifest.episodeId !== operation.episodeId
      || manifest.packageRevision !== operation.revisionId || !/^[0-9a-f]{64}$/.test(operation.revisionId)
      || typeof manifest.title !== "string" || !manifest.title.length || Array.from(manifest.title).length > 200
      || !Array.isArray(manifest.files) || manifest.files.length + 1 !== operation.files.length) invalid();
    const names = new Set(operation.files.map(file => file.relativePath));
    if (names.size !== operation.files.length || !names.has("manifest.json")
      || !names.has("audio.mp3") || !names.has("transcript.json")) invalid();
    const manifestBytes = await readFile("manifest.json");
    const manifestSha256 = sha256Hex(manifestBytes);
    if (!isDeepStrictEqual(manifest, parseJson(manifestBytes))) invalid();
    const digest = createHash("sha256").update(`${operation.episodeId}:${operation.revisionId}:`);
    names.delete("manifest.json");
    for (const file of manifest.files) {
      if (!names.delete(file.relativePath)) invalid();
      const bytes = await readFile(file.relativePath);
      if (bytes.length !== file.size || sha256Hex(bytes) !== file.sha256) invalid();
      if (file.relativePath === "audio.mp3" && (!bytes.length || manifest.audioSize !== bytes.length
        || manifest.audioSha256 !== file.sha256)) invalid();
      if (file.relativePath === "transcript.json" && parseJson(bytes)?.revision !== operation.revisionId) invalid();
      digest.update(file.relativePath).update(Buffer.from(file.sha256, "hex")).update(bytes);
    }
    if (digest.digest("hex") !== manifest.packageSha256) invalid();
    const ownerId = await cloudLibraryOwnerId();
    for (const file of operation.files) {
      const bytes = await readFile(file.relativePath);
      await uploadCloudLibraryObject(ownerId, operation.episodeId, operation.revisionId, file.relativePath, bytes);
    }
    const packageSha256 = operation.manifest.packageSha256;
    const transcriptFile = operation.files.find((file) => file.relativePath === "transcript.json");
    let syncBody = null;
    let syncSha256 = null;
    if (transcriptFile) {
      const transcriptBytes = await readFile(transcriptFile.relativePath);
      syncBody = transcriptBytes.toString("utf8");
      syncSha256 = sha256Hex(transcriptBytes);
    }
    const rpc = await call("POST", "/rest/v1/rpc/commit_library_operation", {
      headers: jsonHeaders,
      body: JSON.stringify({
        p_operation_id: operation.operationId,
        p_episode_id: operation.episodeId,
        p_expected_revision: operation.revisionId,
        p_expected_catalog_revision: operation.manifest.expectedCatalogRevision || null,
        p_manifest_sha256: manifestSha256,
        p_package_sha256: packageSha256,
        p_package_bytes: operation.files.reduce((sum, file) => sum + file.size, 0),
        p_audio_sha256: operation.manifest.audioSha256,
        p_audio_bytes: operation.manifest.audioSize,
        p_title: operation.manifest.title || operation.episodeId,
        p_sync_body: syncBody,
        p_sync_sha256: syncSha256,
        p_duration_sec: operation.manifest.durationSec ?? null,
        p_goal: operation.manifest.goal || null,
        p_intent: operation.manifest.intent || null,
        p_lesson_number: operation.manifest.lessonNumber ?? null,
        p_current_topic_ids: operation.manifest.currentTopicIds || [],
        p_review_topic_ids: operation.manifest.reviewTopicIds || [],
        p_requested_topic_ids: operation.manifest.requestedTopicIds || []
      })
    });
    if (!rpc.ok) throw fail("commit CloudLibrary operation", rpc);
    const receipt = rpc.json();
    if (!Array.isArray(receipt) || receipt.length !== 1 || receipt[0].state !== "committed"
      || receipt[0].operation_id !== operation.operationId || receipt[0].receipt_manifest_sha256 !== manifestSha256) {
      throw new PublishError(CODES.PRECONDITION, "CloudLibrary commit receipt is missing or inconsistent.");
    }
    return { committed: true, receipt };
  }

  async function readCloudLibraryCatalogActive(episodeId) {
    const r = await call("GET", `/rest/v1/library_catalog?episode_id=eq.${encodeURIComponent(episodeId)}&select=active_revision`);
    if (!r.ok) throw fail("read CloudLibrary catalog revision", r);
    const rows = r.json();
    return Array.isArray(rows) && rows[0] ? rows[0].active_revision : null;
  }

  async function acceptCloudLibraryConsent(categories) {
    const r = await call("POST", "/rest/v1/rpc/accept_library_consent", {
      headers: jsonHeaders,
      body: JSON.stringify({ p_categories: categories })
    });
    if (!r.ok) throw fail("save CloudLibrary consent", r);
  }

  async function revokeCloudLibraryConsent() {
    const r = await call("POST", "/rest/v1/rpc/revoke_library_consent", {
      headers: jsonHeaders,
      body: JSON.stringify({})
    });
    if (!r.ok) throw fail("revoke CloudLibrary consent", r);
  }

  async function reconcileCloudLibraryOperation(operation) {
    const r = await call("GET", `/rest/v1/library_operations?operation_id=eq.${operation.operationId}&select=operation_id,state,episode_id,expected_revision,manifest_sha256,updated_at`);
    if (!r.ok) throw fail("reconcile CloudLibrary operation", r);
    const rows = r.json();
    if (!Array.isArray(rows) || !rows[0]) return { committed: false };
    const manifestFile = Array.isArray(operation.files)
      ? operation.files.find((file) => file.relativePath === "manifest.json")
      : null;
    const manifestSha256 = manifestFile
      ? manifestFile.sha256
      : sha256Hex(Buffer.from(JSON.stringify(operation.manifest || {})));
    const receiptMatches = rows[0].episode_id === operation.episodeId
      && rows[0].expected_revision === operation.revisionId
      && rows[0].manifest_sha256 === manifestSha256;
    return rows[0].state === "committed" && receiptMatches
      ? { committed: true, committedAt: rows[0].updated_at }
      : { committed: false };
  }

  return {
    baseUrl: base, signIn, signOut, assertOwner, listCatalog, statObject, downloadObject, uploadObject,
    insertRow, patchRow, deleteRow, listEpisodeObjects, deleteObject,
    listTranscripts, downloadTranscript, insertTranscript, patchTranscript, deleteTranscripts,
    commitCloudLibraryOperation, reconcileCloudLibraryOperation, readCloudLibraryCatalogActive, acceptCloudLibraryConsent, revokeCloudLibraryConsent
  };
}

module.exports = { createRemote, parseContentRange, CATALOG_COLUMNS, TRANSCRIPT_COLUMNS, PAGE_SIZE };
