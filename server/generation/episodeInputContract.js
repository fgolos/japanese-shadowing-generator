"use strict";

// Universal episode input contract.
//
// This is the new canonical generation request. It replaces the old
// source-category model ("What are you studying?"). There is intentionally NO
// contentSource field here.
//
// Canonical shape:
//   {
//     input: {
//       text: "optional arbitrary free-form text",
//       images: [{ mimeType: "image/jpeg", dataUrl: "..." }]
//     },
//     practiceFormat: "auto",
//     targetDurationSec: 300
//   }
//
// IMPORTANT: This module performs structural validation only. It does NOT
// inspect or classify the text using keywords, prefixes, regexes,
// script detection, line counts, or hard-coded vocabulary. Understanding the
// input is the planner's responsibility (eventually performed by AI).

const {
  AUTO_PRACTICE_FORMAT,
  isKnownPracticeFormat,
  isEnabledPracticeFormat
} = require("./episodePracticeFormatRegistry");

// Initially enforce the currently supported image MIME types.
const SUPPORTED_IMAGE_MIME_TYPES = Object.freeze(["image/png", "image/jpeg", "image/webp"]);
const SUPPORTED_IMAGE_MIME_TYPE_SET = new Set(SUPPORTED_IMAGE_MIME_TYPES);

const EPISODE_INPUT_ERROR_CODES = Object.freeze({
  EPISODE_INPUT_EMPTY: "EPISODE_INPUT_EMPTY",
  EPISODE_INPUT_IMAGES_NOT_ARRAY: "EPISODE_INPUT_IMAGES_NOT_ARRAY",
  EPISODE_INPUT_IMAGE_MALFORMED: "EPISODE_INPUT_IMAGE_MALFORMED",
  EPISODE_INPUT_IMAGE_MIME_UNSUPPORTED: "EPISODE_INPUT_IMAGE_MIME_UNSUPPORTED",
  EPISODE_INPUT_PRACTICE_FORMAT_UNKNOWN: "EPISODE_INPUT_PRACTICE_FORMAT_UNKNOWN",
  EPISODE_INPUT_PRACTICE_FORMAT_DISABLED: "EPISODE_INPUT_PRACTICE_FORMAT_DISABLED",
  EPISODE_INPUT_TARGET_DURATION_INVALID: "EPISODE_INPUT_TARGET_DURATION_INVALID"
});

const DEFAULT_TARGET_DURATION_SEC = 300;

function reject(errorCode, userMessage) {
  return {
    ok: false,
    errorCodes: [errorCode],
    userMessage
  };
}

function normalizeImageEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return { ok: false, errorCode: EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_MALFORMED };
  }

  const mimeType = typeof entry.mimeType === "string" ? entry.mimeType.trim().toLowerCase() : "";
  const dataUrl = typeof entry.dataUrl === "string" ? entry.dataUrl.trim() : "";

  if (!mimeType || !dataUrl) {
    return { ok: false, errorCode: EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_MALFORMED };
  }

  if (!SUPPORTED_IMAGE_MIME_TYPE_SET.has(mimeType)) {
    return { ok: false, errorCode: EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_MIME_UNSUPPORTED };
  }

  return { ok: true, image: { mimeType, dataUrl } };
}

function normalizePracticeFormat(value) {
  const requested = typeof value === "string" && value.trim() ? value.trim() : AUTO_PRACTICE_FORMAT;

  if (requested === AUTO_PRACTICE_FORMAT) {
    return { ok: true, practiceFormat: AUTO_PRACTICE_FORMAT };
  }

  if (!isKnownPracticeFormat(requested)) {
    return {
      ok: false,
      errorCode: EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_PRACTICE_FORMAT_UNKNOWN,
      userMessage: "Requested practice format is not recognized."
    };
  }

  if (!isEnabledPracticeFormat(requested)) {
    return {
      ok: false,
      errorCode: EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_PRACTICE_FORMAT_DISABLED,
      userMessage: "Requested practice format is not currently available."
    };
  }

  return { ok: true, practiceFormat: requested };
}

function normalizeTargetDurationSec(value) {
  if (typeof value === "undefined" || value === null) {
    return { ok: true, targetDurationSec: DEFAULT_TARGET_DURATION_SEC };
  }

  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return {
      ok: false,
      errorCode: EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_TARGET_DURATION_INVALID
    };
  }

  return { ok: true, targetDurationSec: Math.round(numeric) };
}

// Normalize and structurally validate a universal episode request.
//
// Returns:
//   { ok: true, normalizedRequest }
//   { ok: false, errorCodes: [...], userMessage }
function normalizeEpisodeInputRequest(request) {
  const source = request && typeof request === "object" ? request : {};
  const input = source.input && typeof source.input === "object" ? source.input : {};

  const text = typeof input.text === "string" ? input.text.trim() : "";

  let rawImages = input.images;
  if (typeof rawImages === "undefined" || rawImages === null) {
    rawImages = [];
  }

  if (!Array.isArray(rawImages)) {
    return reject(
      EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGES_NOT_ARRAY,
      "input.images must be an array."
    );
  }

  const images = [];
  for (const entry of rawImages) {
    const normalizedImage = normalizeImageEntry(entry);
    if (!normalizedImage.ok) {
      const userMessage = normalizedImage.errorCode === EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_MIME_UNSUPPORTED
        ? "One or more images use an unsupported image type."
        : "One or more images are malformed.";
      return reject(normalizedImage.errorCode, userMessage);
    }
    images.push(normalizedImage.image);
  }

  const hasText = text.length > 0;
  const hasUsableImage = images.length > 0;
  if (!hasText && !hasUsableImage) {
    return reject(
      EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_EMPTY,
      "Provide some text or at least one usable image."
    );
  }

  const practiceFormatResult = normalizePracticeFormat(source.practiceFormat);
  if (!practiceFormatResult.ok) {
    return reject(practiceFormatResult.errorCode, practiceFormatResult.userMessage);
  }

  const targetDurationResult = normalizeTargetDurationSec(source.targetDurationSec);
  if (!targetDurationResult.ok) {
    return reject(
      targetDurationResult.errorCode,
      "targetDurationSec must be a positive number."
    );
  }

  return {
    ok: true,
    normalizedRequest: {
      input: {
        text,
        images
      },
      practiceFormat: practiceFormatResult.practiceFormat,
      targetDurationSec: targetDurationResult.targetDurationSec
    }
  };
}

module.exports = {
  SUPPORTED_IMAGE_MIME_TYPES,
  EPISODE_INPUT_ERROR_CODES,
  DEFAULT_TARGET_DURATION_SEC,
  normalizeEpisodeInputRequest
};
