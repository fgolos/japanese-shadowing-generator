"use strict";

// Deterministic mock episode planner.
//
// This planner exists STRICTLY for tests and local development. It exercises
// orchestration around the planner contract without pretending to understand
// the user's input.
//
// HARD RULES (intentional non-features):
// - It must NOT classify arbitrary user text. It performs no keyword matching,
//   no regexes, no prefixes, no line counting, no Japanese-script detection,
//   and uses no hard-coded vocabulary.
// - Format selection depends ONLY on the explicit request and the planner's
//   configuration, never on the content of input.text or input.images.
//
// The real AI planner (a later phase) is what will actually interpret input.

const {
  AUTO_PRACTICE_FORMAT,
  PRACTICE_FORMAT_IDS,
  isEnabledPracticeFormat
} = require("./episodePracticeFormatRegistry");
const {
  EPISODE_PLAN_SCHEMA_VERSION,
  GROUNDING_MODES,
  validateEpisodePlan
} = require("./episodePlanContract");

const DEFAULT_AUTO_FORMAT = PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL;
// topic_inspired is the only mode every enabled format supports (see
// groundingPolicy). The default auto format (progressive_sentence_drill) supports
// ONLY topic_inspired, so the mock planner's default must be topic_inspired to
// produce a plan that passes the grounding gate.
const DEFAULT_GROUNDING_MODE = GROUNDING_MODES.TOPIC_INSPIRED;
const DEFAULT_CONFIDENCE = 0.5;

const MOCK_PLAN_ERROR_CODES = Object.freeze({
  MOCK_PLAN_DEFAULT_FORMAT_DISABLED: "MOCK_PLAN_DEFAULT_FORMAT_DISABLED",
  MOCK_PLAN_FIXTURE_INVALID: "MOCK_PLAN_FIXTURE_INVALID"
});

// Build a neutral, format-specific generation brief. The brief intentionally
// does not derive structured pedagogy from the input; it only records that the
// downstream generator should ground itself in whatever material was supplied.
// Every brief carries a `kind` discriminator equal to the selected format.
function buildNeutralGenerationBrief(formatId) {
  const sourceMaterialSummary = "Mock planner brief. Source interpretation deferred to the real planner.";
  const generationConstraints = ["Mock constraint. No real pedagogical analysis was performed."];

  switch (formatId) {
    case PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL:
      return {
        kind: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
        learningTarget: "Mock learning target.",
        transformationDimension: "Mock transformation dimension.",
        sourceMaterialSummary,
        generationConstraints
      };
    case PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE:
      return {
        kind: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
        scenario: "Mock scenario.",
        communicativeObjective: "Mock communicative objective.",
        targetLanguageOrMaterial: "Mock target language or material.",
        generationConstraints
      };
    case PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL:
      return {
        kind: PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL,
        productionObjective: "Mock production objective.",
        targetLanguageOrMaterial: "Mock target language or material.",
        learnerScope: "Mock learner scope.",
        generationConstraints
      };
    case PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON:
      return {
        kind: PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON,
        grammarFocus: "Mock grammar focus.",
        lessonScopeSummary: "Mock lesson scope summary.",
        generationConstraints
      };
    case PRACTICE_FORMAT_IDS.VOCABULARY_DRILL:
      return {
        kind: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
        vocabularySelectionObjective: "Mock vocabulary selection objective.",
        suppliedVocabularyItems: [],
        topicOrSourceScope: "Mock topic or source scope.",
        generationConstraints
      };
    case PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL:
    default:
      return {
        kind: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
        // The mock planner emits a known, mock-supported grammar target so the
        // deterministic offline pipeline produces linguistically valid Japanese.
        // The real planner interprets arbitrary targets from the actual input.
        targetStructureOrGoal: "～たり～たりする",
        progressionObjective: "Practice listing parallel actions with ～たり～たりする, progressing from short to longer sentences.",
        sourceMaterialSummary,
        generationConstraints
      };
  }
}

function buildEmptyMaterialContainer() {
  return {
    grammarPoints: [],
    vocabulary: [],
    examples: [],
    instructions: []
  };
}

