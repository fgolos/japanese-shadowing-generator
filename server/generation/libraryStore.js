"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { isStructurallyValidNormalizedImage } = require("./episodeInputContract");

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
  SOURCE_INPUTS_READ_FAILED: "LIBRARY_SOURCE_INPUTS_READ_FAILED"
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
  "guided_grammar_lesson"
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
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode preview generationResult.episode.episode_type must be 'dialogue_practice', 'shadowing_marathon', 'progressive_grammar_drill', 'transformation_drill', 'textbook_exercise_drill', 'vocabulary_drill', or 'guided_grammar_lesson'.");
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
    throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, "Episode real generationResult.episode.episode_type must be 'dialogue_practice', 'shadowing_marathon', 'progressive_grammar_drill', 'transformation_drill', 'textbook_exercise_drill', 'vocabulary_drill', or 'guided_grammar_lesson'.");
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
      practiceLength: sourceInputs.practiceLength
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

async function hasSourceInputsManifest(lessonDir) {
  try {
    const info = await fsp.stat(path.join(lessonDir, SOURCE_INPUTS_DIR, SOURCE_INPUTS_MANIFEST_FILE));
    return info.isFile();
  } catch (_error) {
    return false;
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
  const displayName = resolveIndexEntryDisplayName({ title, topic, requestedTopic, canonicalEpisodeType });
  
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
  const displayName = resolveIndexEntryDisplayName({ title, topic, requestedTopic, canonicalEpisodeType });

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
    deletedAt: null
  };
}

