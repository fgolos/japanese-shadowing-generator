"use strict";

// The semantic checks a guided grammar lesson review must answer.
//
// This list lives in its own dependency-free module so the provider adapter can
// build its deterministic mock review without depending on the reviewer (which
// in turn depends on the provider adapter for structured-output parsing).

// The semantic checks the PROFILE review must answer. They are asked before any
// content is generated, so a profile that silently replaced the requested
// grammar is rejected without wasting a content generation round.
const GUIDED_GRAMMAR_PROFILE_REVIEW_CHECKS = Object.freeze([
  "requestedFocusPreserved",
  "scopeTeachable",
  "spokenRussianConcise",
  "targetsAccurate",
  "levelAndBoundaryRespected"
]);

const GUIDED_GRAMMAR_REVIEW_CHECKS = Object.freeze([
  "requestedFocusPreserved",
  "japaneseGrammaticallyCorrect",
  "japaneseNatural",
  "russianMeaningFaithful",
  "targetAttributionCorrect",
  "phasePurposeRespected",
  "recognitionRevealsFullMeaning",
  "contrastMatrixSharesLexicalCore",
  "handsFreeAudible",
  "spokenLanguagePure",
  "promptsUnambiguous",
  "answerRevealsCorrect",
  "contrastOrVariationCoherent",
  "levelAndScopeRespected",
  "dialogueCoherent",
  "registerConsistent",
  "noUnsupportedGrammarClaims"
]);

module.exports = {
  GUIDED_GRAMMAR_REVIEW_CHECKS,
  GUIDED_GRAMMAR_PROFILE_REVIEW_CHECKS
};
