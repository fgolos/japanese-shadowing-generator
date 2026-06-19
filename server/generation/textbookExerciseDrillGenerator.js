"use strict";

const { buildTextbookExerciseDrillPrompt } = require("./textbookExerciseDrillPromptBuilder");
const {
  buildTextbookExerciseDrillEpisode,
  resolveItemProfile
} = require("./textbookExerciseDrillEpisodeBuilder");
const {
  validateTransformationDrillOutputShape,
  validateTransformationDrillItems
} = require("./transformationDrillStructuredValidator");
const {
  buildLinguisticReviewPrompt,
  validateReviewResponse,
  buildMockReviewAllValid,
  buildMockReviewOneInvalid,
  buildMockReviewMalformed,
  buildMockReviewMissingId,
  buildMockReviewDuplicateId
} = require("./transformationDrillLinguisticReviewer");
const { stripMarkdownFence } = require("./providerAdapter");
const { ERROR_CODES } = require("./constants");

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

function parseProviderDrillJson(rawOutput) {
  const normalized = stripMarkdownFence(String(rawOutput || "")).trim();
  if (!normalized) {
    throw new Error("empty provider response");
  }

  try {
    return JSON.parse(normalized);
  } catch (_error) {
    const extracted = extractFirstJsonObject(normalized);
    if (!extracted) {
      throw new Error("non-json provider response");
    }
    return JSON.parse(extracted);
  }
}

function resolveProviderErrorCode(error) {
  const explicit = String((error && (error.errorCode || error.code)) || "").trim();
  return explicit || ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID;
}

