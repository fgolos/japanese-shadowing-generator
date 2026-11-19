"use strict";

// Active Production Drill generator.
//
//   request -> content generator -> structural validation -> per-item linguistic
//   review -> bounded targeted repair -> deterministic builder -> episode_v1
//
// Repair is targeted. The first attempt writes the whole set. Once a complete
// candidate exists, every later attempt replaces ONLY the items that failed
// (structurally or in review) and keeps the rest exactly as they were. The full
// updated set is then validated and reviewed again, because duplicate judgements
// and the overall mix depend on context; an item that was accepted before can
// still be rejected, and then it is replaced as well. A full set is requested
// again only when there is no usable candidate (no parseable output, or the wrong
// number of items) or when every item has failed.
//
// The budget never grows: at most MAX_GENERATION_ATTEMPTS provider generation
// calls, targeted or not. A targeted response that cannot be used (malformed, wrong
// positions) consumes an attempt and the next attempt is targeted at the same
// positions again; it never silently regenerates the accepted items.
//
// Repair feedback is prose-free: the item position, the rejected text, and a fixed
// code-authored hint per failed check. Reviewer prose never reaches a prompt, a
// public diagnostic or a result; it is recorded only in the opt-in local trace
// (activeProductionTrace.js). Public diagnostics are codes and item positions only.

const {
  buildActiveProductionDrillPrompt,
  buildActiveProductionRepairPrompt
} = require("./activeProductionDrillPromptBuilder");
const {
  ACTIVE_PRODUCTION_REVIEW_CHECKS,
  MIXED_REVIEW_ATTRIBUTION_CHECK,
  ACTIVE_PRODUCTION_CHECK_REPAIR_HINTS,
  ACTIVE_PRODUCTION_REVIEW_FORBIDDEN_FIELDS,
  resolveActiveProductionReviewChecks,
  buildActiveProductionReviewPrompt,
  buildMockActiveProductionReviewAllValid
} = require("./activeProductionDrillReviewer");
const { validateProductionItems, buildMockItems } = require("./activeProductionDrillPolicy");
const { buildActiveProductionDrillEpisode } = require("./activeProductionDrillEpisodeBuilder");
const { createActiveProductionTrace, capReviewerExplanation } = require("./activeProductionTrace");
const { createReviewRunner } = require("./itemReviewPipeline");
const { resolvePracticeLength, resolveDrillContentCount } = require("./drillCoreProfiles");
const { stripMarkdownFence } = require("./providerAdapter");
const { ERROR_CODES } = require("./constants");
const {
  resolveMixedReviewSelection,
  buildMixedReviewAllocation,
  validateMixedAttribution,
  verifyMixedCoverage,
  describeMixedReviewResult,
  describeSlotTarget
} = require("./mixedReviewPlan");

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
  model_contains_other_script: "the model must use Japanese script only, with no romaji, readings, brackets or Russian",
  model_meta_language: "the model must be something a person would really say, not a comment about practice",
  model_too_long: "the model must be one natural sentence, two short clauses at most",
  duplicate_item: "every item needs its own situation and sentence",
  topic_missing: "give the topicId of this position, copied exactly from the assigned targets",
  topic_mismatch: "copy the topicId assigned to this position exactly, and write the item about that target construction"
});

