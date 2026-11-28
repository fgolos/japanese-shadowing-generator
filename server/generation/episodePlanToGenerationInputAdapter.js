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
const {
  validateEpisodePlan,
  VOCABULARY_ITEM_MODES,
  VOCABULARY_ITEM_ORIGINS
} = require("./episodePlanContract");
const { DEFAULT_GENERATION_SETTINGS } = require("./generationSettings");
const {
  PLANNED_GENERATION_INPUT_SCHEMA_VERSION,
  FORMAT_TO_CANONICAL_EPISODE_TYPE,
  VOCABULARY_CONTENT_SOURCES,
  validatePlannedGenerationInput
} = require("./plannedGenerationInputContract");
const { getVocabularyTermCapacity, MANUAL_VOCABULARY_MAX_TERMS } = require("./generatorCompatibilityProfiles");
const { resolvePracticeLength } = require("./drillCoreProfiles");
const { normalizeVocabularyTermForComparison } = require("./japaneseTextPolicy");

const ADAPTER_ERROR_CODES = Object.freeze({
  ADAPTER_REQUEST_INVALID: "ADAPTER_REQUEST_INVALID",
  ADAPTER_PLAN_INVALID: "ADAPTER_PLAN_INVALID",
  ADAPTER_PLAN_REQUEST_MISMATCH: "ADAPTER_PLAN_REQUEST_MISMATCH",
  ADAPTER_UNSUPPORTED_MAPPING: "ADAPTER_UNSUPPORTED_MAPPING",
  ADAPTER_VOCABULARY_CAPACITY_EXCEEDED: "ADAPTER_VOCABULARY_CAPACITY_EXCEEDED",
  ADAPTER_VOCABULARY_LIST_TOO_LARGE: "ADAPTER_VOCABULARY_LIST_TOO_LARGE",
  ADAPTER_VOCABULARY_DUPLICATE_TERMS: "ADAPTER_VOCABULARY_DUPLICATE_TERMS",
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

// Split each supplied candidate string into trimmed, non-empty lines, preserving
// order. This mirrors the finalized vocabulary parser (parseManualVocabularyList),
// which splits vocabularyTerms by newline, so a single supplied string holding
// many newline-separated terms is counted as many terms rather than one.
function splitVocabularySourceLines(sources) {
  const lines = [];
  for (const source of sources) {
    if (!Array.isArray(source)) {
      continue;
    }
    for (const candidate of source) {
      if (typeof candidate !== "string") {
        continue;
      }
      for (const line of candidate.split(/\r\n|\r|\n/)) {
        const trimmed = line.trim();
        if (!trimmed) {
          continue;
        }
        lines.push(trimmed);
      }
    }
  }
  return lines;
}

// MANUAL collection: the supplied list is authoritative and must NEVER be
// silently deduplicated. Every supplied term is preserved in first-seen order.
// AUTO collection: planner-generated supporting vocabulary may legitimately be
// exact-deduplicated (preserving first-seen order), matching the prior intended
// behavior for the generated pool.
function collectAutoVocabularyTerms(sources) {
  const seen = new Set();
  const terms = [];
  for (const line of splitVocabularySourceLines(sources)) {
    if (seen.has(line)) {
      continue;
    }
    seen.add(line);
    terms.push(line);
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
    communicativeObjective: brief.communicativeObjective,
    learnerBoundaryText,
    bannedConcepts: []
  };
}

// Active production drill input. The planner's learner scope is forwarded as the
// boundary text; the request's learnerLevel setting is deliberately NOT forwarded,
// so the drill never falls back to a level the learner did not ask for.
function buildActiveProductionGeneratorInput(plan, diagnostics) {
  const brief = plan.generationBrief;
  const learnerBoundaryText = [brief.learnerScope]
    .concat(brief.generationConstraints)
    .join("\n");

  diagnostics.appliedPlanFields.push(
    "generationBrief.productionObjective",
    "generationBrief.targetLanguageOrMaterial",
    "generationBrief.learnerScope",
    "generationBrief.generationConstraints"
  );

  return {
    kind: PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL,
    topic: brief.productionObjective,
    grammarFocus: brief.targetLanguageOrMaterial,
    learnerBoundaryText,
    bannedConcepts: []
  };
}

// The learner-level fact a generator receives: EITHER the planner-declared scope the
// learner stated (a course or lesson, kept as text and never mapped to a level) OR
// the generic settings level, never both. A stated scope is authoritative, so the
// built-in default level is not sent next to it. Without a stated scope the
// behaviour is unchanged.
function resolveLearnerLevelOrScope(brief, settings, diagnostics) {
  if (typeof brief.learnerScope === "string" && brief.learnerScope.trim()) {
    diagnostics.appliedPlanFields.push("generationBrief.learnerScope");
    return { learnerScope: brief.learnerScope.trim() };
  }
  return { learnerLevel: settings.learnerLevel };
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
    ...resolveLearnerLevelOrScope(brief, settings, diagnostics),
    topicPreferences
  };
}

// Guided grammar lesson input. The adapter forwards the planner's grammar focus
// and scope verbatim; it never analyzes the grammar itself.
function buildGuidedGrammarGeneratorInput(plan, settings, diagnostics) {
  const brief = plan.generationBrief;
  const sourceMaterialNotes = Array.isArray(brief.sourceMaterialNotes) ? brief.sourceMaterialNotes : [];
  const sourceMaterial = sourceMaterialNotes
    .concat(brief.generationConstraints.map((constraint) => `Constraint: ${constraint}`))
    .join("\n");

  diagnostics.appliedPlanFields.push(
    "generationBrief.grammarFocus",
    "generationBrief.lessonScopeSummary",
    "generationBrief.generationConstraints"
  );
  if (sourceMaterialNotes.length > 0) {
    diagnostics.appliedPlanFields.push("generationBrief.sourceMaterialNotes");
  }

  return {
    kind: PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON,
    topic: plan.interpretedGoal,
    grammarFocus: brief.grammarFocus,
    ...resolveLearnerLevelOrScope(brief, settings, diagnostics),
    sourceMaterial: sourceMaterial || null,
    learnerBoundaryText: brief.lessonScopeSummary,
    bannedConcepts: []
  };
}

function buildVocabularyGeneratorInput(plan, settings, diagnostics) {
  const brief = plan.generationBrief;

  // The episode plan carries a single ordered vocabulary request:
  // brief.suppliedVocabularyItems = [{ value, mode }]. Item count, order, and the
  // interleaving of exact terms and concepts are authoritative. The adapter never
  // infers language or intent and never reorders items:
  //
  // - exact_term: the supplied Japanese lexical form, preserved byte-identically.
  // - requested_concept: a concept the generator realizes as one Japanese item
  //   (count and order preserved; wordJa need not equal the concept; the reviewer
  //   validates meaning alignment, and provenance keeps the concept).
  //
  // An empty list selects AUTO vocabulary mode, where planner-generated supporting
  // vocabulary may be used under the duration capacity table.
  const suppliedItems = Array.isArray(brief.suppliedVocabularyItems)
    ? brief.suppliedVocabularyItems
    : [];

  if (suppliedItems.length > 0) {
    // Preserve every supplied item in its original order. The contract already
    // guarantees each entry is { value, mode }; the adapter normalizes mode
    // defensively without ever reordering or dropping items.
    const items = suppliedItems.map((item) => ({
      value: String(item.value),
      mode: item.mode === VOCABULARY_ITEM_MODES.REQUESTED_CONCEPT
        ? VOCABULARY_ITEM_MODES.REQUESTED_CONCEPT
        : VOCABULARY_ITEM_MODES.EXACT_TERM
    }));

    // Duplicate detection is deterministic (same normalization the finalized
    // generator applies) and never silently discards an item — a duplicate fails
    // with a clear, stable error so no supplied input is lost. The failure object
    // exposes only safe structural metadata (positions, modes, counts) and NEVER
    // the raw or normalized supplied values, so exact terms / concepts cannot leak
    // before generation begins.
    const seenNormalized = new Set();
    const duplicatePositions = [];
    const duplicateModes = [];
    items.forEach((item, index) => {
      const normalized = normalizeVocabularyTermForComparison(item.value);
      if (seenNormalized.has(normalized)) {
        duplicatePositions.push(index + 1);
        duplicateModes.push(item.mode);
        return;
      }
      seenNormalized.add(normalized);
    });
    if (duplicatePositions.length > 0) {
      return {
        ok: false,
        errorCode: ADAPTER_ERROR_CODES.ADAPTER_VOCABULARY_DUPLICATE_TERMS,
        userMessage: "Supplied vocabulary list contains duplicate items. Remove the "
          + "duplicates so every supplied term or concept is unique.",
        diagnostics: {
          suppliedCount: items.length,
          duplicateCount: duplicatePositions.length,
          duplicatePositions,
          duplicateModes
        }
      };
    }

    if (items.length > MANUAL_VOCABULARY_MAX_TERMS) {
      return {
        ok: false,
        errorCode: ADAPTER_ERROR_CODES.ADAPTER_VOCABULARY_LIST_TOO_LARGE,
        userMessage: `Supplied vocabulary item count (${items.length}) exceeds the `
          + `maximum supported list size (${MANUAL_VOCABULARY_MAX_TERMS}).`,
        diagnostics: {
          suppliedCount: items.length,
          maxTerms: MANUAL_VOCABULARY_MAX_TERMS
        }
      };
    }

    diagnostics.appliedPlanFields.push(
      "generationBrief.topicOrSourceScope",
      "generationBrief.suppliedVocabularyItems"
    );
    diagnostics.unappliedPlanFields.push(
      "generationBrief.vocabularySelectionObjective",
      "generationBrief.generationConstraints"
    );

    return {
      ok: true,
      generatorInput: {
        kind: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
        topic: brief.topicOrSourceScope,
        learnerLevel: settings.learnerLevel,
        contentSource: VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST,
        vocabularyTerms: items.map((item) => item.value).join("\n"),
        vocabularyItemModes: items.map((item) => item.mode),
        // Provenance is authored explicitly from plan structure: these items came
        // from planner-supplied generationBrief.suppliedVocabularyItems.
        vocabularyItemOrigin: VOCABULARY_ITEM_ORIGINS.SUPPLIED_SOURCE
      }
    };
  }

  const terms = collectAutoVocabularyTerms([plan.generatedSupportingMaterial.vocabulary]);

  // Enforce the finalized vocabulary generator's content-volume capacity for the
  // chosen practiceLength. Generated terms are never truncated or silently
  // discarded; an oversupplied generated pool deterministically fails adaptation.
  const capacity = getVocabularyTermCapacity(settings.practiceLength);
  if (terms.length > capacity) {
    return {
      ok: false,
      errorCode: ADAPTER_ERROR_CODES.ADAPTER_VOCABULARY_CAPACITY_EXCEEDED,
      userMessage: `Generated vocabulary term count (${terms.length}) exceeds the `
        + `${settings.practiceLength} capacity (${capacity}).`,
      diagnostics: {
        suppliedCount: terms.length,
        capacity,
        practiceLength: settings.practiceLength
      }
    };
  }

  diagnostics.appliedPlanFields.push(
    "generationBrief.topicOrSourceScope",
    "generatedSupportingMaterial.vocabulary"
  );
  diagnostics.unappliedPlanFields.push(
    "generationBrief.vocabularySelectionObjective",
    "generationBrief.generationConstraints"
  );

  const hasTerms = terms.length > 0;
  return {
    ok: true,
    generatorInput: Object.assign(
      {
        kind: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
        topic: brief.topicOrSourceScope,
        learnerLevel: settings.learnerLevel,
        contentSource: hasTerms
          ? VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST
          : VOCABULARY_CONTENT_SOURCES.FREE_TOPIC,
        vocabularyTerms: hasTerms ? terms.join("\n") : "",
        // Provenance is authored explicitly from plan structure: generated
        // supporting vocabulary maps to generated_supporting; a genuine empty
        // pool maps to free_topic. Origin is never inferred from term presence.
        vocabularyItemOrigin: hasTerms
          ? VOCABULARY_ITEM_ORIGINS.GENERATED_SUPPORTING
          : VOCABULARY_ITEM_ORIGINS.FREE_TOPIC
      },
      // Planner-generated supporting vocabulary is a list of concrete Japanese
      // forms, so each term is an exact_term. The manual-list shape requires a
      // modes array aligned 1:1 with the terms; free_topic carries none.
      hasTerms
        ? { vocabularyItemModes: terms.map(() => VOCABULARY_ITEM_MODES.EXACT_TERM) }
        : {}
    )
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

  const coverage = Array.isArray(brief.transformationPatterns) && Number.isInteger(brief.examplesPerPattern)
    ? {
      transformationPatterns: deepClone(brief.transformationPatterns),
      examplesPerPattern: brief.examplesPerPattern,
      requiredItemCount: brief.transformationPatterns.length * brief.examplesPerPattern
    }
    : {};
  if (coverage.requiredItemCount) {
    diagnostics.appliedPlanFields.push(
      "generationBrief.transformationPatterns",
      "generationBrief.examplesPerPattern"
    );
  }

  return Object.assign({
    kind: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
    topic: plan.interpretedGoal,
    // Preserve the already-normalized universal images as an array. The adapter
    // never selects a single image and never fabricates analysis.
    images: deepClone(normalizedRequest.input.images),
    optionalInstruction,
    requiresAnalysis: true
  }, coverage);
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

  // Merge defaults with the request's chosen content-volume mode. The result is
  // a fully normalized settings object. practiceLength selects the amount of
  // unique generated content; targetDurationSec is retained only for legacy
  // compatibility and is no longer treated as an exact-duration target.
  const practiceLength = resolvePracticeLength(validatedRequest);
  const settings = Object.assign({}, DEFAULT_GENERATION_SETTINGS, {
    targetDurationSec: validatedRequest.targetDurationSec,
    practiceLength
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
  if (typeof plan.titleRu === "string") {
    diagnostics.appliedPlanFields.push("titleRu");
  }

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
    case PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON:
      generatorInput = buildGuidedGrammarGeneratorInput(plan, settings, diagnostics);
      break;
    case PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL:
      generatorInput = buildActiveProductionGeneratorInput(plan, diagnostics);
      // The explicit Mixed Review intent comes from the validated request, never
      // from the planner or the request text.
      if (validatedRequest.mixedReview) {
        generatorInput.mixedReview = deepClone(validatedRequest.mixedReview);
      }
      break;
    case PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL:
      generatorInput = buildTransformationGeneratorInput(plan, validatedRequest, diagnostics);
      break;
    case PRACTICE_FORMAT_IDS.OWN_TEXT_MEMORIZATION:
      generatorInput = {
        kind: PRACTICE_FORMAT_IDS.OWN_TEXT_MEMORIZATION,
        topic: validatedRequest.input.text,
        ownTextConfirmation: deepClone(validatedRequest.ownTextConfirmation)
      };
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
    practiceLength,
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
      interpretedGoal: plan.interpretedGoal,
      ...(typeof plan.titleRu === "string" ? { titleRu: plan.titleRu } : {})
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
