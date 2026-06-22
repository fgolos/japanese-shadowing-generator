"use strict";

// Episode-plan -> planned-generation-input adapter (Phase 2A, runtime-inert).
//
// This deterministic boundary translates a validated episode_plan_v1 (plus the
// normalized universal request it was planned from) into a strict
// planned_generation_input_v1 object. It does NOT call any generator, analyzer,
// provider, audio, or artifact service, and it is not wired into
// /api/generate-lesson.
//
// HARD RULES:
// - No lexical classification. The adapter never inspects text using keywords,
//   regexes, intent detection, script detection, prefixes, or vocabulary lists.
// - The mapping is chosen ONLY from episodePlan.selectedPracticeFormat. The
//   adapter never changes the selected format.
// - It never mutates either argument.
// - It never silently drops planner fields: anything it cannot represent in an
//   existing generator input is reported in adaptationDiagnostics.unappliedPlanFields.

const {
  PRACTICE_FORMAT_IDS
} = require("./episodePracticeFormatRegistry");
const { normalizeEpisodeInputRequest } = require("./episodeInputContract");
const { validateEpisodePlan } = require("./episodePlanContract");
const { DEFAULT_GENERATION_SETTINGS } = require("./generationSettings");
const {
  PLANNED_GENERATION_INPUT_SCHEMA_VERSION,
  FORMAT_TO_CANONICAL_EPISODE_TYPE,
  VOCABULARY_CONTENT_SOURCES,
  validatePlannedGenerationInput
} = require("./plannedGenerationInputContract");

const ADAPTER_ERROR_CODES = Object.freeze({
  ADAPTER_REQUEST_INVALID: "ADAPTER_REQUEST_INVALID",
  ADAPTER_PLAN_INVALID: "ADAPTER_PLAN_INVALID",
  ADAPTER_UNSUPPORTED_MAPPING: "ADAPTER_UNSUPPORTED_MAPPING",
  ADAPTER_UNADAPTABLE_FIELD: "ADAPTER_UNADAPTABLE_FIELD"
});

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function fail(errorCode, userMessage, extraCodes) {
  return {
    ok: false,
    errorCodes: extraCodes && extraCodes.length ? [errorCode].concat(extraCodes) : [errorCode],
    userMessage
  };
}

// Collect non-empty trimmed string terms from the supplied sources, preserving
// first-seen order and exact-deduplicating them.
function collectVocabularyTerms(sources) {
  const seen = new Set();
  const terms = [];
  for (const source of sources) {
    if (!Array.isArray(source)) {
      continue;
    }
    for (const candidate of source) {
      if (typeof candidate !== "string") {
        continue;
      }
      const trimmed = candidate.trim();
      if (!trimmed || seen.has(trimmed)) {
        continue;
      }
      seen.add(trimmed);
      terms.push(trimmed);
    }
  }
  return terms;
}

function buildDialogueGeneratorInput(plan, diagnostics) {
  const brief = plan.generationBrief;
  const learnerBoundaryText = [brief.communicativeObjective]
    .concat(brief.generationConstraints)
    .join("\n");

  diagnostics.appliedPlanFields.push(
    "generationBrief.scenario",
    "generationBrief.targetLanguageOrMaterial",
    "generationBrief.communicativeObjective",
    "generationBrief.generationConstraints"
  );

  return {
    kind: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
    topic: brief.scenario,
    grammarFocus: brief.targetLanguageOrMaterial,
    learnerBoundaryText,
    bannedConcepts: []
  };
}

function buildProgressiveGeneratorInput(plan, settings, diagnostics) {
  const brief = plan.generationBrief;
  const topicPreferences = [
    `Progression objective: ${brief.progressionObjective}`,
    `Source material summary: ${brief.sourceMaterialSummary}`
  ].concat(brief.generationConstraints.map((constraint) => `Constraint: ${constraint}`));

  diagnostics.appliedPlanFields.push(
    "interpretedGoal",
    "generationBrief.targetStructureOrGoal",
    "generationBrief.progressionObjective",
    "generationBrief.sourceMaterialSummary",
    "generationBrief.generationConstraints",
    "settings.learnerLevel"
  );

  return {
    kind: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
    topic: plan.interpretedGoal,
    grammarTarget: brief.targetStructureOrGoal,
    learnerLevel: settings.learnerLevel,
    topicPreferences
  };
}

function buildVocabularyGeneratorInput(plan, settings, diagnostics) {
  const brief = plan.generationBrief;
  const terms = collectVocabularyTerms([
    brief.suppliedTerms,
    plan.generatedSupportingMaterial.vocabulary
  ]);

  diagnostics.appliedPlanFields.push(
    "generationBrief.topicOrSourceScope",
    "generationBrief.suppliedTerms",
    "generatedSupportingMaterial.vocabulary",
    "settings.learnerLevel"
  );

  // The existing vocabulary generator has no compatible free-form instruction
  // input, so generationConstraints cannot be represented. Report it rather than
  // silently discard it.
  diagnostics.unappliedPlanFields.push("generationBrief.generationConstraints");

  const hasTerms = terms.length > 0;
  return {
    kind: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
    topic: brief.topicOrSourceScope,
    learnerLevel: settings.learnerLevel,
    contentSource: hasTerms
      ? VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST
      : VOCABULARY_CONTENT_SOURCES.FREE_TOPIC,
    vocabularyTerms: hasTerms ? terms.join("\n") : ""
  };
}

