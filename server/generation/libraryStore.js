"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { ORIGINAL_FILES, SOURCE_MANIFEST, parseSourceManifest } = require("../cloudLibrary/cloudLibraryPackage");
const { isStructurallyValidNormalizedImage } = require("./episodeInputContract");
const { normalizeStudyMetadata, readStudyMetadata } = require("./studySelection");
const { buildEpisodeV1 } = require("./episodeV1Contract");
const { buildPlaybackStepsFromEpisode } = require("./episodePlaybackStepAdapter");
const { expandEpisodePlaybackInstances } = require("./episodePlaybackInstanceExpander");
const { sanitizeSyncInstances } = require("../../learning-app/scripts/transcript-core");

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
  LESSON_UPDATE_FAILED: "LIBRARY_LESSON_UPDATE_FAILED",
  PATH_TRAVERSAL_DETECTED: "LIBRARY_PATH_TRAVERSAL_DETECTED",
  SOURCE_INPUTS_NOT_FOUND: "LIBRARY_SOURCE_INPUTS_NOT_FOUND",
  SOURCE_INPUTS_UNSUPPORTED_VERSION: "LIBRARY_SOURCE_INPUTS_UNSUPPORTED_VERSION",
  SOURCE_INPUTS_READ_FAILED: "LIBRARY_SOURCE_INPUTS_READ_FAILED",
  LESSON_REPLACE_FAILED: "LIBRARY_LESSON_REPLACE_FAILED",
  LESSON_RESTORE_FAILED: "LIBRARY_LESSON_RESTORE_FAILED",
  PREVIOUS_VERSION_NOT_FOUND: "LIBRARY_PREVIOUS_VERSION_NOT_FOUND",
  CLOUD_OWNED: "LIBRARY_CLOUD_OWNED",
  AUDIO_NOT_FOUND: "LIBRARY_AUDIO_NOT_FOUND",
  REVISION_NOT_FOUND: "LIBRARY_REVISION_NOT_FOUND"
};

// Saved source inputs are an OPTIONAL part of an episode package: the request the
// episode was generated from (text, original images in order, the REQUESTED
// practice format, and practice length). They live in their own folder so that
// listing and playback never read them, and so that packages saved before this
// existed remain valid without one.
//
//   <lessonId>/source-inputs/manifest.json
//   <lessonId>/source-inputs/image-001.png
//
// Bump the schema version when the manifest layout changes incompatibly.
const SOURCE_INPUTS_SCHEMA_VERSION = 1;
const SOURCE_INPUTS_DIR = "source-inputs";
const SOURCE_INPUTS_MANIFEST_FILE = "manifest.json";
const SOURCE_IMAGE_EXTENSION_BY_MIME_TYPE = Object.freeze({
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp"
});
const SOURCE_IMAGE_FALLBACK_EXTENSION = ".img";
// Image file names are read back from the manifest, so they are re-checked
// against this pattern before being joined onto a path.
const SOURCE_IMAGE_FILE_NAME_PATTERN = /^image-\d{3,}\.[a-z0-9]{1,8}$/;

// Per-version structured study selection (see studySelection.js), next to metadata.json.
const STUDY_FILE = "study.json";

// Episode versions. Regenerating an episode in place stages a complete package
// (content plus source inputs) in its own folder and then switches to it by
// rewriting one small pointer file, so a reader sees the old version or the new
// one, never a mix. Exactly one earlier version is kept for a one-step restore.
//
//   <lessonId>/metadata.json, audio.mp3, ...     the "initial" version (as first saved)
//   <lessonId>/package-versions.json             { activeVersionId, previousVersionId }
//   <lessonId>/versions/<versionId>/...          one complete package per later version
//
// An episode that was never regenerated has no pointer file and no versions
// folder; its top-level files are the active version.
const PACKAGE_VERSIONS_SCHEMA_VERSION = 1;
const PACKAGE_VERSIONS_FILE = "package-versions.json";
const PACKAGE_VERSIONS_DIR = "versions";
const INITIAL_VERSION_ID = "initial";
const VERSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TRANSIENT_RENAME_ERROR_CODES = new Set(["EPERM", "EBUSY", "ENOTEMPTY"]);
const REMOVE_OPTIONS = Object.freeze({ recursive: true, force: true, maxRetries: 4, retryDelay: 100 });

const STORAGE_KINDS = {
  EPISODE_PREVIEW: "episode_scaffold_preview",
  EPISODE_REAL: "episode_real_package"
};

const EPISODE_FORMAT_VERSION = "episode_v1";
const EPISODE_TYPE_PODCAST_DRILL = "podcast_drill";
const EPISODE_CANONICAL_TYPES = new Set([
  "dialogue_practice",
  "shadowing_marathon",
  "progressive_grammar_drill",
  "transformation_drill",
  "textbook_exercise_drill",
  "vocabulary_drill",
  "guided_grammar_lesson",
  "active_production_drill",
  "own_text_memorization"
]);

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

// Where the library lives, in this order: an explicit libraryRoot option, the LIBRARY_ROOT
// setting (isolated runs and smoke tests), then <repo>/runtime/library for normal local use.
// A blank value counts as not set. A relative LIBRARY_ROOT is resolved from the working folder.
function resolveLibraryRoot(options) {
  const cfg = options && typeof options === "object" ? options : {};
  const explicit = typeof cfg.libraryRoot === "string" ? cfg.libraryRoot.trim() : "";
  if (explicit) {
    return path.resolve(explicit);
  }
  const fromEnv = cfg.env && typeof cfg.env.LIBRARY_ROOT === "string" ? cfg.env.LIBRARY_ROOT.trim() : "";
  if (fromEnv) {
    return path.resolve(fromEnv);
  }
  return path.resolve(buildDefaultLibraryRoot(cfg));
}

function validateLessonId(lessonId) {
  const normalized = String(lessonId || "").trim();
  // UUID v4 format: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
  if (!normalized || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(normalized)) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_LESSON_ID, "Lesson ID must be a valid UUID v4.");
  }
  return normalized;
}

// Rename with a short retry for transient Windows filesystem errors (a scanner or
// indexer briefly holding the file).
async function renameWithRetry(src, dst, maxAttempts = 5) {
  let lastError;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await fsp.rename(src, dst);
      return;
    } catch (error) {
      lastError = error;
      if (!TRANSIENT_RENAME_ERROR_CODES.has(error && error.code)) {
        throw error;
      }
      if (attempt < maxAttempts - 1) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
  }
  throw lastError;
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
  "durationDeltaMs",
  "durationBudget",
  "measuredDurationBudget",
  "durationReview"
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

function normalizeStorageKind(input) {
  const value = String(input && input.storageKind || "").trim();
  if (!value) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Input storageKind is required and must not be empty.");
  }
  if (value === STORAGE_KINDS.EPISODE_PREVIEW || value === STORAGE_KINDS.EPISODE_REAL) {
    return value;
  }
  throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Input storageKind is not supported.");
}

function assertEpisodeStepsPreservedForStorage(episode, inputLabel) {
  const sections = Array.isArray(episode && episode.sections) ? episode.sections : [];
  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex += 1) {
    const section = sections[sectionIndex] || {};
    const steps = Array.isArray(section.steps) ? section.steps : [];
    for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
      const step = steps[stepIndex] || {};
      if (typeof step.text !== "string") {
        throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, `${inputLabel} must preserve step text.`);
      }
      if (typeof step.role !== "string") {
        throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, `${inputLabel} must preserve step role.`);
      }
      if (Object.prototype.hasOwnProperty.call(step, "repeatCount") && (!Number.isInteger(step.repeatCount) || step.repeatCount < 1)) {
        throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, `${inputLabel} must preserve integer repeatCount >= 1.`);
      }
      if (Object.prototype.hasOwnProperty.call(step, "pauseAfterMs") && (!Number.isInteger(step.pauseAfterMs) || step.pauseAfterMs < 0)) {
        throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, `${inputLabel} must preserve integer pauseAfterMs >= 0.`);
      }
    }
  }
}



function validateEpisodePreviewPackageInput(input) {
  if (!input || typeof input !== "object") {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Input must be an object.");
  }

  const {
    formatVersion,
    episodeType,
    generationResult,
    settings,
    diagnostics,
    validationMeta,
    requestId
  } = input;

  if (formatVersion !== EPISODE_FORMAT_VERSION) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode preview input must include formatVersion=episode_v1.");
  }

  if (episodeType !== EPISODE_TYPE_PODCAST_DRILL) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode preview input must include episodeType=podcast_drill.");
  }

  if (!generationResult || typeof generationResult !== "object") {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode preview input must include generationResult object.");
  }

  if (!generationResult.episode || typeof generationResult.episode !== "object") {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode preview generationResult must include episode object.");
  }

  if (generationResult.episode.format !== "podcast_drill") {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode preview generationResult.episode.format must be 'podcast_drill'.");
  }

  if (!EPISODE_CANONICAL_TYPES.has(generationResult.episode.episode_type)) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode preview generationResult.episode.episode_type must be 'dialogue_practice', 'shadowing_marathon', 'progressive_grammar_drill', 'transformation_drill', 'textbook_exercise_drill', 'vocabulary_drill', 'guided_grammar_lesson', or 'active_production_drill'.");
  }

  if (!Array.isArray(generationResult.episode.sections)) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode preview generationResult.episode.sections must be an array.");
  }

  assertEpisodeStepsPreservedForStorage(generationResult.episode, "Episode preview generationResult.episode");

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

  if (Object.prototype.hasOwnProperty.call(input, "audioBuffer") && Buffer.isBuffer(input.audioBuffer) && input.audioBuffer.length > 0) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode preview package must not include audioBuffer.");
  }

  if (Object.prototype.hasOwnProperty.call(input, "sync") && input.sync) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode preview package must not include sync.");
  }

  if (Object.prototype.hasOwnProperty.call(input, "scriptText") && String(input.scriptText || "").trim()) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode preview package must not include scriptText.");
  }
}

function validateEpisodeRealPackageInput(input) {
  if (!input || typeof input !== "object") {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Input must be an object.");
  }

  const {
    formatVersion,
    episodeType,
    generationResult,
    sync,
    scriptText,
    audioBuffer,
    settings,
    diagnostics,
    validationMeta,
    requestId
  } = input;

  if (formatVersion !== EPISODE_FORMAT_VERSION) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode real input must include formatVersion=episode_v1.");
  }

  if (episodeType !== EPISODE_TYPE_PODCAST_DRILL) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode real input must include episodeType=podcast_drill.");
  }

  if (!generationResult || typeof generationResult !== "object") {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode real input must include generationResult object.");
  }

  if (!generationResult.episode || typeof generationResult.episode !== "object") {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode real generationResult must include episode object.");
  }

  if (generationResult.episode.format !== "podcast_drill") {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode real generationResult.episode.format must be 'podcast_drill'.");
  }

  if (!EPISODE_CANONICAL_TYPES.has(generationResult.episode.episode_type)) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode real generationResult.episode.episode_type must be 'dialogue_practice', 'shadowing_marathon', 'progressive_grammar_drill', 'transformation_drill', 'textbook_exercise_drill', 'vocabulary_drill', 'guided_grammar_lesson', or 'active_production_drill'.");
  }

  if (!Array.isArray(generationResult.episode.sections)) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode real generationResult.episode.sections must be an array.");
  }

  assertEpisodeStepsPreservedForStorage(generationResult.episode, "Episode real generationResult.episode");

  if (!sync || typeof sync !== "object" || !Array.isArray(sync.instances)) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode real input must include sync.instances array.");
  }

  if (typeof scriptText !== "string" || !scriptText.trim()) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode real input must include non-empty scriptText.");
  }

  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode real input must include non-empty audioBuffer.");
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

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isStoredMixedReview(value) {
  return isPlainObject(value)
    && Array.isArray(value.currentTopicIds)
    && Array.isArray(value.reviewTopicIds)
    && value.currentTopicIds.every(isNonEmptyString)
    && value.reviewTopicIds.every(isNonEmptyString);
}

