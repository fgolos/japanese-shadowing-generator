"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { ERROR_CODES } = require("./constants");

const DEFAULT_ARTIFACT_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_AUDIO_CONTENT_TYPE = "audio/mpeg";
const DEFAULT_SCRIPT_CONTENT_TYPE = "text/plain; charset=utf-8";
const DEFAULT_AUDIO_FALLBACK_NAME = "japanese-shadowing-lesson.mp3";
const DEFAULT_SCRIPT_FALLBACK_NAME = "japanese-shadowing-lesson.txt";

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function parseArtifactTtlMs(value) {
  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.floor(parsed);
  }
  return DEFAULT_ARTIFACT_TTL_MS;
}

function validateRequestId(requestId) {
  const normalized = String(requestId || "").trim();
  if (!normalized || !/^[A-Za-z0-9_-]{8,128}$/.test(normalized)) {
    throw createError(ERROR_CODES.ARTIFACT_NOT_FOUND, "Artifact request id is invalid.");
  }
  return normalized;
}

function sanitizeDownloadBaseName(input) {
  const text = String(input || "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[<>:"/\\|?*]/g, " ")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[. ]+$/g, "")
    .trim()
    .replace(/\s+/g, " ");

  if (!text) {
    return "";
  }

  const maxLength = 96;
  return text.slice(0, maxLength);
}

function buildDownloadName(lessonTitle, ext) {
  const safeBase = sanitizeDownloadBaseName(lessonTitle);
  if (!safeBase) {
    return ext === ".txt" ? DEFAULT_SCRIPT_FALLBACK_NAME : DEFAULT_AUDIO_FALLBACK_NAME;
  }
  return `${safeBase}${ext}`;
}

function buildDefaultArtifactRoot(options) {
  const repoRoot = options && options.repoRoot
    ? path.resolve(options.repoRoot)
    : path.resolve(__dirname, "..", "..");
  return path.join(repoRoot, "runtime", "artifacts");
}

