"use strict";

// Allowlisted failure diagnostics for planned episode generation (Phase 6
// quality pass). The planned orchestration deliberately reduces failures to a
// public error code + generic message. This module defines the SMALL, strictly
// allowlisted set of additional diagnostic fields that are safe to surface on a
// failure result so downstream tooling (evaluation records, dashboards) keeps
// the diagnostics the generators and generation service ALREADY produce on
// failure (failing stage, stable validation/error codes, sanitized validation
// details, generator identity, attempt count, and safe provider metadata)
// without ever leaking sensitive material.
//
// HARD RULES (mirrored by the independent evaluation-side sanitizer in
// evaluation/src/failureDiagnostics.js; the two are kept in lock-step by a
// contract test):
// - Only the allowlisted fields below survive. Every other key is dropped.
// - Scalar strings are length-bounded and restricted to a conservative charset
//   so prompts, provider bodies, raw model output, and `data:` URLs cannot pass.
// - Stable codes are uppercase-only and capped. Arrays are capped.
// - Sanitized validation messages are capped in count and length and reject
//   `data:` URLs and base64-looking runs.
// - Numbers are range-checked. `provider` is the ONLY nested object and is
//   rebuilt from scratch with at most three allowlisted scalar fields; no input
//   object is ever copied by reference.

// Conservative scalar charset: alphanumerics plus `_ . -`. This excludes spaces
// (prompts/messages), `:` and `/` (data URLs / paths), and `+ =` (base64).
const SAFE_STRING_PATTERN = /^[A-Za-z0-9_.-]+$/;
const SAFE_STRING_MAX_LENGTH = 64;
const SAFE_CODE_PATTERN = /^[A-Z0-9_]+$/;
const SAFE_CODE_MAX_LENGTH = 64;
const MAX_ERROR_CODES = 20;
const MAX_VALIDATION_CODES = 50;
const MAX_VALIDATION_ERRORS = 20;
const VALIDATION_ERROR_MAX_LENGTH = 200;
const MAX_ATTEMPT_COUNT = 1000;
// Reject any string containing a long base64-looking run so raw model output or
// encoded image data can never reach a "sanitized" validation message.
const BASE64_RUN_PATTERN = /[A-Za-z0-9+/]{40,}={0,2}/;
// Reject any string carrying a credential or a raw provider-output marker so
// secrets and raw model output can never reach a "sanitized" validation
// message, even when they contain the spaces/colons that the base64 guard
// tolerates. Kept verbatim in lock-step with the evaluation-side sanitizer in
// evaluation/src/failureDiagnostics.js (enforced by the cross-module contract
// test).
const SENSITIVE_DIAGNOSTIC_PATTERN = new RegExp(
  [
    "authorization\\s*:", // Authorization: <secret>
    "bearer\\s+[A-Za-z0-9._-]+", // Bearer <token>
    "api[_-]?key", // api-key / api_key / apikey
    "subscription[_-]?key", // subscription-key
    "client_secret", // OAuth client secret
    "password\\s*=", // password=...
    "token\\s*=", // token=...
    "\\bsk-[A-Za-z0-9]{16,}", // sk-... style credential keys
    "eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+", // JWT-like header.payload
    "raw_sample\\s*=", // raw model output excerpt
    "raw_output\\s*=",
    "provider_body\\s*=",
    "response_body\\s*="
  ].join("|"),
  "i"
);

function safeString(value) {
  return typeof value === "string"
    && value.length > 0
    && value.length <= SAFE_STRING_MAX_LENGTH
    && SAFE_STRING_PATTERN.test(value)
    ? value
    : undefined;
}

function safeInteger(value, min, max) {
  return typeof value === "number"
    && Number.isInteger(value)
    && value >= min
    && value <= max
    ? value
    : undefined;
}

function safeCodeArray(value, cap) {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const codes = [];
  for (const entry of value) {
    if (typeof entry === "string"
      && entry.length > 0
      && entry.length <= SAFE_CODE_MAX_LENGTH
      && SAFE_CODE_PATTERN.test(entry)) {
      codes.push(entry);
    }
    if (codes.length >= cap) {
      break;
    }
  }
  return codes.length > 0 ? codes : undefined;
}

