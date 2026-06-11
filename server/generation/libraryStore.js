"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

// Library-specific error codes
const LIBRARY_ERROR_CODES = {
  INVALID_LESSON_ID: "LIBRARY_INVALID_LESSON_ID",
  INVALID_INPUT: "LIBRARY_INVALID_INPUT",
  INDEX_READ_FAILED: "LIBRARY_INDEX_READ_FAILED",
  INDEX_WRITE_FAILED: "LIBRARY_INDEX_WRITE_FAILED",
  LESSON_SAVE_FAILED: "LIBRARY_LESSON_SAVE_FAILED",
  LESSON_NOT_FOUND: "LIBRARY_LESSON_NOT_FOUND",
  LESSON_READ_FAILED: "LIBRARY_LESSON_READ_FAILED",
  LESSON_DELETE_FAILED: "LIBRARY_LESSON_DELETE_FAILED",
  PATH_TRAVERSAL_DETECTED: "LIBRARY_PATH_TRAVERSAL_DETECTED"
};

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function buildDefaultLibraryRoot(options) {
  const repoRoot = options && options.repoRoot
    ? path.resolve(options.repoRoot)
    : path.resolve(__dirname, "..", "..");
  return path.join(repoRoot, "runtime", "library");
}

function validateLessonId(lessonId) {
  const normalized = String(lessonId || "").trim();
  // UUID v4 format: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
  if (!normalized || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(normalized)) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_LESSON_ID, "Lesson ID must be a valid UUID v4.");
  }
  return normalized;
}

function validatePathSafety(basePath, subPath) {
  const resolved = path.resolve(path.join(basePath, subPath));
  const normalizedBase = path.resolve(basePath);
  if (!resolved.startsWith(normalizedBase + path.sep) && resolved !== normalizedBase) {
    throw createError(LIBRARY_ERROR_CODES.PATH_TRAVERSAL_DETECTED, "Path traversal attempted.");
  }
  return resolved;
}

// Allowed diagnostics fields (non-secret)
const ALLOWED_DIAGNOSTICS_FIELDS = new Set([
  "generationMode",
  "speechMode",
  "provider",
  "playbackInstanceCount",
  "uniqueSynthesisRequestCount",
  "mp3DurationMs",
  "syncDurationMs",
  "durationDeltaMs"
]);

function sanitizeDiagnostics(diagnostics) {
  if (!diagnostics || typeof diagnostics !== "object") {
    return {};
  }
  const sanitized = {};
  for (const key of ALLOWED_DIAGNOSTICS_FIELDS) {
    if (key in diagnostics) {
      sanitized[key] = diagnostics[key];
    }
  }
  return sanitized;
}

function validatePackageInput(input) {
  if (!input || typeof input !== "object") {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Input must be an object.");
  }

  const { lesson, sync, scriptText, audioBuffer, settings, diagnostics, validationMeta, requestId } = input;

  if (!lesson || typeof lesson !== "object") {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Input must include a lesson object.");
  }

  if (!sync || typeof sync !== "object") {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Input must include a sync object.");
  }

  if (typeof scriptText !== "string" || !scriptText.trim()) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Input must include non-empty scriptText.");
  }

  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Input must include a non-empty audioBuffer.");
  }

  if (!settings || typeof settings !== "object") {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Input must include a settings object.");
  }

  if (!diagnostics || typeof diagnostics !== "object") {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Input must include a diagnostics object.");
  }

  if (!validationMeta || typeof validationMeta !== "object") {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Input must include a validationMeta object.");
  }

  if (typeof requestId !== "string" || !requestId.trim()) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Input must include a non-empty requestId.");
  }
}

