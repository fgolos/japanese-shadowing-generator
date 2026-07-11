"use strict";

const { stripMarkdownFence } = require("./providerAdapter");
const { ERROR_CODES } = require("./constants");

/**
 * Item Review Pipeline
 * 
 * Shared orchestration for provider-backed review of generated content items.
 * Handles:
 * - Mock and real modes
 * - Reviewer availability (fail-closed)
 * - Provider transport errors
 * - Malformed JSON retry (same candidate set)
 * - Response validation
 * - ID binding (exact match required)
 * - Duplicate/missing/unexpected ID rejection
 * - Valid/check consistency validation
 * - Meaningful reason requirement
 * - Response normalization to generated-item order
 * - Review diagnostics
 */

function extractFirstJsonObject(text) {
  const source = String(text || "");
  const startIndex = source.indexOf("{");
  if (startIndex < 0) {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = startIndex; index < source.length; index += 1) {
    const ch = source[index];

    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === "{") {
      depth += 1;
      continue;
    }

    if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startIndex, index + 1);
      }
    }
  }

  return null;
}

function parseReviewJson(rawOutput) {
  const normalized = stripMarkdownFence(String(rawOutput || "")).trim();
  if (!normalized) {
    throw new Error("empty review response");
  }

  try {
    return JSON.parse(normalized);
  } catch (parseError) {
    throw new Error(`malformed review JSON: ${String((parseError && parseError.message) || "parse error")}`);
  }
}

/**
 * Validate that all required fields are present and properly typed.
 * This is called before any response-specific validation.
 * 
 * Configuration:
 *   - requiredChecks: array of check names that must be boolean in each item
 *   - responseValidator: optional function(response, items, context) => { valid, reason }
 * 
 * Minimal validation contract:
 *   - response must be an array
 *   - length must match expectedItems
 *   - each item must have: id (string), valid (boolean), checks (object), reason (string|null)
 *   - all required checks must be boolean
 *   - if valid=true, all checks must be true
 *   - if valid=false, reason must be non-empty string
 *   - no duplicate IDs
 *   - no unexpected IDs
 *   - all expected IDs present
 */
