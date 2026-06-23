"use strict";

// Shared safe error-code sanitizer for the Phase 2B planned-orchestration
// boundary.
//
// The planner-aware executor and orchestrator must never surface raw provider
// output, prompts, image data URLs, free-form messages, or any other untrusted
// string into their own failure metadata. Error codes are the only
// failure-detail channel they expose, so every code that crosses the boundary
// is reduced to a strict identifier shape:
//
// - strings only
// - a reasonable maximum length
// - uppercase letters, digits, and underscores only
//
// Anything that is not already a clean upper-snake identifier is discarded in
// full rather than partially echoed, so a secret hidden inside a malformed
// "code" can never leak through.

const MAX_ERROR_CODE_LENGTH = 80;
const SAFE_ERROR_CODE_PATTERN = /^[A-Z0-9_]+$/;

const MAX_REQUEST_ID_LENGTH = 200;
const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

// Reduce an arbitrary value to an array of safe error-code strings. Non-array
// input yields an empty array. Each entry is kept only if it is a string that
// fully matches the strict identifier pattern within the length cap; everything
// else (objects, numbers, lowercase text, punctuation, whitespace, data URLs,
// sentences) is discarded entirely.
function sanitizeErrorCodes(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  const sanitized = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue;
    }
    if (entry.length === 0 || entry.length > MAX_ERROR_CODE_LENGTH) {
      continue;
    }
    if (!SAFE_ERROR_CODE_PATTERN.test(entry)) {
      continue;
    }
    sanitized.push(entry);
  }
  return sanitized;
}

// Reduce an arbitrary request id to either a safe string or null. Only a
// bounded string of letters, digits, dashes, and underscores survives (the
// shape of the existing requestId values); anything else becomes null so no
// free-form provider text can ride along.
function sanitizeRequestId(value) {
  if (typeof value !== "string") {
    return null;
  }
  if (value.length === 0 || value.length > MAX_REQUEST_ID_LENGTH) {
    return null;
  }
  if (!SAFE_REQUEST_ID_PATTERN.test(value)) {
    return null;
  }
  return value;
}

module.exports = {
  MAX_ERROR_CODE_LENGTH,
  MAX_REQUEST_ID_LENGTH,
  sanitizeErrorCodes,
  sanitizeRequestId
};