// Problems with a targeted response itself (not with the content of an item).
const RESPONSE_REPAIR_HINTS = Object.freeze({
  output_empty: "the previous response was empty",
  output_not_json: "the previous response was not valid JSON",
  output_has_no_items: "the previous response must be {\"items\":[...]}",
  output_has_no_replacements: "the previous response must be {\"replacements\":[...]}",
  replacement_malformed: "each replacement needs an integer position, a russianCue string and a japaneseModel string",
  replacement_duplicate_position: "give exactly one replacement per position",
  replacement_unexpected_position: "replace only the listed positions and no others",
  replacement_missing_position: "give a replacement for every listed position"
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
  return [...ACTIVE_PRODUCTION_REVIEW_CHECKS, MIXED_REVIEW_ATTRIBUTION_CHECK].filter((name) => checks[name] === false);
}

function rejectedReviews(reviews) {
  return (Array.isArray(reviews) ? reviews : []).filter((review) => review && review.valid === false);
}

function sortedUnique(positions) {
  return Array.from(new Set(positions)).sort((a, b) => a - b);
}

function createActiveProductionDrillGenerator(env, options) {
  const settings = options && typeof options === "object" ? options : {};
  const mode = String((env && env.GENERATION_MODE) || "mock").toLowerCase();
  const adapter = settings.adapter || null;
  // Default-off local diagnostic trace (ACTIVE_PRODUCTION_TRACE=1).
  const trace = settings.trace || createActiveProductionTrace({ env });

  const reviewRunner = settings.reviewRunner || createReviewRunner({
    reviewerMethod: "reviewActiveProductionDrill",
    promptBuilder: buildActiveProductionReviewPrompt,
    // A Mixed Review adds the attribution check; the closed set follows the context.
    requiredChecks: resolveActiveProductionReviewChecks,
    perItemStrictChecks: (_item, _index, context) => resolveActiveProductionReviewChecks(context),
    maxReviewAttempts: 3,
    unavailableErrorCode: ERROR_CODES.ACTIVE_PRODUCTION_DRILL_REVIEWER_UNAVAILABLE,
    mockMaker: buildMockActiveProductionReviewAllValid,
    forbiddenReviewFields: ACTIVE_PRODUCTION_REVIEW_FORBIDDEN_FIELDS
  });
  // Mixed Review: the source of the random order and topic sampling (tests inject one).
  const random = typeof settings.random === "function" ? settings.random : Math.random;
  const catalog = settings.catalog || null;

  function parseJson(rawOutput) {
    if (!rawOutput) {
      return { ok: false, code: "output_empty" };
    }
    try {
      return { ok: true, value: JSON.parse(stripMarkdownFence(rawOutput)) };
    } catch (_error) {
      return { ok: false, code: "output_not_json" };
    }
  }

  function toItem(entry) {
    return {
      russianCue: entry && typeof entry.russianCue === "string" ? entry.russianCue.trim() : undefined,
      japaneseModel: entry && typeof entry.japaneseModel === "string" ? entry.japaneseModel.trim() : undefined,
      ...(entry && typeof entry.topicId === "string" ? { topicId: entry.topicId.trim() } : {})
    };
  }

  function parseItems(rawOutput) {
    const parsed = parseJson(rawOutput);
    if (!parsed.ok) {
      return parsed;
    }
    if (!parsed.value || !Array.isArray(parsed.value.items)) {
      return { ok: false, code: "output_has_no_items" };
    }
    return { ok: true, items: parsed.value.items.map(toItem) };
  }

  // The response must replace exactly the requested positions, once each.
  function parseReplacements(rawOutput, positions) {
    const parsed = parseJson(rawOutput);
    if (!parsed.ok) {
      return parsed;
    }
    if (!parsed.value || !Array.isArray(parsed.value.replacements)) {
      return { ok: false, code: "output_has_no_replacements" };
    }
    const wanted = new Set(positions);
    const byPosition = new Map();
    for (const entry of parsed.value.replacements) {
      if (!entry || !Number.isInteger(entry.position)
        || typeof entry.russianCue !== "string" || typeof entry.japaneseModel !== "string") {
        return { ok: false, code: "replacement_malformed" };
      }
      if (byPosition.has(entry.position)) {
        return { ok: false, code: "replacement_duplicate_position" };
      }
      if (!wanted.has(entry.position)) {
        return { ok: false, code: "replacement_unexpected_position" };
      }
      byPosition.set(entry.position, toItem(entry));
    }
    if (byPosition.size !== wanted.size) {
      return { ok: false, code: "replacement_missing_position" };
    }
    return { ok: true, replacements: byPosition };
  }

  function structuralFeedback(codes, count) {
    const lines = [];
    for (const entry of codes) {
      const match = /^item_(\d+)=(.+)$/.exec(entry);
      if (match) {
        lines.push(`item ${match[1]}: ${STRUCTURAL_REPAIR_HINTS[match[2]] || match[2]}`);
      } else if (entry === "item_count_mismatch") {
        lines.push(`write exactly ${count} items`);
      } else if (RESPONSE_REPAIR_HINTS[entry]) {
        lines.push(RESPONSE_REPAIR_HINTS[entry]);
      } else {
        lines.push("the previous output was not the required JSON shape");
      }
    }
    return lines.slice(0, MAX_FEEDBACK_ITEMS);
  }

  // The targeted prompt already lists every item, so it does not quote them again.
  function reviewFeedback(reviews, items, quoteItems) {
    return rejectedReviews(reviews).slice(0, MAX_FEEDBACK_ITEMS).map((review) => {
      const position = itemPosition(review.id);
      const item = position === null ? null : items[position - 1];
      const label = position === null ? "item" : `item ${position}`;
      const quoted = quoteItems && item
        ? ` (cue "${quote(item.russianCue)}", model "${quote(item.japaneseModel)}")`
        : "";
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

  function summarizeReviews(reviews) {
    return (Array.isArray(reviews) ? reviews : []).map((review) => ({
      position: itemPosition(review && review.id),
      valid: Boolean(review && review.valid),
      failedChecks: failingChecks(review),
      checks: review && review.checks ? review.checks : {},
      reviewerExplanation: review && review.valid === false ? capReviewerExplanation(review.reason) : null
    }));
  }

  // The item to replace for one structural problem. A duplicate is blamed on the
  // item that was just replaced, not on the accepted item it collides with.
  function blamedPosition(problem, replacedSet) {
    if (replacedSet.has(problem.position)) {
      return problem.position;
    }
    return problem.duplicateOf && replacedSet.has(problem.duplicateOf) ? problem.duplicateOf : problem.position;
  }

  // Feedback for per-item structural problems, worded about the item that will be
  // replaced (a duplicate names the other item it repeats).
  function problemFeedback(problems, replacedSet) {
    const lines = [];
    for (const problem of problems) {
      const blamed = blamedPosition(problem, replacedSet);
      if (problem.code === "duplicate_item" && problem.duplicateOf) {
        const other = blamed === problem.position ? problem.duplicateOf : problem.position;
        lines.push(`item ${blamed} repeats item ${other}: ${STRUCTURAL_REPAIR_HINTS.duplicate_item}`);
      } else {
        lines.push(`item ${blamed}: ${STRUCTURAL_REPAIR_HINTS[problem.code] || problem.code}`);
      }
    }
    return Array.from(new Set(lines)).slice(0, MAX_FEEDBACK_ITEMS);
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
    const attempts = mode === "mock" ? 1 : MAX_GENERATION_ATTEMPTS;

    // Mixed Review: an explicit, validated intent made of catalog topic ids. The code
    // plans which construction each position is about and in which order; the plan
    // is fixed for the whole request, so repairs keep the quota.
    let mixed = null;
    let mixedProblem = null;
    if (source.mixedReview) {
      const resolution = resolveMixedReviewSelection(source.mixedReview, catalog || undefined);
      if (resolution.ok) {
        mixed = {
          selection: resolution.selection,
          allocation: buildMixedReviewAllocation(resolution.selection, count, { random })
        };
      } else {
        mixedProblem = resolution.message;
      }
    }

    const traceRun = trace.start({
      ...request,
      generationAttempts: attempts,
      ...(mixed
        ? {
          mixedReview: {
            currentLesson: mixed.selection.currentLesson,
            quota: `${mixed.allocation.currentCount}/${mixed.allocation.reviewCount}`,
            reviewTopicsNotSampled: mixed.allocation.reviewOmittedIds,
            slots: mixed.allocation.slots.map((slot) => ({ position: slot.position, group: slot.group, topicId: slot.topicId }))
          }
        }
        : {})
    });
    // Every way out goes through here so the trace always ends with the outcome
    // and the same public diagnostics a failed request returns.
    function finish(result, attempt) {
      traceRun.finish({
        ok: result.ok === true,
        attempt: attempt || null,
        errorCode: result.errorCode || null,
        diagnostics: result.ok === true ? [] : result.diagnostics || []
      });
      return result;
    }

    if (mixedProblem) {
      return finish(failure(ERROR_CODES.ACTIVE_PRODUCTION_DRILL_GENERATION_INVALID, "active_production_mixed_review", ["mixed_review_invalid"]));
    }

    if (mode !== "mock" && (!adapter || typeof adapter.generateActiveProductionDrill !== "function")) {
      return finish(failure(ERROR_CODES.ACTIVE_PRODUCTION_DRILL_GENERATION_INVALID, "active_production_generation", ["provider_unavailable"]));
    }

    // Structure of a complete candidate. In a Mixed Review the model's attribution
    // (the topicId of every position) is part of the structure.
    function validateCandidate(candidate) {
      const base = validateProductionItems(candidate, count);
      if (!mixed || candidate.length !== count) {
        return base;
      }
      const attribution = validateMixedAttribution(candidate, mixed.allocation);
      if (attribution.length === 0) {
        return base;
      }
      const problems = [...base.problems, ...attribution];
      return {
        valid: false,
        errorCode: base.errorCode || "ACTIVE_PRODUCTION_DRILL_INVALID_ITEM",
        diagnostics: problems.map((problem) => `item_${problem.position}=${problem.code}`),
        problems
      };
    }

    let current = null; // the latest complete candidate (count items) once one exists
    let pending = []; // positions that must be replaced before the set is reviewed again
    let feedback = [];
    let lastDiagnostics = [];
    let targetedAttempts = 0;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const targeted = current !== null && pending.length > 0 && pending.length < count;
      const replacedPositions = targeted ? pending.slice() : [];
      const replacedSet = new Set(replacedPositions);
      const event = {
        attempt,
        kind: targeted ? "targeted" : "full",
        replacedPositions,
        feedbackInPrompt: feedback.slice()
      };

      let rawOutput;
      if (mode === "mock") {
        rawOutput = JSON.stringify({
          items: buildMockItems(count).map((item, index) => (mixed
            ? { topicId: mixed.allocation.slots[index].topicId, ...item }
            : item))
        });
      } else {
        const prompt = targeted
          ? buildActiveProductionRepairPrompt({ ...request, mixed, items: current, replacePositions: replacedPositions, rejectionFeedback: feedback })
          : buildActiveProductionDrillPrompt({ ...request, mixed, rejectionFeedback: feedback });
        try {
          const result = await adapter.generateActiveProductionDrill({
            prompt,
            input: {
              ...request,
              kind: event.kind,
              replacePositions: replacedPositions,
              ...(mixed ? { slots: mixed.allocation.slots.map((slot) => ({ ...slot })) } : {})
            }
          });
          rawOutput = result && result.rawOutput ? String(result.rawOutput) : null;
        } catch (error) {
          event.response = { status: "provider_error" };
          traceRun.record("attempt", event);
          return finish(failure((error && error.code) || ERROR_CODES.PROVIDER_ERROR, "active_production_generation", [
            `attempt_${attempt}_provider_error`
          ]), attempt);
        }
      }
      if (targeted) {
        targetedAttempts += 1;
      }

      // 1. Turn the response into a complete candidate set.
      const parsed = targeted ? parseReplacements(rawOutput, replacedPositions) : parseItems(rawOutput);
      if (!parsed.ok) {
        // A targeted response that cannot be used leaves the candidate and the
        // positions as they were: the next attempt is targeted again.
        event.response = { status: "invalid", problem: parsed.code };
        // Keep the per-item reasons the next targeted attempt still needs.
        const responseHint = structuralFeedback([parsed.code], count);
        feedback = targeted ? Array.from(new Set([...feedback, ...responseHint])) : responseHint;
        event.feedbackForNextAttempt = feedback;
        traceRun.record("attempt", event);
        lastDiagnostics = [`attempt_${attempt}_structural_${parsed.code}`];
        continue;
      }
      event.response = { status: "ok" };
      const candidate = targeted
        ? current.map((item, index) => parsed.replacements.get(index + 1) || item)
        : parsed.items;

      // 2. Structure of the whole candidate (including the attribution in a Mixed Review).
      const validation = validateCandidate(candidate);
      event.candidate = candidate.map((item, index) => ({
        position: index + 1,
        origin: targeted ? (replacedSet.has(index + 1) ? "replacement" : "kept") : "generated",
        ...(mixed ? { assignedTopicId: mixed.allocation.slots[index].topicId, topicId: item.topicId || null } : {}),
        russianCue: item.russianCue,
        japaneseModel: item.japaneseModel
      }));
      if (!validation.valid) {
        event.structural = { status: "invalid", codes: validation.diagnostics };
        if (validation.problems.length > 0) {
          // The set has the right size: keep it and repair only the bad items.
          current = candidate;
          pending = sortedUnique(validation.problems.map((problem) => blamedPosition(problem, replacedSet)));
          feedback = problemFeedback(validation.problems, replacedSet);
        } else {
          current = null;
          pending = [];
          feedback = structuralFeedback(validation.diagnostics, count);
        }
        event.feedbackForNextAttempt = feedback;
        traceRun.record("attempt", event);
        lastDiagnostics = validation.diagnostics.map((code) => `attempt_${attempt}_structural_${code}`);
        continue;
      }
      event.structural = { status: "ok", codes: [] };
      current = candidate;

      // 3. Linguistic review of the complete set. In a Mixed Review every item is shown
      // with the construction its position was assigned, and the reviewer must confirm
      // the sentence really demonstrates it.
      const reviewItems = candidate.map((item, index) => ({
        id: `ap-item-${index + 1}`,
        russianCue: item.russianCue,
        japaneseModel: item.japaneseModel,
        ...(mixed ? { assignedTarget: describeSlotTarget(mixed.selection, mixed.allocation.slots[index]) } : {})
      }));
      const reviewResult = await reviewRunner(adapter, reviewItems, {
        grammarFocus: request.grammarFocus,
        learnerBoundaryText: request.learnerBoundaryText,
        bannedConcepts: request.bannedConcepts,
        practiceLength,
        ...(mixed ? { mixedReview: true } : {})
      }, mode);

      if (reviewResult.ok) {
        // Last line of defence: recount the accepted set by its attributed topics.
        // The plan makes this hold by construction; a failure here is a bug or a
        // tampered review, and the set is never delivered.
        const coverage = mixed ? verifyMixedCoverage(candidate, mixed.allocation, mixed.selection) : { ok: true, diagnostics: [] };
        if (!coverage.ok) {
          event.review = { status: "coverage_invalid", diagnostics: coverage.diagnostics, items: summarizeReviews(reviewResult.reviews) };
          traceRun.record("attempt", event);
          return finish(failure(ERROR_CODES.ACTIVE_PRODUCTION_DRILL_GENERATION_INVALID, "active_production_mixed_review", coverage.diagnostics), attempt);
        }
        event.review = { status: "accepted", diagnostics: reviewResult.diagnostics || [], items: summarizeReviews(reviewResult.reviews) };
        traceRun.record("attempt", event);
        const episode = buildActiveProductionDrillEpisode({
          items: candidate,
          title: source.title,
          topic: request.topic,
          grammarFocus: request.grammarFocus,
          learnerBoundaryText: request.learnerBoundaryText,
          bannedConcepts: request.bannedConcepts
        });
        return finish({
          ok: true,
          episode,
          items: candidate,
          diagnostics: [
            `active_production_attempts=${attempt}`,
            ...(targetedAttempts > 0 ? [`active_production_targeted_repairs=${targetedAttempts}`] : []),
            ...(mixed ? describeMixedReviewResult(candidate, mixed.allocation, mixed.selection) : []),
            ...(reviewResult.diagnostics || [])
          ],
          warnings: []
        }, attempt);
      }

      // Reviewer unavailable or transport failure: fail closed, never accept
      // unreviewed content.
      if (reviewResult.errorCode) {
        event.review = { status: "unavailable", diagnostics: reviewResult.diagnostics || [] };
        traceRun.record("attempt", event);
        return finish(failure(reviewResult.errorCode, "active_production_review", reviewResult.diagnostics || [reviewResult.errorCode]), attempt);
      }
      // A malformed review is not a content verdict: stop instead of regenerating.
      if (!Array.isArray(reviewResult.reviews)) {
        event.review = {
          status: "malformed",
          diagnostics: reviewResult.diagnostics || [],
          problem: typeof reviewResult.details === "string" ? reviewResult.details : null
        };
        traceRun.record("attempt", event);
        return finish(failure(ERROR_CODES.ACTIVE_PRODUCTION_DRILL_REVIEW_INVALID, "active_production_review", [
          `attempt_${attempt}_review_invalid`
        ]), attempt);
      }

      // Content rejection: replace just the rejected items next time.
      const rejected = rejectedReviews(reviewResult.reviews);
      pending = sortedUnique(rejected.map((review) => itemPosition(review.id)).filter((position) => position !== null));
      const nextIsTargeted = pending.length > 0 && pending.length < count;
      feedback = reviewFeedback(reviewResult.reviews, candidate, !nextIsTargeted);
      event.review = { status: "rejected", diagnostics: reviewResult.diagnostics || [], items: summarizeReviews(reviewResult.reviews) };
      event.feedbackForNextAttempt = feedback;
      traceRun.record("attempt", event);
      lastDiagnostics = [
        `attempt_${attempt}_review_rejected`,
        `rejected_item_count=${rejected.length}`,
        ...describeRejected(reviewResult.reviews, attempt)
      ];
      if (attempt >= attempts) {
        return finish(failure(ERROR_CODES.ACTIVE_PRODUCTION_DRILL_REVIEW_REJECTED, "active_production_review", [
          `review_rejected_after_${attempts}_attempts`,
          ...lastDiagnostics
        ]), attempt);
      }
    }

    // Out of attempts on a structural problem or an unusable response.
    return finish(failure(ERROR_CODES.ACTIVE_PRODUCTION_DRILL_GENERATION_INVALID, "active_production_generation", [
      `generation_failed_after_${attempts}_attempts`,
      ...lastDiagnostics
    ]), attempts);
  }

  return { generate };
}

module.exports = { createActiveProductionDrillGenerator };