function createArtifactStore(options) {
  const cfg = options || {};
  const env = cfg.env || process.env;
  const artifactRoot = path.resolve(cfg.artifactRoot || env.ARTIFACT_ROOT || buildDefaultArtifactRoot(cfg));
  const ttlMs = parseArtifactTtlMs(cfg.artifactTtlMs || env.ARTIFACT_TTL_MS);
  const now = typeof cfg.now === "function" ? cfg.now : () => Date.now();

  async function ensureRoot() {
    await fsp.mkdir(artifactRoot, { recursive: true });
  }

  function buildRequestDir(requestId) {
    const safeRequestId = validateRequestId(requestId);
    return path.join(artifactRoot, safeRequestId);
  }

  function getArtifactPaths(requestId) {
    const requestDir = buildRequestDir(requestId);
    return {
      requestId: validateRequestId(requestId),
      requestDir,
      mp3Path: path.join(requestDir, "lesson.mp3"),
      scriptPath: path.join(requestDir, "lesson.txt")
    };
  }

  async function writeArtifacts(input) {
    const data = input || {};
    const { requestId, mp3Buffer, scriptBuffer, lessonTitle } = data;
    const { requestDir, mp3Path, scriptPath } = getArtifactPaths(requestId);

    if (!Buffer.isBuffer(mp3Buffer) || mp3Buffer.length === 0) {
      throw createError(ERROR_CODES.ARTIFACT_WRITE_FAILED, "Audio artifact must be a non-empty Buffer.");
    }
    if (!Buffer.isBuffer(scriptBuffer) || scriptBuffer.length === 0) {
      throw createError(ERROR_CODES.ARTIFACT_WRITE_FAILED, "Script artifact must be a non-empty Buffer.");
    }

    try {
      await ensureRoot();
      await fsp.mkdir(requestDir, { recursive: true });
      await fsp.writeFile(mp3Path, mp3Buffer);
      await fsp.writeFile(scriptPath, scriptBuffer);
      const createdAt = new Date(now()).toISOString();

      return {
        requestId: validateRequestId(requestId),
        mp3Path,
        scriptPath,
        audioUrl: `/artifacts/${validateRequestId(requestId)}/lesson.mp3`,
        scriptUrl: `/artifacts/${validateRequestId(requestId)}/lesson.txt`,
        audioByteLength: mp3Buffer.length,
        scriptByteLength: scriptBuffer.length,
        audioContentType: DEFAULT_AUDIO_CONTENT_TYPE,
        scriptContentType: DEFAULT_SCRIPT_CONTENT_TYPE,
        audioDownloadName: buildDownloadName(lessonTitle, ".mp3"),
        scriptDownloadName: buildDownloadName(lessonTitle, ".txt"),
        createdAt
      };
    } catch (error) {
      throw createError(
        ERROR_CODES.ARTIFACT_WRITE_FAILED,
        `Failed to write artifacts: ${error && error.message ? error.message : "unknown error"}`
      );
    }
  }

  async function removeRequestArtifacts(requestId) {
    const { requestDir } = getArtifactPaths(requestId);
    await fsp.rm(requestDir, { recursive: true, force: true });
  }

  async function statArtifact(requestId, fileName) {
    if (fileName !== "lesson.mp3" && fileName !== "lesson.txt") {
      throw createError(ERROR_CODES.ARTIFACT_NOT_FOUND, "Artifact file not found.");
    }

    const { mp3Path, scriptPath } = getArtifactPaths(requestId);
    const targetPath = fileName === "lesson.mp3" ? mp3Path : scriptPath;

    try {
      const stat = await fsp.stat(targetPath);
      if (!stat.isFile()) {
        throw createError(ERROR_CODES.ARTIFACT_NOT_FOUND, "Artifact file not found.");
      }

      return {
        filePath: targetPath,
        stat,
        contentType: fileName === "lesson.mp3" ? DEFAULT_AUDIO_CONTENT_TYPE : DEFAULT_SCRIPT_CONTENT_TYPE
      };
    } catch (_error) {
      throw createError(ERROR_CODES.ARTIFACT_NOT_FOUND, "Artifact file not found.");
    }
  }

  async function cleanupExpiredArtifacts() {
    const startedAt = now();
    let removedCount = 0;

    try {
      await ensureRoot();
      const entries = await fsp.readdir(artifactRoot, { withFileTypes: true });

      for (const entry of entries) {
        if (!entry.isDirectory()) {
          continue;
        }

        if (!/^[A-Za-z0-9_-]{8,128}$/.test(entry.name)) {
          continue;
        }

        const dirPath = path.join(artifactRoot, entry.name);
        let stat;
        try {
          stat = await fsp.stat(dirPath);
        } catch (_error) {
          continue;
        }

        const ageMs = startedAt - stat.mtimeMs;
        if (ageMs > ttlMs) {
          await fsp.rm(dirPath, { recursive: true, force: true });
          removedCount += 1;
        }
      }

      return {
        ok: true,
        removedCount,
        ttlMs
      };
    } catch (error) {
      const cleanupError = createError(
        ERROR_CODES.ARTIFACT_CLEANUP_FAILED,
        `Failed to cleanup artifacts: ${error && error.message ? error.message : "unknown error"}`
      );
      cleanupError.removedCount = removedCount;
      throw cleanupError;
    }
  }

  return {
    artifactRoot,
    ttlMs,
    ensureRoot,
    getArtifactPaths,
    writeArtifacts,
    statArtifact,
    removeRequestArtifacts,
    cleanupExpiredArtifacts,
    validateRequestId,
    sanitizeDownloadBaseName,
    buildDownloadName
  };
}

module.exports = {
  DEFAULT_ARTIFACT_TTL_MS,
  DEFAULT_AUDIO_CONTENT_TYPE,
  DEFAULT_SCRIPT_CONTENT_TYPE,
  DEFAULT_AUDIO_FALLBACK_NAME,
  DEFAULT_SCRIPT_FALLBACK_NAME,
  createArtifactStore,
  parseArtifactTtlMs,
  validateRequestId,
  sanitizeDownloadBaseName,
  buildDownloadName
};
