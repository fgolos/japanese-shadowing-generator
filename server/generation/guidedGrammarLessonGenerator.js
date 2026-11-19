"use strict";

// Guided grammar lesson generator.
//
// Orchestrates the full semantic pipeline for one runtime request:
//
//   guided_grammar_request_v1
//     -> grammar analyzer        -> grammar_profile_v1
//     -> constrained generator   -> guided_grammar_lesson_content_v1
//     -> semantic reviewer       -> bounded correction path
//     -> deterministic builder   -> episode_v1
//
// Every intermediate artifact is validated and returned so it can be inspected
// and replayed in tests without calling a provider. With GUIDED_GRAMMAR_TRACE
// enabled, the same artifacts are also written to a local trace file (see
// guidedGrammarTrace.js), so a rejected lesson can be explained afterwards
// without paying for the request again.

const { createGuidedGrammarAnalyzer } = require("./guidedGrammarAnalyzer");
const { createGuidedGrammarContentGenerator } = require("./guidedGrammarContentGenerator");
const { createGuidedGrammarSemanticReviewer } = require("./guidedGrammarSemanticReviewer");
const { createGuidedGrammarTrace } = require("./guidedGrammarTrace");
const { buildGuidedGrammarLessonEpisode } = require("./guidedGrammarLessonEpisodeBuilder");
const { resolveGuidedGrammarLessonBudget } = require("./guidedGrammarLessonPolicy");
const { listTargetIds } = require("./guidedGrammarProfileContract");
const { resolvePracticeLength } = require("./drillCoreProfiles");

const GUIDED_GRAMMAR_LESSON_ERROR_CODE = "GUIDED_GRAMMAR_LESSON_GENERATION_INVALID";
// Bounded correction path. The reviewer surfaces defects incrementally: a real
// six-target lesson has dozens of items and each pass reports only some of the
// small Russian/Japanese mismatches. Every round after the first repairs the
// flagged items of the previous attempt, so two repair rounds are allowed. The
// pipeline never loops indefinitely and never swaps the requested topic.
const MAX_REVIEW_ROUNDS = 3;
// The analysis is semantically reviewed against the ORIGINAL request before any
// content is generated, so a profile that replaced the requested grammar is
// rejected without wasting a content generation round.
const MAX_ANALYSIS_ROUNDS = 2;

function normalizeText(value) {
  return String(value || "").trim();
}

// What a trace keeps of a review: the verdict and the item-level objections.
function summarizeReview(review) {
  return {
    valid: review.valid === true,
    failedChecks: review.failedChecks || [],
    unexplainedChecks: review.unexplainedChecks || [],
    issues: review.issues || [],
    corrections: review.corrections || []
  };
}

// The lesson content as the model wrote it. The profile is runtime-owned and is
// recorded once, with the analysis.
function withoutProfile(content) {
  if (!content || typeof content !== "object") {
    return null;
  }
  const { grammarProfile: _grammarProfile, ...lesson } = content;
  return lesson;
}

