"use strict";

// Universal episode input contract.
//
// This is the only public generation request shape. It replaces the old
// source-category model ("What are you studying?"). There is intentionally NO
// contentSource field here, and the canonical schema is strict: unknown
// top-level fields (including retired legacy fields such as topic,
// contentSource, generationFormat, or episodeType) and unknown nested fields
// are rejected. There is no legacy request adapter; legacy requests are not
// accepted.
//
// Canonical shape:
//   {
//     input: {
//       text: "optional arbitrary free-form text",
//       images: [{ mimeType: "image/jpeg", dataUrl: "data:image/jpeg;base64,..." }]
//     },
//     practiceFormat: "auto",
//     targetDurationSec: 300,
//     mixedReview: { currentTopicIds: [...], reviewTopicIds: [...] }  // optional, explicit,
//                  // catalog topic ids only; requires practiceFormat "active_production_drill"
//     studySelection: { lessonNumber: 25, topicIds: [...] }  // optional, explicit, catalog ids
//                  // of ONE lesson (>= 1 grammar target); metadata only, see studySelection.js
//   }
//
// IMPORTANT: This module performs structural validation only. It does NOT
// inspect or classify the text using keywords, prefixes, regexes,
// script detection, line counts, or hard-coded vocabulary. Understanding the
// input is the planner's responsibility (eventually performed by AI).

const {
  AUTO_PRACTICE_FORMAT,
  PRACTICE_FORMAT_IDS,
  isKnownPracticeFormat,
  isEnabledPracticeFormat,
  isRetiredPracticeFormat
} = require("./episodePracticeFormatRegistry");
const { resolveMixedReviewSelection, toIntentIds } = require("./mixedReviewPlan");
const { resolveStudySelection, checkStudySelectionAgreesWithMixedReview } = require("./studySelection");
const { TARGET_DURATION_BANDS, DEFAULT_GENERATION_SETTINGS } = require("./generationSettings");
const {
  PRACTICE_LENGTHS,
  DEFAULT_PRACTICE_LENGTH,
  isValidPracticeLength,
  practiceLengthFromLegacyDurationSec
} = require("./drillCoreProfiles");

// Initially enforce the currently supported image MIME types.
const SUPPORTED_IMAGE_MIME_TYPES = Object.freeze(["image/png", "image/jpeg", "image/webp"]);
const SUPPORTED_IMAGE_MIME_TYPE_SET = new Set(SUPPORTED_IMAGE_MIME_TYPES);

// Reuse the existing generation-settings duration bands as the single source of
// truth for accepted durations (180, 300, 420).
const ALLOWED_TARGET_DURATIONS_SEC = Object.freeze(
  Object.keys(TARGET_DURATION_BANDS).map((value) => Number(value))
);
const ALLOWED_TARGET_DURATION_SET = new Set(ALLOWED_TARGET_DURATIONS_SEC);
const DEFAULT_TARGET_DURATION_SEC = DEFAULT_GENERATION_SETTINGS.targetDurationSec;

// practiceLength is the current content-volume request field. targetDurationSec
// is retained ONLY as temporary legacy compatibility input (mapped to a
// practiceLength); it is never interpreted as a duration target downstream.
const ALLOWED_PRACTICE_LENGTHS = PRACTICE_LENGTHS;
const ALLOWED_TOP_LEVEL_KEYS = new Set(["input", "practiceFormat", "practiceLength", "targetDurationSec", "mixedReview", "studySelection", "ownTextConfirmation"]);
const ALLOWED_INPUT_KEYS = new Set(["text", "images"]);
const ALLOWED_IMAGE_KEYS = new Set(["mimeType", "dataUrl"]);

