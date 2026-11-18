"use strict";

// Active Production Drill generator.
//
//   request -> content generator -> structural validation -> per-item linguistic
//   review -> bounded repair -> deterministic builder -> episode_v1
//
// Repair feedback is prose-free: the item position, the model's own rejected
// text, and a fixed code-authored hint per failed check. Reviewer prose never
// reaches a prompt, a diagnostic or a result. Public diagnostics are codes and
// item positions only.

const { buildActiveProductionDrillPrompt } = require("./activeProductionDrillPromptBuilder");
const {
  ACTIVE_PRODUCTION_REVIEW_CHECKS,
  ACTIVE_PRODUCTION_CHECK_REPAIR_HINTS,
  ACTIVE_PRODUCTION_REVIEW_FORBIDDEN_FIELDS,
  buildActiveProductionReviewPrompt,
  buildMockActiveProductionReviewAllValid
} = require("./activeProductionDrillReviewer");
const { validateProductionItems, buildMockItems } = require("./activeProductionDrillPolicy");
const { buildActiveProductionDrillEpisode } = require("./activeProductionDrillEpisodeBuilder");
const { createReviewRunner } = require("./itemReviewPipeline");
const { resolvePracticeLength, resolveDrillContentCount } = require("./drillCoreProfiles");
const { stripMarkdownFence } = require("./providerAdapter");
const { ERROR_CODES } = require("./constants");

const MAX_GENERATION_ATTEMPTS = 3;
const MAX_FEEDBACK_ITEMS = 6;
const MAX_QUOTED_LENGTH = 80;

// What to tell the model when a structural problem is found in its output.
const STRUCTURAL_REPAIR_HINTS = Object.freeze({
  item_malformed: "each item needs a russianCue string and a japaneseModel string",
  cue_empty: "the Russian cue is empty",
  cue_not_russian: "the cue must be written in Russian",
  cue_contains_japanese: "the cue must contain no Japanese",
  cue_contains_english: "the cue must be Russian only, with no English words or clauses",
  cue_is_instruction_or_hint: "the cue must state only a meaning or situation, with no grammar label, instruction or construction hint",
  cue_too_long: "the cue must be one or two short sentences",
  model_not_japanese: "the model must be a Japanese sentence",
  model_contains_other_script: "the model must use Japanese script only, with no romaji, readings or Russian",
  model_meta_language: "the model must be something a person would really say, not a comment about practice",
  model_too_long: "the model must be one natural sentence, two short clauses at most",
  duplicate_item: "every item needs its own situation and sentence"
});