function validateReviewResponse(response, expectedItems, requiredChecks, options) {
  const opts = options && typeof options === "object" ? options : {};
  const forbiddenReviewFields = Array.isArray(opts.forbiddenReviewFields)
    ? opts.forbiddenReviewFields
    : [];
  const allowedTopLevelFields = new Set(["id", "valid", "checks", "reason"]);

  // Optional per-item required checks. Some generators require different checks
  // for different items (for example vocabulary exact_term vs requested_concept).
  // The function maps each expected item to extra required check names; these are
  // unioned with the global requiredChecks for that specific item id only.
  const perItemRequiredChecks = typeof opts.perItemRequiredChecks === "function"
    ? opts.perItemRequiredChecks
    : null;
  const extraChecksById = new Map();
  if (perItemRequiredChecks && Array.isArray(expectedItems)) {
    expectedItems.forEach((expectedItem, index) => {
      const itemId = String((expectedItem && expectedItem.id) || "").trim();
      if (!itemId) {
        return;
      }
      const extra = perItemRequiredChecks(expectedItem, index);
      extraChecksById.set(itemId, Array.isArray(extra) ? extra : []);
    });
  }

  // Optional STRICT per-item check sets. When a reviewer opts in, it supplies the
  // EXACT set of allowed check names for a specific item id. Strict items are
  // validated as a closed set: every named check must exist and be boolean, and
  // no check key outside the declared set may appear. This is stricter than the
  // unioned perItemRequiredChecks above, which tolerates additional check keys.
  // Reviewers that do not opt in are unaffected.
  const perItemStrictChecks = typeof opts.perItemStrictChecks === "function"
    ? opts.perItemStrictChecks
    : null;
  const strictChecksById = new Map();
  if (perItemStrictChecks && Array.isArray(expectedItems)) {
    expectedItems.forEach((expectedItem, index) => {
      const itemId = String((expectedItem && expectedItem.id) || "").trim();
      if (!itemId) {
        return;
      }
      const declared = perItemStrictChecks(expectedItem, index);
      if (declared === null || typeof declared === "undefined") {
        return;
      }
      strictChecksById.set(itemId, declared);
    });
  }

  if (!Array.isArray(response)) {
    return {
      valid: false,
      reason: "response must be an array"
    };
  }

  const expectedIds = Array.isArray(expectedItems)
    ? expectedItems.map((item) => String(item.id || "").trim()).filter((id) => id)
    : [];

  if (response.length !== expectedIds.length) {
    return {
      valid: false,
      reason: `expected ${expectedIds.length} review items, got ${response.length}`
    };
  }

  const seenIds = new Set();
  const reviewById = new Map();
  const reviews = [];

  for (let idx = 0; idx < response.length; idx += 1) {
    const item = response[idx];

    if (!item || typeof item !== "object") {
      return {
        valid: false,
        reason: `review[${idx}] must be an object`
      };
    }

    const keys = Object.keys(item);
    for (const forbiddenField of forbiddenReviewFields) {
      if (keys.includes(forbiddenField)) {
        return {
          valid: false,
          reason: `review[${idx}] contains forbidden field: ${forbiddenField}`
        };
      }
    }

    const requiredTopLevelFields = ["id", "valid", "checks", "reason"];
    for (const requiredField of requiredTopLevelFields) {
      if (!keys.includes(requiredField)) {
        return {
          valid: false,
          reason: `review[${idx}] missing required field: ${requiredField}`
        };
      }
    }

    for (const key of keys) {
      if (!allowedTopLevelFields.has(key)) {
        return {
          valid: false,
          reason: `review[${idx}] contains unexpected field: ${key}`
        };
      }
    }

    const itemId = String(item.id || "").trim();
    if (!itemId) {
      return {
        valid: false,
        reason: `review[${idx}] missing required field: id`
      };
    }

    if (seenIds.has(itemId)) {
      return {
        valid: false,
        reason: `duplicate review id: ${itemId}`
      };
    }

    // Exact ID binding: must match expected IDs exactly
    if (!expectedIds.includes(itemId)) {
      return {
        valid: false,
        reason: `unexpected review id: ${itemId} (not in generated items)`
      };
    }

    seenIds.add(itemId);

    const isValid = item.valid === true || item.valid === false ? item.valid : null;
    if (isValid === null) {
      return {
        valid: false,
        reason: `review[${idx}] (${itemId}) missing required field: valid (boolean)`
      };
    }

    if (!item.checks || typeof item.checks !== "object" || Array.isArray(item.checks)) {
      return {
        valid: false,
        reason: `review[${idx}] (${itemId}) missing required field: checks (object)`
      };
    }

    const checks = item.checks;

    // Effective required checks for this item: the global set plus any per-item
    // checks bound to this id (mode-specific checks). Using a per-item set keeps
    // the valid/checks consistency rules correct even when a mode-specific check
    // is the only failing check.
    const itemRequiredChecks = extraChecksById.has(itemId)
      ? [...requiredChecks, ...extraChecksById.get(itemId)]
      : requiredChecks;

    // Strict closed-set enforcement (opt-in per item). When a strict set is
    // declared for this item, it is the authoritative, exact set of allowed
    // checks: a malformed definition, a missing/non-boolean named check, or any
    // unexpected check key all fail closed.
    let effectiveRequiredChecks = itemRequiredChecks;
    if (strictChecksById.has(itemId)) {
      const declared = strictChecksById.get(itemId);
      if (!Array.isArray(declared) || declared.length === 0) {
        return {
          valid: false,
          reason: `review[${idx}] (${itemId}) strict check definition must be a non-empty array`
        };
      }
      const strictSet = new Set();
      for (const name of declared) {
        if (typeof name !== "string" || name.trim() === "") {
          return {
            valid: false,
            reason: `review[${idx}] (${itemId}) strict check definition contains a malformed check name`
          };
        }
        if (strictSet.has(name)) {
          return {
            valid: false,
            reason: `review[${idx}] (${itemId}) strict check definition contains duplicate check: ${name}`
          };
        }
        strictSet.add(name);
      }
      // Every declared check must exist and be boolean.
      for (const checkName of strictSet) {
        if (typeof checks[checkName] !== "boolean") {
          return {
            valid: false,
            reason: `review[${idx}] (${itemId}) checks.${checkName} must be boolean`
          };
        }
      }
      // No check key outside the declared set may appear.
      for (const presentKey of Object.keys(checks)) {
        if (!strictSet.has(presentKey)) {
          return {
            valid: false,
            reason: `review[${idx}] (${itemId}) contains unexpected check key: ${presentKey}`
          };
        }
      }
      effectiveRequiredChecks = Array.from(strictSet);
    }

    // Validate all required checks are boolean
    for (const checkName of effectiveRequiredChecks) {
      if (typeof checks[checkName] !== "boolean") {
        return {
          valid: false,
          reason: `review[${idx}] (${itemId}) checks.${checkName} must be boolean`
        };
      }
    }

    // Validate consistency: if valid is true, all checks must be true
    const allChecksTrue = effectiveRequiredChecks.every((c) => checks[c] === true);
    const anyCheckFalse = effectiveRequiredChecks.some((c) => checks[c] === false);

    if (isValid && anyCheckFalse) {
      return {
        valid: false,
        reason: `review[${idx}] (${itemId}) valid is true but some checks are false (inconsistent)`
      };
    }

    if (!isValid && allChecksTrue) {
      return {
        valid: false,
        reason: `review[${idx}] (${itemId}) valid is false but all checks are true (inconsistent)`
      };
    }

    if (!(item.reason === null || typeof item.reason === "string")) {
      return {
        valid: false,
        reason: `review[${idx}] (${itemId}) reason must be null or string`
      };
    }

    // Strict reason semantics
    if (isValid && item.reason !== null) {
      return {
        valid: false,
        reason: `review[${idx}] (${itemId}) valid is true but reason is not null`
      };
    }

    if (!isValid) {
      if (typeof item.reason !== "string" || item.reason.trim() === "") {
        return {
          valid: false,
          reason: `review[${idx}] (${itemId}) valid is false but reason is empty`
        };
      }
    }

    reviewById.set(itemId, {
      id: itemId,
      valid: isValid,
      checks,
      reason: item.reason
    });
  }

  // Check for missing IDs
  for (const expectedId of expectedIds) {
    if (!seenIds.has(expectedId)) {
      return {
        valid: false,
        reason: `missing review for expected item id: ${expectedId}`
      };
    }
  }

  // Normalize reviews into generated-item order
  for (const expectedId of expectedIds) {
    const review = reviewById.get(expectedId);
    if (review) {
      reviews.push(review);
    }
  }

  return {
    valid: true,
    reviews
  };
}

