"use strict";

// Study Context v1: the prepared request keeps its scope truthful through planning.
//
// These tests prove the PLUMBING: the scope text reaches the planner untouched, the
// planner is told to carry it into the brief, the request stays topic-inspired, and
// a brief that carries it reaches every format's generator input. They cannot prove
// that a real planner or model obeys the scope; that still needs human inspection
// (see docs/STUDY_CONTEXT.md).

const test = require("node:test");
const assert = require("node:assert/strict");

const { buildPracticeRequest, indexCatalog } = require("../../prototype/scripts/study-context.js");
const { normalizeEpisodeInputRequest } = require("../../server/generation/episodeInputContract");
const {
  buildEpisodePlannerPrompt,
  SOURCE_TEXT_BEGIN_DELIMITER,
  SOURCE_TEXT_END_DELIMITER
} = require("../../server/generation/episodePlannerPromptBuilder");
const { adaptEpisodePlanToGenerationInput } = require("../../server/generation/episodePlanToGenerationInputAdapter");
const { validatePlannedGenerationInput } = require("../../server/generation/plannedGenerationInputContract");
const { buildGenerationServiceInput } = require("../../server/generation/plannedGenerationExecutor");
const { EPISODE_PLAN_SCHEMA_VERSION, GROUNDING_MODES } = require("../../server/generation/episodePlanContract");
const { getSupportedGroundingModes } = require("../../server/generation/groundingPolicy");

const TARA = "\uFF5E\u305F\u3089";
const TEMO = "\uFF5E\u3066\u3082";

const catalog = indexCatalog(require("../../server/data/minna-catalog.json"));
const context = {
  currentLesson: 25,
  currentLessonStatus: "studying",
  currentFocusTopicIds: ["mn-25-tara", "mn-25-temo"],
  reviewTopicIds: [],
  legacyFocusText: []
};
const prepared = buildPracticeRequest(context, catalog).text;
const SCOPE = "Minna no Nihongo 2nd edition: lessons 1-24 encountered, studying lesson 25; no grammar from later lessons";

const FORMATS = [
  "active_production_drill",
  "dialogue_practice",
  "progressive_sentence_drill",
  "guided_grammar_lesson",
  "vocabulary_drill",
  "auto"
];

test("every format accepts the prepared request through the existing strict contract, with no new fields", () => {
  for (const practiceFormat of FORMATS) {
    const result = normalizeEpisodeInputRequest({
      input: { text: prepared, images: [] },
      practiceFormat,
      practiceLength: "normal"
    });
    assert.equal(result.ok, true, `${practiceFormat}: ${JSON.stringify(result)}`);
    assert.equal(result.normalizedRequest.input.text, prepared);
    assert.equal(result.normalizedRequest.practiceFormat, practiceFormat);
  }

  // The contract was not widened to carry study-context fields.
  const widened = normalizeEpisodeInputRequest({
    input: { text: prepared, images: [] },
    practiceFormat: "active_production_drill",
    studyContext: { currentLesson: 25 }
  });
  assert.equal(widened.ok, false);
});

test("the largest request the picker can build for any lesson still passes the existing input contract", () => {
  const data = require("../../server/data/minna-catalog.json");
  for (const lesson of data.lessons) {
    const built = buildPracticeRequest({
      currentLesson: lesson.lessonNumber,
      currentLessonStatus: "studying",
      currentFocusTopicIds: lesson.topics.map((topic) => topic.id),
      reviewTopicIds: [],
      legacyFocusText: ["a typed focus"]
    }, catalog);
    assert.equal(built.ok, true, `lesson ${lesson.lessonNumber}`);
    const result = normalizeEpisodeInputRequest({
      input: { text: built.text, images: [] },
      practiceFormat: "active_production_drill",
      practiceLength: "normal"
    });
    assert.equal(result.ok, true, `lesson ${lesson.lessonNumber}: ${JSON.stringify(result)}`);
  }
});

test("the planner receives the prepared scope verbatim as untrusted learner text, after a rule to carry it into the brief", () => {
  const { systemPrompt, userPrompt } = buildEpisodePlannerPrompt({
    practiceFormat: "active_production_drill",
    input: { text: prepared, images: [] }
  });

  assert.ok(userPrompt.includes(prepared), "the scope text is passed unchanged");
  assert.ok(userPrompt.includes(SOURCE_TEXT_BEGIN_DELIMITER) && userPrompt.includes(SOURCE_TEXT_END_DELIMITER));
  const start = userPrompt.indexOf(SOURCE_TEXT_BEGIN_DELIMITER);
  assert.ok(userPrompt.indexOf(prepared) > start && userPrompt.indexOf(prepared) < userPrompt.indexOf(SOURCE_TEXT_END_DELIMITER));

  const rule = systemPrompt.slice(systemPrompt.indexOf("LEARNER SCOPE"), systemPrompt.indexOf("SELECTABLE FORMATS"));
  assert.match(rule, /copy it faithfully into generationConstraints, and into learnerScope/);
  assert.match(rule, /never replace it with a different or default level/);
  assert.match(rule, /do not plan structures from\s+later lessons/);
  assert.match(rule, /must not make the plan source_bound/);
  assert.match(rule, /not\s+be presented as a quotation or exercise from that textbook/);
  assert.equal(/genki/i.test(rule), false);

  // The prepared text itself never claims textbook content.
  assert.match(prepared, /not a textbook excerpt/);
});

