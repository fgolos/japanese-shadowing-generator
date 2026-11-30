"use strict";
const { validPointer, hasExpectedPointer } = require("./catalogPointer");

const crypto = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { atomicWrite, noLinks } = require("./cloudLibraryDisk");

const CONSENT_VERSION = 1;
const CONSENT_CATEGORIES = Object.freeze([
  "private_episode_audio",
  "source_text_and_images",
  "generation_script_sync_and_metadata",
  "study_context_and_source_settings",
  "diagnostics"
]);
const OPERATION_STATES = Object.freeze([
  "staged",
  "uploading",
  "uploaded",
  "committing",
  "committed",
  "conflict",
  "failed"
]);

const sha256Hex = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

const ownerUuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
function validIdentity(value) {
  if (!value || !ownerUuid.test(value.ownerId) || typeof value.projectId !== "string") return false;
  try {
    const url = new URL(value.projectId);
    return url.origin === value.projectId && (url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)));
  } catch { return false; }
}
function sameIdentity(a, b) {
  return validIdentity(a) && validIdentity(b) && a.ownerId === b.ownerId && a.projectId === b.projectId;
}
function sameGrant(a, b) {
  return sameIdentity(a, b) && ownerUuid.test(a.consentId) && a.consentId === b.consentId &&
    validDate(a.acceptedAt) && a.acceptedAt === b.acceptedAt;
}
function matchesSaveIntent(op, intent) {
  return !op.isRollback && op.localLessonId === intent.lessonId && op.episodeId === intent.episodeId &&
    op.expectedCatalogRevision === intent.expectedCatalogRevision && op.expectedSwitchId === intent.expectedSwitchId &&
    sameGrant(op.binding, intent.binding);
}
function exactCategories(categories) {
  return Array.isArray(categories) && categories.length === CONSENT_CATEGORIES.length &&
    CONSENT_CATEGORIES.every(c => categories.includes(c));
}
function validDate(value) {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value));
}

function createCloudLibraryConsentStore({ consentPath, now = () => Date.now() }) {
  async function read() {
    try {
      const value = JSON.parse(await fsp.readFile(noLinks(consentPath), "utf8"));
      // Old clients wrote a global grant. It cannot authorize any identity.
      if (value?.schemaVersion === 1 && value.ownerId === undefined && value.projectId === undefined &&
          value.pendingRevoke === undefined && Array.isArray(value.categories)) return null;
      if (!validIdentity(value) || !ownerUuid.test(value.consentId) || value.schemaVersion !== CONSENT_VERSION ||
          !exactCategories(value.categories) || !validDate(value.acceptedAt) ||
          (value.revokedAt !== null && !validDate(value.revokedAt)) ||
          typeof value.pendingRevoke !== "boolean" || (value.pendingRevoke && !value.revokedAt)) {
        throw new Error("Unbound or invalid cloud library consent record; explicit new consent required.");
      }
      return value;
    } catch (error) {
      if (error && error.code === "ENOENT") return null;
      throw error;
    }
  }

  async function accept(categories, identity, acceptedAt) {
    if (!validIdentity(identity) || !validDate(acceptedAt) || !exactCategories(categories)) throw new Error("Invalid CloudLibrary consent grant.");
    const value = {
      schemaVersion: CONSENT_VERSION,
      ownerId: identity.ownerId, projectId: identity.projectId, consentId: crypto.randomUUID(),
      acceptedAt, pendingRevoke: false,
      categories: [...CONSENT_CATEGORIES],
      revokedAt: null
    };
    await atomicWrite(consentPath, JSON.stringify(value));
    return value;
  }

  async function revoke() {
    const current = await read();
    if (!current || current.revokedAt) return current;
    const value = { ...current, revokedAt: new Date(now()).toISOString(), pendingRevoke: true };
    await atomicWrite(consentPath, JSON.stringify(value));
    return value;
  }

  async function confirmRevoke(binding) {
    const current = await read();
    if (!sameGrant(current, binding) || !current.revokedAt) throw new Error("CloudLibrary revoke binding changed.");
    const value = { ...current, pendingRevoke: false };
    await atomicWrite(consentPath, JSON.stringify(value));
    return value;
  }
  async function isAccepted(binding) {
    const value = await read();
    return Boolean(sameGrant(value, binding) && !value.revokedAt);
  }

  return { read, accept, revoke, confirmRevoke, isAccepted };
}