function looksSentenceLikeJapanese(text) {
  const value = String(text || "").trim();
  if (!value) {
    return false;
  }
  if (/[。！？、]/.test(value)) {
    return true;
  }
  if (/(は|が|を|に|で|へ|とも|から|まで|より)/.test(value)) {
    return true;
  }
  return value.length >= 10;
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

function validateImmutability(reviewedItems, originalItems) {
  // Verify reviewer did not modify generated text
  // Only id, valid, checks, reason should differ; sourcePromptJa, answerJa, englishMeaning must be identical
  const reviewedById = new Map(reviewedItems.map((item) => [item.id, item]));
  
  for (const original of originalItems) {
    const reviewed = reviewedById.get(original.id);
    if (!reviewed) {
      continue; // Missing ID will be caught by validateReviewResponse
    }
    
    // Check immutable fields
    if (reviewed.sourcePromptJa !== original.sourcePromptJa) {
      return {
        valid: false,
        reason: `reviewer modified sourcePromptJa for item ${original.id}`
      };
    }
    if (reviewed.answerJa !== original.answerJa) {
      return {
        valid: false,
        reason: `reviewer modified answerJa for item ${original.id}`
      };
    }
    if (reviewed.englishMeaning !== original.englishMeaning) {
      return {
        valid: false,
        reason: `reviewer modified englishMeaning for item ${original.id}`
      };
    }
  }
  
  return { valid: true };
}

async function runLinguisticReview(adapter, items, objective, mode) {
  const { buildMockReviewAllValid } = require("./transformationDrillLinguisticReviewer");

  // Mock mode: use deterministic fixtures that approve all items
  if (mode === "mock") {
    const reviews = buildMockReviewAllValid(items);
    return {
      ok: true,
      reviews,
      diagnostics: ["MOCK_TRANSFORMATION_DRILL_REVIEW", "mock_all_valid=true"]
    };
  }

  // Real mode without provider reviewer: FAIL CLOSED
  if (!adapter || typeof adapter.reviewTransformationDrill !== "function") {
    return {
      ok: false,
      errorCode: ERROR_CODES.TRANSFORMATION_REVIEWER_UNAVAILABLE,
      reason: "real mode requires functional reviewer, but none available",
      details: "adapter.reviewTransformationDrill method not found"
    };
  }

  // Real mode with provider reviewer: retry logic for malformed reviews
  // Up to 2 retry attempts (3 total: 1 initial + 2 retries) if JSON is malformed or validation fails structurally
  const maxReviewAttempts = 3;
  let lastReviewError = null;

  for (let reviewAttempt = 1; reviewAttempt <= maxReviewAttempts; reviewAttempt += 1) {
    const prompt = buildLinguisticReviewPrompt(objective, items);

    let reviewResult = null;
    try {
      reviewResult = await adapter.reviewTransformationDrill({
        prompt,
        items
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
        continue; // Retry
      }
      // Final attempt failed
      return {
        ok: false,
        reason: "review response parse error (max attempts reached)",
        details: lastReviewError.message,
        diagnostics: [`review_attempt=${reviewAttempt}`, "parse_error_max_attempts"]
      };
    }

    const validated = validateReviewResponse(parsed, items);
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

    // Merge reviews back with original items for immutability check
    const reviewedItemsWithContent = items.map((item) => {
      const review = validated.reviews.find((r) => r.id === item.id) || {};
      return {
        id: item.id,
        sourcePromptJa: item.sourcePromptJa,
        answerJa: item.answerJa,
        englishMeaning: item.englishMeaning,
        valid: review.valid,
        checks: review.checks,
        reason: review.reason
      };
    });

    // Validate immutability: reviewer must not modify generated text
    const immutabilityCheck = validateImmutability(reviewedItemsWithContent, items);
    if (!immutabilityCheck.valid) {
      return {
        ok: false,
        reason: "immutability violation",
        details: immutabilityCheck.reason,
        diagnostics: [`review_attempt=${reviewAttempt}`, "immutability_violation"]
      };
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

    // Success: all items valid and immutable
    return {
      ok: true,
      reviews: reviewedItemsWithContent,
      diagnostics: [
        `review_attempt=${reviewAttempt}`,
        "all_valid=true",
        "immutability_ok=true"
      ]
    };
  }

  // Should not reach here, but fail if we do
  return {
    ok: false,
    reason: "review logic error",
    diagnostics: ["review_logic_exhausted"]
  };
}

function isFragmentaryItem(item) {
  const sourcePromptJa = String(item && item.sourcePromptJa || "").trim();
  const answerJa = String(item && item.answerJa || "").trim();
  return !looksSentenceLikeJapanese(sourcePromptJa) && !looksSentenceLikeJapanese(answerJa);
}

function shouldPreferAnalysisItems(providerItems, analysisItems) {
  const provider = Array.isArray(providerItems) ? providerItems : [];
  const analysis = Array.isArray(analysisItems) ? analysisItems : [];
  if (!provider.length || !analysis.length) {
    return false;
  }

  const analysisHasSentenceContext = analysis.some((item) =>
    looksSentenceLikeJapanese(item && item.sourcePromptJa)
    || looksSentenceLikeJapanese(item && item.answerJa)
  );
  if (!analysisHasSentenceContext) {
    return false;
  }

  const fragmentaryCount = provider.filter(isFragmentaryItem).length;
  return fragmentaryCount >= Math.ceil(provider.length / 2);
}

function createTextbookExerciseDrillGenerator(env, options) {
  const cfg = options || {};
  const adapter = cfg.adapter || null;
  const mode = String((env && env.GENERATION_MODE) || "mock").trim().toLowerCase();

  async function generate(input) {
    const source = input && typeof input === "object" ? input : {};
    const analysis = source.analysis && typeof source.analysis === "object" ? source.analysis : null;
    if (!analysis) {
      return { ok: false, errorCode: ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID, diagnostics: ["analysis missing"] };
    }
    if (String(analysis.exerciseKind || "").trim().toLowerCase() !== "form_transformation") {
      return {
        ok: false,
        errorCode: ERROR_CODES.TEXTBOOK_EXERCISE_UNSUPPORTED,
        diagnostics: ["analysis exerciseKind must be form_transformation"]
      };
    }

    let candidateItems = Array.isArray(analysis.items) ? analysis.items : [];
    const requiredItemCount = resolveItemProfile(source.targetDurationSec).practice;

    if (mode !== "mock" && adapter && typeof adapter.generatePass1 === "function") {
      const prompt = buildTextbookExerciseDrillPrompt({
        analysis,
        targetDurationSec: source.targetDurationSec,
        optionalInstruction: source.optionalInstruction,
        requiredItemCount
      });

      let lastFailureDiagnostics = ["provider drill generation failed"];
      let providerValidatedItems = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        let providerResult = null;
        try {
          providerResult = await adapter.generatePass1({
            prompt,
            input: {
              requestedTopic: source.topic || "textbook drill",
              optionalInstruction: source.optionalInstruction || null
            }
          });

        } catch (error) {
          return {
            ok: false,
            errorCode: resolveProviderErrorCode(error),
            diagnostics: [
              String((error && error.message) || "unknown provider error"),
              "provider drill generation failed"
            ]
          };
        }

        let parsed = null;
        try {
          parsed = parseProviderDrillJson(providerResult && providerResult.rawOutput);
        } catch (parseError) {
          const raw = String(providerResult && providerResult.rawOutput || "").trim();
          lastFailureDiagnostics = [
            `attempt ${attempt}: ${String((parseError && parseError.message) || "provider drill output parse invalid")}`,
            "provider drill output parse invalid",
            raw ? `raw_sample=${raw.slice(0, 220)}` : "raw_sample=<empty>"
          ];
          continue;
        }

        try {
          const shape = validateTransformationDrillOutputShape(parsed);
          if (!shape.valid) {
            const raw = String(providerResult && providerResult.rawOutput || "").trim();
            const primaryReason = String(shape.reason || "provider drill output shape invalid").trim();
            lastFailureDiagnostics = [
              `attempt ${attempt}: ${primaryReason}`,
              "provider drill output shape invalid",
              raw ? `raw_sample=${raw.slice(0, 220)}` : "raw_sample=<empty>"
            ];
            continue;
          }

          const providerCandidateItems = shouldPreferAnalysisItems(shape.items, analysis.items)
            ? analysis.items
            : shape.items;
          const vettedProvider = validateTransformationDrillItems(providerCandidateItems, analysis, requiredItemCount);
          if (!vettedProvider.ok) {
            lastFailureDiagnostics = [
              `attempt ${attempt}: provider drill items invalid`,
              ...vettedProvider.diagnostics
            ];
            continue;
          }

          // Run linguistic review on structurally valid items
          const reviewResult = await runLinguisticReview(
            adapter,
            vettedProvider.items,
            analysis.objective,
            mode
          );

          if (!reviewResult.ok) {
            if (reviewResult.errorCode) {
              // Transport error: fail immediately
              return {
                ok: false,
                errorCode: reviewResult.errorCode,
                diagnostics: [
                  "provider review failed",
                  reviewResult.details || "unknown error"
                ]
              };
            }
            // Review validation or content rejection: retry candidate generation
            lastFailureDiagnostics = [
              `attempt ${attempt}: ${reviewResult.reason || "review validation failed"}`,
              ...(Array.isArray(reviewResult.reviews) ? reviewResult.reviews.map((r) => `  ${r.id}: ${r.reason || "rejected"}`) : []),
              reviewResult.details ? `details: ${reviewResult.details}` : ""
            ];
            continue;
          }

          providerValidatedItems = vettedProvider.items;
          lastFailureDiagnostics = vettedProvider.diagnostics;
          break;
        } catch (error) {
          const raw = String(providerResult && providerResult.rawOutput || "").trim();
          return {
            ok: false,
            errorCode: ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
            diagnostics: [
              String((error && error.message) || "unknown provider error"),
              "provider drill output validation failed",
              raw ? `raw_sample=${raw.slice(0, 220)}` : "raw_sample=<empty>"
            ]
          };
        }
      }

      if (!Array.isArray(providerValidatedItems)) {
        return {
          ok: false,
          errorCode: ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
          diagnostics: lastFailureDiagnostics
        };
      }

      candidateItems = providerValidatedItems;
    }

    const vetted = validateTransformationDrillItems(candidateItems, analysis, requiredItemCount);
    if (!vetted.ok) {
      return {
        ok: false,
        errorCode: ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
        diagnostics: vetted.diagnostics
      };
    }

    // Only review if mock mode or no provider (real mode with provider already reviewed in loop)
    let finalDiagnostics = vetted.diagnostics;
    if (mode === "mock" || !adapter || typeof adapter.generatePass1 !== "function") {
      // Run linguistic review on structurally valid items for mock/no-provider modes
      const reviewResult = await runLinguisticReview(
        adapter,
        vetted.items,
        analysis.objective,
        mode
      );

      if (!reviewResult.ok) {
        if (reviewResult.errorCode) {
          // Fail-closed in real mode without reviewer, or transport error
          return {
            ok: false,
            errorCode: reviewResult.errorCode,
            diagnostics: [
              ...(reviewResult.diagnostics || []),
              reviewResult.details || "review failed"
            ]
          };
        }
        // Review content rejection: fail
        return {
          ok: false,
          errorCode: ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
          diagnostics: [
            reviewResult.reason || "linguistic review rejected items",
            ...(Array.isArray(reviewResult.reviews) ? reviewResult.reviews.filter((r) => !r.valid).map((r) => `  ${r.id}: ${r.reason || "rejected"}`) : []),
            reviewResult.details ? `details: ${reviewResult.details}` : "",
            ...(reviewResult.diagnostics || [])
          ]
        };
      }

      finalDiagnostics = [...vetted.diagnostics, ...(reviewResult.diagnostics || [])];
    }

    return {
      ok: true,
      episode: buildTextbookExerciseDrillEpisode({
        analysis,
        items: vetted.items,
        topic: source.topic,
        targetDurationSec: source.targetDurationSec,
        optionalInstruction: source.optionalInstruction,
        preferUserTopic: Boolean(source.preferUserTopic)
      }),
      diagnostics: [
        mode === "mock" ? "MOCK_TEXTBOOK_DRILL" : "REAL_TEXTBOOK_DRILL",
        ...finalDiagnostics
      ]
    };
  }

  return {
    generate
  };
}

module.exports = {
  createTextbookExerciseDrillGenerator,
  validateDrillOutputShape: validateTransformationDrillOutputShape
};
