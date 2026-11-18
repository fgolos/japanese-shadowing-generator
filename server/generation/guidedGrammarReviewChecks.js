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
  "quizRevealsFullMeaning",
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

// What the checks that decide whether a contrast phase is acceptable actually
// mean. They are rendered into the reviewer prompt and into the correction the
// generator receives when a check fails without a concrete item, so the
// reviewer and the generator work from one definition.
//
// targetAttributionCorrect used to be undefined in the prompt, which left the
// reviewer to guess what it meant.
const GUIDED_GRAMMAR_CHECK_DEFINITIONS = Object.freeze({
  // The spoken instruction for recognition and for the final quiz both ask the
  // learner to say what a Japanese sentence means, so both reveals must be that
  // meaning. A label such as "even if" after that instruction is a task mismatch.
  recognitionRevealsFullMeaning:
    "every recognition reveal states what the Japanese sentence actually means in Russian, as a "
    + "natural translation of that sentence. A bare grammatical category name, or the target's "
    + "label or meaning on its own, is not a meaning. Any natural translation is acceptable; it "
    + "need not match one wording.",
  quizRevealsFullMeaning:
    "the spoken instruction of the final quiz asks the learner to say the meaning of the Japanese "
    + "sentence, so every quiz reveal must be the natural Russian translation of that sentence, "
    + "exactly as in recognition. A bare grammatical label or category (for example the name of "
    + "the form) is not a meaning, and no item may ask for a different task such as naming the "
    + "form or comparing forms. Any natural translation is acceptable.",
  targetAttributionCorrect:
    "every drill, matrix row and dialogue line lists, in targetIds, only targets whose grammar its "
    + "Japanese really uses, and a row is filed under the target whose pattern it realizes. "
    + "A sentence may also be acceptable under another target; that is not an error unless the item "
    + "claims that only one form is possible.",
  contrastMatrixSharesLexicalCore:
    "in every contrast matrix the declared lexical core is the real predicate of every row, and the "
    + "clause that holds it (up to the first comma) keeps the same content in every row with only the "
    + "practised grammar changing. A clause after a comma is a continuation and may differ between rows "
    + "when the practised grammar needs it, for example a condition and a concession need different "
    + "outcomes. A shared scene or topic word combined with different predicates is not a lexical core.",
  contrastOrVariationCoherent:
    "the matrices form one purposeful contrast or variation set. Each matrix applies one lexical core to "
    + "the targets that can grammatically take it, with no target twice in a matrix, and together the "
    + "matrices cover every declared target. A target that cannot be applied to a matrix's core, for "
    + "example a form that belongs to another word class, must not appear in that matrix."
});

module.exports = {
  GUIDED_GRAMMAR_REVIEW_CHECKS,
  GUIDED_GRAMMAR_PROFILE_REVIEW_CHECKS,
  GUIDED_GRAMMAR_CHECK_DEFINITIONS
};