const EPISODE_INPUT_ERROR_CODES = Object.freeze({
  EPISODE_INPUT_NOT_OBJECT: "EPISODE_INPUT_NOT_OBJECT",
  EPISODE_INPUT_UNKNOWN_FIELD: "EPISODE_INPUT_UNKNOWN_FIELD",
  EPISODE_INPUT_EMPTY: "EPISODE_INPUT_EMPTY",
  EPISODE_INPUT_TEXT_INVALID: "EPISODE_INPUT_TEXT_INVALID",
  EPISODE_INPUT_IMAGES_NOT_ARRAY: "EPISODE_INPUT_IMAGES_NOT_ARRAY",
  EPISODE_INPUT_IMAGE_MALFORMED: "EPISODE_INPUT_IMAGE_MALFORMED",
  EPISODE_INPUT_IMAGE_MIME_UNSUPPORTED: "EPISODE_INPUT_IMAGE_MIME_UNSUPPORTED",
  EPISODE_INPUT_IMAGE_DATA_URL_INVALID: "EPISODE_INPUT_IMAGE_DATA_URL_INVALID",
  EPISODE_INPUT_PRACTICE_FORMAT_INVALID: "EPISODE_INPUT_PRACTICE_FORMAT_INVALID",
  EPISODE_INPUT_PRACTICE_FORMAT_UNKNOWN: "EPISODE_INPUT_PRACTICE_FORMAT_UNKNOWN",
  EPISODE_INPUT_PRACTICE_FORMAT_DISABLED: "EPISODE_INPUT_PRACTICE_FORMAT_DISABLED",
  EPISODE_INPUT_TARGET_DURATION_INVALID: "EPISODE_INPUT_TARGET_DURATION_INVALID",
  EPISODE_INPUT_PRACTICE_LENGTH_INVALID: "EPISODE_INPUT_PRACTICE_LENGTH_INVALID",
  EPISODE_INPUT_MIXED_REVIEW_INVALID: "EPISODE_INPUT_MIXED_REVIEW_INVALID",
  EPISODE_INPUT_STUDY_SELECTION_INVALID: "EPISODE_INPUT_STUDY_SELECTION_INVALID",
  EPISODE_INPUT_OWN_TEXT_CONFIRMATION_INVALID: "EPISODE_INPUT_OWN_TEXT_CONFIRMATION_INVALID"
});

