"use strict";

// Shared pieces of the owner-run cloud publisher (issue #45): one error type with stable codes,
// canonical JSON hashing (so a plan has an exact identity), and the fixed limits that mirror the
// Supabase project's own rules (supabase/migrations). Nothing here touches a network or a disk.

const crypto = require("node:crypto");

const BUCKET = "listening-audio";
// The text table's own size limit (supabase/migrations/..._episode_transcripts.sql: body of at most 1,000,000 characters).
const TRANSCRIPT_MAX_BYTES = 1000000;
// The bucket's own limit (supabase/migrations/..._private_catalog.sql). The publisher refuses to try more.
const MAX_OBJECT_BYTES = 52428800;
// Supabase Free: 1 GB of file storage. Decimal gigabyte, the smaller of the two readings.
const FREE_STORAGE_BYTES = 1000000000;
const QUOTA_WARN_RATIO = 0.8;
const PLAN_MAX_AGE_MS = 60 * 60 * 1000;
const PLAN_ID_LENGTH = 12;
const PLAN_KIND = "japanese-shadowing-publish-plan";
const PLAN_SCHEMA_VERSION = 1;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Remote catalog ids this tool never touches: anything that is not a library episode id, such as
// a record added by hand.
const isManagedId = (id) => typeof id === "string" && UUID_PATTERN.test(id);

const CODES = Object.freeze({
  USAGE: "PUBLISH_USAGE",
  CONFIG: "PUBLISH_CONFIG",
  AUTH: "PUBLISH_AUTH",
  NOT_OWNER: "PUBLISH_NOT_OWNER",
  PACKAGE_INVALID: "PUBLISH_PACKAGE_INVALID",
  PROVENANCE: "PUBLISH_PROVENANCE",
  PACKAGE_CHANGED: "PUBLISH_PACKAGE_CHANGED",
  NETWORK: "PUBLISH_NETWORK",
  HTTP: "PUBLISH_HTTP",
  DENIED: "PUBLISH_DENIED",
  CONFLICT: "PUBLISH_CONFLICT",
  PRECONDITION: "PUBLISH_PRECONDITION",
  INCOMPLETE_LISTING: "PUBLISH_INCOMPLETE_LISTING",
  BAD_RESPONSE: "PUBLISH_BAD_RESPONSE",
  TOO_LARGE: "PUBLISH_TOO_LARGE",
  VERIFY_FAILED: "PUBLISH_VERIFY_FAILED",
  BLOCKED: "PUBLISH_BLOCKED",
  STALE_PLAN: "PUBLISH_STALE_PLAN",
  PLAN_INVALID: "PUBLISH_PLAN_INVALID",
  NOT_CONFIRMED: "PUBLISH_NOT_CONFIRMED",
  UNSAFE_PATH: "PUBLISH_UNSAFE_PATH",
  REVIEW_STALE: "PUBLISH_REVIEW_STALE",
  NEEDS_APPROVAL: "PUBLISH_NEEDS_APPROVAL",
  BUSY: "PUBLISH_BUSY",
  SESSION: "PUBLISH_SESSION",
  REMOTE_SIGNOUT: "PUBLISH_REMOTE_SIGNOUT",
  LOGOUT_INCOMPLETE: "PUBLISH_LOGOUT_INCOMPLETE",
  FORBIDDEN: "PUBLISH_FORBIDDEN",
  LOCKED: "PUBLISH_LOCKED",
  MIGRATION: "PUBLISH_MIGRATION",
  STORAGE: "PUBLISH_STORAGE"
});

class PublishError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "PublishError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

// JSON with every object's keys sorted, so equal data always serialises to the same bytes.
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

const sha256Hex = (data) => crypto.createHash("sha256").update(data).digest("hex");
const hashOf = (value) => sha256Hex(canonicalJson(value));
const planIdOf = (planHash) => String(planHash).slice(0, PLAN_ID_LENGTH);

// An MP3 starts with an ID3v2 tag or an MPEG audio frame sync (11 set bits). A cheap guard so a
// renamed non-audio file can never be uploaded as audio/mpeg.
function looksLikeMp3(head) {
  if (!Buffer.isBuffer(head) || head.length < 3) return false;
  if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) return true;
  return head[0] === 0xff && (head[1] & 0xe0) === 0xe0;
}

const objectPathOf = (id, revision) => `episodes/${id}/${revision}.mp3`;

const formatBytes = (bytes) => {
  const n = Number(bytes) || 0;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)} MB`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} kB`;
  return `${n} B`;
};

// A function that removes known secrets, signed-URL tokens and JWTs from text before it is shown.
function makeScrubber(secrets) {
  const list = secrets.filter((s) => s && String(s).length >= 6).map(String);
  return (text) => {
    let out = String(text);
    for (const secret of list) out = out.split(secret).join("[redacted]");
    return out.replace(/token=[^&\s"']+/g, "token=[redacted]").replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[jwt]");
  };
}

module.exports = {
  BUCKET, TRANSCRIPT_MAX_BYTES, MAX_OBJECT_BYTES, FREE_STORAGE_BYTES, QUOTA_WARN_RATIO, PLAN_MAX_AGE_MS, PLAN_ID_LENGTH, PLAN_KIND, PLAN_SCHEMA_VERSION,
  UUID_PATTERN, CODES, PublishError, isManagedId, canonicalJson, sha256Hex, hashOf, planIdOf, looksLikeMp3, objectPathOf, formatBytes, makeScrubber
};
