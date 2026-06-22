"use strict";

/**
 * Transformation Drill Linguistic Reviewer
 * 
 * This module handles AI-assisted linguistic review of generated transformation
 * drill items. It separates concerns: the structural validator checks format,
 * the linguistic reviewer checks correctness of transformations.
 * 
 * The reviewer interfaces with a provider (typically an LLM) to assess:
 * - Source form correctness
 * - Target form correctness  
 * - Tense preservation
 * - Polarity preservation
 * - Meaning preservation
 * - Natural Japanese
 */

function buildLinguisticReviewPrompt(objective, items) {
  const fromForm = objective && objective.fromForm ? String(objective.fromForm).trim() : "unknown";
  const toForm = objective && objective.toForm ? String(objective.toForm).trim() : "unknown";
  const mustPreserve = Array.isArray(objective && objective.mustPreserve)
    ? objective.mustPreserve.join(", ")
    : "tense, polarity, meaning";

  const itemsList = Array.isArray(items)
    ? items.map((item, idx) => 
        `${idx + 1}. ID: ${item.id || `item-${idx + 1}`}\n` +
        `   Source: ${item.sourcePromptJa}\n` +
        `   Target: ${item.answerJa}\n` +
        `   Meaning: ${item.englishMeaning}`
      ).join("\n")
    : "";

  return `Review the following transformation drill items for linguistic correctness.

Objective:
- Convert FROM: ${fromForm}
- Convert TO: ${toForm}
- Must preserve: ${mustPreserve}

Items to review:
${itemsList}

For each item, respond with a JSON array containing one object per item. Each object must have:
- "id": the exact item ID
- "valid": true if the transformation is correct, false otherwise
- "checks": object with boolean properties:
  - "sourceFormCorrect": true if the source form matches the objective
  - "targetFormCorrect": true if the target form matches the objective
  - "tensePreserved": true if tense is preserved (if required)
  - "polarityPreserved": true if polarity is preserved (if required)
  - "meaningPreserved": true if meaning is preserved
  - "naturalJapanese": true if the target is natural Japanese
- "reason": string or null; if null, item is valid; if string, explanation of why invalid

Example response format (strict JSON only, no prose):
[
  {
    "id": "item-1",
    "valid": true,
    "checks": {
      "sourceFormCorrect": true,
      "targetFormCorrect": true,
      "tensePreserved": true,
      "polarityPreserved": true,
      "meaningPreserved": true,
      "naturalJapanese": true
    },
    "reason": null
  }
]

Return ONLY valid JSON. Do not include markdown fences or prose.`;
}

