const test = require("node:test");
const assert = require("node:assert/strict");

const {
  ADAPTER_ERROR_CODES,
  adaptEpisodePlanToGenerationInput
} = require("../../server/generation/episodePlanToGenerationInputAdapter");
const {
  PLANNED_GENERATION_INPUT_SCHEMA_VERSION,
  FORMAT_TO_CANONICAL_EPISODE_TYPE,
  VOCABULARY_CONTENT_SOURCES
} = require("../../server/generation/plannedGenerationInputContract");
const { PRACTICE_FORMAT_IDS } = require("../../server/generation/episodePracticeFormatRegistry");
const {
  EPISODE_PLAN_SCHEMA_VERSION,
  GROUNDING_MODES,
  VOCABULARY_ITEM_ORIGINS
} = require("../../server/generation/episodePlanContract");
const { DEFAULT_GENERATION_SETTINGS } = require("../../server/generation/generationSettings");
const { createPlannedGenerationExecutor } = require("../../server/generation/plannedGenerationExecutor");
const { createVocabularyDrillGenerator } = require("../../server/generation/vocabularyDrillGenerator");

const IMAGE_A = { mimeType: "image/jpeg", dataUrl: "data:image/jpeg;base64,AAAA" };
const IMAGE_B = { mimeType: "image/png", dataUrl: "data:image/png;base64,BBBB" };

function emptyMaterial() {
  return { grammarPoints: [], vocabulary: [], examples: [], instructions: [] };
}

function buildBrief(format, overrides) {
  let brief;
  switch (format) {
    case PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL:
      brief = {
        kind: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
        learningTarget: "te-form mastery",
        transformationDimension: "tense",
        sourceMaterialSummary: "supplied sentences",
        generationConstraints: ["keep it natural", "single clause"]
      };
      break;
    case PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE:
      brief = {
        kind: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
        scenario: "ordering coffee",
        communicativeObjective: "make a polite request",
        targetLanguageOrMaterial: "polite request forms",
        generationConstraints: ["two speakers", "short turns"]
      };
      break;
    case PRACTICE_FORMAT_IDS.VOCABULARY_DRILL:
      brief = {
        kind: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
        vocabularySelectionObjective: "review supplied terms",
        // Single ordered per-item request. Distinct supplied terms — the manual
        // mode rejects duplicate supplied items rather than silently dropping
        // them, so the shared default fixture is duplicate-free.
        suppliedVocabularyItems: [
          { value: "term-a", mode: "exact_term" },
          { value: "term-b", mode: "exact_term" },
          { value: "term-c", mode: "exact_term" }
        ],
        topicOrSourceScope: "fruit vocabulary",
        generationConstraints: ["use each term once"]
      };
      break;
    case PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL:
    default:
      brief = {
        kind: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
        targetStructureOrGoal: "te-form chaining",
        progressionObjective: "increase sentence length",
        sourceMaterialSummary: "supplied grammar point",
        generationConstraints: ["one structure", "natural pacing"]
      };
      break;
  }
  return Object.assign(brief, overrides || {});
}

function buildPlan(format, overrides) {
  const base = {
    schemaVersion: EPISODE_PLAN_SCHEMA_VERSION,
    requestedPracticeFormat: "auto",
    selectedPracticeFormat: format,
    selectionReason: "Selected because it fits the interpreted goal.",
    confidence: 0.9,
    interpretedGoal: "Practise the target structure.",
    groundingMode: GROUNDING_MODES.SOURCE_PLUS_GENERATED,
    observedMaterial: emptyMaterial(),
    generatedSupportingMaterial: emptyMaterial(),
    generationBrief: buildBrief(format)
  };
  return Object.assign(base, overrides || {});
}

function buildRequest(overrides) {
  return Object.assign(
    {
      input: { text: "unrelated learner text", images: [] },
      practiceFormat: "auto",
      targetDurationSec: 300
    },
    overrides || {}
  );
}

const FINALIZED_FORMATS = [
  PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
  PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
  PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
  PRACTICE_FORMAT_IDS.VOCABULARY_DRILL
];