function isStoredStudySelection(value) {
  return isPlainObject(value)
    && Number.isInteger(value.lessonNumber)
    && Array.isArray(value.topicIds)
    && value.topicIds.length > 0
    && value.topicIds.every(isNonEmptyString);
}

function isStoredOwnTextConfirmation(value) {
  return isPlainObject(value)
    && value.confirmed === true
    && (value.titleMode === "none" || value.titleMode === "first_block")
    && typeof value.title === "string"
    && isPlainObject(value.meanings)
    && Object.values(value.meanings).every((meaning) => typeof meaning === "string")
    && isPlainObject(value.hints)
    && Object.values(value.hints).every((hint) => typeof hint === "string")
    && typeof value.sourceRevision === "string"
    && /^[a-f0-9]{64}$/u.test(value.sourceRevision);
}

// The structured study metadata of an episode (see studySelection.js), checked before
// anything is written. Absent means an unclassified episode.
function prepareStudyForStorage(study) {
  if (typeof study === "undefined" || study === null) {
    return null;
  }
  const result = normalizeStudyMetadata(study);
  if (!result.ok) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, `study is invalid: ${result.message}`);
  }
  return result.study;
}

// Convert a validated generation request into the on-disk source-inputs layout:
// a small manifest plus one binary file per image, in request order. Returns null
// when no source inputs were supplied. Error messages never include input content.
function prepareSourceInputsForStorage(sourceInputs) {
  if (typeof sourceInputs === "undefined" || sourceInputs === null) {
    return null;
  }

  const invalid = (message) => createError(LIBRARY_ERROR_CODES.INVALID_INPUT, message);

  if (!isPlainObject(sourceInputs) || !isPlainObject(sourceInputs.input)) {
    throw invalid("sourceInputs must be an object with an input object.");
  }

  const { text, images } = sourceInputs.input;
  if (typeof text !== "string") {
    throw invalid("sourceInputs.input.text must be a string.");
  }
  if (!Array.isArray(images)) {
    throw invalid("sourceInputs.input.images must be an array.");
  }
  if (!isNonEmptyString(sourceInputs.practiceFormat)) {
    throw invalid("sourceInputs.practiceFormat must be a non-empty string.");
  }
  if (!isNonEmptyString(sourceInputs.practiceLength)) {
    throw invalid("sourceInputs.practiceLength must be a non-empty string.");
  }
  if (!text && images.length === 0) {
    throw invalid("sourceInputs must include text or at least one image.");
  }
  // Optional Mixed Review intent: topic ids only, so Reuse inputs can restore it.
  if (typeof sourceInputs.mixedReview !== "undefined" && !isStoredMixedReview(sourceInputs.mixedReview)) {
    throw invalid("sourceInputs.mixedReview must list topic ids.");
  }
  // Optional study selection of an ordinary current-lesson request, kept so Reuse
  // Inputs can restore it. The server validated it against the catalog already.
  if (typeof sourceInputs.studySelection !== "undefined" && !isStoredStudySelection(sourceInputs.studySelection)) {
    throw invalid("sourceInputs.studySelection must name a lesson and topic ids.");
  }
  if (typeof sourceInputs.ownTextConfirmation !== "undefined"
    && !isStoredOwnTextConfirmation(sourceInputs.ownTextConfirmation)) {
    throw invalid("sourceInputs.ownTextConfirmation is invalid.");
  }

  const imageFiles = images.map((image, index) => {
    if (!isStructurallyValidNormalizedImage(image)) {
      throw invalid(`sourceInputs.input.images[${index}] is not a valid image.`);
    }
    const mimeType = image.mimeType.trim().toLowerCase();
    const dataUrl = image.dataUrl.trim();
    const extension = SOURCE_IMAGE_EXTENSION_BY_MIME_TYPE[mimeType] || SOURCE_IMAGE_FALLBACK_EXTENSION;
    return {
      fileName: `image-${String(index + 1).padStart(3, "0")}${extension}`,
      mimeType,
      buffer: Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64")
    };
  });

  return {
    manifest: {
      schemaVersion: SOURCE_INPUTS_SCHEMA_VERSION,
      input: {
        text,
        images: imageFiles.map((imageFile) => ({
          fileName: imageFile.fileName,
          mimeType: imageFile.mimeType,
          byteLength: imageFile.buffer.length
        }))
      },
      practiceFormat: sourceInputs.practiceFormat,
      practiceLength: sourceInputs.practiceLength,
      ...(sourceInputs.mixedReview
        ? {
          mixedReview: {
            currentTopicIds: sourceInputs.mixedReview.currentTopicIds.slice(),
            reviewTopicIds: sourceInputs.mixedReview.reviewTopicIds.slice()
          }
        }
        : {}),
      ...(sourceInputs.studySelection
        ? {
          studySelection: {
            lessonNumber: sourceInputs.studySelection.lessonNumber,
            topicIds: sourceInputs.studySelection.topicIds.slice()
          }
        }
        : {}),
      ...(sourceInputs.ownTextConfirmation
        ? {
          ownTextConfirmation: {
            confirmed: true,
            titleMode: sourceInputs.ownTextConfirmation.titleMode,
            title: sourceInputs.ownTextConfirmation.title,
            meanings: Object.assign({}, sourceInputs.ownTextConfirmation.meanings),
            hints: Object.assign({}, sourceInputs.ownTextConfirmation.hints),
            ...(typeof sourceInputs.ownTextConfirmation.sourceRevision === "string"
              ? { sourceRevision: sourceInputs.ownTextConfirmation.sourceRevision }
              : {})
          }
        }
        : {})
    },
    imageFiles
  };
}

async function writeSourceInputsFiles(packageDir, preparedSourceInputs) {
  const sourceDir = path.join(packageDir, SOURCE_INPUTS_DIR);
  await fsp.mkdir(sourceDir, { recursive: true });
  for (const imageFile of preparedSourceInputs.imageFiles) {
    await fsp.writeFile(path.join(sourceDir, imageFile.fileName), imageFile.buffer);
  }
  await fsp.writeFile(
    path.join(sourceDir, SOURCE_INPUTS_MANIFEST_FILE),
    JSON.stringify(preparedSourceInputs.manifest, null, 2),
    "utf8"
  );
}

async function hasSourceInputsManifest(packageDir) {
  try {
    const info = await fsp.stat(path.join(packageDir, SOURCE_INPUTS_DIR, SOURCE_INPUTS_MANIFEST_FILE));
    return info.isFile();
  } catch (_error) {
    return false;
  }
}

// Write one complete episode package (content plus optional source inputs) into
// packageDir. Inputs are never mutated.
async function writePackageFiles(packageDir, values) {
  const {
    lessonId,
    storageKind,
    requestId,
    nowIso,
    generationResult,
    sync,
    scriptText,
    audioBuffer,
    settings,
    diagnostics,
    validationMeta,
    preparedSourceInputs,
    study
  } = values;

  const metadataJson = {
    lessonId,
    generationRequestId: requestId,
    storageKind,
    formatVersion: EPISODE_FORMAT_VERSION,
    episodeType: EPISODE_TYPE_PODCAST_DRILL,
    savedAt: nowIso,
    savedByVersion: "1.0.0"
  };
  const settingsJson = Object.assign({}, settings);
  // Sanitize diagnostics to exclude secrets
  const diagnosticsJson = sanitizeDiagnostics(diagnostics);
  const validationMetaJson = Object.assign({}, validationMeta);

  // Write storage-kind-specific payload files.
  if (storageKind === STORAGE_KINDS.EPISODE_PREVIEW) {
    const generationResultJson = Object.assign({}, generationResult);
    await fsp.writeFile(path.join(packageDir, "generation-result.json"), JSON.stringify(generationResultJson, null, 2), "utf8");
  } else if (storageKind === STORAGE_KINDS.EPISODE_REAL) {
    const generationResultJson = Object.assign({}, generationResult);
    const syncJson = Object.assign({}, sync);
    await fsp.writeFile(path.join(packageDir, "generation-result.json"), JSON.stringify(generationResultJson, null, 2), "utf8");
    await fsp.writeFile(path.join(packageDir, "sync.json"), JSON.stringify(syncJson, null, 2), "utf8");
    await fsp.writeFile(path.join(packageDir, "script.txt"), scriptText, "utf8");
    await fsp.writeFile(path.join(packageDir, "audio.mp3"), audioBuffer);
  }

  await fsp.writeFile(path.join(packageDir, "metadata.json"), JSON.stringify(metadataJson, null, 2), "utf8");
  await fsp.writeFile(path.join(packageDir, "settings.json"), JSON.stringify(settingsJson, null, 2), "utf8");
  await fsp.writeFile(path.join(packageDir, "diagnostics.json"), JSON.stringify(diagnosticsJson, null, 2), "utf8");
  await fsp.writeFile(path.join(packageDir, "validation-meta.json"), JSON.stringify(validationMetaJson, null, 2), "utf8");

  // The explicit study selection travels with the version, so restoring a previous
  // version brings its own tags back with it. Absent for an unclassified episode.
  if (study) {
    await fsp.writeFile(path.join(packageDir, STUDY_FILE), JSON.stringify(study, null, 2), "utf8");
  }
  // Source inputs are written into the same directory, so they become visible
  // together with the rest of the package or not at all.
  if (preparedSourceInputs) {
    await writeSourceInputsFiles(packageDir, preparedSourceInputs);
  }
}

// Read one complete episode package from packageDir. Source inputs are not read;
// only their availability is reported.
async function readPackageStudy(packageDir) {
  try {
    return readStudyMetadata(JSON.parse(await fsp.readFile(path.join(packageDir, STUDY_FILE), "utf8")));
  } catch (_error) {
    // Missing or damaged: the version simply has no explicit study selection.
    return null;
  }
}

async function readPackageRecord(lessonId, packageDir) {
  const metadataContent = await fsp.readFile(path.join(packageDir, "metadata.json"), "utf8");
  const metadata = JSON.parse(metadataContent);
  const storageKind = normalizeStorageKind(metadata);
  const hasSourceInputs = await hasSourceInputsManifest(packageDir);
  const study = await readPackageStudy(packageDir);

  if (storageKind === STORAGE_KINDS.EPISODE_PREVIEW) {
    const [generationResultContent, settingsContent, diagnosticsContent, validationMetaContent] = await Promise.all([
      fsp.readFile(path.join(packageDir, "generation-result.json"), "utf8"),
      fsp.readFile(path.join(packageDir, "settings.json"), "utf8"),
      fsp.readFile(path.join(packageDir, "diagnostics.json"), "utf8"),
      fsp.readFile(path.join(packageDir, "validation-meta.json"), "utf8")
    ]);

    return {
      lessonId,
      storageKind,
      formatVersion: EPISODE_FORMAT_VERSION,
      episodeType: EPISODE_TYPE_PODCAST_DRILL,
      generationResult: JSON.parse(generationResultContent),
      metadata,
      settings: JSON.parse(settingsContent),
      diagnostics: JSON.parse(diagnosticsContent),
      validationMeta: JSON.parse(validationMetaContent),
      hasSourceInputs,
      study
    };
  }

  if (storageKind === STORAGE_KINDS.EPISODE_REAL) {
    const [generationResultContent, syncContent, scriptContent, audioBuffer, settingsContent, diagnosticsContent, validationMetaContent] = await Promise.all([
      fsp.readFile(path.join(packageDir, "generation-result.json"), "utf8"),
      fsp.readFile(path.join(packageDir, "sync.json"), "utf8"),
      fsp.readFile(path.join(packageDir, "script.txt"), "utf8"),
      fsp.readFile(path.join(packageDir, "audio.mp3")),
      fsp.readFile(path.join(packageDir, "settings.json"), "utf8"),
      fsp.readFile(path.join(packageDir, "diagnostics.json"), "utf8"),
      fsp.readFile(path.join(packageDir, "validation-meta.json"), "utf8")
    ]);

    return {
      lessonId,
      storageKind,
      formatVersion: EPISODE_FORMAT_VERSION,
      episodeType: EPISODE_TYPE_PODCAST_DRILL,
      generationResult: JSON.parse(generationResultContent),
      sync: JSON.parse(syncContent),
      scriptText: scriptContent,
      audioBuffer,
      audioByteLength: audioBuffer.length,
      metadata,
      settings: JSON.parse(settingsContent),
      diagnostics: JSON.parse(diagnosticsContent),
      validationMeta: JSON.parse(validationMetaContent),
      hasSourceInputs,
      study
    };
  }

  // Unsupported or invalid storageKind
  throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, `Unsupported or invalid storageKind: ${storageKind}`);
}

