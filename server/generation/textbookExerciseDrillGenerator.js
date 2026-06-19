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

async function runLinguisticReview(adapter, items, objective, mode) {
  const { buildMockReviewWithBasicValidation } = require("./transformationDrillLinguisticReviewer");
  const { buildMockReviewAllValid } = require("./transformationDrillLinguisticReviewer");

  // Mock mode: use basic validation that checks tense preservation
  if (mode === "mock") {
    const reviews = buildMockReviewWithBasicValidation(items, objective);

    // Check if any review failed
    const allValid = reviews.every((r) => r.valid === true);
    if (!allValid) {
      return {
        ok: false,
        reason: "review rejected one or more items",
        reviews,
        rejectedCount: reviews.filter((r) => !r.valid).length
      };
    }

    return {
      ok: true,
      reviews
    };
  }

  // Real mode with provider reviewer
  if (adapter && typeof adapter.reviewTransformationDrill === "function") {
    const prompt = buildLinguisticReviewPrompt(objective, items);

    let reviewResult = null;
    try {
      reviewResult = await adapter.reviewTransformationDrill({
        prompt,
        items
      });
    } catch (error) {
      return {
        ok: false,
        errorCode: String((error && (error.errorCode || error.code)) || "").trim() || ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
        reason: "provider review failed",
        details: String((error && error.message) || "unknown provider error")
      };
    }

    let parsed = null;
    try {
      parsed = parseReviewJson(reviewResult && reviewResult.rawOutput);
    } catch (parseError) {
      return {
        ok: false,
        reason: "review response parse error",
        details: String((parseError && parseError.message) || "malformed JSON")
      };
    }

    const validated = validateReviewResponse(parsed, items.length);
    if (!validated.valid) {
      return {
        ok: false,
        reason: "review response validation error",
        details: validated.reason
      };
    }

    // Check if all reviewed items are valid
    const allItemsValid = validated.reviews.every((review) => review.valid === true);
    if (!allItemsValid) {
      return {
        ok: false,
        reason: "review rejected one or more items",
        reviews: validated.reviews,
        rejectedCount: validated.reviews.filter((r) => !r.valid).length
      };
    }

    return {
      ok: true,
      reviews: validated.reviews
    };
  }

  // Real mode without provider reviewer: skip review, assume all valid
  // (In production, items will be reviewed by actual LLM provider)
  return {
    ok: true,
    reviews: buildMockReviewAllValid(items)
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

    // Run linguistic review on structurally valid items (both mock and real modes)
    const finalReviewResult = await runLinguisticReview(
      adapter,
      vetted.items,
      analysis.objective,
      mode
    );

    if (!finalReviewResult.ok) {
      if (finalReviewResult.errorCode) {
        // Transport error: fail immediately
        return {
          ok: false,
          errorCode: finalReviewResult.errorCode,
          diagnostics: [
            "provider review failed",
            finalReviewResult.details || "unknown error"
          ]
        };
      }
      // Review content rejection: fail (cannot retry in mock or after exhausting real attempts)
      return {
        ok: false,
        errorCode: ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
        diagnostics: [
          finalReviewResult.reason || "linguistic review rejected items",
          ...(Array.isArray(finalReviewResult.reviews) ? finalReviewResult.reviews.filter((r) => !r.valid).map((r) => `  ${r.id}: ${r.reason || "rejected"}`) : []),
          finalReviewResult.details ? `details: ${finalReviewResult.details}` : ""
        ]
      };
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
        ...vetted.diagnostics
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