for (const format of FINALIZED_FORMATS) {
  test(`adapts a valid plan for ${format}`, () => {
    const request = format === PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL
      ? buildRequest({ input: { text: "", images: [IMAGE_A] } })
      : buildRequest();
    const result = adaptEpisodePlanToGenerationInput(request, buildPlan(format));
    assert.equal(result.ok, true, JSON.stringify(result));
    const planned = result.plannedGenerationInput;
    assert.equal(planned.schemaVersion, PLANNED_GENERATION_INPUT_SCHEMA_VERSION);
    assert.equal(planned.selectedPracticeFormat, format);
    assert.equal(planned.canonicalEpisodeType, FORMAT_TO_CANONICAL_EPISODE_TYPE[format]);
    assert.equal(planned.generatorInput.kind, format);
    assert.equal(planned.targetDurationSec, 300);
    assert.equal(planned.settings.targetDurationSec, 300);
  });
}

test("mapping follows the plan format, not the request text", () => {
  // The request text mentions vocabulary, but the plan selected dialogue.
  const request = buildRequest({ input: { text: "vocabulary list: apple banana", images: [] } });
  const result = adaptEpisodePlanToGenerationInput(request, buildPlan(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.plannedGenerationInput.selectedPracticeFormat, PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
});

test("dialogue folds communicativeObjective and constraints into learnerBoundaryText", () => {
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), buildPlan(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, true, JSON.stringify(result));
  const gi = result.plannedGenerationInput.generatorInput;
  assert.equal(gi.topic, "ordering coffee");
  assert.equal(gi.grammarFocus, "polite request forms");
  assert.match(gi.learnerBoundaryText, /make a polite request/);
  assert.match(gi.learnerBoundaryText, /two speakers/);
  assert.match(gi.learnerBoundaryText, /short turns/);
  assert.deepEqual(gi.bannedConcepts, []);
});

test("progressive folds objectives and constraints into topicPreferences", () => {
  const result = adaptEpisodePlanToGenerationInput(
    buildRequest(),
    buildPlan(PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL)
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  const gi = result.plannedGenerationInput.generatorInput;
  assert.equal(gi.topic, "Practise the target structure.");
  assert.equal(gi.grammarTarget, "te-form chaining");
  assert.equal(gi.learnerLevel, DEFAULT_GENERATION_SETTINGS.learnerLevel);
  const joined = gi.topicPreferences.join("\n");
  assert.match(joined, /increase sentence length/);
  assert.match(joined, /supplied grammar point/);
  assert.match(joined, /one structure/);
  assert.match(joined, /natural pacing/);
});

test("vocabulary manual mode uses only supplied terms and ignores generated vocabulary", () => {
  // OLD CONTRACT (now corrected): the adapter merged brief.suppliedTerms with
  // plan.generatedSupportingMaterial.vocabulary into a single pool. That was
  // wrong — when the user supplies terms, those terms are authoritative and the
  // planner's generated vocabulary must be ignored entirely.
  const plan = buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generatedSupportingMaterial: Object.assign(emptyMaterial(), {
      vocabulary: ["term-b", "term-d", "  term-d  "]
    })
  });
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), plan);
  assert.equal(result.ok, true, JSON.stringify(result));
  const gi = result.plannedGenerationInput.generatorInput;
  assert.equal(gi.contentSource, VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST);
  // Supplied items only (order preserved, none silently removed), with NO
  // generated vocabulary leaking in.
  assert.equal(gi.vocabularyTerms, "term-a\nterm-b\nterm-c");
  assert.equal(gi.topic, "fruit vocabulary");
});

test("vocabulary with an empty term pool falls back to free_topic", () => {
  const plan = buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generationBrief: buildBrief(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { suppliedVocabularyItems: [] })
  });
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), plan);
  assert.equal(result.ok, true, JSON.stringify(result));
  const gi = result.plannedGenerationInput.generatorInput;
  assert.equal(gi.contentSource, VOCABULARY_CONTENT_SOURCES.FREE_TOPIC);
  assert.equal(gi.vocabularyTerms, "");
});

test("vocabulary reports constraints as unapplied rather than discarding them", () => {
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(
    result.plannedGenerationInput.adaptationDiagnostics.unappliedPlanFields.includes(
      "generationBrief.generationConstraints"
    )
  );
});

test("transformation preserves zero images as an array", () => {
  const result = adaptEpisodePlanToGenerationInput(
    buildRequest({ input: { text: "transform me", images: [] } }),
    buildPlan(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL)
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.plannedGenerationInput.generatorInput.images, []);
});