function buildPlan(requestedPracticeFormat, selectedPracticeFormat, options) {
  const groundingMode = options.groundingMode || DEFAULT_GROUNDING_MODE;
  const confidence = typeof options.confidence === "number" ? options.confidence : DEFAULT_CONFIDENCE;

  const plan = {
    schemaVersion: EPISODE_PLAN_SCHEMA_VERSION,
    requestedPracticeFormat,
    selectedPracticeFormat,
    selectionReason: requestedPracticeFormat === AUTO_PRACTICE_FORMAT
      ? "Mock planner selected the configured neutral default format for auto."
      : "Mock planner honored the explicitly requested practice format.",
    confidence,
    interpretedGoal: "Mock planner placeholder goal. The real planner will interpret the input.",
    groundingMode,
    observedMaterial: buildEmptyMaterialContainer(),
    generatedSupportingMaterial: buildEmptyMaterialContainer(),
    generationBrief: buildNeutralGenerationBrief(selectedPracticeFormat)
  };

  return plan;
}

// Create a deterministic mock planner.
//
// config:
//   - defaultPracticeFormat: neutral format selected for "auto" (must be enabled)
//   - groundingMode: grounding mode reported in plans
//   - confidence: confidence reported in plans
//   - fixturePlan: when provided, planEpisode returns this exact plan after
//     structural validation (lets tests supply explicit plans)
function createMockEpisodePlanner(config) {
  const settings = config && typeof config === "object" ? config : {};
  const defaultPracticeFormat = settings.defaultPracticeFormat || DEFAULT_AUTO_FORMAT;
  const groundingMode = settings.groundingMode || DEFAULT_GROUNDING_MODE;
  const confidence = typeof settings.confidence === "number" ? settings.confidence : DEFAULT_CONFIDENCE;
  const fixturePlan = settings.fixturePlan;

  // normalizedRequest is the output of normalizeEpisodeInputRequest. The mock
  // deliberately ignores normalizedRequest.input contents for selection.
  function planEpisode(normalizedRequest, planOptions) {
    const options = planOptions && typeof planOptions === "object" ? planOptions : {};
    const suppliedFixture = Object.prototype.hasOwnProperty.call(options, "fixturePlan")
      ? options.fixturePlan
      : fixturePlan;

    if (suppliedFixture) {
      const validation = validateEpisodePlan(suppliedFixture);
      if (!validation.ok) {
        return {
          ok: false,
          errorCodes: [MOCK_PLAN_ERROR_CODES.MOCK_PLAN_FIXTURE_INVALID].concat(validation.errorCodes || []),
          userMessage: "Supplied mock fixture plan is structurally invalid."
        };
      }
      return { ok: true, plan: validation.plan };
    }

    const request = normalizedRequest && typeof normalizedRequest === "object" ? normalizedRequest : {};
    const requestedPracticeFormat = request.practiceFormat === AUTO_PRACTICE_FORMAT || !request.practiceFormat
      ? AUTO_PRACTICE_FORMAT
      : request.practiceFormat;

    const selectedPracticeFormat = requestedPracticeFormat === AUTO_PRACTICE_FORMAT
      ? defaultPracticeFormat
      : requestedPracticeFormat;

    if (!isEnabledPracticeFormat(selectedPracticeFormat)) {
      return {
        ok: false,
        errorCodes: [MOCK_PLAN_ERROR_CODES.MOCK_PLAN_DEFAULT_FORMAT_DISABLED],
        userMessage: "Mock planner cannot select a disabled practice format."
      };
    }

    const plan = buildPlan(requestedPracticeFormat, selectedPracticeFormat, {
      groundingMode,
      confidence
    });

    const validation = validateEpisodePlan(plan);
    if (!validation.ok) {
      return validation;
    }

    return { ok: true, plan: validation.plan };
  }

  return { planEpisode };
}

module.exports = {
  DEFAULT_AUTO_FORMAT,
  DEFAULT_GROUNDING_MODE,
  MOCK_PLAN_ERROR_CODES,
  createMockEpisodePlanner
};
