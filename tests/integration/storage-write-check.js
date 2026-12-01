"use strict";

// Runs only inside the already claimed, synthetic, disposable fixture.
const assert = require("node:assert/strict");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { classify } = require("./storage-response");
const base = "http://127.0.0.1:54321/storage/v1/object/";
const digest = value => createHash("sha256").update(value).digest("hex");
const encode = name => name.split("/").map(encodeURIComponent).join("/");
const freshPath = subject => `${subject}/${randomUUID()}/${randomBytes(32).toString("hex")}/audio.mp3`;

const errorTags = new Set(["AccessDenied", "Unauthorized", "DatabaseError", "InternalError", "Internal",
  "NoSuchKey", "not_found", "NoSuchBucket", "Bucket not found", "ResourceAlreadyExists", "Duplicate"]);
const messageTags = new Map([
  ["LIBRARY_REVISION_SEALED", "sealed"], ["LIBRARY_UPLOAD_NOT_AUTHORIZED", "upload-not-authorized"],
  ["new row violates row-level security policy", "rls"], ["Object not found", "object-not-found"],
  ["Bucket not found", "bucket-not-found"], ["Internal Server Error", "internal"]
]);

// DatabaseError.message may contain a query or identifiers. Only emit exact, known labels.
function errorSummary(body) {
  const tag = value => value === undefined ? "absent" : errorTags.has(value) ? value : "other";
  const status = body?.statusCode;
  const inner = status === undefined ? "absent" :
    (typeof status === "string" || typeof status === "number") && /^[45]\d\d$/.test(String(status)) ? status : "other";
  return `inner=${inner} error=${tag(body?.error)} code=${tag(body?.code)} messageTag=${messageTags.get(body?.message) || "other"}`;
}

// Match the entire deparsed listening-audio predicate, not a policy name or a substring.
// Its bucket equality is false for private-library regardless of JWT claims or session settings.
function onlyOtherBucketDeletes(quals) {
  const listeningOnly = /^\(\(bucket_id = 'listening-audio'::text\) AND \(EXISTS \( SELECT 1 FROM (?:public\.)?app_owner o WHERE \(o\.user_id = \( SELECT auth\.uid\(\)(?: AS uid)?\)\)\)\)\)$/;
  return Array.isArray(quals) && quals.every(q => typeof q === "string" && listeningOnly.test(q.replace(/\s+/g, " ").trim()));
}

function denial(actor, status, payload, target, proof) {
  if (!["owner", "stranger", "anon"].includes(actor) || !["new", "existing"].includes(target) ||
      !payload || typeof payload !== "object" || Array.isArray(payload) || typeof payload.message !== "string" ||
      ![400, 403, 404, "400", "403", "404"].includes(payload.statusCode) ||
      Object.keys(payload).some(key => !["statusCode", "error", "code", "message"].includes(key))) return "unexpected";

  const reason = classify(actor, status, payload);
  if (reason === "hidden-object" && actor === "owner" && target === "existing" &&
      proof?.method === "DELETE" && proof.deleteRuledOut === true) return "hidden-from-delete";
  if (reason === "missing-authorization" && actor === "anon") return reason;
  if (reason === "hidden-object" && target === "existing" && actor !== "owner") return reason;
  if (reason === "access-denied" && actor !== "owner") return reason;

  // Storage v1.26.4 may transport a 403 as HTTP 400. Never trust a message alone.
  if (![400, 403].includes(status) || ![403, "403"].includes(payload.statusCode) ||
      !["Unauthorized", "AccessDenied"].includes(payload.error) ||
      ![undefined, "AccessDenied"].includes(payload.code)) return "unexpected";
  // v1.26.4 maps 42501 to this fixed message, not to the trigger's SQLERRM.
  if (actor !== "anon" && target === "existing" && proof?.sealedAudioVerified === true &&
      (proof.method === "PUT" || (proof.method === "POST" && proof.upsert === true)) &&
      payload.error === "Unauthorized" && payload.message === "new row violates row-level security policy") return "sealed-write-denied";
  if (target === "new" && /^new row violates row-level security policy(?: for table "objects")?$/i.test(payload.message)) return "rls-denied";
  if (actor === "owner" && target === "new" && payload.message === "LIBRARY_UPLOAD_NOT_AUTHORIZED") return "upload-not-authorized";
  if (actor === "owner" && target === "existing" && payload.message === "LIBRARY_REVISION_SEALED") return "revision-sealed";
  return "unexpected";
}

