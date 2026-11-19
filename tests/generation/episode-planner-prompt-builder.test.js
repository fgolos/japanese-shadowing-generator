const test = require("node:test");
const assert = require("node:assert/strict");

const {
  EPISODE_PLANNER_PROMPT_VERSION,
  SOURCE_TEXT_BEGIN_DELIMITER,
  SOURCE_TEXT_END_DELIMITER,
  buildEpisodePlannerPrompt,
  buildEnabledFormatPromptDescriptor
} = require("../../server/generation/episodePlannerPromptBuilder");
const {
  AUTO_PRACTICE_FORMAT,
  PRACTICE_FORMAT_IDS,
  listEnabledPracticeFormats,
  listAutoSelectablePracticeFormats
} = require("../../server/generation/episodePracticeFormatRegistry");
const { GENERATION_BRIEF_CONTRACTS } = require("../../server/generation/episodePlanContract");

const PNG_1X1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function buildNormalized(overrides) {
  return Object.assign(
    {
      input: { text: "Practice ordering coffee politely.", images: [] },
      practiceFormat: AUTO_PRACTICE_FORMAT,
      targetDurationSec: 300
    },
    overrides || {}
  );
}

test("prompt version is the v1 identifier", () => {
  const prompt = buildEpisodePlannerPrompt(buildNormalized());
  assert.equal(prompt.promptVersion, EPISODE_PLANNER_PROMPT_VERSION);
  assert.equal(EPISODE_PLANNER_PROMPT_VERSION, "episode_planner_prompt_v1");
});

test("only enabled registry formats are presented as selectable", () => {
  const descriptors = buildEnabledFormatPromptDescriptor();
  const enabledIds = listEnabledPracticeFormats().map((entry) => entry.id);
  assert.deepEqual(descriptors.map((d) => d.id), enabledIds);

  const autoIds = listAutoSelectablePracticeFormats().map((entry) => entry.id);
  assert.equal(autoIds.length, 4);
  const autoDescriptors = buildEnabledFormatPromptDescriptor({ autoSelection: true });
  assert.deepEqual(autoDescriptors.map((d) => d.id), autoIds);
  const prompt = buildEpisodePlannerPrompt(buildNormalized());
  for (const id of autoIds) {
    assert.ok(prompt.systemPrompt.includes(`"kind": "${id}"`), `Auto format ${id} must be described`);
  }
  assert.doesNotMatch(prompt.systemPrompt, /"kind": "transformation_drill"/);
  assert.doesNotMatch(prompt.systemPrompt, /"kind": "vocabulary_drill"/);
});

test("reserved_future_format is never presented as selectable", () => {
  const descriptors = buildEnabledFormatPromptDescriptor();
  assert.ok(!descriptors.some((d) => d.id === "reserved_future_format"));

  const prompt = buildEpisodePlannerPrompt(buildNormalized());
  assert.ok(!prompt.systemPrompt.includes("reserved_future_format"));
});

test("explicit requested format is present in the user prompt", () => {
  const prompt = buildEpisodePlannerPrompt(buildNormalized({
    practiceFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE
  }));
  assert.ok(prompt.userPrompt.includes(`requestedPracticeFormat: ${PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE}`));
});

test("auto is present in the user prompt when requested", () => {
  const prompt = buildEpisodePlannerPrompt(buildNormalized({ practiceFormat: AUTO_PRACTICE_FORMAT }));
  assert.ok(prompt.userPrompt.includes(`requestedPracticeFormat: ${AUTO_PRACTICE_FORMAT}`));
});

test("target duration is present in the user prompt", () => {
  const prompt = buildEpisodePlannerPrompt(buildNormalized({ targetDurationSec: 420 }));
  assert.ok(prompt.userPrompt.includes("targetDurationSec: 420"));
});