test("transformation carries 13 patterns with three examples each as 39 required items", () => {
  const transformationPatterns = Array.from({ length: 13 }, (_, index) => ({
    sourceForm: `source-${index + 1}`,
    targetForm: `target-${index + 1}`
  }));
  const plan = buildPlan(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL, {
    groundingMode: GROUNDING_MODES.TOPIC_INSPIRED,
    generationBrief: buildBrief(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL, {
      transformationPatterns,
      examplesPerPattern: 3
    })
  });

  const result = adaptEpisodePlanToGenerationInput(buildRequest(), plan);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.plannedGenerationInput.generatorInput.transformationPatterns.length, 13);
  assert.equal(result.plannedGenerationInput.generatorInput.examplesPerPattern, 3);
  assert.equal(result.plannedGenerationInput.generatorInput.requiredItemCount, 39);
});

test("transformation preserves a single image as an array", () => {
  const result = adaptEpisodePlanToGenerationInput(
    buildRequest({ input: { text: "", images: [IMAGE_A] } }),
    buildPlan(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL)
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.plannedGenerationInput.generatorInput.images, [IMAGE_A]);
});

test("transformation preserves multiple images as an array and marks requiresAnalysis", () => {
  const result = adaptEpisodePlanToGenerationInput(
    buildRequest({ input: { text: "", images: [IMAGE_A, IMAGE_B] } }),
    buildPlan(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL)
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  const gi = result.plannedGenerationInput.generatorInput;
  assert.deepEqual(gi.images, [IMAGE_A, IMAGE_B]);
  assert.equal(gi.requiresAnalysis, true);
  assert.match(gi.optionalInstruction, /te-form mastery/);
});

test("adapter does not mutate the request or the plan", () => {
  const request = buildRequest({ input: { text: "", images: [IMAGE_A, IMAGE_B] } });
  const plan = buildPlan(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL);
  const requestCopy = JSON.parse(JSON.stringify(request));
  const planCopy = JSON.parse(JSON.stringify(plan));
  const result = adaptEpisodePlanToGenerationInput(request, plan);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(request, requestCopy);
  assert.deepEqual(plan, planCopy);
});

test("invalid request fails deterministically", () => {
  const result = adaptEpisodePlanToGenerationInput({ input: {}, practiceFormat: "auto" }, buildPlan(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.errorCodes[0], ADAPTER_ERROR_CODES.ADAPTER_REQUEST_INVALID);
});

test("invalid plan fails deterministically", () => {
  const invalidPlan = buildPlan(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, { schemaVersion: "episode_plan_v0" });
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), invalidPlan);
  assert.equal(result.ok, false);
  assert.equal(result.errorCodes[0], ADAPTER_ERROR_CODES.ADAPTER_PLAN_INVALID);
});

test("the produced planned input passes the planned-generation-input contract", () => {
  const { validatePlannedGenerationInput } = require("../../server/generation/plannedGenerationInputContract");
  for (const format of FINALIZED_FORMATS) {
    const request = format === PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL
      ? buildRequest({ input: { text: "", images: [IMAGE_A] } })
      : buildRequest();
    const result = adaptEpisodePlanToGenerationInput(request, buildPlan(format));
    assert.equal(result.ok, true, JSON.stringify(result));
    const validation = validatePlannedGenerationInput(result.plannedGenerationInput);
    assert.equal(validation.ok, true, JSON.stringify(validation));
  }
});

// --- plan/request binding ---

test("auto plan paired with an explicit request is rejected", () => {
  const request = buildRequest({ practiceFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE });
  const plan = buildPlan(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, { requestedPracticeFormat: "auto" });
  const result = adaptEpisodePlanToGenerationInput(request, plan);
  assert.equal(result.ok, false);
  assert.equal(result.errorCodes[0], ADAPTER_ERROR_CODES.ADAPTER_PLAN_REQUEST_MISMATCH);
});

test("explicit plan paired with an auto request is rejected", () => {
  const request = buildRequest({ practiceFormat: "auto" });
  const plan = buildPlan(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    requestedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE
  });
  const result = adaptEpisodePlanToGenerationInput(request, plan);
  assert.equal(result.ok, false);
  assert.equal(result.errorCodes[0], ADAPTER_ERROR_CODES.ADAPTER_PLAN_REQUEST_MISMATCH);
});