function buildTransformationGeneratorInput(plan, normalizedRequest, diagnostics) {
  const brief = plan.generationBrief;
  const optionalInstruction = [
    `Learning target: ${brief.learningTarget}`,
    `Transformation dimension: ${brief.transformationDimension}`,
    `Source material summary: ${brief.sourceMaterialSummary}`
  ].concat(brief.generationConstraints.map((constraint) => `Constraint: ${constraint}`)).join("\n");

  diagnostics.appliedPlanFields.push(
    "interpretedGoal",
    "generationBrief.learningTarget",
    "generationBrief.transformationDimension",
    "generationBrief.sourceMaterialSummary",
    "generationBrief.generationConstraints",
    "input.images"
  );

  return {
    kind: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
    topic: plan.interpretedGoal,
    // Preserve the already-normalized universal images as an array. The adapter
    // never selects a single image and never fabricates analysis.
    images: deepClone(normalizedRequest.input.images),
    optionalInstruction,
    requiresAnalysis: true
  };
}

// Adapt a validated episode plan into a strict planned_generation_input_v1.
//
// Returns:
//   { ok: true, plannedGenerationInput }
//   { ok: false, errorCodes: [...], userMessage }
function adaptEpisodePlanToGenerationInput(normalizedRequest, episodePlan) {
  // Validate the request without mutating it. Re-running the normalizer yields a
  // fresh validated copy we can safely read from.
  const requestValidation = normalizeEpisodeInputRequest(normalizedRequest);
  if (!requestValidation.ok) {
    return fail(
      ADAPTER_ERROR_CODES.ADAPTER_REQUEST_INVALID,
      "Cannot adapt: the normalized request is invalid.",
      requestValidation.errorCodes
    );
  }
  const validatedRequest = requestValidation.normalizedRequest;

  const planValidation = validateEpisodePlan(episodePlan);
  if (!planValidation.ok) {
    return fail(
      ADAPTER_ERROR_CODES.ADAPTER_PLAN_INVALID,
      "Cannot adapt: the episode plan is invalid.",
      planValidation.errorCodes
    );
  }
  const plan = planValidation.plan;

  const selectedPracticeFormat = plan.selectedPracticeFormat;
  const canonicalEpisodeType = FORMAT_TO_CANONICAL_EPISODE_TYPE[selectedPracticeFormat];
  if (!canonicalEpisodeType) {
    return fail(
      ADAPTER_ERROR_CODES.ADAPTER_UNSUPPORTED_MAPPING,
      `No generation mapping exists for format: ${selectedPracticeFormat}.`
    );
  }

  // Merge defaults with the request's chosen duration. The result is a fully
  // normalized settings object.
  const settings = Object.assign({}, DEFAULT_GENERATION_SETTINGS, {
    targetDurationSec: validatedRequest.targetDurationSec
  });

  const diagnostics = {
    appliedPlanFields: ["selectedPracticeFormat", "groundingMode", "targetDurationSec"],
    unappliedPlanFields: [],
    warnings: []
  };

  let generatorInput;
  switch (selectedPracticeFormat) {
    case PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE:
      generatorInput = buildDialogueGeneratorInput(plan, diagnostics);
      break;
    case PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL:
      generatorInput = buildProgressiveGeneratorInput(plan, settings, diagnostics);
      break;
    case PRACTICE_FORMAT_IDS.VOCABULARY_DRILL:
      generatorInput = buildVocabularyGeneratorInput(plan, settings, diagnostics);
      break;
    case PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL:
      generatorInput = buildTransformationGeneratorInput(plan, validatedRequest, diagnostics);
      break;
    default:
      return fail(
        ADAPTER_ERROR_CODES.ADAPTER_UNSUPPORTED_MAPPING,
        `No generation mapping exists for format: ${selectedPracticeFormat}.`
      );
  }

  const plannedGenerationInput = {
    schemaVersion: PLANNED_GENERATION_INPUT_SCHEMA_VERSION,
    selectedPracticeFormat,
    canonicalEpisodeType,
    targetDurationSec: validatedRequest.targetDurationSec,
    settings,
    grounding: {
      mode: plan.groundingMode,
      observedMaterial: deepClone(plan.observedMaterial),
      generatedSupportingMaterial: deepClone(plan.generatedSupportingMaterial)
    },
    generatorInput,
    adaptationDiagnostics: diagnostics
  };

  // Final safety net: the adapter must never emit an invalid contract. If any
  // planner field could not be represented faithfully, surface it as an
  // unadaptable-field failure rather than emitting a malformed object.
  const outputValidation = validatePlannedGenerationInput(plannedGenerationInput);
  if (!outputValidation.ok) {
    return fail(
      ADAPTER_ERROR_CODES.ADAPTER_UNADAPTABLE_FIELD,
      "Cannot adapt: one or more planner fields cannot be represented by existing generator inputs.",
      outputValidation.errorCodes
    );
  }

  return { ok: true, plannedGenerationInput };
}

module.exports = {
  ADAPTER_ERROR_CODES,
  adaptEpisodePlanToGenerationInput
};