async function mutation(t, { publishableKey, actor, token, method, name, bytes, target, upsert = false, deleteRuledOut = false, sealedAudioVerified = false }) {
  const headers = { apikey: publishableKey, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  if (method !== "DELETE") {
    headers["Content-Type"] = "audio/mpeg";
    if (method === "POST") headers["x-upsert"] = String(upsert);
  }
  const response = await fetch(base + "private-library/" + encode(name), {
    method, redirect: "error", headers, body: method === "DELETE" ? undefined : bytes
  }).catch(() => { throw new Error("Synthetic Storage transport failed"); });
  const type = (response.headers.get("content-type") || "").split(";")[0];
  let body;
  if (type === "application/json") {
    try { body = await response.json(); } catch { assert.fail("Malformed Storage error envelope"); }
  } else await response.arrayBuffer();
  const reason = denial(actor, response.status, body, target, { method, upsert, deleteRuledOut, sealedAudioVerified });
  t.diagnostic(`${actor} ${method}${upsert ? " upsert" : ""}: HTTP ${response.status} result=${reason} ${errorSummary(body)}`);
  assert.ok(!response.ok && reason !== "unexpected", "Storage denial not established");
}

async function checkPreConsent(t, { sql, publishableKey, token, ownerId, mp3 }) {
  await t.test("owner: valid new object before consent is denied", async sub => {
    const count = () => sql("select count(*) from storage.objects where bucket_id='private-library';");
    assert.equal(count(), "0", "Fixture not empty before consent");
    try {
      await mutation(sub, { publishableKey, actor: "owner", token, method: "POST", name: freshPath(ownerId), bytes: mp3, target: "new" });
    } finally { assert.equal(count(), "0", "Pre-consent request created an object"); }
  });
}

async function checkStorageWrites(t, { sql, publishableKey, ownerId, strangerId, token, strangerToken, lessonId, revisionId, mp3 }) {
  const audio = `${ownerId}/${lessonId}/${revisionId}/audio.mp3`;
  // Deliberately different synthetic bytes. This never reads a real lesson.
  const replacement = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i",
    "sine=frequency=880:duration=1", "-codec:a", "libmp3lame", "-f", "mp3", "pipe:1"]);
  assert.ok(!replacement.equals(mp3), "Fixture replacement must differ from original");
  const inventory = () => JSON.parse(sql("select coalesce(json_agg(name order by name),'[]'::json) from storage.objects where bucket_id='private-library';"));
  const catalogDigest = () => digest(sql(`select jsonb_build_array(
    (select coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text),'[]'::jsonb) from public.library_catalog r),
    (select coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text),'[]'::jsonb) from public.library_revisions r),
    (select coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text),'[]'::jsonb) from public.library_transcripts r),
    (select coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text),'[]'::jsonb) from public.library_operations r));`));
  async function ownerRead(name) {
    const r = await fetch(base + "authenticated/private-library/" + encode(name), {
      redirect: "error", headers: { apikey: publishableKey, Authorization: `Bearer ${token}` }
    }).catch(() => { throw new Error("Owner readback transport failed"); });
    assert.equal(r.status, 200, "Owner positive read control failed");
    return Buffer.from(await r.arrayBuffer());
  }
  const names = inventory();
  assert.ok(names.includes(audio) && names.every(name => name.startsWith(`${ownerId}/`)), "Unexpected synthetic inventory");
  assert.ok((await ownerRead(audio)).equals(mp3), "Initial audio bytes differ");
  assert.equal(sql(`select exists(select from public.library_revisions where owner_id='${ownerId}'
    and episode_id='${lessonId}' and revision='${revisionId}');`), "t", "Fixture revision is not sealed");
  const initialCatalog = catalogDigest();
  const hashes = new Map();
  for (const name of names) hashes.set(name, digest(await ownerRead(name)));
  async function invariant(sub) {
    const namesSame = JSON.stringify(inventory()) === JSON.stringify(names);
    const rowsSame = catalogDigest() === initialCatalog;
    const audioSame = (await ownerRead(audio)).equals(mp3);
    sub.diagnostic(`inventorySame=${namesSame} catalogTranscriptReceiptsSame=${rowsSame} audioSame=${audioSame}`);
    assert.ok(namesSame && rowsSame && audioSame, "Protected fixture state changed");
  }
  const cases = [];
  for (const [actor, auth, subject] of [["stranger", strangerToken, strangerId], ["anon", undefined, randomUUID()]]) {
    for (const [label, name] of [["non-owner prefix", freshPath(subject)], ["owner prefix", freshPath(ownerId)]]) {
      cases.push({ label: `${actor}: create ${label}`, actor, token: auth, method: "POST", name });
    }
    cases.push({ label: `${actor}: replace`, actor, token: auth, method: "PUT", name: audio });
    cases.push({ label: `${actor}: upsert`, actor, token: auth, method: "POST", name: audio, upsert: true });
    cases.push({ label: `${actor}: delete`, actor, token: auth, method: "DELETE", name: audio });
  }
  cases.push({ label: "owner: malformed episode path", actor: "owner", token, method: "POST", name: `${ownerId}/not-an-episode/${randomBytes(32).toString("hex")}/audio.mp3` });
  cases.push({ label: "owner: sealed replace", actor: "owner", token, method: "PUT", name: audio });
  cases.push({ label: "owner: sealed upsert", actor: "owner", token, method: "POST", name: audio, upsert: true });
  cases.push({ label: "owner: sealed delete", actor: "owner", token, method: "DELETE", name: audio });
  for (const item of cases) await t.test(item.label, async sub => {
    let deleteRuledOut = false;
    if (item.actor === "owner" && item.method === "DELETE" && item.name === audio) {
      assert.ok((await ownerRead(audio)).equals(mp3), "Original audio not readable before owner DELETE");
      const proof = JSON.parse(sql(`begin read only;
        set local role authenticated;
        set local request.jwt.claim.sub = '${ownerId}';
        select json_build_object('visible', row_security_active('storage.objects'::regclass) and
          auth.uid()='${ownerId}'::uuid and exists (select from storage.objects
            where bucket_id='private-library' and name='${audio}'),
          'quals', (select coalesce(json_agg(qual),'[]'::json) from pg_policies
            where schemaname='storage' and tablename='objects'
            and permissive='PERMISSIVE' and cmd in ('ALL','DELETE'))); rollback;`));
      deleteRuledOut = proof.visible === true && onlyOtherBucketDeletes(proof.quals);
      assert.ok(deleteRuledOut, "Deployed RLS does not establish owner DELETE denial");
    }
    try { await mutation(sub, { publishableKey, bytes: replacement, ...item, target: names.includes(item.name) ? "existing" : "new",
      deleteRuledOut, sealedAudioVerified: item.name === audio }); }
    finally { await invariant(sub); }
  });
  await t.test("all original synthetic object bytes are unchanged", async sub => {
    await invariant(sub);
    for (const [name, expected] of hashes) assert.ok(digest(await ownerRead(name)) === expected, "Original object SHA-256 changed");
    sub.diagnostic(`verifiedOriginalObjects=${hashes.size}`);
  });
}

module.exports = { denial, errorSummary, onlyOtherBucketDeletes, checkPreConsent, checkStorageWrites };
