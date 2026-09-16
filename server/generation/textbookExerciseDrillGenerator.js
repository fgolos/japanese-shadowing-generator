"use strict";

const { buildTextbookExerciseDrillPrompt } = require("./textbookExerciseDrillPromptBuilder");
const {
  buildTextbookExerciseDrillEpisode,
  resolveItemProfile
} = require("./textbookExerciseDrillEpisodeBuilder");
const {
  validateTransformationDrillOutputShape,
  validateTransformationDrillItems,
  validateSourceBoundSections,
  validateSourceBoundDrillItems,
  assertSourceBoundIntegrity,
  assertEpisodeSourceTextPreserved
} = require("./transformationDrillStructuredValidator");
const {
  buildLinguisticReviewPrompt,
  buildMockReviewAllValid
} = require("./transformationDrillLinguisticReviewer");
const { createReviewRunner } = require("./itemReviewPipeline");
const { stripMarkdownFence } = require("./providerAdapter");
const { resolvePracticeLength } = require("./drillCoreProfiles");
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


// Create the transformation drill review runner using the shared pipeline
const transformationReviewRunner = createReviewRunner({
  reviewerMethod: "reviewTransformationDrill",
  promptBuilder: (context, items) => buildLinguisticReviewPrompt(context, items),
  requiredChecks: [
    "sourceFormCorrect",
    "targetFormCorrect",
    "tensePreserved",
    "polarityPreserved",
    "meaningPreserved",
    "naturalJapanese"
  ],
  maxReviewAttempts: 3,
  unavailableErrorCode: ERROR_CODES.TRANSFORMATION_REVIEWER_UNAVAILABLE,
  mockMaker: buildMockReviewAllValid,
  forbiddenReviewFields: [
    "sourcePromptJa",
    "answerJa",
    "englishMeaning"
  ]
});

async function runLinguisticReview(adapter, items, objective, mode) {
  return transformationReviewRunner(adapter, items, objective, mode);
}

/**
 * Resolve the transformation objective that governs a specific item, looked up
 * strictly through its sectionId. For a source-bound worksheet each section
 * carries its own objective, so an item must be judged against ITS section.
 * Returns null when no matching section objective exists — source-bound
 * generation must then fail closed rather than fall back to a global objective.
 */