function validateReviewResponse(response, expectedItems) {
  // expectedItems is an array of generated items with their expected IDs
  if (!Array.isArray(response)) {
    return {
      valid: false,
      reason: "response must be an array"
    };
  }

  const expectedIds = Array.isArray(expectedItems)
    ? expectedItems.map((item) => String(item.id || "").trim()).filter((id) => id)
    : expectedItems && typeof expectedItems === "object" && expectedItems.length
    ? Array.from({ length: expectedItems.length }, (_, i) => `item-${i + 1}`)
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

    // Check if ID is in expected set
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

    if (!item.checks || typeof item.checks !== "object") {
      return {
        valid: false,
        reason: `review[${idx}] (${itemId}) missing required field: checks (object)`
      };
    }

    const checks = item.checks;
    const requiredChecks = [
      // genericity-check: allow -- infrastructure literal per genericity policy
      "sourceFormCorrect",
      // genericity-check: allow -- infrastructure literal per genericity policy
      "targetFormCorrect",
      // genericity-check: allow -- infrastructure literal per genericity policy
      "tensePreserved",
      // genericity-check: allow -- infrastructure literal per genericity policy
      "polarityPreserved",
      // genericity-check: allow -- infrastructure literal per genericity policy
      "meaningPreserved",
      "naturalJapanese"
    ];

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

    // If valid is false, reason must be non-empty
    if (!isValid) {
      const reason = item.reason === null || item.reason === undefined || typeof item.reason === "string"
        ? item.reason
        : null;
      if (!reason || String(reason || "").trim() === "") {
        return {
          valid: false,
          reason: `review[${idx}] (${itemId}) valid is false but reason is empty`
        };
      }
    }

    const reason = item.reason === null || item.reason === undefined || typeof item.reason === "string"
      ? (item.reason || null)
      : null;

    reviewById.set(itemId, {
      id: itemId,
      valid: isValid,
      checks,
      reason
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

function buildMockReviewAllValid(items) {
  return Array.isArray(items)
    ? items.map((item) => ({
        id: item.id,
        valid: true,
        checks: {
          sourceFormCorrect: true,
          targetFormCorrect: true,
          tensePreserved: true,
          polarityPreserved: true,
          meaningPreserved: true,
          naturalJapanese: true
        },
        reason: null
      }))
    : [];
}

function buildMockReviewInconsistentValidChecks(items) {
  // Fixture for testing consistency validation
  // First item: valid=true but some checks false (invalid, should fail)
  // Second item: valid=false but all checks true (invalid, should fail)
  if (!Array.isArray(items) || items.length < 2) {
    return [];
  }

  const result = [];
  items.forEach((item, idx) => {
    if (idx === 0) {
      // valid=true but some checks false
      result.push({
        id: item.id,
        valid: true,
        checks: {
          sourceFormCorrect: true,
          targetFormCorrect: false,
          tensePreserved: true,
          polarityPreserved: true,
          meaningPreserved: true,
          naturalJapanese: true
        },
        reason: null
      });
    } else if (idx === 1) {
      // valid=false but all checks true
      result.push({
        id: item.id,
        valid: false,
        checks: {
          sourceFormCorrect: true,
          targetFormCorrect: true,
          tensePreserved: true,
          polarityPreserved: true,
          meaningPreserved: true,
          naturalJapanese: true
        },
        reason: null
      });
    } else {
      // Other items are valid
      result.push({
        id: item.id,
        valid: true,
        checks: {
          sourceFormCorrect: true,
          targetFormCorrect: true,
          tensePreserved: true,
          polarityPreserved: true,
          meaningPreserved: true,
          naturalJapanese: true
        },
        reason: null
      });
    }
  });
  return result;
}

function buildMockReviewOneInvalid(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  return items.map((item, idx) => {
    const isFirstItem = idx === 0;
    return {
      id: item.id,
      valid: !isFirstItem,
      checks: {
        sourceFormCorrect: true,
        targetFormCorrect: !isFirstItem,
        tensePreserved: true,
        polarityPreserved: true,
        meaningPreserved: !isFirstItem,
        naturalJapanese: true
      },
      reason: isFirstItem ? "target form does not match objective" : null
    };
  });
}

function buildMockReviewMalformed() {
  // genericity-check: allow -- infrastructure literal per genericity policy
  // genericity-check: allow -- infrastructure literal per genericity policy
  return { invalid: "not an array" };
}

function buildMockReviewMissingId(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  return items.map((item, idx) => {
    const result = {
      valid: true,
      checks: {
        sourceFormCorrect: true,
        targetFormCorrect: true,
        tensePreserved: true,
        polarityPreserved: true,
        meaningPreserved: true,
        naturalJapanese: true
      },
      reason: null
    };

    if (idx === 0) {
      // Omit id for first item
    } else {
      result.id = item.id;
    }

    return result;
  });
}

function buildMockReviewDuplicateId(items) {
  if (!Array.isArray(items) || items.length < 2) {
    return [];
  }

  return items.map((item) => ({
    id: items[0].id, // Use first item's ID for all
    valid: true,
    checks: {
      sourceFormCorrect: true,
      targetFormCorrect: true,
      tensePreserved: true,
      polarityPreserved: true,
      meaningPreserved: true,
      naturalJapanese: true
    },
    reason: null
  }));
}

module.exports = {
  buildLinguisticReviewPrompt,
  validateReviewResponse,
  buildMockReviewAllValid,
  buildMockReviewInconsistentValidChecks,
  buildMockReviewOneInvalid,
  buildMockReviewMalformed,
  buildMockReviewMissingId,
  buildMockReviewDuplicateId
};