function resolveIndexEntryDisplayName(entry) {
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
    const storageKind = validatePackageInput(input);
    const preparedSourceInputs = prepareSourceInputsForStorage(input.sourceInputs);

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
    const lessonId = generateId();
    const validatedId = validateLessonId(lessonId); // Will throw if invalid format
    
    const now_iso = new Date(now()).toISOString();
    const lessonDir = getLessonDir(validatedId);
    const tempId = `${validatedId}-${Date.now()}`;
    const tempDir = getTempLessonDir(tempId);

    // Helper to retry transient Windows filesystem errors (EPERM, EBUSY, ENOTEMPTY)
    async function renameWithRetry(src, dst, maxAttempts = 5) {
      const TRANSIENT_ERRORS = new Set(["EPERM", "EBUSY", "ENOTEMPTY"]);
      let lastError;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          await fsp.rename(src, dst);
          return;
        } catch (error) {
          lastError = error;
          if (!TRANSIENT_ERRORS.has(error && error.code)) {
            throw error; // Not a transient error, throw immediately
          }
          if (attempt < maxAttempts - 1) {
            // Wait 100ms before retrying
            await new Promise(resolve => setTimeout(resolve, 100));
          }
        }
      }
      throw lastError;
    }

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
      const metadataJson = {
        lessonId: validatedId,
        generationRequestId: requestId,
        storageKind,
        formatVersion: EPISODE_FORMAT_VERSION,
        episodeType: EPISODE_TYPE_PODCAST_DRILL,
        savedAt: now_iso,
        savedByVersion: "1.0.0"
      };
      const settingsJson = Object.assign({}, settings);
      // Sanitize diagnostics to exclude secrets
      const diagnosticsJson = sanitizeDiagnostics(diagnostics);
      const validationMetaJson = Object.assign({}, validationMeta);

      // Write storage-kind-specific payload files to temp directory.
      if (storageKind === STORAGE_KINDS.EPISODE_PREVIEW) {
        const generationResultJson = Object.assign({}, generationResult);
        await fsp.writeFile(path.join(tempDir, "generation-result.json"), JSON.stringify(generationResultJson, null, 2), "utf8");
      } else if (storageKind === STORAGE_KINDS.EPISODE_REAL) {
        const generationResultJson = Object.assign({}, generationResult);
        const syncJson = Object.assign({}, sync);
        await fsp.writeFile(path.join(tempDir, "generation-result.json"), JSON.stringify(generationResultJson, null, 2), "utf8");
        await fsp.writeFile(path.join(tempDir, "sync.json"), JSON.stringify(syncJson, null, 2), "utf8");
        await fsp.writeFile(path.join(tempDir, "script.txt"), scriptText, "utf8");
        await fsp.writeFile(path.join(tempDir, "audio.mp3"), audioBuffer);
      }

      await fsp.writeFile(path.join(tempDir, "metadata.json"), JSON.stringify(metadataJson, null, 2), "utf8");
      await fsp.writeFile(path.join(tempDir, "settings.json"), JSON.stringify(settingsJson, null, 2), "utf8");
      await fsp.writeFile(path.join(tempDir, "diagnostics.json"), JSON.stringify(diagnosticsJson, null, 2), "utf8");
      await fsp.writeFile(path.join(tempDir, "validation-meta.json"), JSON.stringify(validationMetaJson, null, 2), "utf8");

      // Source inputs are staged in the same temp directory, so they become
      // visible together with the rest of the package or not at all.
      if (preparedSourceInputs) {
        await writeSourceInputsFiles(tempDir, preparedSourceInputs);
      }

      // Test hook: allow test to inject failure before rename
      if (onBeforeRename) {
        await onBeforeRename(tempDir, lessonDir);
      }

      // Atomic rename: move temp directory to final location (with retry for transient Windows errors)
      await renameWithRetry(tempDir, lessonDir);

      // Update index only after folder is successfully in place
      const index = await readIndex();
      const lessonIndexEntry = storageKind === STORAGE_KINDS.EPISODE_PREVIEW
        ? buildIndexEntryForEpisodePreviewPackage({
            lessonId: validatedId,
            requestId,
            generationResult,
            diagnostics,
            validationMeta,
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
            nowIso: now_iso
          });

      index.lessons.push(lessonIndexEntry);
      index.lastUpdatedAt = now_iso;
      await writeIndex(index);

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

  async function listLessons() {
    try {
      const index = await readIndex();
      const active = [];
      let indexChanged = false;

      for (let i = 0; i < (index.lessons || []).length; i += 1) {
        const entry = index.lessons[i];
        if (entry && entry.deletedAt) {
          continue;
        }

        const lessonId = String(entry && entry.lessonId || "").trim();
        const lessonDir = lessonId ? getLessonDir(lessonId) : null;
        const enriched = lessonDir
          ? await enrichIndexEntryStatsFromFiles(entry, lessonDir)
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

      const metadataContent = await fsp.readFile(path.join(lessonDir, "metadata.json"), "utf8");
      const metadata = JSON.parse(metadataContent);
      const storageKind = normalizeStorageKind(metadata);
      // Availability only: the source inputs themselves are never read here.
      const hasSourceInputs = await hasSourceInputsManifest(lessonDir);

      if (storageKind === STORAGE_KINDS.EPISODE_PREVIEW) {
        const [generationResultContent, settingsContent, diagnosticsContent, validationMetaContent] = await Promise.all([
          fsp.readFile(path.join(lessonDir, "generation-result.json"), "utf8"),
          fsp.readFile(path.join(lessonDir, "settings.json"), "utf8"),
          fsp.readFile(path.join(lessonDir, "diagnostics.json"), "utf8"),
          fsp.readFile(path.join(lessonDir, "validation-meta.json"), "utf8")
        ]);

        return {
          lessonId: validatedId,
          storageKind,
          formatVersion: EPISODE_FORMAT_VERSION,
          episodeType: EPISODE_TYPE_PODCAST_DRILL,
          generationResult: JSON.parse(generationResultContent),
          metadata,
          settings: JSON.parse(settingsContent),
          diagnostics: JSON.parse(diagnosticsContent),
          validationMeta: JSON.parse(validationMetaContent),
          hasSourceInputs
        };
      }

      if (storageKind === STORAGE_KINDS.EPISODE_REAL) {
        const [generationResultContent, syncContent, scriptContent, audioBuffer, settingsContent, diagnosticsContent, validationMetaContent] = await Promise.all([
          fsp.readFile(path.join(lessonDir, "generation-result.json"), "utf8"),
          fsp.readFile(path.join(lessonDir, "sync.json"), "utf8"),
          fsp.readFile(path.join(lessonDir, "script.txt"), "utf8"),
          fsp.readFile(path.join(lessonDir, "audio.mp3")),
          fsp.readFile(path.join(lessonDir, "settings.json"), "utf8"),
          fsp.readFile(path.join(lessonDir, "diagnostics.json"), "utf8"),
          fsp.readFile(path.join(lessonDir, "validation-meta.json"), "utf8")
        ]);

        return {
          lessonId: validatedId,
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
          hasSourceInputs
        };
      }

      // Unsupported or invalid storageKind
      throw createError(LIBRARY_ERROR_CODES.INVALID_INPUT, `Unsupported or invalid storageKind: ${storageKind}`);
    } catch (error) {
      if (error && error.code && error.code.startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.LESSON_READ_FAILED, `Failed to read lesson: ${error && error.message}`);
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

      try {
        await fsp.stat(lessonDir);
      } catch (statError) {
        throw createError(LIBRARY_ERROR_CODES.LESSON_NOT_FOUND, `Lesson ${validatedId} not found.`);
      }

      const sourceDir = path.join(lessonDir, SOURCE_INPUTS_DIR);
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
        practiceLength: manifest.practiceLength
      };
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

      // Read index and find the lesson entry
      const indexContent = await readIndex();
      const lessonEntry = (indexContent.lessons || []).find(entry => entry.lessonId === validatedId);
      
      if (!lessonEntry) {
        throw createError(LIBRARY_ERROR_CODES.LESSON_NOT_FOUND, `Lesson ${validatedId} not found.`);
      }

      // Apply updates
      if ("displayName" in updates) {
        lessonEntry.displayName = updates.displayName.trim();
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
    } catch (error) {
      if (error && error.code && error.code.startsWith("LIBRARY_")) {
        throw error;
      }
      throw createError(LIBRARY_ERROR_CODES.LESSON_UPDATE_FAILED, `Failed to increment lesson play count: ${error && error.message}`);
    }
  }

  return {
    saveLessonPackage,
    listLessons,
    readLesson,
    readLessonSourceInputs,
    deleteLesson,
    updateLesson,
    incrementLessonPlayCount,
    LIBRARY_ERROR_CODES,
    STORAGE_KINDS
  };
}

module.exports = {
  createLibraryStore,
  sanitizeDiagnostics,
  LIBRARY_ERROR_CODES,
  SOURCE_INPUTS_SCHEMA_VERSION
};
