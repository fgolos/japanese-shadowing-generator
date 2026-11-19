"use strict";

// Local, explicit publication approvals (issue #39).
//
// An approval is the owner's decision "this episode may be published, in exactly this
// recording". It is stored OUTSIDE the library (default: runtime/publication/approvals.json),
// so approving, revoking or exporting never changes an episode folder, its index entry or its
// audio. The approval is bound to a revision (a hash of the audio), so regenerating or
// restoring a different version silently invalidates it until the owner approves again.
//
// Nothing here talks to a network, and nothing approves anything by itself.

const fsp = require("node:fs/promises");
const path = require("node:path");

const APPROVALS_SCHEMA_VERSION = 1;
const APPROVALS_FILE = "approvals.json";
const NOTE_MAX_LENGTH = 200;

const PUBLICATION_ERROR_CODES = Object.freeze({
  APPROVALS_UNREADABLE: "PUBLICATION_APPROVALS_UNREADABLE",
  APPROVALS_WRITE_FAILED: "PUBLICATION_APPROVALS_WRITE_FAILED",
  EPISODE_NOT_FOUND: "PUBLICATION_EPISODE_NOT_FOUND",
  NOT_STUDY_READY: "PUBLICATION_NOT_STUDY_READY",
  AUDIO_MISSING: "PUBLICATION_AUDIO_MISSING",
  INVALID_ID: "PUBLICATION_INVALID_ID",
  UNSAFE_OUTPUT: "PUBLICATION_UNSAFE_OUTPUT",
  EXPORT_FAILED: "PUBLICATION_EXPORT_FAILED",
  NOTHING_APPROVED: "PUBLICATION_NOTHING_APPROVED"
});

const LESSON_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function publicationError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// The folder holding approvals and (by convention) exports. PUBLICATION_ROOT wins; otherwise it
// is a sibling of the library folder, so an isolated LIBRARY_ROOT automatically gets an isolated
// publication folder too and the everyday one stays runtime/publication.
function resolvePublicationRoot(options) {
  const cfg = options || {};
  const fromEnv = cfg.env && typeof cfg.env.PUBLICATION_ROOT === "string" ? cfg.env.PUBLICATION_ROOT.trim() : "";
  if (fromEnv) {
    return path.resolve(fromEnv);
  }
  return path.join(path.dirname(path.resolve(cfg.libraryRoot)), "publication");
}

function emptyDocument() {
  return { schemaVersion: APPROVALS_SCHEMA_VERSION, approvals: {} };
}

function isValidApproval(value) {
  return Boolean(value) && typeof value === "object"
    && typeof value.revision === "string" && /^[0-9a-f]{16}$/.test(value.revision)
    && typeof value.approvedAt === "string" && !Number.isNaN(Date.parse(value.approvedAt));
}

function requireValidId(lessonId) {
  if (!LESSON_ID_PATTERN.test(String(lessonId || ""))) {
    throw publicationError(PUBLICATION_ERROR_CODES.INVALID_ID, "The episode id is not a valid library id.");
  }
}

function createApprovalStore(options) {
  const cfg = options || {};
  const filePath = path.resolve(cfg.filePath || path.join(resolvePublicationRoot(cfg), APPROVALS_FILE));
  const now = typeof cfg.now === "function" ? cfg.now : () => Date.now();

  // A missing file is simply "nothing approved". A file that exists but cannot be read is an
  // error, never silently replaced: losing approvals quietly would be worse than stopping.
  async function read() {
    let text;
    try {
      text = await fsp.readFile(filePath, "utf8");
    } catch (error) {
      if (error && error.code === "ENOENT") {
        return emptyDocument();
      }
      throw publicationError(PUBLICATION_ERROR_CODES.APPROVALS_UNREADABLE, `Cannot read ${filePath}: ${error.message}`);
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (_error) {
      throw publicationError(PUBLICATION_ERROR_CODES.APPROVALS_UNREADABLE, `${filePath} is not valid JSON. It was left as it is; fix or remove it yourself.`);
    }
    if (!parsed || parsed.schemaVersion !== APPROVALS_SCHEMA_VERSION || !parsed.approvals || typeof parsed.approvals !== "object") {
      throw publicationError(PUBLICATION_ERROR_CODES.APPROVALS_UNREADABLE, `${filePath} has an unexpected format. It was left as it is.`);
    }
    // An entry that cannot be understood stops the tool instead of being dropped: the next write would
    // otherwise erase it for good.
    const approvals = {};
    for (const [lessonId, approval] of Object.entries(parsed.approvals)) {
      if (!LESSON_ID_PATTERN.test(lessonId) || !isValidApproval(approval)) {
        throw publicationError(PUBLICATION_ERROR_CODES.APPROVALS_UNREADABLE, `${filePath} has an entry that cannot be read (${lessonId.slice(0, 40)}). The file was left as it is; fix or remove that entry yourself.`);
      }
      approvals[lessonId] = {
        approvedAt: approval.approvedAt,
        revision: approval.revision,
        note: typeof approval.note === "string" ? approval.note.slice(0, NOTE_MAX_LENGTH) : ""
      };
    }
    return { schemaVersion: APPROVALS_SCHEMA_VERSION, approvals };
  }

  async function write(document) {
    const tempPath = `${filePath}.${process.pid}.tmp`;
    try {
      await fsp.mkdir(path.dirname(filePath), { recursive: true });
      await fsp.writeFile(tempPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
      await fsp.rename(tempPath, filePath);
    } catch (error) {
      await fsp.rm(tempPath, { force: true }).catch(() => null);
      throw publicationError(PUBLICATION_ERROR_CODES.APPROVALS_WRITE_FAILED, `Cannot write ${filePath}: ${error.message}`);
    }
  }

  async function approve(lessonId, revision, note) {
    requireValidId(lessonId);
    const document = await read();
    document.approvals[lessonId] = {
      approvedAt: new Date(now()).toISOString(),
      revision,
      note: String(note || "").trim().slice(0, NOTE_MAX_LENGTH)
    };
    await write(document);
    return document.approvals[lessonId];
  }

  async function revoke(lessonId) {
    requireValidId(lessonId);
    const document = await read();
    const existed = Object.prototype.hasOwnProperty.call(document.approvals, lessonId);
    if (existed) {
      delete document.approvals[lessonId];
      await write(document);
    }
    return existed;
  }

  return { filePath, read, approve, revoke };
}

module.exports = {
  APPROVALS_SCHEMA_VERSION,
  PUBLICATION_ERROR_CODES,
  LESSON_ID_PATTERN,
  publicationError,
  resolvePublicationRoot,
  createApprovalStore
};