function resolveSectionObjective(analysis, sectionId) {
  const sections = Array.isArray(analysis && analysis.sections) ? analysis.sections : [];
  const match = sections.find((section) => section && String(section.id) === String(sectionId));
  if (match && match.objective && typeof match.objective === "object") {
    return match.objective;
  }
  return null;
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

  async function generateSourceBound({ analysis, adapter, mode: runMode, source }) {
    // 0. Authoritative source-section contract. analysis.sections is the single
    //    source of truth for section identity + objectives; items bind to it via
    //    provenance.sectionId and a global 1-based sourceIndex. Validate this
    //    BEFORE building so structural defects fail closed instead of inventing
    //    fallbacks or silently dropping/reordering content.
    const sectionContract = validateSourceBoundSections(analysis);
    if (!sectionContract.ok) {
      return {
        ok: false,
        errorCode: ERROR_CODES.TEXTBOOK_SOURCE_BINDING_VIOLATION,
        diagnostics: sectionContract.diagnostics
      };
    }

    // 1. Take the analyzed source items exactly as extracted. Preserve every item,
    //    its id, its order, and its exact Japanese text. Fail closed if the
    //    analysis is structurally incomplete.
    const vetted = validateSourceBoundDrillItems(analysis.items);
    if (!vetted.ok) {
      return {
        ok: false,
        errorCode: ERROR_CODES.TEXTBOOK_SOURCE_BINDING_VIOLATION,
        diagnostics: vetted.diagnostics
      };
    }

    // 2. Section-aware linguistic review. Each item is judged against the
    //    objective of its OWN section (resolved through sectionId). For a
    //    uniform worksheet this is a single group judged against the global
    //    objective. The reviewer can accept or reject, but it can never rewrite
    //    or replace source content. Reviewer unavailability / transport errors
    //    fail closed; content rejection fails closed (we do NOT regenerate,
    //    because there is nothing to regenerate — the worksheet is the source of
    //    truth).
    const reviewGroups = new Map();
    for (const item of vetted.items) {
      const sectionId = item.sectionId;
      if (!reviewGroups.has(sectionId)) {
        reviewGroups.set(sectionId, []);
      }
      reviewGroups.get(sectionId).push(item);
    }

    const sectionPositions = new Map();
    (Array.isArray(analysis.sections) ? analysis.sections : []).forEach((section, i) => {
      if (section && typeof section.id === "string") {
        sectionPositions.set(section.id, i + 1);
      }
    });
    const itemPositions = new Map();
    vetted.items.forEach((vettedItem, i) => itemPositions.set(vettedItem.id, i + 1));
    const sectionPositionOf = (sectionId) => sectionPositions.get(sectionId) || 0;
    const itemPositionOf = (itemId) => itemPositions.get(itemId) || 0;

    const reviewDiagnostics = [];
    for (const [sectionId, groupItems] of reviewGroups) {
      const sectionObjective = resolveSectionObjective(analysis, sectionId);
      // Fail closed: source-bound generation must never substitute a global
      // objective when a section objective cannot be resolved. Public diagnostics
      // expose only a stable code and the declared numeric section position.
      if (!sectionObjective) {
        return {
          ok: false,
          errorCode: ERROR_CODES.TEXTBOOK_SOURCE_BINDING_VIOLATION,
          diagnostics: [`source_section_objective_unresolved_at_position=${sectionPositionOf(sectionId)}`]
        };
      }
      const reviewResult = await runLinguisticReview(adapter, groupItems, sectionObjective, runMode);
      if (!reviewResult.ok) {
        if (reviewResult.errorCode) {
          return {
            ok: false,
            errorCode: reviewResult.errorCode,
            diagnostics: [
              `source_section_review_error_at_position=${sectionPositionOf(sectionId)}`,
              ...(reviewResult.diagnostics || [])
            ]
          };
        }
        return {
          ok: false,
          errorCode: ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
          diagnostics: [
            `source_section_review_rejected_at_position=${sectionPositionOf(sectionId)}`,
            ...(Array.isArray(reviewResult.reviews)
              ? reviewResult.reviews
                .filter((r) => r && !r.valid)
                .map((r) => `source_item_review_rejected_at_position=${itemPositionOf(r && r.id)}`)
              : []),
            ...(reviewResult.diagnostics || [])
          ]
        };
      }
      reviewDiagnostics.push(`source_section_reviewed_at_position=${sectionPositionOf(sectionId)} items=${groupItems.length}`);
    }

    // 3. Defense-in-depth: prove the vetted items are byte-for-byte the analyzed
    //    source items (no invention/rewrite/omission/duplication/reorder).
    const integrity = assertSourceBoundIntegrity(vetted.items, analysis.items);
    if (!integrity.ok) {
      return {
        ok: false,
        errorCode: ERROR_CODES.TEXTBOOK_SOURCE_BINDING_VIOLATION,
        diagnostics: integrity.diagnostics
      };
    }

    let episode;
    try {
      episode = buildTextbookExerciseDrillEpisode({
        analysis,
        items: vetted.items,
        topic: source.topic,
        targetDurationSec: source.targetDurationSec,
        optionalInstruction: source.optionalInstruction,
        preferUserTopic: Boolean(source.preferUserTopic),
        sourceBound: true
      });
    } catch (error) {
      // Defense-in-depth: the builder fails closed on structurally unrepresentable
      // source layouts (e.g. non-contiguous repeated sections). Map the internal
      // error to a stable code via its `code` property; the original error.message
      // is never serialized or returned publicly.
      const buildCode = error && error.code === "TRANSFORMATION_SECTION_NON_CONTIGUOUS"
        ? `source_section_non_contiguous_at_position=${Number.isInteger(error && error.atPosition) ? error.atPosition : 0}`
        : "transformation_episode_build_failed";
      return {
        ok: false,
        errorCode: ERROR_CODES.TEXTBOOK_SOURCE_BINDING_VIOLATION,
        diagnostics: [buildCode]
      };
    }
    // 4. Post-build integrity: the rendered episode practice-step text must
    //    EXACTLY equal the analyzed source/answer text (no trimming, whitespace
    //    collapse, or other normalization). Fail closed on any drift.
    const episodeIntegrity = assertEpisodeSourceTextPreserved(episode, vetted.items);
    if (!episodeIntegrity.ok) {
      return {
        ok: false,
        errorCode: ERROR_CODES.TEXTBOOK_SOURCE_BINDING_VIOLATION,
        diagnostics: episodeIntegrity.diagnostics
      };
    }

    return {
      ok: true,
      episode,
      diagnostics: [
        "SOURCE_BOUND_TEXTBOOK_DRILL",
        `source_items=${vetted.items.length}`,
        ...reviewDiagnostics,
        ...vetted.diagnostics
      ]
    };
  }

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

    // Source-bound mode: the uploaded worksheet image determines exactly WHAT is
    // practised. The analyzed items are used verbatim — no second creative
    // generation call, no rewriting, no duration-based item scaling. Review may
    // validate but can never replace source content; any failure fails closed.
    if (source.sourceBound) {
      return generateSourceBound({ analysis, adapter, mode, source });
    }

    let candidateItems = Array.isArray(analysis.items) ? analysis.items : [];
    const requestedItemCount = Number(source.requiredItemCount);
    const requiredItemCount = Number.isInteger(requestedItemCount) && requestedItemCount > 0
      ? requestedItemCount
      : resolveItemProfile(resolvePracticeLength(source)).practice;
    const coverage = Array.isArray(source.transformationPatterns) && Number.isInteger(source.examplesPerPattern)
      ? {
        transformationPatterns: source.transformationPatterns,
        examplesPerPattern: source.examplesPerPattern
      }
      : null;

    if (mode !== "mock" && adapter && typeof adapter.generatePass1 === "function") {
      const prompt = buildTextbookExerciseDrillPrompt({
        analysis,
        optionalInstruction: source.optionalInstruction,
        requiredItemCount,
        transformationPatterns: coverage && coverage.transformationPatterns,
        examplesPerPattern: coverage && coverage.examplesPerPattern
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
          const raw = String(providerResult && providerResult.rawOutput || "");
          lastFailureDiagnostics = [
            `attempt ${attempt}: provider_drill_parse_error`,
            "provider drill output parse invalid",
            `provider_output_length=${raw.length}`
          ];
          continue;
        }

        try {
          const shape = validateTransformationDrillOutputShape(parsed);
          if (!shape.valid) {
            const raw = String(providerResult && providerResult.rawOutput || "");
            const primaryReason = String(shape.reason || "provider drill output shape invalid").trim();
            lastFailureDiagnostics = [
              `attempt ${attempt}: ${primaryReason}`,
              "provider drill output shape invalid",
              `provider_output_length=${raw.length}`
            ];
            continue;
          }

          const providerCandidateItems = shouldPreferAnalysisItems(shape.items, analysis.items)
            ? analysis.items
            : shape.items;
          const vettedProvider = validateTransformationDrillItems(providerCandidateItems, analysis, requiredItemCount, coverage);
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
          const raw = String(providerResult && providerResult.rawOutput || "");
          return {
            ok: false,
            errorCode: ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
            diagnostics: [
              "provider_drill_validation_error",
              "provider drill output validation failed",
              `provider_output_length=${raw.length}`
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

    const vetted = validateTransformationDrillItems(candidateItems, analysis, requiredItemCount, coverage);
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