test("two different explicit formats are rejected", () => {
  const request = buildRequest({ practiceFormat: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL });
  // The plan must keep selected === requested to be a valid plan, so build a
  // dialogue plan that was explicitly requested as dialogue, paired with a
  // progressive request.
  const plan = buildPlan(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    requestedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE
  });
  const result = adaptEpisodePlanToGenerationInput(request, plan);
  assert.equal(result.ok, false);
  assert.equal(result.errorCodes[0], ADAPTER_ERROR_CODES.ADAPTER_PLAN_REQUEST_MISMATCH);
});

test("matching auto plan and auto request is accepted", () => {
  const request = buildRequest({ practiceFormat: "auto" });
  const plan = buildPlan(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, { requestedPracticeFormat: "auto" });
  const result = adaptEpisodePlanToGenerationInput(request, plan);
  assert.equal(result.ok, true, JSON.stringify(result));
});

test("matching explicit plan and explicit request is accepted", () => {
  const request = buildRequest({ practiceFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE });
  const plan = buildPlan(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    requestedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE
  });
  const result = adaptEpisodePlanToGenerationInput(request, plan);
  assert.equal(result.ok, true, JSON.stringify(result));
});

// --- planning metadata + field accounting ---

test("planningMetadata is populated directly from the plan", () => {
  const plan = buildPlan(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, {
    selectionReason: "Best fit for the goal.",
    confidence: 0.42,
    interpretedGoal: "Order coffee politely."
  });
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), plan);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.plannedGenerationInput.planningMetadata, {
    requestedPracticeFormat: "auto",
    selectionReason: "Best fit for the goal.",
    confidence: 0.42,
    interpretedGoal: "Order coffee politely."
  });
});

test("titleRu is carried into planningMetadata and reported as applied", () => {
  const plan = buildPlan(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, { titleRu: "Заказ в кафе" });
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), plan);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.plannedGenerationInput.planningMetadata.titleRu, "Заказ в кафе");
  assert.ok(result.plannedGenerationInput.adaptationDiagnostics.appliedPlanFields.includes("titleRu"));
});

test("request targetDurationSec is not labelled an applied plan field", () => {
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), buildPlan(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(!result.plannedGenerationInput.adaptationDiagnostics.appliedPlanFields.includes("targetDurationSec"));
});

test("vocabulary reports selection objective as unapplied", () => {
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(
    result.plannedGenerationInput.adaptationDiagnostics.unappliedPlanFields.includes(
      "generationBrief.vocabularySelectionObjective"
    )
  );
});

// --- vocabulary manual term mode (supplied terms are authoritative) ---

function buildVocabularyPlanWithSuppliedTerms(termCount) {
  const items = [];
  for (let i = 0; i < termCount; i += 1) {
    items.push({ value: `term-${i}`, mode: "exact_term" });
  }
  return buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generationBrief: buildBrief(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { suppliedVocabularyItems: items })
  });
}

// The 4/7/10 duration capacity table previously rejected these manual lists.
// Under the corrected contract a user-supplied list is authoritative and must
// NOT be rejected merely for exceeding that table (duration budgeting is a later,
// systemic concern). These are the exact Phase 6 cases that used to fail.
const MANUAL_SUCCESS_CASES = [
  { durationSec: 180, termCount: 5 },
  { durationSec: 300, termCount: 8 }
];

for (const { durationSec, termCount } of MANUAL_SUCCESS_CASES) {
  test(`vocabulary accepts ${termCount} supplied terms at ${durationSec}s (was rejected by old capacity table)`, () => {
    const request = buildRequest({ targetDurationSec: durationSec });
    const result = adaptEpisodePlanToGenerationInput(request, buildVocabularyPlanWithSuppliedTerms(termCount));
    assert.equal(result.ok, true, JSON.stringify(result));
    const gi = result.plannedGenerationInput.generatorInput;
    assert.equal(gi.contentSource, VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST);
    const terms = gi.vocabularyTerms.split("\n");
    // Every supplied term is present exactly once, in supplied order.
    assert.equal(terms.length, termCount);
    for (let i = 0; i < termCount; i += 1) {
      assert.equal(terms[i], `term-${i}`);
    }
    // No supplied term silently removed and no extra term invented.
    const unique = new Set(terms);
    assert.equal(unique.size, termCount);
  });
}