function isValidVersionId(versionId) {
  return versionId === INITIAL_VERSION_ID
    || (typeof versionId === "string" && VERSION_ID_PATTERN.test(versionId));
}

// Version ids are read back from the pointer file, so they are re-checked before
// being joined onto a path.
function resolveVersionDir(lessonDir, versionId) {
  if (!isValidVersionId(versionId)) {
    throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, "Episode version pointer is invalid.");
  }
  return versionId === INITIAL_VERSION_ID
    ? lessonDir
    : path.join(lessonDir, PACKAGE_VERSIONS_DIR, versionId);
}

// Which version of an episode is active and which (if any) is retained for
// restore. An episode with no pointer file has only its initial version.
async function readPackageVersions(lessonDir) {
  let content;
  try {
    content = await fsp.readFile(path.join(lessonDir, PACKAGE_VERSIONS_FILE), "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return { activeVersionId: INITIAL_VERSION_ID, previousVersionId: null };
    }
    throw error;
  }

  const parsed = JSON.parse(content);
  const previousVersionId = parsed && Object.prototype.hasOwnProperty.call(parsed, "previousVersionId")
    ? parsed.previousVersionId
    : null;
  if (
    !isPlainObject(parsed)
    || parsed.schemaVersion !== PACKAGE_VERSIONS_SCHEMA_VERSION
    || !isValidVersionId(parsed.activeVersionId)
    || (previousVersionId !== null && !isValidVersionId(previousVersionId))
    || previousVersionId === parsed.activeVersionId
  ) {
    throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, "Episode version pointer is invalid.");
  }
  return { activeVersionId: parsed.activeVersionId, previousVersionId };
}

// Which version a request means. No revision asked for: the active one. A revision asked for (the one an audio
// element was told to load) is served only while it is still the active or the retained previous version, so the
// answer is that exact revision or an explicit refusal, never another one that happens to be active now.
function selectVersionId(versions, revision) {
  if (revision === undefined || revision === null) {
    return versions.activeVersionId;
  }
  if (!isValidVersionId(revision)) {
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode revision is invalid.");
  }
  if (revision !== versions.activeVersionId && revision !== versions.previousVersionId) {
    throw createError(LIBRARY_ERROR_CODES.REVISION_NOT_FOUND, "That revision of the episode is no longer stored.");
  }
  return revision;
}

