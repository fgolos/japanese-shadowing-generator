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
  ADAPTER_PLAN_REQUEST_MISMATCH: "ADAPTER_PLAN_REQUEST_MISMATCH",
  ADAPTER_UNSUPPORTED_MAPPING: "ADAPTER_UNSUPPORTED_MAPPING",
  ADAPTER_VOCABULARY_CAPACITY_EXCEEDED: "ADAPTER_VOCABULARY_CAPACITY_EXCEEDED",
  ADAPTER_UNADAPTABLE_FIELD: "ADAPTER_UNADAPTABLE_FIELD"
});

// Finalized vocabulary-drill term capacity per supported target duration. This
// MUST stay aligned with the existing vocabulary generator's duration profile
// (see vocabularyDrillGenerator.resolveItemProfile / vocabularyDrillPromptBuilder):
//   180s -> 4 terms, 300s -> 7 terms, 420s -> 10 terms.
// Phase 2B must keep this compatibility constant aligned with that generator
// profile; it is the single source of truth used by the adapter.
const VOCABULARY_TERM_CAPACITY_BY_DURATION_SEC = Object.freeze({
  180: 4,
  300: 7,
  420: 10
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
    "generationBrief.targetStructureOrGoal",
    "generationBrief.progressionObjective",
    "generationBrief.sourceMaterialSummary",
    "generationBrief.generationConstraints"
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

  // Enforce the finalized vocabulary generator's term capacity for the chosen
  // duration. Terms are never truncated or silently discarded; an oversupplied
  // manual list deterministically fails adaptation.
  const capacity = VOCABULARY_TERM_CAPACITY_BY_DURATION_SEC[settings.targetDurationSec];
  if (terms.length > capacity) {
    return {
      ok: false,
      errorCode: ADAPTER_ERROR_CODES.ADAPTER_VOCABULARY_CAPACITY_EXCEEDED,
      userMessage: `Manual vocabulary term count (${terms.length}) exceeds the `
        + `${settings.targetDurationSec}s capacity (${capacity}).`,
      diagnostics: {
        suppliedCount: terms.length,
        capacity,
        targetDurationSec: settings.targetDurationSec
      }
    };
  }

  diagnostics.appliedPlanFields.push(
    "generationBrief.topicOrSourceScope",
    "generationBrief.suppliedTerms",
    "generatedSupportingMaterial.vocabulary"
  );

  // The existing vocabulary generator has no compatible free-form fields for the
  // selection objective or generation constraints, so they are reported as
  // unapplied rather than silently discarded.
  diagnostics.unappliedPlanFields.push(
    "generationBrief.vocabularySelectionObjective",
    "generationBrief.generationConstraints"
  );

  const hasTerms = terms.length > 0;
  return {
    ok: true,
    generatorInput: {
      kind: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
      topic: brief.topicOrSourceScope,
      learnerLevel: settings.learnerLevel,
      contentSource: hasTerms
        ? VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST
        : VOCABULARY_CONTENT_SOURCES.FREE_TOPIC,
      vocabularyTerms: hasTerms ? terms.join("\n") : ""
    }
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
    "generationBrief.learningTarget",
    "generationBrief.transformationDimension",
    "generationBrief.sourceMaterialSummary",
    "generationBrief.generationConstraints"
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

  // Bind the plan to the request it was planned from: the plan's requested
  // format must exactly equal the request's (normalized) practiceFormat. This
  // rejects an auto plan paired with an explicit request, an explicit plan paired
  // with an auto request, and two different explicit formats.
  if (plan.requestedPracticeFormat !== validatedRequest.practiceFormat) {
    return fail(
      ADAPTER_ERROR_CODES.ADAPTER_PLAN_REQUEST_MISMATCH,
      "Cannot adapt: the plan's requestedPracticeFormat does not match the request's practiceFormat."
    );
  }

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

  // appliedPlanFields lists only plan-derived fields. The top-level
  // targetDurationSec comes from the request (not the plan) and is intentionally
  // NOT listed here.
  const diagnostics = {
    appliedPlanFields: [
      "requestedPracticeFormat",
      "selectedPracticeFormat",
      "selectionReason",
      "confidence",
      "interpretedGoal",
      "groundingMode",
      "observedMaterial",
      "generatedSupportingMaterial"
    ],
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
    case PRACTICE_FORMAT_IDS.VOCABULARY_DRILL: {
      const vocabularyResult = buildVocabularyGeneratorInput(plan, settings, diagnostics);
      if (!vocabularyResult.ok) {
        return {
          ok: false,
          errorCodes: [vocabularyResult.errorCode],
          userMessage: vocabularyResult.userMessage,
          diagnostics: vocabularyResult.diagnostics
        };
      }
      generatorInput = vocabularyResult.generatorInput;
      break;
    }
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
    planningMetadata: {
      requestedPracticeFormat: plan.requestedPracticeFormat,
      selectionReason: plan.selectionReason,
      confidence: plan.confidence,
      interpretedGoal: plan.interpretedGoal
    },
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