test("vocabulary manual mode preserves a long ordered item list exactly", () => {
  // The single ordered list is authoritative. Eight explicit items are preserved
  // in order; the old 4/7/10 capacity table no longer rejects supplied lists.
  const items = ["a", "b", "c", "d", "e", "f", "g", "h"].map((value) => ({ value, mode: "exact_term" }));
  const plan = buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generationBrief: buildBrief(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
      suppliedVocabularyItems: items
    })
  });
  const result = adaptEpisodePlanToGenerationInput(buildRequest({ targetDurationSec: 300 }), plan);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(
    result.plannedGenerationInput.generatorInput.vocabularyTerms,
    "a\nb\nc\nd\ne\nf\ng\nh"
  );
});

test("vocabulary manual mode rejects only an absurdly large supplied list", () => {
  const plan = buildVocabularyPlanWithSuppliedTerms(51);
  const result = adaptEpisodePlanToGenerationInput(buildRequest({ targetDurationSec: 300 }), plan);
  assert.equal(result.ok, false);
  assert.equal(result.errorCodes[0], ADAPTER_ERROR_CODES.ADAPTER_VOCABULARY_LIST_TOO_LARGE);
  assert.equal(result.diagnostics.suppliedCount, 51);
  assert.equal(result.diagnostics.maxTerms, 50);
});

// --- manual duplicates must NOT be silently removed (Part A) ---

function buildVocabularyPlanWithExactSuppliedTerms(suppliedValues) {
  const items = suppliedValues.map((value) => ({ value, mode: "exact_term" }));
  return buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generationBrief: buildBrief(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { suppliedVocabularyItems: items })
  });
}

test("vocabulary manual mode rejects a duplicate supplied term instead of silently removing it", () => {
  // A duplicate supplied item is a clear failure, never a silent drop.
  const plan = buildVocabularyPlanWithExactSuppliedTerms(["猫", "犬", "猫"]);
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), plan);
  assert.equal(result.ok, false);
  assert.equal(result.errorCodes[0], ADAPTER_ERROR_CODES.ADAPTER_VOCABULARY_DUPLICATE_TERMS);
  // Only safe structural metadata is exposed — never the raw/normalized value.
  assert.equal(result.diagnostics.duplicateCount, 1);
  assert.deepEqual(result.diagnostics.duplicatePositions, [3]);
  assert.deepEqual(result.diagnostics.duplicateModes, ["exact_term"]);
  assert.equal(result.diagnostics.suppliedCount, 3);
  assert.ok(!JSON.stringify(result).includes("猫"));
});

test("vocabulary manual mode rejects a duplicate concept item too", () => {
  const plan = buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generationBrief: buildBrief(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
      suppliedVocabularyItems: [
        { value: "sunny", mode: "requested_concept" },
        { value: "rainy", mode: "requested_concept" },
        { value: "sunny", mode: "requested_concept" }
      ]
    })
  });
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), plan);
  assert.equal(result.ok, false);
  assert.equal(result.errorCodes[0], ADAPTER_ERROR_CODES.ADAPTER_VOCABULARY_DUPLICATE_TERMS);
});

// --- Correction 2: adapter duplicate failures must never echo the raw value ---
//
// The complete returned object (every nested diagnostic and message) is
// serialized and inspected for sentinel values supplied as duplicate items.
// Neither the raw sentinel nor its comparison-normalized (uppercased) form may
// appear anywhere in the failure payload.

test("Correction 2: duplicate exact terms never leak the raw or normalized value", () => {
  const sentinel = "SECRET_ADAPTER_EXACT_101";
  const plan = buildVocabularyPlanWithExactSuppliedTerms([sentinel, "犬", sentinel]);
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), plan);
  assert.equal(result.ok, false);
  assert.equal(result.errorCodes[0], ADAPTER_ERROR_CODES.ADAPTER_VOCABULARY_DUPLICATE_TERMS);
  // Safe structural metadata only.
  assert.equal(result.diagnostics.duplicateCount, 1);
  assert.deepEqual(result.diagnostics.duplicatePositions, [3]);
  assert.deepEqual(result.diagnostics.duplicateModes, ["exact_term"]);
  assert.equal(result.diagnostics.suppliedCount, 3);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(sentinel), false);
  assert.equal(serialized.includes(sentinel.toUpperCase()), false);
  assert.equal(serialized.includes(sentinel.toLowerCase()), false);
});