function normalizeText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function quote(text) {
  return normalizeText(text).replace(/["\u201C\u201D]/g, "'").slice(0, MAX_QUOTED_LENGTH);
}

function itemPosition(id) {
  const match = /^ap-item-(\d+)$/.exec(String(id || ""));
  return match ? Number(match[1]) : null;
}

function failingChecks(review) {
  const checks = review && review.checks && typeof review.checks === "object" ? review.checks : {};
  return ACTIVE_PRODUCTION_REVIEW_CHECKS.filter((name) => checks[name] === false);
}

function rejectedReviews(reviews) {
  return (Array.isArray(reviews) ? reviews : []).filter((review) => review && review.valid === false);
}

function createActiveProductionDrillGenerator(env, options) {
  const settings = options && typeof options === "object" ? options : {};
  const mode = String((env && env.GENERATION_MODE) || "mock").toLowerCase();
  const adapter = settings.adapter || null;

  const reviewRunner = settings.reviewRunner || createReviewRunner({
    reviewerMethod: "reviewActiveProductionDrill",
    promptBuilder: buildActiveProductionReviewPrompt,
    requiredChecks: ACTIVE_PRODUCTION_REVIEW_CHECKS,
    perItemStrictChecks: () => ACTIVE_PRODUCTION_REVIEW_CHECKS,
    maxReviewAttempts: 3,
    unavailableErrorCode: ERROR_CODES.ACTIVE_PRODUCTION_DRILL_REVIEWER_UNAVAILABLE,
    mockMaker: buildMockActiveProductionReviewAllValid,
    forbiddenReviewFields: ACTIVE_PRODUCTION_REVIEW_FORBIDDEN_FIELDS
  });

  function parseItems(rawOutput) {
    if (!rawOutput) {
      return { ok: false, code: "output_empty" };
    }
    let parsed;
    try {
      parsed = JSON.parse(stripMarkdownFence(rawOutput));
    } catch (_error) {
      return { ok: false, code: "output_not_json" };
    }
    if (!parsed || !Array.isArray(parsed.items)) {
      return { ok: false, code: "output_has_no_items" };
    }
    return {
      ok: true,
      items: parsed.items.map((item) => ({
        russianCue: item && typeof item.russianCue === "string" ? item.russianCue.trim() : undefined,
        japaneseModel: item && typeof item.japaneseModel === "string" ? item.japaneseModel.trim() : undefined
      }))
    };
  }

  function structuralFeedback(diagnostics, count) {
    const lines = [];
    for (const entry of diagnostics) {
      const match = /^item_(\d+)=(.+)$/.exec(entry);
      if (match) {
        lines.push(`item ${match[1]}: ${STRUCTURAL_REPAIR_HINTS[match[2]] || match[2]}`);
      } else if (entry === "item_count_mismatch") {
        lines.push(`write exactly ${count} items`);
      } else {
        lines.push("the previous output was not the required JSON shape");
      }
    }
    return lines.slice(0, MAX_FEEDBACK_ITEMS);
  }

  function reviewFeedback(reviews, items) {
    return rejectedReviews(reviews).slice(0, MAX_FEEDBACK_ITEMS).map((review) => {
      const position = itemPosition(review.id);
      const item = position === null ? null : items[position - 1];
      const label = position === null ? "item" : `item ${position}`;
      const quoted = item ? ` (cue "${quote(item.russianCue)}", model "${quote(item.japaneseModel)}")` : "";
      const described = failingChecks(review).map((name) => `${name} (${ACTIVE_PRODUCTION_CHECK_REPAIR_HINTS[name]})`);
      return `${label}${quoted}${described.length > 0 ? `: ${described.join("; ")}` : ""}`;
    });
  }

  function describeRejected(reviews, attempt) {
    return rejectedReviews(reviews).map((review) => {
      const position = itemPosition(review.id);
      return `attempt_${attempt}_rejected_item_${position === null ? "unknown" : position}=${failingChecks(review).join("+") || "none"}`;
    });
  }

  function failure(errorCode, stage, diagnostics) {
    return { ok: false, errorCode, stage, diagnostics };
  }

  async function generate(input) {
    const source = input && typeof input === "object" ? input : {};
    const practiceLength = resolvePracticeLength(source);
    const count = resolveDrillContentCount("activeProduction", practiceLength);
    const learnerBoundaryText = normalizeText(source.learnerBoundaryText)
      || (normalizeText(source.learnerLevel) ? `Learner level: ${normalizeText(source.learnerLevel)}` : "");
    const request = {
      topic: normalizeText(source.topic),
      grammarFocus: normalizeText(source.grammarFocus),
      learnerBoundaryText,
      bannedConcepts: Array.isArray(source.bannedConcepts) ? source.bannedConcepts : [],
      requestedCount: count
    };

    if (mode !== "mock" && (!adapter || typeof adapter.generateActiveProductionDrill !== "function")) {
      return failure(ERROR_CODES.ACTIVE_PRODUCTION_DRILL_GENERATION_INVALID, "active_production_generation", ["provider_unavailable"]);
    }

    const attempts = mode === "mock" ? 1 : MAX_GENERATION_ATTEMPTS;
    let feedback = [];
    let lastDiagnostics = [];

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      let rawOutput;
      if (mode === "mock") {
        rawOutput = JSON.stringify({ items: buildMockItems(count) });
      } else {
        try {
          const result = await adapter.generateActiveProductionDrill({
            prompt: buildActiveProductionDrillPrompt({ ...request, rejectionFeedback: feedback }),
            input: request
          });
          rawOutput = result && result.rawOutput ? String(result.rawOutput) : null;
        } catch (error) {
          return failure((error && error.code) || ERROR_CODES.PROVIDER_ERROR, "active_production_generation", [
            `attempt_${attempt}_provider_error`
          ]);
        }
      }

      const parsed = parseItems(rawOutput);
      const validation = parsed.ok ? validateProductionItems(parsed.items, count) : null;
      if (!parsed.ok || !validation.valid) {
        const codes = parsed.ok ? validation.diagnostics : [parsed.code];
        lastDiagnostics = codes.map((code) => `attempt_${attempt}_structural_${code}`);
        feedback = structuralFeedback(codes, count);
        continue;
      }

      const reviewItems = parsed.items.map((item, index) => ({
        id: `ap-item-${index + 1}`,
        russianCue: item.russianCue,
        japaneseModel: item.japaneseModel
      }));
      const reviewResult = await reviewRunner(adapter, reviewItems, {
        grammarFocus: request.grammarFocus,
        learnerBoundaryText: request.learnerBoundaryText,
        bannedConcepts: request.bannedConcepts,
        practiceLength
      }, mode);

      if (reviewResult.ok) {
        const episode = buildActiveProductionDrillEpisode({
          items: parsed.items,
          title: source.title,
          topic: request.topic,
          grammarFocus: request.grammarFocus,
          learnerBoundaryText: request.learnerBoundaryText,
          bannedConcepts: request.bannedConcepts
        });
        return {
          ok: true,
          episode,
          items: parsed.items,
          diagnostics: [`active_production_attempts=${attempt}`, ...(reviewResult.diagnostics || [])],
          warnings: []
        };
      }

      // Reviewer unavailable or transport failure: fail closed, never accept
      // unreviewed content.
      if (reviewResult.errorCode) {
        return failure(reviewResult.errorCode, "active_production_review", reviewResult.diagnostics || [reviewResult.errorCode]);
      }
      // A malformed review is not a content verdict: stop instead of regenerating.
      if (!Array.isArray(reviewResult.reviews)) {
        return failure(ERROR_CODES.ACTIVE_PRODUCTION_DRILL_REVIEW_INVALID, "active_production_review", [
          `attempt_${attempt}_review_invalid`
        ]);
      }

      feedback = reviewFeedback(reviewResult.reviews, parsed.items);
      lastDiagnostics = [
        `attempt_${attempt}_review_rejected`,
        `rejected_item_count=${rejectedReviews(reviewResult.reviews).length}`,
        ...describeRejected(reviewResult.reviews, attempt)
      ];
      if (attempt >= attempts) {
        return failure(ERROR_CODES.ACTIVE_PRODUCTION_DRILL_REVIEW_REJECTED, "active_production_review", [
          `review_rejected_after_${attempts}_attempts`,
          ...lastDiagnostics
        ]);
      }
    }

    return failure(ERROR_CODES.ACTIVE_PRODUCTION_DRILL_GENERATION_INVALID, "active_production_generation", [
      `generation_failed_after_${attempts}_attempts`,
      ...lastDiagnostics
    ]);
  }

  return { generate };
}

module.exports = { createActiveProductionDrillGenerator };
