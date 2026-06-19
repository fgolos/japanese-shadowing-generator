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

function validateReviewResponse(response, expectedItemCount) {
  if (!Array.isArray(response)) {
    return {
      valid: false,
      reason: "response must be an array"
    };
  }

  if (response.length !== expectedItemCount) {
    return {
      valid: false,
      reason: `expected ${expectedItemCount} review items, got ${response.length}`
    };
  }

  const seenIds = new Set();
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
      "sourceFormCorrect",
      "targetFormCorrect",
      "tensePreserved",
      "polarityPreserved",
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

    const reason = item.reason === null || item.reason === undefined || typeof item.reason === "string"
      ? (item.reason || null)
      : null;

    reviews.push({
      id: itemId,
      valid: isValid,
      checks,
      reason
    });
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

function buildMockReviewWithBasicValidation(items, objective) {
  if (!Array.isArray(items)) {
    return [];
  }

  return items.map((item) => {
    const mustPreserve = Array.isArray(objective && objective.mustPreserve)
      ? objective.mustPreserve.map((v) => String(v).trim().toLowerCase())
      : [];

    let tensePreserved = true;

    if (mustPreserve.includes("tense")) {
      // Detect source tense: check for clear past or nonpast markers
      const source = item.sourcePromptJa;
      const sourceClearPast = /ました|ませんでした|でした|だった|ありませんでした|ん?でした|なかった/.test(source);
      const sourceClearNonpast = /ます|ません|です|ありません|じゃない|ない/.test(source) && !sourceClearPast;

      // Detect answer tense: check for clear past or nonpast markers
      // Include んだ and いだ as past markers
      const answer = item.answerJa;
      const answerClearPast = /た$|だった|かった|なかった|んだ|いだ/.test(answer);
      const answerClearNonpast = !/た$|だった|かった|なかった|んだ|いだ/.test(answer) && /[ぁ-ん]/.test(answer);

      // REJECT only if we have clear, confident mismatches
      // Case 1: Source is clearly past, answer is clearly nonpast (no past marker)
      if (sourceClearPast && answerClearNonpast && !/た|だった|かった|なかった|んだ|いだ/.test(answer)) {
        tensePreserved = false;
      }
      // Case 2: Source is clearly nonpast, answer is clearly past
      if (sourceClearNonpast && answerClearPast) {
        tensePreserved = false;
      }
    }

    return {
      id: item.id,
      valid: tensePreserved,
      checks: {
        sourceFormCorrect: true,
        targetFormCorrect: true,
        tensePreserved,
        polarityPreserved: true,
        meaningPreserved: true,
        naturalJapanese: true
      },
      reason: tensePreserved ? null : "tense mismatch"
    };
  });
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
  buildMockReviewWithBasicValidation,
  buildMockReviewOneInvalid,
  buildMockReviewMalformed,
  buildMockReviewMissingId,
  buildMockReviewDuplicateId
};
