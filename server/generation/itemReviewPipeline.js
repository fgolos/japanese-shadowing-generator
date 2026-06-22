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
      // genericity-check: allow -- infrastructure literal per genericity policy
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      // genericity-check: allow -- infrastructure literal per genericity policy
      if (ch === '"') {
        inString = false;
      }
      continue;
    }

    // genericity-check: allow -- infrastructure literal per genericity policy
    if (ch === '"') {
      inString = true;
      continue;
    }

    // genericity-check: allow -- infrastructure literal per genericity policy
    if (ch === "{") {
      depth += 1;
      continue;
    }

    // genericity-check: allow -- infrastructure literal per genericity policy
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

    // Validate all required checks are boolean
    for (const checkName of requiredChecks) {
      if (typeof checks[checkName] !== "boolean") {
        return {
          valid: false,
          reason: `review[${idx}] (${itemId}) checks.${checkName} must be boolean`
        };
      }
    }

    // Validate consistency: if valid is true, all checks must be true
    const allChecksTrue = requiredChecks.every((c) => checks[c] === true);
    const anyCheckFalse = requiredChecks.some((c) => checks[c] === false);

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

      const rawValidated = validateReviewResponse(parsed, items, requiredChecks, {
        forbiddenReviewFields
      });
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

      const validated = validateReviewResponse(parsed, items, requiredChecks, {
        forbiddenReviewFields
      });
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
            // genericity-check: allow -- infrastructure literal per genericity policy
            "review_attempt=1",
            `rejected_count=${validated.reviews.filter((r) => !r.valid).length}`,
            "content_rejection"
          ]
        };
      }

      return {
        ok: true,
        reviews: validated.reviews,
        // genericity-check: allow -- infrastructure literal per genericity policy
        // genericity-check: allow -- infrastructure literal per genericity policy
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
          // genericity-check: allow -- infrastructure literal per genericity policy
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
      const rawValidated = validateReviewResponse(parsed, items, requiredChecks, {
        forbiddenReviewFields
      });
      if (!rawValidated.valid) {
        lastReviewError = {
          // genericity-check: allow -- infrastructure literal per genericity policy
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
            // genericity-check: allow -- infrastructure literal per genericity policy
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
      const validated = validateReviewResponse(parsed, items, requiredChecks, {
        forbiddenReviewFields
      });
      if (!validated.valid) {
        lastReviewError = {
          // genericity-check: allow -- infrastructure literal per genericity policy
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
          // genericity-check: allow -- infrastructure literal per genericity policy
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