function validateOperationId(operationId) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(operationId || ""))) {
    throw new Error("Invalid CloudLibrary operation id.");
  }
  return String(operationId);
}

function safePackagePath(value) {
  if (typeof value !== "string" || value.split("/").some(part => !/^[a-z0-9][a-z0-9._-]*$/i.test(part)
    || part.endsWith(".") || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error("Unsafe CloudLibrary spool relative path.");
  }
  return value;
}

function createCloudLibrarySpoolStore({ spoolRoot, now = () => Date.now(), isUnusedReservation }) {
  async function stageOperation({ operationId, episodeId, localLessonId, expectedCatalogRevision, expectedSwitchId, binding, revisionId, manifest, files, isRollback = false, manifestSha256 }) {
    if (!sameGrant(binding, binding) || !/^[a-f0-9]{64}$/.test(revisionId) ||
        !validPointer(expectedCatalogRevision, expectedSwitchId, !isRollback)) {
      throw new Error("Invalid cloud library operation binding or revision.");
    }
    validateOperationId(episodeId);
    if (localLessonId !== undefined) validateOperationId(localLessonId);
    if (isRollback && (!/^[a-f0-9]{64}$/.test(manifestSha256) || !expectedCatalogRevision || files.length !== 0)) throw new Error("Invalid rollback operation.");
    const operations = noLinks(path.join(spoolRoot, "operations"));
    const operationDir = noLinks(path.join(operations, validateOperationId(operationId)));
    const names = new Set();
    const manifestFiles = files.map(({ relativePath, bytes }) => {
      safePackagePath(relativePath);
      if (names.has(relativePath.toLowerCase()) || !Buffer.isBuffer(bytes)) throw new Error("Invalid CloudLibrary spool inventory.");
      names.add(relativePath.toLowerCase());
      return { relativePath, size: bytes.length, sha256: sha256Hex(bytes) };
    });
    const record = {
      schemaVersion: 1,
      operationId: validateOperationId(operationId),
      episodeId,
      localLessonId: localLessonId || episodeId,
      expectedCatalogRevision,
      expectedSwitchId,
      ...(isRollback ? { isRollback: true, manifestSha256 } : {}),
      binding,
      revisionId,
      state: "staged",
      createdAt: new Date(now()).toISOString(),
      updatedAt: new Date(now()).toISOString(),
      manifest: manifest || {},
      files: manifestFiles
    };
    await fsp.mkdir(operations, { recursive: true, mode: 0o700 });
    const temp = await fsp.mkdtemp(path.join(spoolRoot, ".staging-"));
    try {
      for (const file of files) {
        const target = path.join(temp, "staged", file.relativePath);
        await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        await fsp.writeFile(target, file.bytes, { flag: "wx", mode: 0o600 });
      }
      await fsp.writeFile(path.join(temp, "operation.json"), JSON.stringify(record, null, 2), { flag: "wx", mode: 0o600 });
      try {
        await fsp.rename(temp, operationDir);
        return record;
      } catch (error) {
        if (!["EPERM", "EACCES", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
        const existing = await readOperation(operationId);
        if (existing.operationId !== operationId || existing.episodeId !== episodeId || existing.revisionId !== revisionId
          || Boolean(existing.isRollback) !== isRollback || existing.manifestSha256 !== manifestSha256 ||
          !isDeepStrictEqual(existing.binding, binding) || existing.expectedCatalogRevision !== expectedCatalogRevision || existing.expectedSwitchId !== expectedSwitchId
          || existing.localLessonId !== record.localLessonId || !isDeepStrictEqual(existing.manifest, record.manifest) || !isDeepStrictEqual(existing.files, manifestFiles)) {
          throw new Error("CloudLibrary repeated operation conflicts with staged payload.");
        }
        for (const file of files) await readFile(operationId, file.relativePath);
        return existing;
      }
    } finally {
      await fsp.rm(temp, { recursive: true, force: true });
    }
  }

  async function readOperation(operationId) {
    validateOperationId(operationId);
    const operationDir = path.join(spoolRoot, "operations", operationId);
    const text = await fsp.readFile(noLinks(path.join(operationDir, "operation.json")), "utf8");
    const record = JSON.parse(text);
    if (record.operationId !== operationId || !sameGrant(record.binding, record.binding) || !OPERATION_STATES.includes(record.state) ||
        !Array.isArray(record.files) || !/^[a-f0-9]{64}$/.test(record.revisionId) ||
        !hasExpectedPointer(record)) throw new Error("Invalid CloudLibrary operation.");
    validateOperationId(record.localLessonId);
    validateOperationId(record.episodeId);
    return record;
  }

  async function updateOperation(operationId, patch) {
    validateOperationId(operationId);
    const operationDir = path.join(spoolRoot, "operations", operationId);
    const recordPath = path.join(operationDir, "operation.json");
    const record = await readOperation(operationId);
    const next = { ...record, ...patch, updatedAt: new Date(now()).toISOString() };
    if (record.expectedCatalogRevision !== next.expectedCatalogRevision || record.expectedSwitchId !== next.expectedSwitchId) {
      throw new Error("Cannot change a staged catalog pointer.");
    }
    await atomicWrite(recordPath, JSON.stringify(next));
    return next;
  }

  async function listOperations() {
    const operationsDir = path.join(spoolRoot, "operations");
    let entries;
    try {
      entries = await fsp.readdir(noLinks(operationsDir), { withFileTypes: true });
    } catch (error) {
      if (error && error.code === "ENOENT") return [];
      throw error;
    }
    const operations = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) { operations.push({ operationId: entry.name, state: "corrupt", corrupt: true }); continue; }
      try {
        operations.push(await readOperation(entry.name));
      } catch {
        // Corrupt operations remain visible rather than silently disappearing.
        operations.push({ operationId: entry.name, state: "corrupt", corrupt: true });
      }
    }
    return operations.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  }

  async function readFile(operationId, relativePath) {
    validateOperationId(operationId);
    const operationDir = path.join(spoolRoot, "operations", operationId);
    const normalized = safePackagePath(relativePath);
    const record = await readOperation(operationId);
    const entry = record.files.find((item) => item.relativePath === normalized.split(path.sep).join("/"));
    if (!entry) throw new Error("CloudLibrary spool manifest does not include the requested file.");
    const bytes = await fsp.readFile(noLinks(path.join(operationDir, "staged", normalized)));
    if (sha256Hex(bytes) !== entry.sha256 || bytes.length !== entry.size) {
      throw new Error("CloudLibrary spool file failed hash or size verification.");
    }
    return bytes;
  }

  const intentDir = path.join(spoolRoot, "intents");
  const intentPath = id => noLinks(path.join(intentDir, `${validateOperationId(id)}.json`));
  async function readIntent(id) {
    const intent = JSON.parse(await fsp.readFile(intentPath(id), "utf8"));
    if (intent.lessonId !== id || !sameGrant(intent.binding, intent.binding) || !validateOperationId(intent.episodeId) ||
        !hasExpectedPointer(intent)) throw new Error("Invalid cloud intent.");
    return intent;
  }
  async function writeIntent(intent) {
    if (!hasExpectedPointer(intent)) throw new Error("Invalid cloud intent.");
    await atomicWrite(intentPath(intent.lessonId), JSON.stringify(intent));
  }
  async function listIncompleteIntents() {
    let names;
    try { names = await fsp.readdir(noLinks(intentDir)); } catch (e) { if (e.code === "ENOENT") return []; throw e; }
    const pending = [];
    for (const name of names) {
      if (/\.json\.[a-f0-9-]{36}\.tmp$/.test(name)) continue;
      try {
        if (!name.endsWith(".json")) throw new Error("Invalid intent.");
        const intent = await readIntent(name.slice(0, -5));
        if (intent.operationId) {
          const operation = await readOperation(intent.operationId);
          if (!matchesSaveIntent(operation, intent)) throw new Error("Invalid intent operation.");
        } else if (!(intent.savePhase === "reserved" && isUnusedReservation && await isUnusedReservation(intent))) pending.push(intent);
      } catch { pending.push({ corrupt: true, state: "corrupt" }); }
    }
    return pending;
  }
  return { stageOperation, readOperation, updateOperation, listOperations, readFile, readIntent, writeIntent, listIncompleteIntents };
}

function createCloudLibraryCacheStore({ cacheRoot, maxBytes = 512 * 1024 * 1024 }) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error("Invalid cloud cache limit.");
  const dir = path.join(cacheRoot, "cloud-library-cache-v2");
  const filePattern = /^([\da-f-]{36})\.([a-f0-9]{64})\.[a-f0-9]{64}\.cache$/;
  function target({ ownerId, projectId, revisionId, relativePath }) {
    if (!validIdentity({ ownerId, projectId }) || !/^[0-9a-f]{64}$/.test(revisionId)) throw new Error("Invalid cloud cache identity or revision.");
    const key = sha256Hex(`${revisionId}:${safePackagePath(relativePath)}`);
    return noLinks(path.join(dir, `${ownerId}.${sha256Hex(projectId)}.${key}.cache`));
  }
  async function entries() {
    try { return (await fsp.readdir(noLinks(dir))).filter(name => filePattern.test(name)); }
    catch (e) { if (e.code === "ENOENT") return []; throw e; }
  }
  async function evict() {
    const items = [];
    for (const name of await entries()) {
      const file = noLinks(path.join(dir, name));
      const stat = await fsp.stat(file);
      if (stat.isFile()) items.push({ file, size: stat.size, time: stat.mtimeMs });
    }
    let total = items.reduce((sum, entry) => sum + entry.size, 0);
    for (const item of items.sort((a,b) => a.time - b.time)) {
      if (total <= maxBytes) break;
      await fsp.unlink(noLinks(item.file));
      total -= item.size;
    }
  }
  async function write(key) {
    const file = target(key);
    const { bytes, expectedSha256 } = key;
    if (!Buffer.isBuffer(bytes) || !bytes.length || sha256Hex(bytes) !== expectedSha256) throw new Error("CloudLibrary cache hash mismatch.");
    if (bytes.length > maxBytes) return;
    await atomicWrite(file, bytes);
    await evict();
  }
  async function read(key) {
    const bytes = await fsp.readFile(target(key));
    if (sha256Hex(bytes) !== key.expectedSha256) throw new Error("CloudLibrary cache hash mismatch.");
    return bytes;
  }
  async function clearOwner(ownerId, projectId) {
    if (!ownerUuid.test(ownerId)) throw new Error("Invalid cloud cache owner id.");
    const prefix = projectId ? `${ownerId}.${sha256Hex(projectId)}.` : `${ownerId}.`;
    for (const name of await entries()) {
      if (name.startsWith(prefix)) await fsp.unlink(noLinks(path.join(dir, name)));
    }
  }
  return { write, read, evict, clearOwner };
}

module.exports = {
  CONSENT_VERSION,
  CONSENT_CATEGORIES,
  OPERATION_STATES,
  validIdentity, sameIdentity, sameGrant, matchesSaveIntent, exactCategories, validDate, validateOperationId,
  sha256Hex,
  createCloudLibraryConsentStore,
  createCloudLibrarySpoolStore,
  createCloudLibraryCacheStore
};