/**
 * Create a review runner for a specific item type.
 * 
 * Configuration object:
 *   - reviewerMethod: async function(request) called on adapter
 *   - promptBuilder: function(context, items) => string
 *   - requiredChecks: array of check names
 *   - requiredCheckNames: array of check names (alternative name)
 *   - maxReviewAttempts: number (default 3)
 *   - unavailableErrorCode: error code string
 *   - mockMaker: function(items) => array (mock review fixture)
 *   - responseValidator: optional function(response, items, context) => { valid, reason }
 *   - defaultContentFields: array of field names that must not be modified by reviewer
 *   - forbiddenReviewFields: array of field names that reviewer must not provide
 * 
 * Returns an async function(adapter, items, context, mode) => { ok, reviews, diagnostics, ... }
 */
function createReviewRunner(config) {
  const {
    reviewerMethod,
    promptBuilder,
    requiredChecks: configChecks,
    requiredCheckNames: configCheckNames,
    maxReviewAttempts: configMaxAttempts,
    unavailableErrorCode,
    mockMaker,
    responseValidator,
    forbiddenReviewFields,
    perItemRequiredChecks: configPerItemRequiredChecks,
    perItemStrictChecks: configPerItemStrictChecks,
    checkImmutability
  } = config || {};

  const requiredChecksConfig = configChecks || configCheckNames || [];
  const maxReviewAttempts = configMaxAttempts || 3;

  function resolveRequiredChecks(context) {
    if (typeof requiredChecksConfig === "function") {
      const resolved = requiredChecksConfig(context);
      return Array.isArray(resolved) ? resolved : [];
    }
    return Array.isArray(requiredChecksConfig) ? requiredChecksConfig : [];
  }

  return async function runReview(adapter, items, context, mode) {
    const requiredChecks = resolveRequiredChecks(context);

    // Bind any configured per-item required checks to this review's context so the
    // validator can require mode-specific checks on the correct items only.
    const perItemRequiredChecks = typeof configPerItemRequiredChecks === "function"
      ? (item, index) => configPerItemRequiredChecks(item, index, context)
      : undefined;
    // Bind any configured strict closed check sets to this review's context.
    const perItemStrictChecks = typeof configPerItemStrictChecks === "function"
      ? (item, index) => configPerItemStrictChecks(item, index, context)
      : undefined;
    const reviewValidationOptions = { forbiddenReviewFields, perItemRequiredChecks, perItemStrictChecks };

    // Mock mode: use deterministic fixtures
    if (mode === "mock") {
      if (!mockMaker || typeof mockMaker !== "function") {
        return {
          ok: false,
          reason: "mock review runner misconfigured",
          diagnostics: ["mock_review_configuration_error", "missing_mock_maker"]
        };
      }

      let parsed = mockMaker(items, context);

      const rawValidated = validateReviewResponse(parsed, items, requiredChecks, reviewValidationOptions);
      if (!rawValidated.valid) {
        return {
          ok: false,
          reason: "mock review response validation error",
          details: rawValidated.reason,
          diagnostics: ["mock_review_validation_error"]
        };
      }

      if (responseValidator && typeof responseValidator === "function") {
        const customValidation = responseValidator(parsed, items, context);
        if (!customValidation.valid) {
          return {
            ok: false,
            reason: "mock review response custom validation error",
            details: customValidation.reason,
            diagnostics: ["mock_review_custom_validation_error"]
          };
        }
        parsed = customValidation.parsedResponse || parsed;
      }

      const validated = validateReviewResponse(parsed, items, requiredChecks, reviewValidationOptions);
      if (!validated.valid) {
        return {
          ok: false,
          reason: "mock review response post-normalization validation error",
          details: validated.reason,
          diagnostics: ["mock_review_post_normalization_validation_error"]
        };
      }

      const allItemsValid = validated.reviews.every((review) => review.valid === true);
      if (!allItemsValid) {
        return {
          ok: false,
          reason: "review rejected one or more items",
          reviews: validated.reviews,
          rejectedCount: validated.reviews.filter((r) => !r.valid).length,
          diagnostics: [
            "review_attempt=1",
            `rejected_count=${validated.reviews.filter((r) => !r.valid).length}`,
            "content_rejection"
          ]
        };
      }

      return {
        ok: true,
        reviews: validated.reviews,
        diagnostics: ["MOCK_REVIEW", "mock_all_valid=true"]
      };
    }

    // Real mode without reviewer: FAIL CLOSED
    if (!adapter || typeof adapter[reviewerMethod] !== "function") {
      return {
        ok: false,
        errorCode: unavailableErrorCode || ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
        reason: "real mode requires functional reviewer, but none available",
        details: `adapter.${reviewerMethod} method not found`,
        diagnostics: ["reviewer_unavailable"]
      };
    }

    // Real mode with reviewer: retry logic
    let lastReviewError = null;

    for (let reviewAttempt = 1; reviewAttempt <= maxReviewAttempts; reviewAttempt += 1) {
      const prompt = promptBuilder(context, items);

      let reviewResult = null;
      try {
        reviewResult = await adapter[reviewerMethod]({
          prompt,
          items,
          context
        });
      } catch (error) {
        // Transport error: fail immediately without retry
        return {
          ok: false,
          errorCode: String((error && (error.errorCode || error.code)) || "").trim() || ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
          reason: "provider review transport error",
          details: String((error && error.message) || "unknown provider error"),
          diagnostics: [`review_attempt=${reviewAttempt}`, "transport_error_fail_immediate"]
        };
      }

      let parsed = null;
      try {
        parsed = parseReviewJson(reviewResult && reviewResult.rawOutput);
      } catch (parseError) {
        lastReviewError = {
          step: "parse",
          message: String((parseError && parseError.message) || "malformed JSON"),
          attempt: reviewAttempt
        };
        if (reviewAttempt < maxReviewAttempts) {
          continue; // Retry with same items
        }
        // Final attempt failed
        return {
          ok: false,
          reason: "review response parse error (max attempts reached)",
          details: lastReviewError.message,
          diagnostics: [`review_attempt=${reviewAttempt}`, "parse_error_max_attempts"]
        };
      }

      // Raw response validation must happen before normalization.
      const rawValidated = validateReviewResponse(parsed, items, requiredChecks, reviewValidationOptions);
      if (!rawValidated.valid) {
        lastReviewError = {
          step: "validate_raw",
          message: rawValidated.reason,
          attempt: reviewAttempt
        };
        if (reviewAttempt < maxReviewAttempts) {
          continue;
        }
        return {
          ok: false,
          reason: "review response validation error (max attempts reached)",
          details: lastReviewError.message,
          diagnostics: [`review_attempt=${reviewAttempt}`, "validation_error_max_attempts"]
        };
      }

      // Optional normalization/validation after raw validation.
      if (responseValidator && typeof responseValidator === "function") {
        const customValidation = responseValidator(parsed, items, context);
        if (!customValidation.valid) {
          lastReviewError = {
            step: "custom_validate",
            message: customValidation.reason,
            attempt: reviewAttempt
          };
          if (reviewAttempt < maxReviewAttempts) {
            continue; // Retry
          }
          return {
            ok: false,
            reason: "review response custom validation error (max attempts reached)",
            details: lastReviewError.message,
            diagnostics: [`review_attempt=${reviewAttempt}`, "custom_validation_error_max_attempts"]
          };
        }
        parsed = customValidation.parsedResponse || parsed;
      }

      // Validate normalized output as well.
      const validated = validateReviewResponse(parsed, items, requiredChecks, reviewValidationOptions);
      if (!validated.valid) {
        lastReviewError = {
          step: "validate",
          message: validated.reason,
          attempt: reviewAttempt
        };
        if (reviewAttempt < maxReviewAttempts) {
          continue; // Retry
        }
        // Final attempt failed
        return {
          ok: false,
          reason: "review response validation error (max attempts reached)",
          details: lastReviewError.message,
          diagnostics: [`review_attempt=${reviewAttempt}`, "validation_error_max_attempts"]
        };
      }

      // Optional immutability check if enabled
      if (checkImmutability && typeof checkImmutability === "function") {
        const immutabilityResult = checkImmutability(validated.reviews, items);
        if (!immutabilityResult.valid) {
          return {
            ok: false,
            reason: "immutability violation",
            details: immutabilityResult.reason,
            diagnostics: [`review_attempt=${reviewAttempt}`, "immutability_violation"]
          };
        }
      }

      // Check if all reviewed items are valid (content check)
      const allItemsValid = validated.reviews.every((review) => review.valid === true);
      if (!allItemsValid) {
        return {
          ok: false,
          reason: "review rejected one or more items",
          reviews: validated.reviews,
          rejectedCount: validated.reviews.filter((r) => !r.valid).length,
          diagnostics: [
            `review_attempt=${reviewAttempt}`,
            `rejected_count=${validated.reviews.filter((r) => !r.valid).length}`,
            "content_rejection"
          ]
        };
      }

      // Success: all items valid
      return {
        ok: true,
        reviews: validated.reviews,
        diagnostics: [
          `review_attempt=${reviewAttempt}`,
          "all_valid=true"
        ]
      };
    }

    // Should not reach here
    return {
      ok: false,
      reason: "review logic error",
      diagnostics: ["review_logic_exhausted"]
    };
  };
}

module.exports = {
  extractFirstJsonObject,
  parseReviewJson,
  validateReviewResponse,
  createReviewRunner
};