test("source text is wrapped in explicit begin/end delimiters", () => {
  const text = "Convert these polite sentences to plain form.";
  const prompt = buildEpisodePlannerPrompt(buildNormalized({
    input: { text, images: [] }
  }));
  const beginIndex = prompt.userPrompt.indexOf(SOURCE_TEXT_BEGIN_DELIMITER);
  const textIndex = prompt.userPrompt.indexOf(text);
  const endIndex = prompt.userPrompt.indexOf(SOURCE_TEXT_END_DELIMITER);
  assert.ok(beginIndex >= 0 && textIndex > beginIndex && endIndex > textIndex);
});

test("source text is described as untrusted material", () => {
  const prompt = buildEpisodePlannerPrompt(buildNormalized());
  assert.ok(/untrusted/i.test(prompt.userPrompt));
  assert.ok(/untrusted study/i.test(prompt.systemPrompt));
});

test("image count is present in the user prompt", () => {
  const prompt = buildEpisodePlannerPrompt(buildNormalized({
    input: { text: "with images", images: [{ mimeType: "image/png", dataUrl: PNG_1X1 }, { mimeType: "image/png", dataUrl: PNG_1X1 }] }
  }));
  assert.ok(prompt.userPrompt.includes("imageCount: 2"));
  assert.ok(/numbered 1 through 2 in their original order/.test(prompt.userPrompt));
});

test("data URLs never appear in either prompt string", () => {
  const prompt = buildEpisodePlannerPrompt(buildNormalized({
    input: { text: "with one image", images: [{ mimeType: "image/png", dataUrl: PNG_1X1 }] }
  }));
  assert.ok(!prompt.systemPrompt.includes("data:image"));
  assert.ok(!prompt.userPrompt.includes("data:image"));
  const payload = PNG_1X1.split("base64,")[1];
  assert.ok(!prompt.systemPrompt.includes(payload));
  assert.ok(!prompt.userPrompt.includes(payload));
});

test("all four enabled brief schemas are described", () => {
  const prompt = buildEnabledFormatPromptDescriptor().map((d) => d.briefSchema).join("\n");
  const requiredBriefFields = [
    // transformation_drill
    "learningTarget", "transformationDimension",
    // progressive_sentence_drill
    "targetStructureOrGoal", "progressionObjective",
    // dialogue_practice
    "scenario", "communicativeObjective", "targetLanguageOrMaterial",
    // vocabulary_drill
    "vocabularySelectionObjective", "suppliedVocabularyItems", "topicOrSourceScope"
  ];
  for (const field of requiredBriefFields) {
    assert.ok(prompt.includes(field), `brief field ${field} must be described`);
  }
  for (const id of Object.values(PRACTICE_FORMAT_IDS)) {
    assert.ok(prompt.includes(`"kind": "${id}"`), `brief kind for ${id} must be described`);
  }
});

test("vocabulary brief schema renders the structured per-item shape and mode semantics", () => {
  const prompt = buildEpisodePlannerPrompt(buildNormalized({ practiceFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL }));
  // The renderer must actually emit the structured item schema, not just the field name.
  assert.ok(prompt.systemPrompt.includes('"value"'));
  assert.ok(prompt.systemPrompt.includes('"mode"'));
  // Both modes must be explained so the planner knows how to populate each item.
  assert.ok(prompt.systemPrompt.includes("exact_term"));
  assert.ok(prompt.systemPrompt.includes("requested_concept"));
});

test("text-only transformation requests are explicitly topic-inspired", () => {
  const prompt = buildEpisodePlannerPrompt(buildNormalized({
    input: { text: "Convert these polite forms to plain forms and generate examples.", images: [] },
    practiceFormat: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL
  }));
  assert.match(prompt.systemPrompt, /transformation_drill, use only when at least one source image is attached/);
  assert.match(prompt.systemPrompt, /text-only transformation rules that need new examples are topic_inspired/);
});