function createLibraryStore(options) {
  const cfg = options || {};
  const libraryRoot = path.resolve(cfg.libraryRoot || buildDefaultLibraryRoot(cfg));
  const generateId = (typeof cfg.generateId === "function") ? cfg.generateId : () => randomUUID();
  const now = typeof cfg.now === "function" ? cfg.now : () => Date.now();
  // Test-only hooks for simulating failures
  const onTempDirCreated = typeof cfg.onTempDirCreated === "function" ? cfg.onTempDirCreated : undefined;
  const onBeforeRename = typeof cfg.onBeforeRename === "function" ? cfg.onBeforeRename : undefined;

  const INDEX_FILE = "index.json";
  const INDEX_VERSION = 1;

  async function ensureRoot() {
    await fsp.mkdir(libraryRoot, { recursive: true });
  }

  function getIndexPath() {
    return path.join(libraryRoot, INDEX_FILE);
  }

  function getLessonDir(lessonId) {
    const validatedId = validateLessonId(lessonId);
    return validatePathSafety(libraryRoot, validatedId);
  }

  function getTempLessonDir(tempId) {
    const tempDirName = `.tmp-${tempId}`;
    return validatePathSafety(libraryRoot, tempDirName);
  }

  async function readIndex() {
    const indexPath = getIndexPath();
    try {
      const content = await fsp.readFile(indexPath, "utf8");
      const parsed = JSON.parse(content);
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.lessons)) {
        throw new Error("Index format invalid");
      }
      return parsed;
    } catch (error) {
      if (error && error.code === "ENOENT") {
        // Index doesn't exist yet, create empty structure
        return {
          version: INDEX_VERSION,
          lastUpdatedAt: new Date(now()).toISOString(),
          lessons: []
        };
      }
      throw createError(LIBRARY_ERROR_CODES.INDEX_READ_FAILED, `Failed to read index: ${error && error.message}`);
    }
  }

  async function writeIndex(index) {
    const indexPath = getIndexPath();
    const tempPath = `${indexPath}.tmp`;
    try {
      const content = JSON.stringify(index, null, 2);
      await fsp.writeFile(tempPath, content, "utf8");
      await fsp.rename(tempPath, indexPath);
    } catch (error) {
      try {
        await fsp.rm(tempPath, { force: true });
      } catch (_e) {
        // best effort cleanup
      }
      throw createError(LIBRARY_ERROR_CODES.INDEX_WRITE_FAILED, `Failed to write index: ${error && error.message}`);
    }
  }

  async function saveLessonPackage(input) {
    validatePackageInput(input);

    const { lesson, sync, scriptText, audioBuffer, settings, diagnostics, validationMeta, requestId } = input;
    
    // Generate and validate lessonId
    const lessonId = generateId();
    const validatedId = validateLessonId(lessonId); // Will throw if invalid format
    
    const now_iso = new Date(now()).toISOString();
    const lessonDir = getLessonDir(validatedId);
    const tempId = `${validatedId}-${Date.now()}`;
    const tempDir = getTempLessonDir(tempId);

    try {
      await ensureRoot();

      // Check for collision: if final lesson dir exists, fail
      try {
        await fsp.stat(lessonDir);
        // If stat succeeds, folder exists
        throw createError(LIBRARY_ERROR_CODES.LESSON_SAVE_FAILED, `Lesson ${validatedId} already exists (collision).`);
      } catch (statError) {
        // ENOENT is expected; any other error means stat failed for a real reason
        if (statError && statError.code && statError.code.startsWith("LIBRARY_")) {
          throw statError;
        }
        if (statError && statError.code !== "ENOENT") {
          throw createError(LIBRARY_ERROR_CODES.LESSON_SAVE_FAILED, `Failed to check lesson existence: ${statError && statError.message}`);
        }
        // ENOENT is good - lesson doesn't exist yet
      }

      // Create temp directory
      await fsp.mkdir(tempDir, { recursive: true });

      // Test hook: allow test to inject failure after tempDir creation
      if (onTempDirCreated) {
        await onTempDirCreated(tempDir, lessonDir);
      }

      // Prepare files to write (do not write to input objects)
      const lessonJson = Object.assign({}, lesson);
      const syncJson = Object.assign({}, sync);
      const metadataJson = {
        lessonId: validatedId,
        generationRequestId: requestId,
        savedAt: now_iso,
        savedByVersion: "1.0.0"
      };
      const settingsJson = Object.assign({}, settings);
      // Sanitize diagnostics to exclude secrets
      const diagnosticsJson = sanitizeDiagnostics(diagnostics);
      const validationMetaJson = Object.assign({}, validationMeta);

      // Write all files to temp directory
      await fsp.writeFile(path.join(tempDir, "lesson.json"), JSON.stringify(lessonJson, null, 2), "utf8");
      await fsp.writeFile(path.join(tempDir, "sync.json"), JSON.stringify(syncJson, null, 2), "utf8");
      await fsp.writeFile(path.join(tempDir, "script.txt"), scriptText, "utf8");
      await fsp.writeFile(path.join(tempDir, "audio.mp3"), audioBuffer);
      await fsp.writeFile(path.join(tempDir, "metadata.json"), JSON.stringify(metadataJson, null, 2), "utf8");
      await fsp.writeFile(path.join(tempDir, "settings.json"), JSON.stringify(settingsJson, null, 2), "utf8");
      await fsp.writeFile(path.join(tempDir, "diagnostics.json"), JSON.stringify(diagnosticsJson, null, 2), "utf8");
      await fsp.writeFile(path.join(tempDir, "validation-meta.json"), JSON.stringify(validationMetaJson, null, 2), "utf8");

      // Test hook: allow test to inject failure before rename
      if (onBeforeRename) {
        await onBeforeRename(tempDir, lessonDir);
      }

      // Atomic rename: move temp directory to final location
      await fsp.rename(tempDir, lessonDir);

      // Update index only after folder is successfully in place
      const index = await readIndex();
      const lessonIndexEntry = {
        lessonId: validatedId,
        generationRequestId: requestId,
        topic: lesson.topic || "",
        title: lesson.title || "",
        createdAt: now_iso,
        savedAt: now_iso,
        estimatedDurationSec: validationMeta && validationMeta.calculatedEstimatedDurationSec,
        actualAudioDurationSec: validationMeta && validationMeta.durationReview && validationMeta.durationReview.actualAudioDurationSec,
        actualBand: validationMeta && validationMeta.durationReview && validationMeta.durationReview.actualBand,
        deletedAt: null
      };

      index.lessons.push(lessonIndexEntry);
      index.lastUpdatedAt = now_iso;
      await writeIndex(index);

      return {
        lessonId: validatedId,
        savedAt: now_iso
      };
    } catch (error) {
      // Cleanup: remove temp directory if it exists
      // NEVER remove lessonDir: it either doesn't exist (should be cleaned up by caller if needed)
      // or it exists from a collision (which we want to preserve)
      try {
        await fsp.rm(tempDir, { recursive: true, force: true });
      } catch (_e) {
        // best effort cleanup
      }
      
      if (error && error.code && error.code.startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.LESSON_SAVE_FAILED, `Failed to save lesson: ${error && error.message}`);
    }
  }

  async function listLessons() {
    try {
      const index = await readIndex();
      // Filter out deleted entries and sort by savedAt newest first
      const active = (index.lessons || []).filter(entry => !entry.deletedAt);
      active.sort((a, b) => {
        const aTime = new Date(a.savedAt || a.createdAt || 0).getTime();
        const bTime = new Date(b.savedAt || b.createdAt || 0).getTime();
        return bTime - aTime; // newest first
      });
      return active;
    } catch (error) {
      if (error && error.code && error.code.startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.INDEX_READ_FAILED, `Failed to list lessons: ${error && error.message}`);
    }
  }

  async function readLesson(lessonId) {
    try {
      const validatedId = validateLessonId(lessonId);
      const lessonDir = getLessonDir(validatedId);

      // Check if lesson exists
      try {
        await fsp.stat(lessonDir);
      } catch (statError) {
        throw createError(LIBRARY_ERROR_CODES.LESSON_NOT_FOUND, `Lesson ${validatedId} not found.`);
      }

      // Read all files
      const [lessonContent, syncContent, scriptContent, audioBuffer, metadataContent, settingsContent, diagnosticsContent, validationMetaContent] = await Promise.all([
        fsp.readFile(path.join(lessonDir, "lesson.json"), "utf8"),
        fsp.readFile(path.join(lessonDir, "sync.json"), "utf8"),
        fsp.readFile(path.join(lessonDir, "script.txt"), "utf8"),
        fsp.readFile(path.join(lessonDir, "audio.mp3")),
        fsp.readFile(path.join(lessonDir, "metadata.json"), "utf8"),
        fsp.readFile(path.join(lessonDir, "settings.json"), "utf8"),
        fsp.readFile(path.join(lessonDir, "diagnostics.json"), "utf8"),
        fsp.readFile(path.join(lessonDir, "validation-meta.json"), "utf8")
      ]);

      const lesson = JSON.parse(lessonContent);
      const sync = JSON.parse(syncContent);
      const metadata = JSON.parse(metadataContent);
      const settings = JSON.parse(settingsContent);
      const diagnostics = JSON.parse(diagnosticsContent);
      const validationMeta = JSON.parse(validationMetaContent);

      // Return a structure suitable for API response layer
      return {
        lessonId: validatedId,
        lesson,
        sync,
        scriptText: scriptContent,
        audioBuffer,
        audioByteLength: audioBuffer.length,
        metadata,
        settings,
        diagnostics,
        validationMeta
      };
    } catch (error) {
      if (error && error.code && error.code.startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Failed to read lesson: ${error && error.message}`);
    }
  }

  async function deleteLesson(lessonId) {
    try {
      const validatedId = validateLessonId(lessonId);
      const lessonDir = getLessonDir(validatedId);

      // Check if lesson exists
      try {
        await fsp.stat(lessonDir);
      } catch (statError) {
        throw createError(LIBRARY_ERROR_CODES.LESSON_NOT_FOUND, `Lesson ${validatedId} not found.`);
      }

      // Hard delete: remove folder and entry from index
      const indexContent = await readIndex();
      await fsp.rm(lessonDir, { recursive: true });

      // Remove from index (hard delete)
      const updatedLessons = (indexContent.lessons || []).filter(entry => entry.lessonId !== validatedId);
      indexContent.lessons = updatedLessons;
      indexContent.lastUpdatedAt = new Date(now()).toISOString();
      await writeIndex(indexContent);

      return { lessonId: validatedId };
    } catch (error) {
      if (error && error.code && error.code.startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.LESSON_DELETE_FAILED, `Failed to delete lesson: ${error && error.message}`);
    }
  }

  return {
    saveLessonPackage,
    listLessons,
    readLesson,
    deleteLesson,
    LIBRARY_ERROR_CODES
  };
}

module.exports = {
  createLibraryStore,
  sanitizeDiagnostics,
  LIBRARY_ERROR_CODES
};