test("Correction 2: duplicate concepts never leak the raw or normalized value", () => {
  const sentinel = "SECRET_ADAPTER_CONCEPT_102";
  const plan = buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generationBrief: buildBrief(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
      suppliedVocabularyItems: [
        { value: sentinel, mode: "requested_concept" },
        { value: "rainy", mode: "requested_concept" },
        { value: sentinel, mode: "requested_concept" }
      ]
    })
  });
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), plan);
  assert.equal(result.ok, false);
  assert.equal(result.errorCodes[0], ADAPTER_ERROR_CODES.ADAPTER_VOCABULARY_DUPLICATE_TERMS);
  assert.equal(result.diagnostics.duplicateCount, 1);
  assert.deepEqual(result.diagnostics.duplicatePositions, [3]);
  assert.deepEqual(result.diagnostics.duplicateModes, ["requested_concept"]);
  assert.equal(result.diagnostics.suppliedCount, 3);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(sentinel), false);
  assert.equal(serialized.includes(sentinel.toUpperCase()), false);
  assert.equal(serialized.includes(sentinel.toLowerCase()), false);
});

test("vocabulary manual mode preserves distinct supplied terms exactly in supplied order", () => {
  const plan = buildVocabularyPlanWithExactSuppliedTerms(["猫", "犬", "鳥"]);
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), plan);
  assert.equal(result.ok, true, JSON.stringify(result));
  const gi = result.plannedGenerationInput.generatorInput;
  // Order is preserved and no supplied term is silently removed.
  assert.equal(gi.vocabularyTerms, "猫\n犬\n鳥");
  assert.deepEqual(gi.vocabularyTerms.split("\n"), ["猫", "犬", "鳥"]);
});

test("vocabulary manual mode preserves interleaved exact/concept order and per-item modes", () => {
  // The decisive property of the single ordered contract: a mixed list of
  // [exact, concept, exact] keeps its original interleaving and each item keeps
  // its own mode, parallel 1:1 with the emitted term lines.
  const plan = buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generationBrief: buildBrief(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
      suppliedVocabularyItems: [
        { value: "猫", mode: "exact_term" },
        { value: "happiness", mode: "requested_concept" },
        { value: "犬", mode: "exact_term" }
      ]
    })
  });
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), plan);
  assert.equal(result.ok, true, JSON.stringify(result));
  const gi = result.plannedGenerationInput.generatorInput;
  assert.deepEqual(gi.vocabularyTerms.split("\n"), ["猫", "happiness", "犬"]);
  assert.deepEqual(gi.vocabularyItemModes, ["exact_term", "requested_concept", "exact_term"]);
});

// --- auto vocabulary mode (no supplied terms; generated pool may be used) ---

test("auto vocabulary mode uses generated supporting vocabulary", () => {
  const plan = buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generationBrief: buildBrief(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { suppliedVocabularyItems: [] }),
    generatedSupportingMaterial: Object.assign(emptyMaterial(), {
      vocabulary: ["gen-a", "gen-b", "gen-c"]
    })
  });
  const result = adaptEpisodePlanToGenerationInput(buildRequest({ targetDurationSec: 300 }), plan);
  assert.equal(result.ok, true, JSON.stringify(result));
  const gi = result.plannedGenerationInput.generatorInput;
  assert.equal(gi.contentSource, VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST);
  assert.equal(gi.vocabularyTerms, "gen-a\ngen-b\ngen-c");
});

// Legacy targetDurationSec (180/300/420) maps to practiceLength (short/normal/long)
// whose content-volume vocabulary capacities are 5/7/10.
const VOCABULARY_CAPACITY_BY_DURATION = { 180: 5, 300: 7, 420: 10 };
const PRACTICE_LENGTH_BY_DURATION = { 180: "short", 300: "normal", 420: "long" };

