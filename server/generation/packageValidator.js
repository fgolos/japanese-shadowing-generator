"use strict";

const { ERROR_CODES } = require("./constants");
const { DEFAULT_MP3_DURATION_TOLERANCE_MS } = require("./mp3Config");

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function validateLessonAudioPackage(pkg) {
  if (!pkg || typeof pkg !== "object") {
    throw createError(ERROR_CODES.PACKAGE_VALIDATION_FAILED, "Package must be an object.");
  }

  const { audio, sync, script, diagnostics, playbackInstances } = pkg;

  // --- audio ---
  if (!audio || !Buffer.isBuffer(audio.mp3Buffer) || audio.mp3Buffer.length === 0) {
    throw createError(ERROR_CODES.PACKAGE_VALIDATION_FAILED, "Package audio.mp3Buffer must be a non-empty Buffer.");
  }
  if (audio.mp3Buffer.length !== audio.byteLength) {
    throw createError(ERROR_CODES.PACKAGE_VALIDATION_FAILED, "audio.byteLength must match audio.mp3Buffer.length.");
  }
  if (!Number.isFinite(audio.durationMs) || audio.durationMs <= 0) {
    throw createError(ERROR_CODES.PACKAGE_VALIDATION_FAILED, "audio.durationMs must be a positive finite number.");
  }

  // --- sync ---
  if (!sync || !Array.isArray(sync.instances)) {
    throw createError(ERROR_CODES.PACKAGE_VALIDATION_FAILED, "Package sync must include an instances array.");
  }
  if (!Number.isFinite(sync.durationMs) || sync.durationMs <= 0) {
    throw createError(ERROR_CODES.PACKAGE_VALIDATION_FAILED, "sync.durationMs must be a positive finite number.");
  }

  // audio.durationMs and sync.durationMs must be close (MP3 probe can differ slightly from WAV timeline).
  const audioDurationDelta = Math.abs(audio.durationMs - sync.durationMs);
  if (audioDurationDelta > DEFAULT_MP3_DURATION_TOLERANCE_MS) {
    throw createError(
      ERROR_CODES.PACKAGE_VALIDATION_FAILED,
      `audio.durationMs (${audio.durationMs}ms) and sync.durationMs (${sync.durationMs}ms) differ by ${audioDurationDelta}ms which exceeds tolerance ${DEFAULT_MP3_DURATION_TOLERANCE_MS}ms.`
    );
  }

  if (!Array.isArray(playbackInstances)) {
    throw createError(ERROR_CODES.PACKAGE_VALIDATION_FAILED, "Package must include a playbackInstances array.");
  }
  if (sync.instances.length !== playbackInstances.length) {
    throw createError(
      ERROR_CODES.PACKAGE_VALIDATION_FAILED,
      `sync.instances count (${sync.instances.length}) must equal playbackInstances count (${playbackInstances.length}).`
    );
  }

  // Every playback instance must have a sync entry.
  const syncIds = new Set(
    sync.instances.map((s) => String((s && s.instanceId) || ""))
  );
  for (const pi of playbackInstances) {
    const id = String((pi && pi.instanceId) || "");
    if (!syncIds.has(id)) {
      throw createError(
        ERROR_CODES.PACKAGE_VALIDATION_FAILED,
        `Missing sync entry for playback instance: ${id}`
      );
    }
  }

  // --- script ---
  if (!script || typeof script.text !== "string" || !script.text) {
    throw createError(ERROR_CODES.PACKAGE_VALIDATION_FAILED, "Package script.text must be a non-empty string.");
  }
  if (!Buffer.isBuffer(script.txtBuffer) || script.txtBuffer.length === 0) {
    throw createError(ERROR_CODES.PACKAGE_VALIDATION_FAILED, "Package script.txtBuffer must be a non-empty Buffer.");
  }
  if (script.txtBuffer.length !== script.byteLength) {
    throw createError(ERROR_CODES.PACKAGE_VALIDATION_FAILED, "script.byteLength must match script.txtBuffer.length.");
  }
  if (script.txtBuffer.toString("utf8") !== script.text) {
    throw createError(ERROR_CODES.PACKAGE_VALIDATION_FAILED, "script.txtBuffer content must equal script.text when decoded as UTF-8.");
  }

  // --- diagnostics ---
  if (!diagnostics || typeof diagnostics !== "object") {
    throw createError(ERROR_CODES.PACKAGE_VALIDATION_FAILED, "Package must include a diagnostics object.");
  }

  return { ok: true };
}

module.exports = {
  validateLessonAudioPackage
};
