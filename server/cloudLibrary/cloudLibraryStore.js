"use strict";

const crypto = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const fsp = require("node:fs/promises");
const path = require("node:path");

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
  "failed"
]);

const sha256Hex = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

function safeJsonParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function createCloudLibraryConsentStore({ consentPath, now = () => Date.now() }) {
  async function read() {
    try {
      const text = await fsp.readFile(consentPath, "utf8");
      const value = safeJsonParse(text);
      if (!value || value.schemaVersion !== CONSENT_VERSION || !Array.isArray(value.categories)) return null;
      return value;
    } catch (error) {
      if (error && error.code === "ENOENT") return null;
      throw error;
    }
  }

  async function accept(categories) {
    const exact = Array.isArray(categories) && categories.length === CONSENT_CATEGORIES.length
      && CONSENT_CATEGORIES.every((category) => categories.includes(category))
      && categories.every((category) => CONSENT_CATEGORIES.includes(category));
    if (!exact) throw new Error("CloudLibrary consent must explicitly accept every named category.");
    const value = {
      schemaVersion: CONSENT_VERSION,
      acceptedAt: new Date(now()).toISOString(),
      categories: [...CONSENT_CATEGORIES],
      revokedAt: null
    };
    await fsp.mkdir(path.dirname(consentPath), { recursive: true });
    const temp = `${consentPath}.${crypto.randomUUID()}.tmp`;
    await fsp.writeFile(temp, JSON.stringify(value, null, 2), { encoding: "utf8", flag: "wx" });
    await fsp.rename(temp, consentPath);
    return value;
  }

  async function revoke() {
    const current = await read();
    if (!current) return null;
    const value = { ...current, revokedAt: new Date(now()).toISOString() };
    await fsp.mkdir(path.dirname(consentPath), { recursive: true });
    const temp = `${consentPath}.${crypto.randomUUID()}.tmp`;
    await fsp.writeFile(temp, JSON.stringify(value, null, 2), { encoding: "utf8", flag: "wx" });
    await fsp.rename(temp, consentPath);
    return value;
  }

  async function isAccepted() {
    const value = await read();
    return Boolean(value && !value.revokedAt &&
      value.categories.length === CONSENT_CATEGORIES.length &&
      CONSENT_CATEGORIES.every((category) => value.categories.includes(category)));
  }

  return { read, accept, revoke, isAccepted };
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

function createCloudLibrarySpoolStore({ spoolRoot, now = () => Date.now() }) {
  async function stageOperation({ operationId, episodeId, revisionId, manifest, files }) {
    const operations = path.join(spoolRoot, "operations");
    const operationDir = path.join(operations, validateOperationId(operationId));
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
      revisionId,
      state: "staged",
      createdAt: new Date(now()).toISOString(),
      updatedAt: new Date(now()).toISOString(),
      manifest: manifest || {},
      files: manifestFiles
    };
    await fsp.mkdir(operations, { recursive: true });
    const temp = await fsp.mkdtemp(path.join(spoolRoot, ".staging-"));
    try {
      for (const file of files) {
        const target = path.join(temp, "staged", file.relativePath);
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await fsp.writeFile(target, file.bytes, { flag: "wx" });
      }
      await fsp.writeFile(path.join(temp, "operation.json"), JSON.stringify(record, null, 2), { flag: "wx" });
      try {
        await fsp.rename(temp, operationDir);
        return record;
      } catch (error) {
        if (!["EPERM", "EACCES", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
        const existing = await readOperation(operationId);
        if (existing.operationId !== operationId || existing.episodeId !== episodeId || existing.revisionId !== revisionId
          || !isDeepStrictEqual(existing.manifest, record.manifest) || !isDeepStrictEqual(existing.files, manifestFiles)) {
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
    const text = await fsp.readFile(path.join(operationDir, "operation.json"), "utf8");
    return JSON.parse(text);
  }

  async function updateOperation(operationId, patch) {
    validateOperationId(operationId);
    const operationDir = path.join(spoolRoot, "operations", operationId);
    const recordPath = path.join(operationDir, "operation.json");
    const record = await readOperation(operationId);
    const next = { ...record, ...patch, updatedAt: new Date(now()).toISOString() };
    const temp = `${recordPath}.${crypto.randomUUID()}.tmp`;
    await fsp.writeFile(temp, JSON.stringify(next, null, 2), "utf8");
    await fsp.rename(temp, recordPath);
    return next;
  }

  async function listOperations() {
    const operationsDir = path.join(spoolRoot, "operations");
    let entries;
    try {
      entries = await fsp.readdir(operationsDir, { withFileTypes: true });
    } catch (error) {
      if (error && error.code === "ENOENT") return [];
      throw error;
    }
    const operations = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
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
    const bytes = await fsp.readFile(path.join(operationDir, "staged", normalized));
    if (sha256Hex(bytes) !== entry.sha256 || bytes.length !== entry.size) {
      throw new Error("CloudLibrary spool file failed hash or size verification.");
    }
    return bytes;
  }

  return { stageOperation, readOperation, updateOperation, listOperations, readFile };
}

function createCloudLibraryCacheStore({ cacheRoot, maxBytes = 512 * 1024 * 1024, now = () => Date.now() }) {
  async function write({ ownerId, revisionId, relativePath, bytes }) {
    if (!Buffer.isBuffer(bytes)) throw new Error("CloudLibrary cache bytes must be a Buffer.");
    if (!/^[0-9a-f]{64}$/i.test(String(revisionId))) throw new Error("Invalid cloud cache revision id.");
    if (!/^[0-9a-f-]{36}$/i.test(String(ownerId)) && ownerId !== "owner") throw new Error("Unsafe CloudLibrary cache owner.");
    const normalized = path.normalize(relativePath).replace(/^([/\\])+/, "");
    if (normalized.startsWith("..") || path.isAbsolute(normalized) || normalized.includes("\0")) throw new Error("Unsafe CloudLibrary cache path.");
    const dir = path.join(cacheRoot, ownerId, revisionId);
    await fsp.mkdir(dir, { recursive: true });
    const target = path.join(dir, normalized);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, bytes, { flag: "w" });
    await fsp.writeFile(`${target}.meta.json`, JSON.stringify({
      revisionId,
      relativePath: normalized,
      size: bytes.length,
      sha256: sha256Hex(bytes),
      cachedAt: new Date(now()).toISOString()
    }), "utf8");
    await evict();
  }

  async function read({ ownerId, revisionId, relativePath, expectedSha256 }) {
    if (!/^[0-9a-f-]{36}$/i.test(String(ownerId)) && ownerId !== "owner") throw new Error("Invalid cloud cache owner id.");
    if (!/^[0-9a-f]{64}$/i.test(String(revisionId))) throw new Error("Invalid cloud cache revision id.");
    const normalized = path.normalize(relativePath).replace(/^([/\\])+/, "");
    if (normalized.startsWith("..") || path.isAbsolute(normalized) || normalized.includes("\0")) throw new Error("Unsafe CloudLibrary cache path.");
    const target = path.join(cacheRoot, ownerId, revisionId, normalized);
    const bytes = await fsp.readFile(target);
    const metaText = await fsp.readFile(`${target}.meta.json`, "utf8");
    const meta = JSON.parse(metaText);
    const actual = sha256Hex(bytes);
    if (!meta || meta.sha256 !== actual || meta.relativePath !== normalized || meta.revisionId !== revisionId) {
      throw new Error("CloudLibrary cache metadata or hash mismatch.");
    }
    if (typeof expectedSha256 === "string" && actual !== expectedSha256) throw new Error("CloudLibrary cache hash mismatch.");
    return bytes;
  }

  async function evict() {
    let entries = [];
    async function walk(dir) {
      let found;
      try {
        found = await fsp.readdir(dir, { withFileTypes: true });
      } catch (error) {
        if (error && error.code === "ENOENT") return;
        throw error;
      }
      for (const entry of found) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (!entry.name.endsWith(".meta.json")) {
          const stat = await fsp.stat(full);
          entries.push({ full, size: stat.size, mtimeMs: stat.mtimeMs });
        }
      }
    }
    await walk(cacheRoot);
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    for (const entry of entries.reverse()) {
      if (total <= maxBytes) break;
      await fsp.rm(entry.full, { force: true });
      await fsp.rm(`${entry.full}.meta.json`, { force: true });
      total -= entry.size;
    }
  }

  async function clearOwner(ownerId) {
    if (!/^[0-9a-f-]{36}$/i.test(String(ownerId))) throw new Error("Invalid cloud cache owner id.");
    await fsp.rm(path.join(cacheRoot, ownerId), { recursive: true, force: true });
  }

  return { write, read, evict, clearOwner };
}

module.exports = {
  CONSENT_VERSION,
  CONSENT_CATEGORIES,
  OPERATION_STATES,
  sha256Hex,
  createCloudLibraryConsentStore,
  createCloudLibrarySpoolStore,
  createCloudLibraryCacheStore
};