for (const [duration, capacity] of Object.entries(VOCABULARY_CAPACITY_BY_DURATION)) {
  const durationSec = Number(duration);
  const practiceLength = PRACTICE_LENGTH_BY_DURATION[durationSec];

  test(`auto vocabulary generated pool at exactly capacity (${capacity}) for ${durationSec}s is accepted`, () => {
    const vocabulary = [];
    for (let i = 0; i < capacity; i += 1) {
      vocabulary.push(`gen-${i}`);
    }
    const plan = buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
      generationBrief: buildBrief(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { suppliedVocabularyItems: [] }),
      generatedSupportingMaterial: Object.assign(emptyMaterial(), { vocabulary })
    });
    const result = adaptEpisodePlanToGenerationInput(buildRequest({ targetDurationSec: durationSec }), plan);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(
      result.plannedGenerationInput.generatorInput.vocabularyTerms.split("\n").length,
      capacity
    );
  });

  test(`auto vocabulary generated pool at capacity + 1 (${capacity + 1}) for ${durationSec}s is rejected`, () => {
    const vocabulary = [];
    for (let i = 0; i < capacity + 1; i += 1) {
      vocabulary.push(`gen-${i}`);
    }
    const plan = buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
      generationBrief: buildBrief(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { suppliedVocabularyItems: [] }),
      generatedSupportingMaterial: Object.assign(emptyMaterial(), { vocabulary })
    });
    const result = adaptEpisodePlanToGenerationInput(buildRequest({ targetDurationSec: durationSec }), plan);
    assert.equal(result.ok, false);
    assert.equal(result.errorCodes[0], ADAPTER_ERROR_CODES.ADAPTER_VOCABULARY_CAPACITY_EXCEEDED);
    assert.deepEqual(result.diagnostics, {
      suppliedCount: capacity + 1,
      capacity,
      practiceLength
    });
  });
}

// --- Part 1 integration: modes flow through the full real execution path ---

// A generation service wrapping the REAL vocabulary drill generator (mock mode).
// It records the exact vocabularyItemModes it receives and CONSUMES them: the
// real generator reads the modes and would fail closed on any misalignment, so a
// successful result proves the modes were forwarded intact and used.
function recordingVocabularyService() {
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "mock" }, {});
  const received = [];
  return {
    received,
    async generateLesson(input) {
      received.push({
        vocabularyItemModes: Array.isArray(input.vocabularyItemModes)
          ? input.vocabularyItemModes.slice()
          : input.vocabularyItemModes,
        vocabularyTerms: input.vocabularyTerms,
        contentSource: input.contentSource
      });
      const result = await generator.generate(input);
      return result.ok
        ? { status: "ok", generationResult: result }
        : { status: "error", errorCodes: [result.errorCode], retryable: false };
    }
  };
}

test("planner -> adapter -> validation -> executor -> generator preserves mixed modes in order", async () => {
  const plan = buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generationBrief: buildBrief(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
      suppliedVocabularyItems: [
        { value: "改札", mode: "exact_term" },
        { value: "座席", mode: "requested_concept" },
        { value: "切符", mode: "exact_term" }
      ]
    })
  });
  const adapted = adaptEpisodePlanToGenerationInput(buildRequest({ targetDurationSec: 180 }), plan);
  assert.equal(adapted.ok, true, JSON.stringify(adapted));

  const service = recordingVocabularyService();
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const result = await executor.execute(adapted.plannedGenerationInput);

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(service.received.length, 1);
  // The mixed interleaving and order survive the entire path.
  assert.deepEqual(
    service.received[0].vocabularyItemModes,
    ["exact_term", "requested_concept", "exact_term"]
  );
  assert.deepEqual(service.received[0].vocabularyTerms.split("\n"), ["改札", "座席", "切符"]);
});

test("a ticket/screen/seat concept reaches the generator as requested_concept, not exact_term", async () => {
  const plan = buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generationBrief: buildBrief(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
      suppliedVocabularyItems: [
        { value: "ticket", mode: "requested_concept" },
        { value: "screen", mode: "requested_concept" },
        { value: "seat", mode: "requested_concept" }
      ]
    })
  });
  const adapted = adaptEpisodePlanToGenerationInput(buildRequest({ targetDurationSec: 180 }), plan);
  assert.equal(adapted.ok, true, JSON.stringify(adapted));

  const service = recordingVocabularyService();
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const result = await executor.execute(adapted.plannedGenerationInput);

  assert.equal(result.ok, true, JSON.stringify(result));
  // Every supplied concept arrives at the generator tagged requested_concept.
  assert.deepEqual(
    service.received[0].vocabularyItemModes,
    ["requested_concept", "requested_concept", "requested_concept"]
  );
  // The generator actually consumed the modes: its diagnostics report three
  // realized concepts (only produced on the requested_concept path).
  const diagnostics = result.generationResult.generationResult.diagnostics || [];
  assert.ok(diagnostics.includes("requested_concept_count=3"), JSON.stringify(diagnostics));
  // No raw supplied concept leaks anywhere into the orchestration result
  // (diagnostics, metadata, or episode). The generator realizes concepts as
  // Japanese, so the English request words must never appear.
  const serialized = JSON.stringify(result);
  for (const raw of ["ticket", "screen", "seat"]) {
    assert.equal(serialized.includes(raw), false, `raw concept leaked: ${raw}`);
  }
});