// A single sanitized validation message: control characters collapsed, `data:`
// URLs and base64-looking runs rejected outright, length capped. Human text
// (including Japanese) is allowed; only obvious payload carriers are dropped.
function safeMessage(value) {
  if (typeof value !== "string") {
    return undefined;
  }
  const collapsed = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (!collapsed) {
    return undefined;
  }
  if (/data:/i.test(collapsed) || BASE64_RUN_PATTERN.test(collapsed)) {
    return undefined;
  }
  if (SENSITIVE_DIAGNOSTIC_PATTERN.test(collapsed)) {
    return undefined;
  }
  return collapsed.length > VALIDATION_ERROR_MAX_LENGTH
    ? collapsed.slice(0, VALIDATION_ERROR_MAX_LENGTH)
    : collapsed;
}

function safeMessageArray(value, cap) {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const messages = [];
  for (const entry of value) {
    const message = safeMessage(entry);
    if (message !== undefined) {
      messages.push(message);
    }
    if (messages.length >= cap) {
      break;
    }
  }
  return messages.length > 0 ? messages : undefined;
}

// The only nested object: safe provider metadata. Rebuilt from scratch with at
// most three allowlisted scalar fields. Never copies the input object.
function safeProvider(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const provider = {};
  const apiSurface = safeString(value.apiSurface);
  if (apiSurface !== undefined) {
    provider.apiSurface = apiSurface;
  }
  const httpStatus = safeInteger(value.httpStatus, 100, 599);
  if (httpStatus !== undefined) {
    provider.httpStatus = httpStatus;
  }
  const finishReason = safeString(value.finishReason);
  if (finishReason !== undefined) {
    provider.finishReason = finishReason;
  }
  return Object.keys(provider).length > 0 ? provider : undefined;
}

// Sanitize an arbitrary diagnostics-like object into the allowlisted shape.
// Returns an object containing only valid fields, or null when nothing safe is
// present. The returned object is always JSON-safe and free of sensitive data.
function sanitizePlannedFailureDiagnostics(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }

  const out = {};
  const component = safeString(raw.component);
  if (component !== undefined) {
    out.component = component;
  }
  const stage = safeString(raw.stage);
  if (stage !== undefined) {
    out.stage = stage;
  }
  const generatorId = safeString(raw.generatorId);
  if (generatorId !== undefined) {
    out.generatorId = generatorId;
  }
  const selectedPracticeFormat = safeString(raw.selectedPracticeFormat);
  if (selectedPracticeFormat !== undefined) {
    out.selectedPracticeFormat = selectedPracticeFormat;
  }
  const canonicalEpisodeType = safeString(raw.canonicalEpisodeType);
  if (canonicalEpisodeType !== undefined) {
    out.canonicalEpisodeType = canonicalEpisodeType;
  }
  const attemptCount = safeInteger(raw.attemptCount, 0, MAX_ATTEMPT_COUNT);
  if (attemptCount !== undefined) {
    out.attemptCount = attemptCount;
  }
  const errorCodes = safeCodeArray(raw.errorCodes, MAX_ERROR_CODES);
  if (errorCodes !== undefined) {
    out.errorCodes = errorCodes;
  }
  const validationCodes = safeCodeArray(raw.validationCodes, MAX_VALIDATION_CODES);
  if (validationCodes !== undefined) {
    out.validationCodes = validationCodes;
  }
  const validationErrors = safeMessageArray(raw.validationErrors, MAX_VALIDATION_ERRORS);
  if (validationErrors !== undefined) {
    out.validationErrors = validationErrors;
  }
  if (typeof raw.retryable === "boolean") {
    out.retryable = raw.retryable;
  }
  const provider = safeProvider(raw.provider);
  if (provider !== undefined) {
    out.provider = provider;
  }

  return Object.keys(out).length > 0 ? out : null;
}

module.exports = {
  SENSITIVE_DIAGNOSTIC_PATTERN,
  PLANNED_FAILURE_DIAGNOSTICS_ALLOWLIST: Object.freeze([
    "component",
    "stage",
    "generatorId",
    "selectedPracticeFormat",
    "canonicalEpisodeType",
    "attemptCount",
    "errorCodes",
    "validationCodes",
    "validationErrors",
    "retryable",
    "provider"
  ]),
  PLANNED_FAILURE_DIAGNOSTICS_PROVIDER_ALLOWLIST: Object.freeze([
    "apiSurface",
    "httpStatus",
    "finishReason"
  ]),
  sanitizePlannedFailureDiagnostics
};
