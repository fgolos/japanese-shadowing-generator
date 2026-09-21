"use strict";

// The semantic checks a guided grammar lesson review must answer.
//
// This list lives in its own dependency-free module so the provider adapter can
// build its deterministic mock review without depending on the reviewer (which
// in turn depends on the provider adapter for structured-output parsing).

const GUIDED_GRAMMAR_REVIEW_CHECKS = Object.freeze([
  "japaneseGrammaticallyCorrect",
  "japaneseNatural",
  "russianMeaningFaithful",
  "targetAttributionCorrect",
  "promptsUnambiguous",
  "answerRevealsCorrect",
  "levelAndScopeRespected",
  "dialogueCoherent",
  "noUnsupportedGrammarClaims"
]);

module.exports = { GUIDED_GRAMMAR_REVIEW_CHECKS };