// --- Vocabulary provenance origin: authored explicitly from plan structure ---

test("adapter emits supplied_source origin for planner-supplied vocabulary items", () => {
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.plannedGenerationInput.generatorInput.vocabularyItemOrigin, VOCABULARY_ITEM_ORIGINS.SUPPLIED_SOURCE);
});

test("adapter emits generated_supporting origin for auto generated vocabulary", () => {
  const plan = buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generationBrief: buildBrief(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { suppliedVocabularyItems: [] }),
    generatedSupportingMaterial: Object.assign(emptyMaterial(), {
      vocabulary: ["用語A", "用語B"]
    })
  });
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), plan);
  assert.equal(result.ok, true, JSON.stringify(result));
  const gi = result.plannedGenerationInput.generatorInput;
  assert.equal(gi.contentSource, VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST);
  assert.equal(gi.vocabularyItemOrigin, VOCABULARY_ITEM_ORIGINS.GENERATED_SUPPORTING);
});

test("adapter emits free_topic origin for a genuine empty pool", () => {
  const plan = buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generationBrief: buildBrief(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, { suppliedVocabularyItems: [] })
  });
  const result = adaptEpisodePlanToGenerationInput(buildRequest(), plan);
  assert.equal(result.ok, true, JSON.stringify(result));
  const gi = result.plannedGenerationInput.generatorInput;
  assert.equal(gi.contentSource, VOCABULARY_CONTENT_SOURCES.FREE_TOPIC);
  assert.equal(gi.vocabularyItemOrigin, VOCABULARY_ITEM_ORIGINS.FREE_TOPIC);
});

// Test 9: origin is preserved unchanged through adapter -> executor -> service.
test("origin is preserved unchanged from adapter through the executor to the service", async () => {
  const plan = buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  const adapted = adaptEpisodePlanToGenerationInput(buildRequest({ targetDurationSec: 180 }), plan);
  assert.equal(adapted.ok, true, JSON.stringify(adapted));
  assert.equal(
    adapted.plannedGenerationInput.generatorInput.vocabularyItemOrigin,
    VOCABULARY_ITEM_ORIGINS.SUPPLIED_SOURCE
  );

  const received = [];
  const service = {
    async generateLesson(input) {
      received.push(input.vocabularyItemOrigin);
      return { status: "ok", generationResult: { kind: "episode_v1_podcast_drill_real" } };
    }
  };
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const result = await executor.execute(adapted.plannedGenerationInput);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(received, [VOCABULARY_ITEM_ORIGINS.SUPPLIED_SOURCE]);
});

// Test 10: a service that mutates the origin it receives cannot alter the
// caller's planned input (deep-clone isolation).
test("a mutating service cannot alter the planned vocabularyItemOrigin", async () => {
  const plan = buildPlan(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  const adapted = adaptEpisodePlanToGenerationInput(buildRequest({ targetDurationSec: 180 }), plan);
  assert.equal(adapted.ok, true, JSON.stringify(adapted));
  const planned = adapted.plannedGenerationInput;
  const snapshot = JSON.parse(JSON.stringify(planned));

  const service = {
    async generateLesson(input) {
      input.vocabularyItemOrigin = "MUTATED";
      return { status: "ok", generationResult: { kind: "episode_v1_podcast_drill_real" } };
    }
  };
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const result = await executor.execute(planned);
  assert.equal(result.ok, true, JSON.stringify(result));
  // The caller's planned input origin is byte-for-byte unchanged.
  assert.deepEqual(planned, snapshot);
  assert.equal(planned.generatorInput.vocabularyItemOrigin, VOCABULARY_ITEM_ORIGINS.SUPPLIED_SOURCE);
});