function reject(errorCode, userMessage) {
  return {
    ok: false,
    errorCodes: [errorCode],
    userMessage
  };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function findUnknownKey(object, allowedKeys) {
  for (const key of Object.keys(object)) {
    if (!allowedKeys.has(key)) {
      return key;
    }
  }
  return null;
}

// Validate that a string is a syntactically valid, non-empty base64 payload.
// This checks character set and padding/length only; it never decodes the bytes
// and never inspects the underlying image content.
function isValidBase64Payload(payload) {
  if (typeof payload !== "string" || payload.length === 0) {
    return false;
  }
  if (payload.length % 4 !== 0) {
    return false;
  }
  return /^[A-Za-z0-9+/]+={0,2}$/.test(payload);
}

// Structural classifier for a normalized image object. Enforces the supported
// MIME types, the matching data-URL prefix, and a syntactically valid base64
// payload. It returns a discriminated reason so callers can map it onto their
// own error codes. Image bytes are NOT decoded and content is NOT inspected.
function classifyNormalizedImage(entry) {
  if (!isPlainObject(entry)) {
    return { ok: false, reason: "malformed" };
  }

  if (findUnknownKey(entry, ALLOWED_IMAGE_KEYS)) {
    return { ok: false, reason: "malformed" };
  }

  const mimeType = typeof entry.mimeType === "string" ? entry.mimeType.trim().toLowerCase() : "";
  const dataUrl = typeof entry.dataUrl === "string" ? entry.dataUrl.trim() : "";

  if (!mimeType || !dataUrl) {
    return { ok: false, reason: "malformed" };
  }

  if (!SUPPORTED_IMAGE_MIME_TYPE_SET.has(mimeType)) {
    return { ok: false, reason: "mime" };
  }

  // The data URL prefix must match the declared MIME type, and there must be a
  // non-empty base64 payload. Image bytes are NOT decoded here.
  const expectedPrefix = `data:${mimeType};base64,`;
  if (dataUrl.slice(0, expectedPrefix.length).toLowerCase() !== expectedPrefix) {
    return { ok: false, reason: "dataUrl" };
  }

  const payload = dataUrl.slice(expectedPrefix.length);
  if (!isValidBase64Payload(payload)) {
    return { ok: false, reason: "dataUrl" };
  }

  return { ok: true, image: { mimeType, dataUrl } };
}

const IMAGE_REASON_TO_ERROR_CODE = Object.freeze({
  malformed: EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_MALFORMED,
  mime: EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_MIME_UNSUPPORTED,
  dataUrl: EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_DATA_URL_INVALID
});

function normalizeImageEntry(entry) {
  const result = classifyNormalizedImage(entry);
  if (result.ok) {
    return { ok: true, image: result.image };
  }
  return { ok: false, errorCode: IMAGE_REASON_TO_ERROR_CODE[result.reason] };
}

// Shared boolean structural validator for a normalized image object. Downstream
// contracts (for example the planned-generation-input contract) reuse this so
// they enforce identical MIME/data-URL/base64 rules instead of copying a weaker
// second implementation.
function isStructurallyValidNormalizedImage(entry) {
  return classifyNormalizedImage(entry).ok === true;
}

function normalizePracticeFormat(value) {
  if (typeof value === "undefined") {
    return { ok: true, practiceFormat: AUTO_PRACTICE_FORMAT };
  }

  // A present practiceFormat must be a non-empty string. null, blank strings,
  // and other malformed typed values are rejected rather than silently coerced
  // into the default.
  if (typeof value !== "string") {
    return {
      ok: false,
      errorCode: EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_PRACTICE_FORMAT_INVALID,
      userMessage: "practiceFormat must be a non-empty string when provided."
    };
  }

  const requested = value.trim();
  if (!requested) {
    return {
      ok: false,
      errorCode: EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_PRACTICE_FORMAT_INVALID,
      userMessage: "practiceFormat must be a non-empty string when provided."
    };
  }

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

  // Retired formats (transformation, vocabulary) are refused deterministically; nothing is
  // silently swapped for another format.
  if (!isEnabledPracticeFormat(requested) || isRetiredPracticeFormat(requested)) {
    return {
      ok: false,
      errorCode: EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_PRACTICE_FORMAT_DISABLED,
      userMessage: "Requested practice format is not currently available."
    };
  }

  return { ok: true, practiceFormat: requested };
}

function normalizeTargetDurationSec(value) {
  if (typeof value === "undefined") {
    return { ok: true, targetDurationSec: DEFAULT_TARGET_DURATION_SEC };
  }

  // A present targetDurationSec must be an actual number. Numeric strings, null,
  // and other typed values are rejected rather than coerced.
  if (typeof value !== "number" || !Number.isFinite(value) || !ALLOWED_TARGET_DURATION_SET.has(value)) {
    return {
      ok: false,
      errorCode: EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_TARGET_DURATION_INVALID
    };
  }

  return { ok: true, targetDurationSec: value };
}

// Resolve the content-volume mode (practiceLength). An explicitly supplied valid
// practiceLength ALWAYS takes precedence. When it is absent, a supplied legacy
// targetDurationSec is mapped to a practiceLength purely as temporary
// compatibility input. Otherwise the default ("long", issue #82) applies. The
// legacy mapping only selects a content volume; it never re-introduces a duration target.
function normalizePracticeLength(rawPracticeLength, legacyTargetDurationSec, legacyDurationSupplied) {
  if (typeof rawPracticeLength !== "undefined") {
    if (!isValidPracticeLength(rawPracticeLength)) {
      return {
        ok: false,
        errorCode: EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_PRACTICE_LENGTH_INVALID
      };
    }
    return { ok: true, practiceLength: rawPracticeLength };
  }

  if (legacyDurationSupplied) {
    const legacy = practiceLengthFromLegacyDurationSec(legacyTargetDurationSec);
    if (legacy) {
      return { ok: true, practiceLength: legacy };
    }
  }

  return { ok: true, practiceLength: DEFAULT_PRACTICE_LENGTH };
}

// Normalize and structurally validate a universal episode request.
//
// Returns:
//   { ok: true, normalizedRequest }
//   { ok: false, errorCodes: [...], userMessage }
function normalizeEpisodeInputRequest(request) {
  if (!isPlainObject(request)) {
    return reject(
      EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_NOT_OBJECT,
      "Request must be a JSON object."
    );
  }

  const unknownTopLevelKey = findUnknownKey(request, ALLOWED_TOP_LEVEL_KEYS);
  if (unknownTopLevelKey) {
    return reject(
      EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_UNKNOWN_FIELD,
      `Unsupported request field: ${unknownTopLevelKey}.`
    );
  }

  let input = {};
  if (typeof request.input !== "undefined") {
    if (!isPlainObject(request.input)) {
      return reject(
        EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_NOT_OBJECT,
        "input must be a JSON object."
      );
    }
    const unknownInputKey = findUnknownKey(request.input, ALLOWED_INPUT_KEYS);
    if (unknownInputKey) {
      return reject(
        EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_UNKNOWN_FIELD,
        `Unsupported input field: ${unknownInputKey}.`
      );
    }
    input = request.input;
  }

  // A present input.text must be a string. Malformed typed values are rejected
  // rather than silently coerced into an empty string.
  if (typeof input.text !== "undefined" && typeof input.text !== "string") {
    return reject(
      EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_TEXT_INVALID,
      "input.text must be a string when provided."
    );
  }

  const practiceFormatResult = normalizePracticeFormat(request.practiceFormat);
  if (!practiceFormatResult.ok) {
    return reject(practiceFormatResult.errorCode, practiceFormatResult.userMessage);
  }
  const isOwnTextRequest = practiceFormatResult.practiceFormat === PRACTICE_FORMAT_IDS.OWN_TEXT_MEMORIZATION;
  const text = typeof input.text === "string"
    ? (isOwnTextRequest ? input.text : input.text.trim())
    : "";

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
  if (isOwnTextRequest && rawImages.length > 0) {
    return reject(
      EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_OWN_TEXT_CONFIRMATION_INVALID,
      "Own-text memorization accepts Japanese text only; remove attached images."
    );
  }
  if (isOwnTextRequest && (typeof request.mixedReview !== "undefined" || typeof request.studySelection !== "undefined")) {
    return reject(
      EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_OWN_TEXT_CONFIRMATION_INVALID,
      "Own-text memorization cannot include study selections or mixed-review settings."
    );
  }

  const images = [];
  for (const entry of rawImages) {
    const normalizedImage = normalizeImageEntry(entry);
    if (!normalizedImage.ok) {
      let userMessage;
      if (normalizedImage.errorCode === EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_MIME_UNSUPPORTED) {
        userMessage = "One or more images use an unsupported image type.";
      } else if (normalizedImage.errorCode === EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_IMAGE_DATA_URL_INVALID) {
        userMessage = "One or more images have an invalid data URL.";
      } else {
        userMessage = "One or more images are malformed.";
      }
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

  const targetDurationResult = normalizeTargetDurationSec(request.targetDurationSec);
  if (!targetDurationResult.ok) {
    return reject(
      targetDurationResult.errorCode,
      "targetDurationSec must be one of 180, 300, or 420."
    );
  }

  const practiceLengthResult = normalizePracticeLength(
    request.practiceLength,
    targetDurationResult.targetDurationSec,
    Object.prototype.hasOwnProperty.call(request, "targetDurationSec")
  );
  if (!practiceLengthResult.ok) {
    return reject(
      practiceLengthResult.errorCode,
      "practiceLength must be one of \"short\", \"normal\", or \"long\"."
    );
  }

  // Optional explicit Mixed Review intent: catalog topic ids only. It is validated
  // against the catalog here and is never derived from the text. It only applies to
  // an explicitly requested Active Production Drill.
  let mixedReview = null;
  let mixedSelection = null;
  if (typeof request.mixedReview !== "undefined") {
    if (practiceFormatResult.practiceFormat !== PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL) {
      return reject(
        EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_MIXED_REVIEW_INVALID,
        "Mixed Review requires the Active Production Drill format."
      );
    }
    const resolution = resolveMixedReviewSelection(request.mixedReview);
    if (!resolution.ok) {
      return reject(EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_MIXED_REVIEW_INVALID, resolution.message);
    }
    mixedSelection = resolution.selection;
    mixedReview = toIntentIds(mixedSelection);
  }

  // Optional explicit study selection for ordinary current-lesson practice: catalog
  // ids only, stored with the episode so the library can find it by grammar. It never
  // reaches the generators, is never derived from the text, and cannot contradict a
  // Mixed Review: that field stays the single source of truth for a mixed episode.
  let studySelection = null;
  if (typeof request.studySelection !== "undefined") {
    const resolution = resolveStudySelection(request.studySelection);
    if (!resolution.ok) {
      return reject(EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_STUDY_SELECTION_INVALID, resolution.message);
    }
    if (mixedSelection) {
      const agreement = checkStudySelectionAgreesWithMixedReview(resolution.selection, mixedSelection);
      if (!agreement.ok) {
        return reject(EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_STUDY_SELECTION_INVALID, agreement.message);
      }
    } else {
      studySelection = resolution.selection;
    }
  }

  let ownTextConfirmation = null;
  if (typeof request.ownTextConfirmation !== "undefined") {
    if (practiceFormatResult.practiceFormat !== PRACTICE_FORMAT_IDS.OWN_TEXT_MEMORIZATION) {
      return reject(
        EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_OWN_TEXT_CONFIRMATION_INVALID,
        "Own-text confirmation requires the Own Text Memorization format."
      );
    }
    if (!isPlainObject(request.ownTextConfirmation)
      || request.ownTextConfirmation.confirmed !== true
      || typeof request.ownTextConfirmation.titleMode !== "string"
      || typeof request.ownTextConfirmation.title !== "string"
      || !isPlainObject(request.ownTextConfirmation.meanings)
      || !isPlainObject(request.ownTextConfirmation.hints)
      || typeof request.ownTextConfirmation.sourceRevision !== "string"
      || !/^[a-f0-9]{64}$/u.test(request.ownTextConfirmation.sourceRevision)) {
      return reject(
        EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_OWN_TEXT_CONFIRMATION_INVALID,
        "The own-text plan confirmation is incomplete."
      );
    }
    const confirmationKeys = new Set(["confirmed", "titleMode", "title", "meanings", "hints", "sourceRevision"]);
    if (Object.keys(request.ownTextConfirmation).some((key) => !confirmationKeys.has(key))
      || Object.values(request.ownTextConfirmation.meanings).some((value) => typeof value !== "string")
      || Object.values(request.ownTextConfirmation.hints).some((value) => typeof value !== "string")) {
      return reject(
        EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_OWN_TEXT_CONFIRMATION_INVALID,
        "The own-text confirmation contains unsupported or invalid fields."
      );
    }
    ownTextConfirmation = {
      confirmed: true,
      titleMode: request.ownTextConfirmation.titleMode,
      title: request.ownTextConfirmation.title,
      meanings: request.ownTextConfirmation.meanings,
      hints: request.ownTextConfirmation.hints,
      ...(typeof request.ownTextConfirmation.sourceRevision === "string"
        ? { sourceRevision: request.ownTextConfirmation.sourceRevision }
        : {})
    };
  }
  if (practiceFormatResult.practiceFormat === PRACTICE_FORMAT_IDS.OWN_TEXT_MEMORIZATION
    && !ownTextConfirmation) {
    return reject(
      EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_OWN_TEXT_CONFIRMATION_INVALID,
      "The own-text plan must be confirmed before generation."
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
      practiceLength: practiceLengthResult.practiceLength,
      // Retained only for temporary legacy compatibility with downstream layers
      // that have not yet been migrated; downstream content selection uses
      // practiceLength, never this value as a duration target.
      targetDurationSec: targetDurationResult.targetDurationSec,
      ...(mixedReview ? { mixedReview } : {}),
      ...(studySelection ? { studySelection } : {}),
      ...(ownTextConfirmation ? { ownTextConfirmation } : {})
    }
  };
}

module.exports = {
  SUPPORTED_IMAGE_MIME_TYPES,
  ALLOWED_TARGET_DURATIONS_SEC,
  ALLOWED_PRACTICE_LENGTHS,
  DEFAULT_PRACTICE_LENGTH,
  EPISODE_INPUT_ERROR_CODES,
  DEFAULT_TARGET_DURATION_SEC,
  isStructurallyValidNormalizedImage,
  normalizeEpisodeInputRequest
};