function createGuidedGrammarLessonGenerator(env, options) {
  const mode = String(((env && env.GENERATION_MODE) || "mock")).toLowerCase();
  const settings = options && typeof options === "object" ? options : {};
  const adapter = settings.adapter || null;

  const analyzer = settings.analyzer || createGuidedGrammarAnalyzer({ adapter, mode });
  const contentGenerator = settings.contentGenerator || createGuidedGrammarContentGenerator({ adapter, mode });
  const reviewer = settings.reviewer || createGuidedGrammarSemanticReviewer({ adapter, mode });
  const trace = settings.trace || createGuidedGrammarTrace({ env });

  async function generate(input) {
    const source = input && typeof input === "object" ? input : {};
    const grammarFocus = normalizeText(source.grammarFocus) || normalizeText(source.topic);
    if (!grammarFocus) {
      return {
        ok: false,
        errorCode: GUIDED_GRAMMAR_LESSON_ERROR_CODE,
        diagnostics: ["guided_grammar_focus_missing"]
      };
    }

    const practiceLength = resolvePracticeLength(source);
    // A scope the learner stated is authoritative and replaces the level. It travels
    // in the learner boundary, which the analyzer, content generator and reviewers
    // already receive, labelled so no other level is assumed or inferred.
    const learnerScope = normalizeText(source.learnerScope);
    const learnerBoundaryText = [
      learnerScope
        ? `Learner's stated course scope (authoritative, no other level applies and none may be inferred): ${learnerScope}`
        : "",
      normalizeText(source.learnerBoundaryText)
    ].filter(Boolean).join("\n");
    const request = {
      grammarFocus,
      learnerLevel: learnerScope ? "" : normalizeText(source.learnerLevel),
      ...(learnerScope ? { learnerScope } : {}),
      learnerBoundaryText,
      sourceMaterial: normalizeText(source.sourceMaterial),
      practiceLength
    };

    const run = trace.start(request);

    // Every way out of the pipeline goes through here so the trace always ends
    // with the outcome and the same public diagnostics a failed request returns.
    function finish(result) {
      run.finish({
        ok: result.ok === true,
        stage: result.stage || null,
        errorCode: result.errorCode || null,
        diagnostics: result.ok === true ? [] : result.diagnostics || []
      });
      return result;
    }

    let analysis = null;
    let analysisDiagnostics = [];
    let analysisCorrections = [];

    for (let round = 1; round <= MAX_ANALYSIS_ROUNDS; round += 1) {
      const attempt = await analyzer.analyze({ ...request, corrections: analysisCorrections });
      if (!attempt.ok) {
        run.record("analysis_round", { round, attempts: attempt.attemptLog || [] });
        return finish({
          ok: false,
          errorCode: attempt.errorCode || GUIDED_GRAMMAR_LESSON_ERROR_CODE,
          stage: "guided_grammar_analysis",
          diagnostics: analysisDiagnostics.concat(attempt.diagnostics || [])
        });
      }

      const profileReview = await reviewer.reviewProfile({ request, profile: attempt.profile });
      run.record("analysis_round", {
        round,
        attempts: attempt.attemptLog || [],
        profile: attempt.profile,
        profileReview: profileReview.ok ? summarizeReview(profileReview) : null
      });
      if (!profileReview.ok) {
        return finish({
          ok: false,
          errorCode: profileReview.errorCode || GUIDED_GRAMMAR_LESSON_ERROR_CODE,
          stage: "guided_grammar_profile_review",
          diagnostics: analysisDiagnostics.concat(attempt.diagnostics || [], profileReview.diagnostics || [])
        });
      }

      if (profileReview.valid) {
        analysis = attempt;
        analysisDiagnostics = analysisDiagnostics.concat(
          attempt.diagnostics || [],
          profileReview.diagnostics || []
        );
        break;
      }

      // The requested topic is never silently replaced: the analyzer is asked
      // again with the reviewer's concrete objections, then the request fails.
      analysisDiagnostics = analysisDiagnostics.concat(
        attempt.diagnostics || [],
        profileReview.diagnostics || [],
        [`analysis_round=${round}`]
      );
      analysisCorrections = profileReview.corrections || [];
    }

    if (!analysis) {
      return finish({
        ok: false,
        errorCode: GUIDED_GRAMMAR_LESSON_ERROR_CODE,
        stage: "guided_grammar_profile_review",
        diagnostics: analysisDiagnostics
      });
    }

    const profile = analysis.profile;
    const budget = resolveGuidedGrammarLessonBudget({
      practiceLength,
      targetDurationSec: source.targetDurationSec,
      targetCount: listTargetIds(profile).length
    });
    run.record("budget", { budget });

    const diagnostics = analysisDiagnostics.slice();
    let corrections = [];
    // The rejected attempt travels with its corrections, so the next round
    // repairs the flagged items instead of regenerating the lesson blind.
    let previousContent = null;
    let previousRejection = null;
    let lastDiagnostics = ["guided_grammar_review_not_passed"];

    for (let round = 1; round <= MAX_REVIEW_ROUNDS; round += 1) {
      const contentResult = await contentGenerator.generate({
        request,
        profile,
        budget,
        corrections,
        previousContent
      });
      if (!contentResult.ok) {
        run.record("content_round", {
          round,
          correctionsSent: corrections,
          attempts: contentResult.attemptLog || [],
          content: withoutProfile(contentResult.lastCandidate)
        });
        return finish({
          ok: false,
          errorCode: contentResult.errorCode || GUIDED_GRAMMAR_LESSON_ERROR_CODE,
          stage: "guided_grammar_content_generation",
          diagnostics: diagnostics.concat(contentResult.diagnostics || [])
        });
      }

      const reviewResult = await reviewer.review({ request, profile, content: contentResult.content });
      if (!reviewResult.ok) {
        run.record("content_round", {
          round,
          correctionsSent: corrections,
          attempts: contentResult.attemptLog || [],
          content: withoutProfile(contentResult.content)
        });
        return finish({
          ok: false,
          errorCode: reviewResult.errorCode || GUIDED_GRAMMAR_LESSON_ERROR_CODE,
          stage: "guided_grammar_semantic_review",
          diagnostics: diagnostics.concat(contentResult.diagnostics || [], reviewResult.diagnostics || [])
        });
      }

      if (!reviewResult.valid) {
        // A round that returns the same lesson and meets the same objections as
        // the round before cannot improve on it, so the remaining round is not
        // spent. A candidate that changed, or an objection that changed, still
        // gets its repair round.
        const rejection = {
          objection: JSON.stringify([reviewResult.failedChecks, reviewResult.corrections]),
          content: JSON.stringify(contentResult.content)
        };
        const stalled = previousRejection !== null
          && previousRejection.objection === rejection.objection
          && previousRejection.content === rejection.content;

        run.record("content_round", {
          round,
          correctionsSent: corrections,
          attempts: contentResult.attemptLog || [],
          content: withoutProfile(contentResult.content),
          review: summarizeReview(reviewResult),
          stalled
        });

        lastDiagnostics = diagnostics.concat(
          contentResult.diagnostics || [],
          reviewResult.diagnostics || [],
          [`review_round=${round}`],
          stalled ? ["review_not_converging"] : []
        );
        if (stalled) {
          break;
        }
        previousRejection = rejection;
        corrections = reviewResult.corrections || [];
        previousContent = contentResult.content;
        continue;
      }

      run.record("content_round", {
        round,
        correctionsSent: corrections,
        attempts: contentResult.attemptLog || [],
        content: withoutProfile(contentResult.content),
        review: summarizeReview(reviewResult)
      });

      let episode;
      try {
        episode = buildGuidedGrammarLessonEpisode({
          content: contentResult.content,
          topic: normalizeText(source.topic) || grammarFocus,
          grammarFocus,
          practiceLength,
          targetDurationSec: source.targetDurationSec,
          learnerBoundaryText: request.learnerBoundaryText,
          bannedConcepts: Array.isArray(source.bannedConcepts) ? source.bannedConcepts : []
        });
      } catch (error) {
        return finish({
          ok: false,
          errorCode: (error && error.code) || GUIDED_GRAMMAR_LESSON_ERROR_CODE,
          stage: "guided_grammar_episode_build",
          diagnostics: diagnostics.concat(["guided_grammar_episode_build_failed"])
        });
      }

      return finish({
        ok: true,
        episode,
        grammarProfile: profile,
        lessonContent: contentResult.content,
        diagnostics: diagnostics.concat(
          contentResult.diagnostics || [],
          reviewResult.diagnostics || [],
          [`review_rounds=${round}`]
        ),
        warnings: (analysis.warnings || []).concat(
          Array.isArray(contentResult.content.generationWarnings)
            ? contentResult.content.generationWarnings
            : []
        )
      });
    }

    return finish({
      ok: false,
      errorCode: GUIDED_GRAMMAR_LESSON_ERROR_CODE,
      stage: "guided_grammar_semantic_review",
      diagnostics: lastDiagnostics
    });
  }

  return { generate };
}

module.exports = {
  GUIDED_GRAMMAR_LESSON_ERROR_CODE,
  MAX_REVIEW_ROUNDS,
  MAX_ANALYSIS_ROUNDS,
  createGuidedGrammarLessonGenerator
};