test("a text-only study request cannot be source-bound: the formats a learner can switch between are topic-inspired", () => {
  for (const type of ["active_production_drill", "dialogue_practice", "progressive_grammar_drill", "guided_grammar_lesson"]) {
    assert.deepEqual(getSupportedGroundingModes(type), [GROUNDING_MODES.TOPIC_INSPIRED], type);
  }
});

function emptyMaterial() {
  return { grammarPoints: [], vocabulary: [], examples: [], instructions: [] };
}

// A plan as a planner that followed the LEARNER SCOPE rule would write it.
function planFor(format, brief) {
  return {
    schemaVersion: EPISODE_PLAN_SCHEMA_VERSION,
    requestedPracticeFormat: format,
    selectedPracticeFormat: format,
    selectionReason: "The learner asked for this format.",
    confidence: 0.9,
    interpretedGoal: "Practise the learner's current lesson focus.",
    groundingMode: GROUNDING_MODES.TOPIC_INSPIRED,
    observedMaterial: emptyMaterial(),
    generatedSupportingMaterial: emptyMaterial(),
    generationBrief: { kind: format, ...brief, generationConstraints: [SCOPE] }
  };
}

const BRIEFS = {
  active_production_drill: {
    productionObjective: "say sentences with the focus grammar unaided",
    targetLanguageOrMaterial: `${TARA}, ${TEMO}`,
    learnerScope: SCOPE
  },
  dialogue_practice: {
    scenario: "weekend plans",
    communicativeObjective: "arrange to meet",
    targetLanguageOrMaterial: `${TARA}, ${TEMO}`
  },
  progressive_sentence_drill: {
    targetStructureOrGoal: `${TARA}, ${TEMO}`,
    progressionObjective: "short to longer sentences",
    sourceMaterialSummary: "the learner's own course position",
    learnerScope: SCOPE
  },
  guided_grammar_lesson: {
    grammarFocus: `${TARA}, ${TEMO}`,
    lessonScopeSummary: SCOPE,
    learnerScope: SCOPE
  }
};

function adapt(format) {
  const result = adaptEpisodePlanToGenerationInput(
    { input: { text: prepared, images: [] }, practiceFormat: format, targetDurationSec: 300, practiceLength: "normal" },
    planFor(format, BRIEFS[format])
  );
  assert.equal(result.ok, true, `${format}: ${JSON.stringify(result)}`);
  assert.equal(validatePlannedGenerationInput(result.plannedGenerationInput).ok, true);
  return result.plannedGenerationInput;
}

test("the scope in the brief reaches each format's generator input, and the request stays topic-inspired", () => {
  const active = adapt("active_production_drill");
  assert.match(active.generatorInput.learnerBoundaryText, /lessons 1-24 encountered, studying lesson 25/);
  assert.equal(active.generatorInput.grammarFocus, `${TARA}, ${TEMO}`);
  assert.equal("learnerLevel" in active.generatorInput, false, "no default level competes with the stated scope");
  const service = buildGenerationServiceInput(active);
  assert.match(service.learnerBoundaryText, /studying lesson 25/);
  assert.equal("learnerLevel" in service, false);

  const dialogue = adapt("dialogue_practice");
  assert.match(dialogue.generatorInput.learnerBoundaryText, /studying lesson 25; no grammar from later lessons/);

  const progressive = adapt("progressive_sentence_drill");
  assert.ok(
    progressive.generatorInput.topicPreferences.some((entry) => entry.includes("studying lesson 25")),
    "the scope reaches the progressive generator as a constraint"
  );

  const guided = adapt("guided_grammar_lesson");
  assert.match(guided.generatorInput.learnerBoundaryText, /studying lesson 25/);
  assert.match(guided.generatorInput.sourceMaterial, /studying lesson 25/);

  for (const planned of [active, dialogue, progressive, guided]) {
    assert.equal(planned.grounding.mode, GROUNDING_MODES.TOPIC_INSPIRED);
    assert.deepEqual(planned.grounding.observedMaterial, emptyMaterial(), "nothing is presented as supplied textbook material");
  }
});

test("a prepared Study Context request reaches Progressive and Guided with the Minna scope as the only level statement", () => {
  const progressive = adapt("progressive_sentence_drill");
  const guided = adapt("guided_grammar_lesson");
  for (const planned of [progressive, guided]) {
    assert.equal(planned.generatorInput.learnerScope, SCOPE);
    assert.equal("learnerLevel" in planned.generatorInput, false, "no built-in level competes with the stated scope");
    const service = buildGenerationServiceInput(planned);
    assert.equal(service.learnerScope, SCOPE);
    assert.equal("learnerLevel" in service, false);
  }
  // Active Production and Dialogue never carried the label and still do not.
  assert.equal("learnerLevel" in adapt("dialogue_practice").generatorInput, false);
  assert.equal("learnerLevel" in adapt("active_production_drill").generatorInput, false);
  // The full chain (prompts the provider receives, review, saved episode boundary)
  // is covered in learner-scope-authority.test.js.
});