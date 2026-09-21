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
// and replayed in tests without calling a provider.

const { createGuidedGrammarAnalyzer } = require("./guidedGrammarAnalyzer");
const { createGuidedGrammarContentGenerator } = require("./guidedGrammarContentGenerator");
const { createGuidedGrammarSemanticReviewer } = require("./guidedGrammarSemanticReviewer");
const { buildGuidedGrammarLessonEpisode } = require("./guidedGrammarLessonEpisodeBuilder");
const { resolveGuidedGrammarLessonBudget } = require("./guidedGrammarLessonPolicy");
const { listTargetIds } = require("./guidedGrammarProfileContract");
const { resolvePracticeLength } = require("./drillCoreProfiles");

const GUIDED_GRAMMAR_LESSON_ERROR_CODE = "GUIDED_GRAMMAR_LESSON_GENERATION_INVALID";
// Bounded correction path: one regeneration after a semantic rejection. The
// pipeline never loops indefinitely and never swaps the requested topic.
const MAX_REVIEW_ROUNDS = 2;

function normalizeText(value) {
  return String(value || "").trim();
}

function createGuidedGrammarLessonGenerator(env, options) {
  const mode = String(((env && env.GENERATION_MODE) || "mock")).toLowerCase();
  const settings = options && typeof options === "object" ? options : {};
  const adapter = settings.adapter || null;

  const analyzer = settings.analyzer || createGuidedGrammarAnalyzer({ adapter, mode });
  const contentGenerator = settings.contentGenerator || createGuidedGrammarContentGenerator({ adapter, mode });
  const reviewer = settings.reviewer || createGuidedGrammarSemanticReviewer({ adapter, mode });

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
    const request = {
      grammarFocus,
      learnerLevel: normalizeText(source.learnerLevel),
      learnerBoundaryText: normalizeText(source.learnerBoundaryText),
      sourceMaterial: normalizeText(source.sourceMaterial),
      practiceLength
    };

    const analysis = await analyzer.analyze(request);
    if (!analysis.ok) {
      return {
        ok: false,
        errorCode: analysis.errorCode || GUIDED_GRAMMAR_LESSON_ERROR_CODE,
        stage: "guided_grammar_analysis",
        diagnostics: analysis.diagnostics || []
      };
    }

    const profile = analysis.profile;
    const budget = resolveGuidedGrammarLessonBudget({
      practiceLength,
      targetDurationSec: source.targetDurationSec,
      targetCount: listTargetIds(profile).length
    });

    const diagnostics = [...(analysis.diagnostics || [])];
    let corrections = [];
    let lastDiagnostics = ["guided_grammar_review_not_passed"];

    for (let round = 1; round <= MAX_REVIEW_ROUNDS; round += 1) {
      const contentResult = await contentGenerator.generate({ request, profile, budget, corrections });
      if (!contentResult.ok) {
        return {
          ok: false,
          errorCode: contentResult.errorCode || GUIDED_GRAMMAR_LESSON_ERROR_CODE,
          stage: "guided_grammar_content_generation",
          diagnostics: diagnostics.concat(contentResult.diagnostics || [])
        };
      }

      const reviewResult = await reviewer.review({ profile, content: contentResult.content });
      if (!reviewResult.ok) {
        return {
          ok: false,
          errorCode: reviewResult.errorCode || GUIDED_GRAMMAR_LESSON_ERROR_CODE,
          stage: "guided_grammar_semantic_review",
          diagnostics: diagnostics.concat(contentResult.diagnostics || [], reviewResult.diagnostics || [])
        };
      }

      if (!reviewResult.valid) {
        lastDiagnostics = diagnostics.concat(
          contentResult.diagnostics || [],
          reviewResult.diagnostics || [],
          [`review_round=${round}`]
        );
        corrections = reviewResult.corrections || [];
        continue;
      }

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
        return {
          ok: false,
          errorCode: (error && error.code) || GUIDED_GRAMMAR_LESSON_ERROR_CODE,
          stage: "guided_grammar_episode_build",
          diagnostics: diagnostics.concat(["guided_grammar_episode_build_failed"])
        };
      }

      return {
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
      };
    }

    return {
      ok: false,
      errorCode: GUIDED_GRAMMAR_LESSON_ERROR_CODE,
      stage: "guided_grammar_semantic_review",
      diagnostics: lastDiagnostics
    };
  }

  return { generate };
}

module.exports = {
  GUIDED_GRAMMAR_LESSON_ERROR_CODE,
  MAX_REVIEW_ROUNDS,
  createGuidedGrammarLessonGenerator
};