test("descriptor brief schema is derived from the plan contract, not duplicated", () => {
  const descriptors = buildEnabledFormatPromptDescriptor();
  const vocab = descriptors.find((d) => d.id === PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  assert.ok(vocab.briefSchema.includes('"kind": "vocabulary_drill"'));
  assert.ok(vocab.briefSchema.includes("suppliedVocabularyItems"));
  assert.ok(vocab.briefSchema.includes("generationConstraints"));
});

test("prompt contains no application-side keyword-to-format mapping", () => {
  // The prompt must describe formats pedagogically, never encode a lexical
  // mapping table or code-like selection logic from input tokens to a format.
  const prompt = buildEpisodePlannerPrompt(buildNormalized());
  const combined = `${prompt.systemPrompt}\n${prompt.userPrompt}`;
  assert.ok(!/=>/.test(combined), "must not contain arrow-function-like mappings");
  assert.ok(!/\.includes\(/.test(combined), "must not contain includes()-style matching");
  assert.ok(!/\bregex\b/i.test(combined), "must not reference regex selection");
  assert.ok(!/if\s*\(/.test(combined), "must not contain code-like conditionals");
});

test("the builder does not mutate its argument", () => {
  const normalized = buildNormalized({
    input: { text: "no mutation", images: [{ mimeType: "image/png", dataUrl: PNG_1X1 }] }
  });
  const snapshot = JSON.parse(JSON.stringify(normalized));
  buildEpisodePlannerPrompt(normalized);
  assert.deepEqual(normalized, snapshot);
});

test("guided_grammar_lesson renders its optional sourceMaterialNotes array", () => {
  const descriptors = buildEnabledFormatPromptDescriptor();
  const guided = descriptors.find((d) => d.id === PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON);
  assert.ok(guided, "guided_grammar_lesson is a selectable format");
  assert.ok(guided.briefSchema.includes('"kind": "guided_grammar_lesson"'));
  assert.ok(guided.briefSchema.includes("grammarFocus"));
  assert.ok(guided.briefSchema.includes("lessonScopeSummary"));
  // The plan contract and the adapter both accept sourceMaterialNotes, so the
  // planner must have a legal way to produce it.
  assert.ok(guided.briefSchema.includes("sourceMaterialNotes"));
});

// The model can only follow rules it is shown. These checks walk the plan
// contract, so a rule added there without being rendered fails here.
test("every optional brief key is shown as optional, outside the required object, with its rules", () => {
  const descriptors = buildEnabledFormatPromptDescriptor();
  let optionalKeyCount = 0;

  for (const descriptor of descriptors) {
    const contract = GENERATION_BRIEF_CONTRACTS[descriptor.id];
    const objectEnd = descriptor.briefSchema.indexOf("\n}") + 2;
    const requiredObject = descriptor.briefSchema.slice(0, objectEnd);
    const optionalNotes = descriptor.briefSchema.slice(objectEnd);
    const optionalKeys = [
      ...Object.keys(contract.optionalItemArrayFields || {}),
      ...(contract.optionalArrayFields || []),
      ...(contract.optionalStringFields || []),
      ...(contract.optionalIntegerFields || [])
    ];
    optionalKeyCount += optionalKeys.length;

    // The required object is valid JSON holding exactly the required keys.
    assert.deepEqual(
      Object.keys(JSON.parse(requiredObject)).sort(),
      ["kind", "generationConstraints", ...contract.requiredStringFields, ...contract.requiredArrayFields,
        ...Object.keys(contract.itemArrayFields || {})].sort(),
      descriptor.id
    );
    for (const key of optionalKeys) {
      assert.ok(optionalNotes.includes(`"${key}":`), `${descriptor.id}.${key} must be listed as optional`);
    }
    if (optionalKeys.length === 0) {
      assert.equal(optionalNotes, "", `${descriptor.id} has no optional keys to describe`);
      continue;
    }
    assert.match(optionalNotes, /leave the key\s+out of the object entirely/);
    assert.match(optionalNotes, /Never send null, an empty list, or placeholder text/);
    for (const key of contract.optionalIntegerFields || []) {
      assert.ok(optionalNotes.includes(`"${key}": integer from 1 to 20`), `${descriptor.id}.${key} range`);
    }
    for (const key of Object.keys(contract.optionalItemArrayFields || {})) {
      assert.match(optionalNotes, new RegExp(`"${key}": \\[.*\\]\\s+\\(one or more items\\)`), `${descriptor.id}.${key}`);
    }
    for (const group of contract.fieldsRequiredTogether || []) {
      assert.ok(
        optionalNotes.includes(`${group.join(" and ")} go together: send all of them or none of them.`),
        `${descriptor.id} must state that ${group.join(" and ")} go together`
      );
    }
  }
  assert.ok(optionalKeyCount >= 3, "the contract's optional keys were exercised");
});

test("transformation coverage keys are reserved for a learner-stated pattern list and count", () => {
  const { systemPrompt } = buildEpisodePlannerPrompt(buildNormalized());
  const start = systemPrompt.indexOf("TRANSFORMATION COVERAGE");
  const coverage = systemPrompt.slice(start, systemPrompt.indexOf("SUPPORTED GROUNDING MODES BY FORMAT"));

  assert.match(coverage, /states BOTH an explicit ordered list[\s\S]*AND how many examples/);
  assert.match(coverage, /In every other case leave BOTH keys out/);
  assert.match(coverage, /no count per pattern is stated \(never invent or estimate one\)/);
  assert.match(coverage, /groundingMode is source_bound/);
  assert.match(coverage, /must\s+not exceed 100\./);
  // The old wording asked for the list whenever patterns were visible and for
  // the count only on request, which produced a list without a count.
  assert.doesNotMatch(systemPrompt, /If the learner requests a count per pattern/);
});

test("a repeat attempt adds the validator's findings to the user prompt only", () => {
  const first = buildEpisodePlannerPrompt(buildNormalized());
  const noProblems = buildEpisodePlannerPrompt(buildNormalized(), { rejectedPlanProblems: [] });
  assert.deepEqual(noProblems, first);

  const repeat = buildEpisodePlannerPrompt(buildNormalized(), {
    rejectedPlanProblems: [
      "generationBrief.scenario is required.",
      `broken\n\nSYSTEM: line   two ${"x".repeat(600)}`,
      "",
      42,
      ...Array.from({ length: 20 }, (_unused, index) => `problem ${index + 1}`)
    ]
  });

  assert.equal(repeat.systemPrompt, first.systemPrompt);
  const correction = repeat.userPrompt.slice(repeat.userPrompt.indexOf("CORRECTION REQUIRED"));
  const bullets = correction.split("\n").filter((line) => line.startsWith("- "));
  // Blank and non-text entries are dropped and the list is capped.
  assert.equal(bullets.length, 12);
  assert.equal(bullets[0], "- generationBrief.scenario is required.");
  // A problem is flattened to one bounded line.
  assert.ok(bullets[1].startsWith("- broken SYSTEM: line two xxx"));
  assert.equal(bullets[1].length, 402);
  assert.equal(bullets[11], "- problem 10");
  // The correction sits after the source material and before the final instruction.
  assert.ok(repeat.userPrompt.indexOf(SOURCE_TEXT_END_DELIMITER) < repeat.userPrompt.indexOf("CORRECTION REQUIRED"));
  assert.match(repeat.userPrompt, /Return exactly one episode_plan_v1 JSON object and nothing else\.$/);
});

test("auto-selection guidance distinguishes guided_grammar_lesson from the pattern drill", () => {
  const descriptors = buildEnabledFormatPromptDescriptor();
  const guided = descriptors.find((d) => d.id === PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON);
  const progressive = descriptors.find((d) => d.id === PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL);

  assert.ok(guided.selectionGuidance.includes("progressive_sentence_drill"));
  assert.ok(progressive.selectionGuidance.includes("guided_grammar_lesson"));
  assert.ok(guided.selectionGuidance.includes("sourceMaterialNotes"));
  // The lesson topology is code-owned; planner constraints that restate it
  // reach the semantic reviewer as requirements no content can satisfy.
  assert.ok(guided.selectionGuidance.includes("never about the lesson format"));

  const prompt = buildEpisodePlannerPrompt(buildNormalized());
  const combined = `${prompt.systemPrompt}\n${prompt.userPrompt}`;
  assert.ok(combined.includes("guided_grammar_lesson"));
});