// The switch between versions: one small file replaced by an atomic rename.
async function writePackageVersions(lessonDir, versions) {
  const pointerPath = path.join(lessonDir, PACKAGE_VERSIONS_FILE);
  const tempPath = `${pointerPath}.tmp`;
  try {
    await fsp.writeFile(tempPath, JSON.stringify({
      schemaVersion: PACKAGE_VERSIONS_SCHEMA_VERSION,
      activeVersionId: versions.activeVersionId,
      previousVersionId: versions.previousVersionId
    }, null, 2), "utf8");
    await renameWithRetry(tempPath, pointerPath);
  } catch (error) {
    await fsp.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function removeDirIfEmpty(directory) {
  try {
    await fsp.rmdir(directory);
  } catch (_error) {
    // Not empty or already gone: leave it.
  }
}

// Remove every version that is neither active nor retained for restore, plus any
// staging folder left by an interrupted regeneration. Best effort: a leftover is
// wasted disk space, never wrong content, and is retried on the next switch.
async function removeUnreferencedVersions(lessonDir, versions) {
  const keep = new Set([versions.activeVersionId, versions.previousVersionId]);
  const versionsRoot = path.join(lessonDir, PACKAGE_VERSIONS_DIR);

  let versionEntries = [];
  try {
    versionEntries = await fsp.readdir(versionsRoot);
  } catch (_error) {
    versionEntries = [];
  }
  for (const name of versionEntries) {
    if (!keep.has(name)) {
      await fsp.rm(path.join(versionsRoot, name), REMOVE_OPTIONS).catch(() => {});
    }
  }

  if (!keep.has(INITIAL_VERSION_ID)) {
    let rootEntries = [];
    try {
      rootEntries = await fsp.readdir(lessonDir);
    } catch (_error) {
      rootEntries = [];
    }
    for (const name of rootEntries) {
      if (name !== PACKAGE_VERSIONS_DIR && name !== PACKAGE_VERSIONS_FILE) {
        await fsp.rm(path.join(lessonDir, name), REMOVE_OPTIONS).catch(() => {});
      }
    }
  }
}

function validatePackageInput(input) {
  const storageKind = normalizeStorageKind(input);
  if (storageKind === STORAGE_KINDS.EPISODE_PREVIEW) {
    validateEpisodePreviewPackageInput(input);
  } else if (storageKind === STORAGE_KINDS.EPISODE_REAL) {
    validateEpisodeRealPackageInput(input);
  }
  return storageKind;
}



function buildIndexEntryForEpisodePreviewPackage(values) {
  const { lessonId, requestId, generationResult, diagnostics, validationMeta, nowIso } = values;
  const episode = generationResult && generationResult.episode && typeof generationResult.episode === "object"
    ? generationResult.episode
    : {};
  
  const topic = typeof episode.topic === "string" ? episode.topic : "";
  const title = typeof episode.title === "string" ? episode.title : "";
  const canonicalEpisodeType = typeof episode.episode_type === "string" ? episode.episode_type : "";
  const requestedTopic = String(validationMeta && validationMeta.requestedTopic || topic || "").trim();
  const estimatedDurationSec = validationMeta && validationMeta.calculatedEstimatedDurationSec;
  const generatedDisplayName = readGeneratedDisplayName(validationMeta);
  const displayName = generatedDisplayName
    || resolveIndexEntryDisplayName({ title, topic, requestedTopic, canonicalEpisodeType });
  
  return {
    lessonId,
    generationRequestId: requestId,
    formatVersion: EPISODE_FORMAT_VERSION,
    episodeType: EPISODE_TYPE_PODCAST_DRILL,
    title,
    topic,
    estimatedDurationSec: Number.isFinite(Number(estimatedDurationSec)) ? Number(estimatedDurationSec) : null,
    actualAudioDurationSec: null,
    actualBand: null,
    canonicalEpisodeType,
    requestedTopic,
    storageKind: STORAGE_KINDS.EPISODE_PREVIEW,
    displayName,
    ...(generatedDisplayName ? { hasGeneratedDisplayName: true } : {}),
    createdAt: nowIso,
    savedAt: nowIso,
    isFavorite: false,
    episodeStats: {
      type: "transcript_only",
      estimatedDurationSec: validationMeta && validationMeta.calculatedEstimatedDurationSec,
      actualAudioDurationSec: null,
      actualBand: null,
      approxSizeBytes: Buffer.byteLength(JSON.stringify(generationResult || {}), "utf8"),
      transcriptSizeBytes: null,
      generationMode: String(diagnostics && diagnostics.generationMode || "").trim() || null,
      speechMode: String(diagnostics && diagnostics.speechMode || "").trim() || null,
      playCount: 0
    },
    ...(values.study ? { study: values.study } : {}),
    deletedAt: null
  };
}

function buildIndexEntryForEpisodeRealPackage(values) {
  const { lessonId, requestId, generationResult, sync, scriptText, audioBuffer, diagnostics, validationMeta, nowIso } = values;
  const episode = generationResult && generationResult.episode && typeof generationResult.episode === "object"
    ? generationResult.episode
    : {};

  const topic = typeof episode.topic === "string" ? episode.topic : "";
  const title = typeof episode.title === "string" ? episode.title : "";
  const canonicalEpisodeType = typeof episode.episode_type === "string" ? episode.episode_type : "";
  const requestedTopic = String(validationMeta && validationMeta.requestedTopic || topic || "").trim();
  const syncInstances = Array.isArray(sync && sync.instances) ? sync.instances : [];
  const syncDurationSec = syncInstances.reduce((maxSec, instance) => {
    const endMs = Number(instance && instance.endMs);
    if (!Number.isFinite(endMs) || endMs <= 0) {
      return maxSec;
    }
    return Math.max(maxSec, endMs / 1000);
  }, 0);
  const estimatedDurationSec = (validationMeta && validationMeta.calculatedEstimatedDurationSec)
    || (validationMeta && validationMeta.durationReview && validationMeta.durationReview.estimatedDurationSec)
    || null;
  const actualAudioDurationSec = (validationMeta && validationMeta.durationReview && validationMeta.durationReview.actualAudioDurationSec)
    || (syncDurationSec > 0 ? syncDurationSec : null)
    || (diagnostics && Number.isFinite(Number(diagnostics.mp3DurationMs)) ? Number(diagnostics.mp3DurationMs) / 1000 : null);
  const actualBand = validationMeta && validationMeta.durationReview && validationMeta.durationReview.actualBand;
  const generatedDisplayName = readGeneratedDisplayName(validationMeta);
  const displayName = generatedDisplayName
    || resolveIndexEntryDisplayName({ title, topic, requestedTopic, canonicalEpisodeType });

  return {
    lessonId,
    generationRequestId: requestId,
    formatVersion: EPISODE_FORMAT_VERSION,
    episodeType: EPISODE_TYPE_PODCAST_DRILL,
    title,
    topic,
    estimatedDurationSec: Number.isFinite(Number(estimatedDurationSec)) ? Number(estimatedDurationSec) : null,
    actualAudioDurationSec: Number.isFinite(Number(actualAudioDurationSec)) ? Number(actualAudioDurationSec) : null,
    actualBand: actualBand || null,
    canonicalEpisodeType,
    requestedTopic,
    storageKind: STORAGE_KINDS.EPISODE_REAL,
    displayName,
    ...(generatedDisplayName ? { hasGeneratedDisplayName: true } : {}),
    createdAt: nowIso,
    savedAt: nowIso,
    isFavorite: false,
    episodeStats: {
      type: "playback_ready",
      estimatedDurationSec: Number.isFinite(Number(estimatedDurationSec)) ? Number(estimatedDurationSec) : null,
      actualAudioDurationSec: Number.isFinite(Number(actualAudioDurationSec)) ? Number(actualAudioDurationSec) : null,
      actualBand: actualBand || null,
      approxSizeBytes: (Buffer.isBuffer(audioBuffer) ? audioBuffer.length : 0)
        + Buffer.byteLength(String(scriptText || ""), "utf8")
        + Buffer.byteLength(JSON.stringify(sync || {}), "utf8")
        + Buffer.byteLength(JSON.stringify(generationResult || {}), "utf8"),
      transcriptSizeBytes: Buffer.byteLength(String(scriptText || ""), "utf8"),
      generationMode: String(diagnostics && diagnostics.generationMode || "").trim() || null,
      speechMode: String(diagnostics && diagnostics.speechMode || "").trim() || null,
      playCount: 0
    },
    ...(values.study ? { study: values.study } : {}),
    deletedAt: null
  };
}

function hasCustomDisplayName(entry) {
  return Boolean(entry && entry.hasCustomDisplayName === true && String(entry.displayName || "").trim());
}

// The short name the generation pipeline gave this episode (validationMeta.displayTitle), or "".
function readGeneratedDisplayName(validationMeta) {
  const value = validationMeta && validationMeta.displayTitle;
  return typeof value === "string" ? value.trim() : "";
}

function hasGeneratedDisplayName(entry) {
  return Boolean(entry && entry.hasGeneratedDisplayName === true && String(entry.displayName || "").trim());
}

function resolveIndexEntryDisplayName(entry) {
  // A name the user typed is kept as is; only generated names are derived.
  if (hasCustomDisplayName(entry)) {
    return String(entry.displayName).trim();
  }
  // A short name from the pipeline is already final: it must not be combined with the topic.
  if (hasGeneratedDisplayName(entry)) {
    return String(entry.displayName).trim();
  }

  const title = String(entry && entry.title || "").trim();
  const topic = String(entry && entry.topic || "").trim();
  const requestedTopic = String(entry && entry.requestedTopic || "").trim();

  if (!title && !topic) {
    return requestedTopic || String(entry && entry.displayName || "").trim() || "Episode";
  }
  if (!title) {
    return topic;
  }
  if (!topic) {
    return title;
  }

  const titleLower = title.toLowerCase();
  const topicLower = topic.toLowerCase();
  if (titleLower === topicLower) {
    return title;
  }

  const compactTitle = title.replace(/^[^:]+:\s*/, "").trim();
  if (compactTitle && compactTitle.toLowerCase() === topicLower) {
    return topic;
  }

  if (titleLower.includes(topicLower)) {
    return title;
  }
  if (topicLower.includes(titleLower)) {
    return topic;
  }

  return `${title} - ${topic}`;
}

// Index entry for an episode whose active version just changed (regenerated or
// restored). Everything derived from content is rebuilt; the episode's identity
// is kept: ID, creation date, favorite status, a custom name, and play count.
function buildIndexEntryForActiveVersion(existingEntry, values) {
  const fresh = values.storageKind === STORAGE_KINDS.EPISODE_PREVIEW
    ? buildIndexEntryForEpisodePreviewPackage(values)
    : buildIndexEntryForEpisodeRealPackage(values);
  const existing = existingEntry && typeof existingEntry === "object" ? existingEntry : {};
  const existingStats = existing.episodeStats && typeof existing.episodeStats === "object"
    ? existing.episodeStats
    : {};
  const keepCustomName = hasCustomDisplayName(existing);

  return Object.assign({}, fresh, {
    createdAt: existing.createdAt || fresh.createdAt,
    isFavorite: existing.isFavorite === true,
    displayName: keepCustomName ? String(existing.displayName).trim() : fresh.displayName,
    episodeStats: Object.assign({}, fresh.episodeStats, {
      playCount: Number.isFinite(Number(existingStats.playCount)) ? Number(existingStats.playCount) : 0
    }),
    deletedAt: existing.deletedAt || null
  }, keepCustomName ? { hasCustomDisplayName: true } : {});
}

function hasNormalizedIndexEntryChanges(entry, normalized) {
  return String(entry && entry.displayName || "").trim() !== String(normalized && normalized.displayName || "").trim()
    || String(entry && entry.title || "").trim() !== String(normalized && normalized.title || "").trim()
    || String(entry && entry.topic || "").trim() !== String(normalized && normalized.topic || "").trim()
    || String(entry && entry.requestedTopic || "").trim() !== String(normalized && normalized.requestedTopic || "").trim()
    || String(entry && entry.canonicalEpisodeType || "").trim() !== String(normalized && normalized.canonicalEpisodeType || "").trim();
}

function normalizeLibraryIndexEntry(entry) {
  const normalized = Object.assign({}, entry);
  normalized.displayName = resolveIndexEntryDisplayName(entry);
  normalized.title = String(normalized.title || "").trim() || normalized.displayName;
  normalized.topic = String(normalized.topic || "").trim()
    || String(normalized.requestedTopic || "").trim()
    || normalized.title;
  normalized.requestedTopic = String(normalized.requestedTopic || "").trim() || normalized.topic;
  normalized.canonicalEpisodeType = String(normalized.canonicalEpisodeType || "").trim() || "";
  if (typeof normalized.isFavorite !== "boolean") {
    normalized.isFavorite = false;
  }
  const currentStats = normalized.episodeStats && typeof normalized.episodeStats === "object"
    ? normalized.episodeStats
    : {};
  normalized.episodeStats = {
    type: currentStats.type || (normalized.storageKind === STORAGE_KINDS.EPISODE_PREVIEW ? "transcript_only" : "playback_ready"),
    estimatedDurationSec: (Number.isFinite(Number(currentStats.estimatedDurationSec)) && Number(currentStats.estimatedDurationSec) > 0)
      ? Number(currentStats.estimatedDurationSec)
      : ((Number.isFinite(Number(normalized.estimatedDurationSec)) && Number(normalized.estimatedDurationSec) > 0)
        ? Number(normalized.estimatedDurationSec)
        : null),
    actualAudioDurationSec: (Number.isFinite(Number(currentStats.actualAudioDurationSec)) && Number(currentStats.actualAudioDurationSec) > 0)
      ? Number(currentStats.actualAudioDurationSec)
      : ((Number.isFinite(Number(normalized.actualAudioDurationSec)) && Number(normalized.actualAudioDurationSec) > 0)
        ? Number(normalized.actualAudioDurationSec)
        : null),
    actualBand: currentStats.actualBand || normalized.actualBand || null,
    approxSizeBytes: Number.isFinite(Number(currentStats.approxSizeBytes)) ? Number(currentStats.approxSizeBytes) : null,
    transcriptSizeBytes: Number.isFinite(Number(currentStats.transcriptSizeBytes)) ? Number(currentStats.transcriptSizeBytes) : null,
    generationMode: String(currentStats.generationMode || "").trim() || null,
    speechMode: String(currentStats.speechMode || "").trim() || null,
    playCount: Number.isFinite(Number(currentStats.playCount)) ? Number(currentStats.playCount) : 0
  };
  return normalized;
}

async function enrichIndexEntryStatsFromFiles(entry, lessonDir) {
  const normalized = normalizeLibraryIndexEntry(entry);
  const stats = Object.assign({}, normalized.episodeStats || {});
  let canonicalEpisodeType = String(normalized.canonicalEpisodeType || "").trim();
  let requestedTopic = String(normalized.requestedTopic || "").trim();
  let changed = hasNormalizedIndexEntryChanges(entry, normalized);

  if (!canonicalEpisodeType || !requestedTopic) {
    try {
      const generationResultContent = await fsp.readFile(path.join(lessonDir, "generation-result.json"), "utf8");
      const generationResultJson = JSON.parse(generationResultContent);
      const episode = generationResultJson && generationResultJson.episode && typeof generationResultJson.episode === "object"
        ? generationResultJson.episode
        : {};

      if (!canonicalEpisodeType) {
        const nextCanonical = String(episode && episode.episode_type || "").trim();
        if (nextCanonical) {
          canonicalEpisodeType = nextCanonical;
          changed = true;
        }
      }

      if (!requestedTopic) {
        const nextTopic = String(episode && episode.topic || "").trim();
        if (nextTopic) {
          requestedTopic = nextTopic;
          changed = true;
        }
      }
    } catch (_error) {
      // best effort; skip if generation result is missing/invalid
    }
  }

  if (!stats.generationMode || !stats.speechMode) {
    try {
      const diagnosticsContent = await fsp.readFile(path.join(lessonDir, "diagnostics.json"), "utf8");
      const diagnosticsJson = JSON.parse(diagnosticsContent);
      const generationMode = String(diagnosticsJson && diagnosticsJson.generationMode || "").trim();
      const speechMode = String(diagnosticsJson && diagnosticsJson.speechMode || "").trim();
      if (!stats.generationMode && generationMode) {
        stats.generationMode = generationMode;
        changed = true;
      }
      if (!stats.speechMode && speechMode) {
        stats.speechMode = speechMode;
        changed = true;
      }
    } catch (_error) {
      // best effort; skip if diagnostics is missing/invalid
    }
  }

  // Conservative fallback for old entries without diagnostics.
  if (!stats.generationMode && normalized.storageKind === STORAGE_KINDS.EPISODE_PREVIEW) {
    stats.generationMode = "mock";
    changed = true;
  }

  if (normalized.storageKind === STORAGE_KINDS.EPISODE_REAL) {
    if (!Number.isFinite(Number(stats.approxSizeBytes)) || Number(stats.approxSizeBytes) <= 0) {
      let totalSize = 0;
      const statTargets = ["audio.mp3", "script.txt", "sync.json", "generation-result.json"];
      for (const fileName of statTargets) {
        try {
          const info = await fsp.stat(path.join(lessonDir, fileName));
          totalSize += Number(info.size || 0);
        } catch (_error) {
          // best effort; skip missing files
        }
      }
      if (totalSize > 0) {
        stats.approxSizeBytes = totalSize;
        changed = true;
      }
    }

    if (!Number.isFinite(Number(stats.transcriptSizeBytes)) || Number(stats.transcriptSizeBytes) <= 0) {
      try {
        const info = await fsp.stat(path.join(lessonDir, "script.txt"));
        const transcriptSize = Number(info.size || 0);
        if (transcriptSize > 0) {
          stats.transcriptSizeBytes = transcriptSize;
          changed = true;
        }
      } catch (_error) {
        // best effort; skip if script.txt is missing
      }
    }

    if (!Number.isFinite(Number(stats.estimatedDurationSec)) || Number(stats.estimatedDurationSec) <= 0
      || !Number.isFinite(Number(stats.actualAudioDurationSec)) || Number(stats.actualAudioDurationSec) <= 0) {
      try {
        const validationMetaContent = await fsp.readFile(path.join(lessonDir, "validation-meta.json"), "utf8");
        const validationMeta = JSON.parse(validationMetaContent);
        const estimated = validationMeta && (validationMeta.calculatedEstimatedDurationSec
          || (validationMeta.durationReview && validationMeta.durationReview.estimatedDurationSec));
        const actual = validationMeta && validationMeta.durationReview && validationMeta.durationReview.actualAudioDurationSec;

        if ((!Number.isFinite(Number(stats.estimatedDurationSec)) || Number(stats.estimatedDurationSec) <= 0)
          && Number.isFinite(Number(estimated)) && Number(estimated) > 0) {
          stats.estimatedDurationSec = Number(estimated);
          changed = true;
        }
        if ((!Number.isFinite(Number(stats.actualAudioDurationSec)) || Number(stats.actualAudioDurationSec) <= 0)
          && Number.isFinite(Number(actual)) && Number(actual) > 0) {
          stats.actualAudioDurationSec = Number(actual);
          changed = true;
        }
      } catch (_error) {
        // best effort; skip if validation-meta is missing/invalid
      }

      if (!Number.isFinite(Number(stats.actualAudioDurationSec)) || Number(stats.actualAudioDurationSec) <= 0) {
        try {
          const syncContent = await fsp.readFile(path.join(lessonDir, "sync.json"), "utf8");
          const syncJson = JSON.parse(syncContent);
          const syncInstances = Array.isArray(syncJson && syncJson.instances) ? syncJson.instances : [];
          const syncDurationSec = syncInstances.reduce((maxSec, instance) => {
            const endMs = Number(instance && instance.endMs);
            if (!Number.isFinite(endMs) || endMs <= 0) {
              return maxSec;
            }
            return Math.max(maxSec, endMs / 1000);
          }, 0);
          if (syncDurationSec > 0) {
            stats.actualAudioDurationSec = syncDurationSec;
            changed = true;
          }
        } catch (_error) {
          // best effort; skip if sync is missing/invalid
        }
      }
    }
  }

  if (normalized.storageKind === STORAGE_KINDS.EPISODE_PREVIEW) {
    if (!Number.isFinite(Number(stats.transcriptSizeBytes)) || Number(stats.transcriptSizeBytes) <= 0) {
      try {
        const info = await fsp.stat(path.join(lessonDir, "script.txt"));
        const transcriptSize = Number(info.size || 0);
        if (transcriptSize > 0) {
          stats.transcriptSizeBytes = transcriptSize;
          changed = true;
        }
      } catch (_error) {
        // best effort; skip if script.txt is missing
      }
    }
  }

  const enriched = Object.assign({}, normalized, {
    canonicalEpisodeType,
    requestedTopic,
    episodeStats: stats
  });
  return { entry: enriched, changed };
}

function createLibraryStore(options) {
  const cfg = options || {};
  const libraryRoot = resolveLibraryRoot(cfg);
  const generateId = (typeof cfg.generateId === "function") ? cfg.generateId : () => randomUUID();
  const generateVersionId = (typeof cfg.generateVersionId === "function") ? cfg.generateVersionId : () => randomUUID();
  const now = typeof cfg.now === "function" ? cfg.now : () => Date.now();
  // Test-only hooks for simulating failures
  const onTempDirCreated = typeof cfg.onTempDirCreated === "function" ? cfg.onTempDirCreated : undefined;
  const onBeforeRename = typeof cfg.onBeforeRename === "function" ? cfg.onBeforeRename : undefined;
  const onVersionStaged = typeof cfg.onVersionStaged === "function" ? cfg.onVersionStaged : undefined;
  const onVersionSwitched = typeof cfg.onVersionSwitched === "function" ? cfg.onVersionSwitched : undefined;

  const INDEX_FILE = "index.json";
  const INDEX_VERSION = 1;

  // In-process ordering. Operations on one episode run one at a time, so a read
  // never overlaps a version switch or a delete, and a rename never overlaps a
  // regeneration. Index updates run one at a time, so none is lost. Lock order
  // is always episode first, then index.
  const lessonQueues = new Map();
  let indexQueue = Promise.resolve();

  function withLessonLock(lessonId, task) {
    const previous = lessonQueues.get(lessonId) || Promise.resolve();
    const run = previous.then(task);
    const settled = run.catch(() => {});
    lessonQueues.set(lessonId, settled);
    settled.then(() => {
      if (lessonQueues.get(lessonId) === settled) {
        lessonQueues.delete(lessonId);
      }
    });
    return run;
  }

  function withIndexLock(task) {
    const run = indexQueue.then(task);
    indexQueue = run.catch(() => {});
    return run;
  }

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
      await renameWithRetry(tempPath, indexPath);
    } catch (error) {
      try {
        await fsp.rm(tempPath, { force: true });
      } catch (_e) {
        // best effort cleanup
      }
      throw createError(LIBRARY_ERROR_CODES.INDEX_WRITE_FAILED, `Failed to write index: ${error && error.message}`);
    }
  }

  async function assertLessonDirExists(lessonDir, lessonId) {
    try {
      await fsp.stat(lessonDir);
    } catch (_error) {
      throw createError(LIBRARY_ERROR_CODES.LESSON_NOT_FOUND, `Lesson ${lessonId} not found.`);
    }
  }

  function findIndexEntryPosition(index, lessonId) {
    return (index.lessons || []).findIndex(entry => entry && entry.lessonId === lessonId);
  }

  // Switch an episode to another complete version and bring its index entry in
  // line, as one step: if the index cannot be updated, the pointer is put back so
  // the episode stays on the version it was on.
  async function switchActiveVersion(lessonDir, lessonId, versionsBefore, versionsAfter, indexValues) {
    return withIndexLock(async () => {
      const index = await readIndex();
      const position = findIndexEntryPosition(index, lessonId);
      if (position < 0) {
        throw createError(LIBRARY_ERROR_CODES.LESSON_NOT_FOUND, `Lesson ${lessonId} not found.`);
      }

      await writePackageVersions(lessonDir, versionsAfter);
      try {
        if (onVersionSwitched) {
          await onVersionSwitched(lessonDir);
        }
        const nextEntry = buildIndexEntryForActiveVersion(index.lessons[position], indexValues);
        index.lessons[position] = nextEntry;
        index.lastUpdatedAt = indexValues.nowIso;
        await writeIndex(index);
        return nextEntry;
      } catch (error) {
      await restorePackageVersions(lessonDir, versionsBefore);
        throw error;
      }
    });
  }

  // Put the pointer back after a failed switch. An episode on its initial version
  // with nothing retained is represented by having no pointer file at all.
  async function restorePackageVersions(lessonDir, versions) {
    if (versions.activeVersionId === INITIAL_VERSION_ID && versions.previousVersionId === null) {
      await fsp.rm(path.join(lessonDir, PACKAGE_VERSIONS_FILE), { force: true, maxRetries: 4, retryDelay: 100 });
      return;
    }
    await writePackageVersions(lessonDir, versions);
  }

  async function isCloudLibraryOwned(lessonId) {
    try {
      await fsp.lstat(path.join(getLessonDir(lessonId), "cloud-library-owned"));
      return true;
    } catch (error) {
      if (error.code === "ENOENT") return false;
      throw error;
    }
  }

  async function requireLocalOwnership(lessonId) {
    if (await isCloudLibraryOwned(lessonId)) {
      throw createError(LIBRARY_ERROR_CODES.CLOUD_OWNED, "Cloud library episodes cannot be changed through the local library.");
    }
  }

  async function getCloudLibraryBinding(lessonId) {
    const raw = await fsp.readFile(path.join(getLessonDir(lessonId), "cloud-library-owned"), "utf8");
    return raw ? JSON.parse(raw) : null;
  }

  // Called under the consent/save lock. An interrupted write can exist before its final rename.
  async function isCloudLibrarySaveAbsent(lessonId) {
    const id = validateLessonId(lessonId);
    for (let dir = libraryRoot; ; dir = path.dirname(dir)) {
      try {
        const stat = await fsp.lstat(dir);
        if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
      } catch (e) { if (e.code !== "ENOENT") throw e; }
      if (dir === path.dirname(dir)) break;
    }
    let names;
    try { names = await fsp.readdir(libraryRoot); }
    catch (e) { if (e.code === "ENOENT") return true; throw e; }
    return !names.some(n => n.toLowerCase() === id.toLowerCase() || n.toLowerCase().startsWith(`.tmp-${id.toLowerCase()}-`));
  }

  async function saveLessonPackage(input, { cloudLibraryOwned = false, cloudLibraryBinding = null, lessonId: reservedId } = {}) {
    const storageKind = validatePackageInput(input);
    const preparedSourceInputs = prepareSourceInputsForStorage(input.sourceInputs);
    const study = prepareStudyForStorage(input.study);

    const {
      sync,
      scriptText,
      audioBuffer,
      generationResult,
      settings,
      diagnostics,
      validationMeta,
      requestId
    } = input;
    
    // Generate and validate lessonId
    const lessonId = reservedId || generateId();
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

      // Write the complete package to the temp directory (inputs are not mutated).
      await writePackageFiles(tempDir, {
        lessonId: validatedId,
        storageKind,
        requestId,
        nowIso: now_iso,
        generationResult,
        sync,
        scriptText,
        audioBuffer,
        settings,
        diagnostics,
        validationMeta,
        preparedSourceInputs,
        study
      });

      if (cloudLibraryOwned) {
        await fsp.writeFile(path.join(tempDir, "cloud-library-owned"), cloudLibraryBinding ? JSON.stringify(cloudLibraryBinding) : "", { flag: "wx" });
      }

      // Test hook: allow test to inject failure before rename
      if (onBeforeRename) {
        await onBeforeRename(tempDir, lessonDir);
      }

      // Atomic rename: move temp directory to final location (with retry for transient Windows errors)
      await renameWithRetry(tempDir, lessonDir);

      // Update index only after folder is successfully in place
      const lessonIndexEntry = storageKind === STORAGE_KINDS.EPISODE_PREVIEW
        ? buildIndexEntryForEpisodePreviewPackage({
            lessonId: validatedId,
            requestId,
            generationResult,
            diagnostics,
            validationMeta,
            study,
            nowIso: now_iso
          })
        : buildIndexEntryForEpisodeRealPackage({
            lessonId: validatedId,
            requestId,
            generationResult,
            sync,
            scriptText,
            audioBuffer,
            diagnostics,
            validationMeta,
            study,
            nowIso: now_iso
          });

      await withIndexLock(async () => {
        const index = await readIndex();
        index.lessons.push(lessonIndexEntry);
        index.lastUpdatedAt = now_iso;
        await writeIndex(index);
      });

      return {
        lessonId: validatedId,
        savedAt: now_iso,
        hasSourceInputs: Boolean(preparedSourceInputs)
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

  // The folder holding an episode's active version. Listing is lenient: an
  // unreadable pointer falls back to the episode folder itself.
  async function resolveActivePackageDirForListing(lessonDir) {
    try {
      const versions = await readPackageVersions(lessonDir);
      return resolveVersionDir(lessonDir, versions.activeVersionId);
    } catch (_error) {
      return lessonDir;
    }
  }

  async function listLessons({ localOnly = false } = {}) {
    try {
      return await withIndexLock(async () => {
        const index = await readIndex();
        const active = [];
        let indexChanged = false;

        for (let i = 0; i < (index.lessons || []).length; i += 1) {
          const entry = index.lessons[i];
          if (entry && entry.deletedAt) {
            continue;
          }

          const lessonId = String(entry && entry.lessonId || "").trim();
          if (localOnly && lessonId && await isCloudLibraryOwned(lessonId)) continue;
          const lessonDir = lessonId ? getLessonDir(lessonId) : null;
          const enriched = lessonDir
            ? await enrichIndexEntryStatsFromFiles(entry, await resolveActivePackageDirForListing(lessonDir))
            : (() => {
                const normalized = normalizeLibraryIndexEntry(entry);
                return { entry: normalized, changed: hasNormalizedIndexEntryChanges(entry, normalized) };
              })();

          active.push(enriched.entry);
          if (enriched.changed) {
            index.lessons[i] = enriched.entry;
            indexChanged = true;
          }
        }

        if (indexChanged) {
          index.lastUpdatedAt = new Date(now()).toISOString();
          await writeIndex(index);
        }

        active.sort((a, b) => {
          const aTime = new Date(a.savedAt || a.createdAt || 0).getTime();
          const bTime = new Date(b.savedAt || b.createdAt || 0).getTime();
          return bTime - aTime; // newest first
        });
        return active;
      });
    } catch (error) {
      if (error && error.code && error.code.startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.INDEX_READ_FAILED, `Failed to list lessons: ${error && error.message}`);
    }
  }

  // The custom name a user gave an episode, or null. Best effort: playback must
  // not fail because the index could not be read.
  async function readCustomDisplayName(lessonId) {
    try {
      const index = await readIndex();
      const entry = (index.lessons || []).find(candidate => candidate && candidate.lessonId === lessonId);
      return hasCustomDisplayName(entry) ? String(entry.displayName).trim() : null;
    } catch (_error) {
      return null;
    }
  }

  async function readLesson(lessonId) {
    try {
      const validatedId = validateLessonId(lessonId);
      const lessonDir = getLessonDir(validatedId);

      return await withLessonLock(validatedId, async () => {
        await assertLessonDirExists(lessonDir, validatedId);

        const versions = await readPackageVersions(lessonDir);
        const record = await readPackageRecord(validatedId, resolveVersionDir(lessonDir, versions.activeVersionId));
        record.activeVersionId = versions.activeVersionId;
        record.previousVersionId = versions.previousVersionId;
        record.hasPreviousVersion = versions.previousVersionId !== null;
        record.customDisplayName = await readCustomDisplayName(validatedId);
        return record;
      });
    } catch (error) {
      if (error && error.code && error.code.startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Failed to read lesson: ${error && error.message}`);
    }
  }

  // Pin one version under the same lock as replacement/restore. Never enumerate
  // an episode folder: only originals written by writePackageFiles are eligible.
  async function readCloudLibraryOriginals(lessonId) {
    const id = validateLessonId(lessonId);
    return withLessonLock(id, async () => {
      try {
        async function expectPath(target, directory, optional = false) {
          let stat;
          try { stat = await fsp.lstat(target); } catch (error) {
            if (optional && error.code === "ENOENT") return false;
            throw error;
          }
          if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1)) {
            throw new Error("Unsafe package path.");
          }
          return true;
        }
        const lessonDir = getLessonDir(id);
        await expectPath(lessonDir, true);
        await expectPath(path.join(lessonDir, PACKAGE_VERSIONS_FILE), false, true);
        const { activeVersionId } = await readPackageVersions(lessonDir);
        const dir = resolveVersionDir(lessonDir, activeVersionId);
        if (dir !== lessonDir) {
          await expectPath(path.join(lessonDir, PACKAGE_VERSIONS_DIR), true);
          await expectPath(dir, true);
        }
        const files = new Map();
        async function add(name, optional) {
          const target = path.join(dir, name);
          if (await expectPath(target, false, optional)) files.set(name, await fsp.readFile(target));
        }
        for (const name of ORIGINAL_FILES) await add(name);
        await add(STUDY_FILE, true);
        if (await expectPath(path.join(dir, SOURCE_INPUTS_DIR), true, true)) {
          await add(SOURCE_MANIFEST);
          const manifest = parseSourceManifest(files.get(SOURCE_MANIFEST));
          for (const entry of manifest.input.images) await add(`${SOURCE_INPUTS_DIR}/${entry.fileName}`);
        }
        return files;
      } catch {
        throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, "Unable to snapshot original episode package.");
      }
    });
  }

  async function inspectLessonPackagesForBackup(lessonId) {
    const validatedId = validateLessonId(lessonId);
    const lessonDir = getLessonDir(validatedId);
    await assertLessonDirExists(lessonDir, validatedId);
    const versions = await readPackageVersions(lessonDir);
    const packageVersions = [versions.activeVersionId];
    if (versions.previousVersionId !== null) packageVersions.push(versions.previousVersionId);

    const inspected = [];
    const referencedVersionIds = new Set(packageVersions.filter((versionId) => versionId !== INITIAL_VERSION_ID));
    const unreferencedVersions = [];
    const versionsDir = path.join(lessonDir, PACKAGE_VERSIONS_DIR);
    const versionsDirStat = await fsp.lstat(versionsDir).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (versionsDirStat) {
      if (versionsDirStat.isSymbolicLink() || !versionsDirStat.isDirectory()) {
        throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Lesson ${validatedId} versions directory is unsafe.`);
      }
      for (const entry of await fsp.readdir(versionsDir)) {
        if (!referencedVersionIds.has(entry)) unreferencedVersions.push(`${validatedId}/${entry}`);
      }
    }
    let activeIndexFacts = null;
    for (const versionId of packageVersions) {
      const packageDir = resolveVersionDir(lessonDir, versionId);
      const record = await readPackageRecord(validatedId, packageDir);
      if (!record.metadata || record.metadata.lessonId !== validatedId) {
        throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Lesson ${validatedId} metadata does not match its directory.`);
      }
      if (!record.generationResult || typeof record.generationResult !== "object" || Array.isArray(record.generationResult)
        || !record.generationResult.episode || typeof record.generationResult.episode !== "object"
        || !record.settings || typeof record.settings !== "object" || Array.isArray(record.settings)
        || !record.diagnostics || typeof record.diagnostics !== "object" || Array.isArray(record.diagnostics)
        || !record.validationMeta || typeof record.validationMeta !== "object" || Array.isArray(record.validationMeta)) {
        throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Lesson ${validatedId} package has invalid required metadata.`);
      }
      let playbackInstances;
      try {
        const canonicalEpisode = buildEpisodeV1(record.generationResult.episode);
        const playback = buildPlaybackStepsFromEpisode(canonicalEpisode);
        playbackInstances = expandEpisodePlaybackInstances(playback.playbackSteps);
      } catch (error) {
        throw createError(
          LIBRARY_ERROR_CODES.LESSON_READ_FAILED,
          `Lesson ${validatedId} episode is not readable by the playback adapter: ${error.message}`
        );
      }
      if (record.storageKind === STORAGE_KINDS.EPISODE_REAL) {
        if (!Buffer.isBuffer(record.audioBuffer) || record.audioBuffer.length === 0
          || typeof record.scriptText !== "string" || !record.scriptText.trim()
          || !record.sync || typeof record.sync !== "object" || Array.isArray(record.sync)
          || !Array.isArray(record.sync.instances)
          || !Number.isFinite(record.sync.durationMs) || record.sync.durationMs <= 0) {
          throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Lesson ${validatedId} real package is missing usable audio, script, or sync data.`);
        }
        const checkedSync = sanitizeSyncInstances(record.sync.instances);
        const expectedInstances = playbackInstances;
        if (!checkedSync.valid || checkedSync.instances.length !== expectedInstances.length) {
          throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Lesson ${validatedId} sync instances do not match its playback steps.`);
        }
        let previousEndMs = 0;
        for (let index = 0; index < checkedSync.instances.length; index += 1) {
          const actual = checkedSync.instances[index];
          const expected = expectedInstances[index];
          const stored = record.sync.instances[index];
          if (actual.sourceStepId !== expected.sourceStepId
            || (stored.instanceId && stored.instanceId !== expected.instanceId)
            || actual.startMs < previousEndMs
            || actual.endMs > record.sync.durationMs) {
            throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Lesson ${validatedId} has invalid playback timing at instance ${index + 1}.`);
          }
          previousEndMs = actual.endMs;
        }
      }
      if (versionId === versions.activeVersionId) {
        const episode = record.generationResult.episode;
        activeIndexFacts = {
          generationRequestId: record.metadata.generationRequestId || record.metadata.requestId || null,
          formatVersion: record.formatVersion,
          episodeType: record.episodeType,
          title: typeof episode.title === "string" ? episode.title : "",
          topic: typeof episode.topic === "string" ? episode.topic : "",
          canonicalEpisodeType: typeof episode.episode_type === "string" ? episode.episode_type : "",
          requestedTopic: String(record.validationMeta.requestedTopic || episode.topic || "").trim(),
          storageKind: record.storageKind
        };
      }
      const sourceInputsDir = path.join(packageDir, SOURCE_INPUTS_DIR);
      const sourceInputsDirStat = await fsp.lstat(sourceInputsDir).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      let hasSourceInputs = false;
      if (sourceInputsDirStat) {
        if (sourceInputsDirStat.isSymbolicLink() || !sourceInputsDirStat.isDirectory()) {
          throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Lesson ${validatedId} source-input directory is unsafe.`);
        }
        const sourceInputsPath = path.join(sourceInputsDir, SOURCE_INPUTS_MANIFEST_FILE);
        const sourceInputsStat = await fsp.lstat(sourceInputsPath).catch((error) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        const sourceEntries = await fsp.readdir(sourceInputsDir);
        if (!sourceInputsStat && sourceEntries.length > 0) {
          throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Lesson ${validatedId} has source-input files but no manifest.`);
        }
        if (sourceInputsStat) {
          if (sourceInputsStat.isSymbolicLink() || !sourceInputsStat.isFile()) {
            throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Lesson ${validatedId} source-input manifest is unsafe.`);
          }
          await readSourceInputsFromPackage(validatedId, packageDir);
          hasSourceInputs = true;
        }
      }
      const studyPath = path.join(packageDir, STUDY_FILE);
      const studyStat = await fsp.lstat(studyPath).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (studyStat && (studyStat.isSymbolicLink() || !studyStat.isFile() || !record.study)) {
        throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Lesson ${validatedId} study metadata is corrupt or unsafe.`);
      }
      inspected.push({
        versionId,
        storageKind: record.storageKind,
        hasSourceInputs,
        audioBytes: record.audioBuffer ? record.audioBuffer.length : 0
      });
    }

    return {
      lessonId: validatedId,
      activeVersionId: versions.activeVersionId,
      previousVersionId: versions.previousVersionId,
      activeIndexFacts,
      unreferencedVersions: unreferencedVersions.sort(),
      versions: inspected
    };
  }

  async function inspectLibraryForBackup() {
    let rootStat;
    try {
      rootStat = await fsp.lstat(libraryRoot);
    } catch (error) {
      throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Library root cannot be read: ${error.message}`);
    }
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, "Library root is not a safe directory.");
    }

    let index;
    let indexPresent = true;
    try {
      const indexPath = getIndexPath();
      const indexStat = await fsp.lstat(indexPath);
      if (indexStat.isSymbolicLink() || !indexStat.isFile()) throw new Error("Index is not a regular file.");
      index = JSON.parse(await fsp.readFile(indexPath, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") {
        indexPresent = false;
        index = { lessons: [] };
      } else {
        throw createError(LIBRARY_ERROR_CODES.INDEX_READ_FAILED, `Library index is corrupt or unsafe: ${error.message}`);
      }
    }
    if (!index || !Array.isArray(index.lessons)) {
      throw createError(LIBRARY_ERROR_CODES.INDEX_READ_FAILED, "Library index does not contain a lessons array.");
    }

    const indexedIds = new Set();
    for (const entry of index.lessons) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw createError(LIBRARY_ERROR_CODES.INDEX_READ_FAILED, "Library index contains an invalid lesson entry.");
      }
      const lessonId = String(entry && entry.lessonId || "").trim();
      if (!lessonId || indexedIds.has(lessonId)) {
        throw createError(LIBRARY_ERROR_CODES.INDEX_READ_FAILED, "Library index contains a missing or duplicate lesson id.");
      }
      validateLessonId(lessonId);
      if (entry.deletedAt !== undefined && entry.deletedAt !== null
        && (typeof entry.deletedAt !== "string" || Number.isNaN(Date.parse(entry.deletedAt)))) {
        throw createError(LIBRARY_ERROR_CODES.INDEX_READ_FAILED, `Library index has an invalid deletion marker for ${lessonId}.`);
      }
      indexedIds.add(lessonId);
    }

    const rootEntries = await fsp.readdir(libraryRoot, { withFileTypes: true });
    const packageIds = new Set();
    const unknownEntries = [];
    for (const entry of rootEntries) {
      if (entry.name === "index.json") continue;
      const full = path.join(libraryRoot, entry.name);
      const stat = await fsp.lstat(full);
      if (stat.isSymbolicLink()) throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Unsafe library root entry: ${entry.name}`);
      if (stat.isDirectory() && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(entry.name)) {
        packageIds.add(entry.name);
      } else {
        unknownEntries.push(entry.name);
      }
    }
    if (!indexPresent && packageIds.size > 0) {
      throw createError(LIBRARY_ERROR_CODES.INDEX_READ_FAILED, "Library index is missing while episode package directories exist.");
    }

    const orphanPackages = [...packageIds].filter((lessonId) => !indexedIds.has(lessonId)).sort();
    const lessons = [];
    const unreferencedVersions = [];
    const legacyIndexRows = [];
    for (const entry of index.lessons) {
      const lessonId = entry.lessonId;
      if (entry.deletedAt) {
        if (packageIds.has(lessonId)) orphanPackages.push(lessonId);
        continue;
      }
      if (!packageIds.has(lessonId)) {
        throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Library index points to missing episode package: ${lessonId}`);
      }
      const lesson = await inspectLessonPackagesForBackup(lessonId);
      const missingFields = [];
      for (const [field, expected] of Object.entries(lesson.activeIndexFacts)) {
        const actual = entry[field];
        if (expected === undefined || expected === null || actual === undefined || actual === null || actual === "") {
          missingFields.push(field);
        } else if (actual !== expected) {
          throw createError(
            LIBRARY_ERROR_CODES.INDEX_READ_FAILED,
            `Library index ${field} does not match the active package for ${lessonId}.`
          );
        }
      }
      if (missingFields.length) legacyIndexRows.push({ lessonId, missingFields });
      unreferencedVersions.push(...lesson.unreferencedVersions);
      lessons.push(lesson);
    }
    if (!indexPresent && index.lessons.length > 0) {
      throw createError(LIBRARY_ERROR_CODES.INDEX_READ_FAILED, "Library index cannot be absent when lesson entries are present.");
    }
    return {
      indexPresent,
      lessonCount: lessons.length,
      lessons,
      indexEntries: index.lessons,
      orphanPackages: [...new Set(orphanPackages)].sort(),
      unreferencedVersions: unreferencedVersions.sort(),
      legacyIndexRows,
      unknownEntries: unknownEntries.sort()
    };
  }

  // The text of an episode and its timings, and nothing else: no audio, no settings, no diagnostics, no saved
  // inputs. Read from the active version, or from the exact `revision` when one is asked for (the revision of the
  // audio the player has loaded). `sync` is null when the version has none or it cannot be read.
  async function readLessonTranscript(lessonId, revision) {
    try {
      const validatedId = validateLessonId(lessonId);
      const lessonDir = getLessonDir(validatedId);

      return await withLessonLock(validatedId, async () => {
        await assertLessonDirExists(lessonDir, validatedId);

        const versions = await readPackageVersions(lessonDir);
        const versionId = selectVersionId(versions, revision);
        const packageDir = resolveVersionDir(lessonDir, versionId);
        const metadata = JSON.parse(await fsp.readFile(path.join(packageDir, "metadata.json"), "utf8"));
        const storageKind = normalizeStorageKind(metadata);
        if (storageKind !== STORAGE_KINDS.EPISODE_PREVIEW && storageKind !== STORAGE_KINDS.EPISODE_REAL) {
          throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, `Unsupported or invalid storageKind: ${storageKind}`);
        }
        const generationResult = JSON.parse(await fsp.readFile(path.join(packageDir, "generation-result.json"), "utf8"));

        let sync = null;
        if (storageKind === STORAGE_KINDS.EPISODE_REAL) {
          try {
            sync = JSON.parse(await fsp.readFile(path.join(packageDir, "sync.json"), "utf8"));
          } catch (_error) {
            sync = null;
          }
        }

        return {
          lessonId: validatedId,
          revision: versionId,
          storageKind,
          episode: generationResult && generationResult.episode ? generationResult.episode : null,
          sync,
          customDisplayName: await readCustomDisplayName(validatedId)
        };
      });
    } catch (error) {
      if (error && error.code && error.code.startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Failed to read lesson transcript: ${error && error.message}`);
    }
  }

  // Whether an episode exists (folder and index entry) and has a version retained
  // for restore, without reading its content. Lets a caller fail early instead of
  // generating content for an episode that cannot receive it.
  async function getLessonVersionState(lessonId) {
    try {
      const validatedId = validateLessonId(lessonId);
      const lessonDir = getLessonDir(validatedId);
      await assertLessonDirExists(lessonDir, validatedId);

      const index = await readIndex();
      if (findIndexEntryPosition(index, validatedId) < 0) {
        throw createError(LIBRARY_ERROR_CODES.LESSON_NOT_FOUND, `Lesson ${validatedId} not found.`);
      }
      const versions = await readPackageVersions(lessonDir);
      return {
        lessonId: validatedId,
        hasPreviousVersion: versions.previousVersionId !== null
      };
    } catch (error) {
      if (error && error.code && error.code.startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Failed to read lesson: ${error && error.message}`);
    }
  }

  // Replace an episode's generated content in place. The complete new package is
  // staged first; the episode switches to it in one step and only then is the
  // version before the previous one removed. Any failure before the switch leaves
  // the episode exactly as it was.
  async function replaceLessonPackage(lessonId, input) {
    try {
      const storageKind = validatePackageInput(input);
      const preparedSourceInputs = prepareSourceInputsForStorage(input.sourceInputs);
      const study = prepareStudyForStorage(input.study);
      const validatedId = validateLessonId(lessonId);
      const lessonDir = getLessonDir(validatedId);

      return await withLessonLock(validatedId, async () => {
        await requireLocalOwnership(validatedId);
        await assertLessonDirExists(lessonDir, validatedId);
        const versionsBefore = await readPackageVersions(lessonDir);

        const versionId = generateVersionId();
        if (typeof versionId !== "string" || !VERSION_ID_PATTERN.test(versionId)) {
          throw createError(LIBRARY_ERROR_CODES.LESSON_REPLACE_FAILED, "Generated version ID is invalid.");
        }
        const nowIso = new Date(now()).toISOString();
        const versionsRoot = path.join(lessonDir, PACKAGE_VERSIONS_DIR);
        const stagingDir = path.join(versionsRoot, `.staging-${versionId}`);
        const versionDir = path.join(versionsRoot, versionId);
        const packageValues = {
          lessonId: validatedId,
          storageKind,
          requestId: input.requestId,
          nowIso,
          generationResult: input.generationResult,
          sync: input.sync,
          scriptText: input.scriptText,
          audioBuffer: input.audioBuffer,
          settings: input.settings,
          diagnostics: input.diagnostics,
          validationMeta: input.validationMeta,
          preparedSourceInputs,
          study
        };

        try {
          await fsp.mkdir(stagingDir, { recursive: true });
          await writePackageFiles(stagingDir, packageValues);
          // Test hook: allow test to inject failure once the new version is staged
          if (onVersionStaged) {
            await onVersionStaged(stagingDir, lessonDir);
          }
          await renameWithRetry(stagingDir, versionDir);
        } catch (error) {
          await fsp.rm(stagingDir, REMOVE_OPTIONS).catch(() => {});
          await fsp.rm(versionDir, REMOVE_OPTIONS).catch(() => {});
          await removeDirIfEmpty(versionsRoot);
          throw error;
        }

        const versionsAfter = {
          activeVersionId: versionId,
          previousVersionId: versionsBefore.activeVersionId
        };
        let indexEntry;
        try {
          indexEntry = await switchActiveVersion(lessonDir, validatedId, versionsBefore, versionsAfter, packageValues);
        } catch (error) {
          // Discard the staged version unless the episode is somehow still on it.
          const versionsNow = await readPackageVersions(lessonDir).catch(() => null);
          if (versionsNow && versionsNow.activeVersionId !== versionId) {
            await fsp.rm(versionDir, REMOVE_OPTIONS).catch(() => {});
            await removeDirIfEmpty(versionsRoot);
          }
          throw error;
        }

        await removeUnreferencedVersions(lessonDir, versionsAfter);

        return {
          lessonId: validatedId,
          savedAt: nowIso,
          hasSourceInputs: Boolean(preparedSourceInputs),
          hasPreviousVersion: true,
          customDisplayName: hasCustomDisplayName(indexEntry) ? indexEntry.displayName : null
        };
      });
    } catch (error) {
      if (error && error.code && String(error.code).startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.LESSON_REPLACE_FAILED, `Failed to replace lesson: ${error && error.message}`);
    }
  }

  // Switch an episode back to its retained previous version: content and source
  // inputs together, from disk, with nothing regenerated. The version being left
  // becomes the retained one, so restoring again switches back.
  async function restorePreviousLessonVersion(lessonId) {
    try {
      const validatedId = validateLessonId(lessonId);
      const lessonDir = getLessonDir(validatedId);

      return await withLessonLock(validatedId, async () => {
        await requireLocalOwnership(validatedId);
        await assertLessonDirExists(lessonDir, validatedId);
        const versionsBefore = await readPackageVersions(lessonDir);
        if (versionsBefore.previousVersionId === null) {
          throw createError(
            LIBRARY_ERROR_CODES.PREVIOUS_VERSION_NOT_FOUND,
            `Lesson ${validatedId} has no previous version to restore.`
          );
        }

        // Read the retained version in full before switching, so an incomplete
        // package can never become the active one.
        const record = await readPackageRecord(
          validatedId,
          resolveVersionDir(lessonDir, versionsBefore.previousVersionId)
        );
        const nowIso = new Date(now()).toISOString();
        const versionsAfter = {
          activeVersionId: versionsBefore.previousVersionId,
          previousVersionId: versionsBefore.activeVersionId
        };
        const indexEntry = await switchActiveVersion(lessonDir, validatedId, versionsBefore, versionsAfter, {
          lessonId: validatedId,
          storageKind: record.storageKind,
          requestId: record.metadata && record.metadata.generationRequestId,
          nowIso,
          generationResult: record.generationResult,
          sync: record.sync,
          scriptText: record.scriptText,
          audioBuffer: record.audioBuffer,
          diagnostics: record.diagnostics,
          validationMeta: record.validationMeta,
          study: record.study
        });

        return {
          lessonId: validatedId,
          savedAt: nowIso,
          hasSourceInputs: record.hasSourceInputs,
          hasPreviousVersion: true,
          customDisplayName: hasCustomDisplayName(indexEntry) ? indexEntry.displayName : null
        };
      });
    } catch (error) {
      if (error && error.code && String(error.code).startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.LESSON_RESTORE_FAILED, `Failed to restore lesson: ${error && error.message}`);
    }
  }

  // Read the saved source inputs for one episode, on demand. Returns the request
  // in the same shape it was generated from, with images rebuilt as data URLs in
  // their original order. Episodes saved without source inputs raise
  // SOURCE_INPUTS_NOT_FOUND; that is an expected state, not corruption.
  async function readLessonSourceInputs(lessonId) {
    try {
      const validatedId = validateLessonId(lessonId);
      const lessonDir = getLessonDir(validatedId);

      return await withLessonLock(validatedId, async () => {
        await assertLessonDirExists(lessonDir, validatedId);
        const versions = await readPackageVersions(lessonDir);
        return readSourceInputsFromPackage(validatedId, resolveVersionDir(lessonDir, versions.activeVersionId));
      });
    } catch (error) {
      if (error && error.code && String(error.code).startsWith("LIBRARY_")) {
        throw error;
      }
      // Deliberately generic: a JSON parse error message can quote the saved text.
      throw createError(
        LIBRARY_ERROR_CODES.SOURCE_INPUTS_READ_FAILED,
        "Failed to read saved source inputs."
      );
    }
  }

  async function readSourceInputsFromPackage(validatedId, packageDir) {
    const sourceDir = path.join(packageDir, SOURCE_INPUTS_DIR);
    let manifestContent;
    try {
      manifestContent = await fsp.readFile(path.join(sourceDir, SOURCE_INPUTS_MANIFEST_FILE), "utf8");
    } catch (readError) {
      if (readError && readError.code === "ENOENT") {
        throw createError(
          LIBRARY_ERROR_CODES.SOURCE_INPUTS_NOT_FOUND,
          `Lesson ${validatedId} has no saved source inputs.`
        );
      }
      throw readError;
    }

    const manifest = JSON.parse(manifestContent);
    if (!isPlainObject(manifest)) {
      throw new Error("manifest is not an object");
    }
    if (manifest.schemaVersion !== SOURCE_INPUTS_SCHEMA_VERSION) {
      throw createError(
        LIBRARY_ERROR_CODES.SOURCE_INPUTS_UNSUPPORTED_VERSION,
        `Lesson ${validatedId} source inputs use an unsupported schema version.`
      );
    }

    const manifestInput = manifest.input;
    if (
      !isPlainObject(manifestInput)
      || typeof manifestInput.text !== "string"
      || !Array.isArray(manifestInput.images)
      || !isNonEmptyString(manifest.practiceFormat)
      || !isNonEmptyString(manifest.practiceLength)
    ) {
      throw new Error("manifest is malformed");
    }

    const images = [];
    for (const entry of manifestInput.images) {
      if (
        !isPlainObject(entry)
        || !isNonEmptyString(entry.mimeType)
        || typeof entry.fileName !== "string"
        || !SOURCE_IMAGE_FILE_NAME_PATTERN.test(entry.fileName)
      ) {
        throw new Error("manifest image entry is malformed");
      }
      const imageBuffer = await fsp.readFile(path.join(sourceDir, entry.fileName));
      images.push({
        mimeType: entry.mimeType,
        dataUrl: `data:${entry.mimeType};base64,${imageBuffer.toString("base64")}`
      });
    }

    return {
      lessonId: validatedId,
      schemaVersion: manifest.schemaVersion,
      input: {
        text: manifestInput.text,
        images
      },
      practiceFormat: manifest.practiceFormat,
      practiceLength: manifest.practiceLength,
      // Present only for an episode generated as a Mixed Review. A malformed value
      // is left out rather than failing the whole read: the text is still reusable.
      ...(isStoredMixedReview(manifest.mixedReview)
        ? { mixedReview: { currentTopicIds: manifest.mixedReview.currentTopicIds, reviewTopicIds: manifest.mixedReview.reviewTopicIds } }
        : {}),
      ...(isStoredStudySelection(manifest.studySelection)
        ? { studySelection: { lessonNumber: manifest.studySelection.lessonNumber, topicIds: manifest.studySelection.topicIds } }
        : {}),
      ...(isStoredOwnTextConfirmation(manifest.ownTextConfirmation)
        ? {
          ownTextConfirmation: {
            confirmed: true,
            titleMode: manifest.ownTextConfirmation.titleMode,
            title: manifest.ownTextConfirmation.title,
            meanings: Object.assign({}, manifest.ownTextConfirmation.meanings),
            hints: Object.assign({}, manifest.ownTextConfirmation.hints),
            ...(typeof manifest.ownTextConfirmation.sourceRevision === "string"
              ? { sourceRevision: manifest.ownTextConfirmation.sourceRevision }
              : {})
          }
        }
        : {})
    };
  }

  // Where an MP3 is, for byte-range streaming: the active version's, or the exact `revision` asked for while it is
  // still stored (a player pins the revision it was told about, so a regeneration cannot swap the bytes under it).
  // Returns the file and its size only (the caller never sees the library layout); an episode without audio, such as
  // a text-only scaffold, raises AUDIO_NOT_FOUND.
  async function getLessonAudioFile(lessonId, revision) {
    try {
      const validatedId = validateLessonId(lessonId);
      const lessonDir = getLessonDir(validatedId);

      return await withLessonLock(validatedId, async () => {
        await assertLessonDirExists(lessonDir, validatedId);
        const versions = await readPackageVersions(lessonDir);
        const versionId = selectVersionId(versions, revision);
        const filePath = path.join(resolveVersionDir(lessonDir, versionId), "audio.mp3");
        let info;
        try {
          info = await fsp.stat(filePath);
        } catch (statError) {
          if (statError && statError.code === "ENOENT") {
            throw createError(LIBRARY_ERROR_CODES.AUDIO_NOT_FOUND, `Lesson ${validatedId} has no audio.`);
          }
          throw statError;
        }
        if (!info.isFile()) {
          throw createError(LIBRARY_ERROR_CODES.AUDIO_NOT_FOUND, `Lesson ${validatedId} has no audio.`);
        }
        return { lessonId: validatedId, revision: versionId, filePath, byteLength: info.size };
      });
    } catch (error) {
      if (error && error.code && String(error.code).startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Failed to locate lesson audio: ${error && error.message}`);
    }
  }

  // The active revision and availability of optional actions for the lean library view.
  // Only small version pointers and the source-input manifest are read; episode content is not loaded.
  async function listLessonVersionStates({ localOnly = false } = {}) {
    try {
      const index = await readIndex();
      const states = {};
      for (const entry of index.lessons || []) {
        const lessonId = String(entry && entry.lessonId || "").trim();
        if (!lessonId || (entry && entry.deletedAt)) {
          continue;
        }
        if (localOnly && await isCloudLibraryOwned(lessonId)) continue;
        try {
          const versions = await readPackageVersions(getLessonDir(lessonId));
          const activePackageDir = resolveVersionDir(getLessonDir(lessonId), versions.activeVersionId);
          states[lessonId] = {
            revision: versions.activeVersionId,
            sourceInputsAvailable: await hasSourceInputsManifest(activePackageDir),
            previousVersionAvailable: versions.previousVersionId !== null
          };
        } catch (_error) {
          // Unreadable or invalid pointer: no revision is claimed.
        }
      }
      return states;
    } catch (error) {
      if (error && error.code && error.code.startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.INDEX_READ_FAILED, `Failed to list lesson version states: ${error && error.message}`);
    }
  }

  async function deleteLesson(lessonId) {
    try {
      const validatedId = validateLessonId(lessonId);
      const lessonDir = getLessonDir(validatedId);

      return await withLessonLock(validatedId, async () => {
        await requireLocalOwnership(validatedId);
        await assertLessonDirExists(lessonDir, validatedId);

        // Hard delete: remove the folder (every version and all saved source
        // inputs with it) and the entry from the index.
        await withIndexLock(async () => {
          const indexContent = await readIndex();
          await fsp.rm(lessonDir, { recursive: true, maxRetries: 4, retryDelay: 100 });

          indexContent.lessons = (indexContent.lessons || []).filter(entry => entry.lessonId !== validatedId);
          indexContent.lastUpdatedAt = new Date(now()).toISOString();
          await writeIndex(indexContent);
        });

        return { lessonId: validatedId };
      });
    } catch (error) {
      if (error && error.code && error.code.startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.LESSON_DELETE_FAILED, `Failed to delete lesson: ${error && error.message}`);
    }
  }

  async function updateLesson(lessonId, updates) {
    try {
      const validatedId = validateLessonId(lessonId);
      
      // Validate updates object
      if (!updates || typeof updates !== "object") {
        throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Updates object is required.");
      }

      // Validate displayName if provided
      if ("displayName" in updates) {
        if (typeof updates.displayName !== "string" || !updates.displayName.trim()) {
          throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "displayName must be a non-empty string.");
        }
      }

      // Validate isFavorite if provided
      if ("isFavorite" in updates) {
        if (typeof updates.isFavorite !== "boolean") {
          throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "isFavorite must be a boolean.");
        }
      }

      return await withLessonLock(validatedId, () => withIndexLock(async () => {
        // Read index and find the lesson entry
        await requireLocalOwnership(validatedId);
        const indexContent = await readIndex();
        const lessonEntry = (indexContent.lessons || []).find(entry => entry.lessonId === validatedId);

        if (!lessonEntry) {
          throw createError(LIBRARY_ERROR_CODES.LESSON_NOT_FOUND, `Lesson ${validatedId} not found.`);
        }

        // Apply updates. A name set here is the user's own and is marked as such,
        // so listing and regeneration never replace it with a generated one.
        if ("displayName" in updates) {
          lessonEntry.displayName = updates.displayName.trim();
          lessonEntry.hasCustomDisplayName = true;
        }
        if ("isFavorite" in updates) {
          lessonEntry.isFavorite = updates.isFavorite;
        }

        lessonEntry.savedAt = new Date(now()).toISOString();
        indexContent.lastUpdatedAt = new Date(now()).toISOString();

        // Write updated index
        await writeIndex(indexContent);

        return {
          lessonId: validatedId,
          displayName: lessonEntry.displayName,
          isFavorite: lessonEntry.isFavorite
        };
      }));
    } catch (error) {
      if (error && error.code && error.code.startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.LESSON_UPDATE_FAILED, `Failed to update lesson: ${error && error.message}`);
    }
  }

  async function incrementLessonPlayCount(lessonId) {
    try {
      const validatedId = validateLessonId(lessonId);

      return await withLessonLock(validatedId, () => withIndexLock(async () => {
        const indexContent = await readIndex();
        const lessonEntry = (indexContent.lessons || []).find(entry => entry.lessonId === validatedId);

        if (!lessonEntry) {
          throw createError(LIBRARY_ERROR_CODES.LESSON_NOT_FOUND, `Lesson ${validatedId} not found.`);
        }

        const normalized = normalizeLibraryIndexEntry(lessonEntry);
        const nextPlayCount = Number(normalized.episodeStats.playCount || 0) + 1;
        normalized.episodeStats.playCount = nextPlayCount;

        const targetIndex = (indexContent.lessons || []).findIndex(entry => entry.lessonId === validatedId);
        if (targetIndex >= 0) {
          indexContent.lessons[targetIndex] = normalized;
        }
        indexContent.lastUpdatedAt = new Date(now()).toISOString();
        await writeIndex(indexContent);

        return {
          lessonId: validatedId,
          playCount: nextPlayCount
        };
      }));
    } catch (error) {
      if (error && error.code && error.code.startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.LESSON_UPDATE_FAILED, `Failed to increment lesson play count: ${error && error.message}`);
    }
  }

  return {
    libraryRoot,
    saveLessonPackage,
    isCloudLibraryOwned,
    getCloudLibraryBinding,
    isCloudLibrarySaveAbsent,
    replaceLessonPackage,
    restorePreviousLessonVersion,
    getLessonVersionState,
    listLessons,
    listLessonVersionStates,
    readLesson,
    readCloudLibraryOriginals,
    inspectLessonPackagesForBackup,
    inspectLibraryForBackup,
    readLessonTranscript,
    readLessonSourceInputs,
    getLessonAudioFile,
    deleteLesson,
    updateLesson,
    incrementLessonPlayCount,
    LIBRARY_ERROR_CODES,
    STORAGE_KINDS
  };
}

module.exports = {
  createLibraryStore,
  resolveLibraryRoot,
  sanitizeDiagnostics,
  LIBRARY_ERROR_CODES,
  SOURCE_INPUTS_SCHEMA_VERSION,
  PACKAGE_VERSIONS_SCHEMA_VERSION
};
