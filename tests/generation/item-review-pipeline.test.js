const test = require("node:test");
const assert = require("node:assert/strict");

const { createReviewRunner } = require("../../server/generation/itemReviewPipeline");

function buildItems() {
  return [
    { id: "item-1", sourcePromptJa: "文。", answerJa: "答え。", englishMeaning: "answer." }
  ];
}

function buildAdapter(rawOutput) {
  return {
    async reviewVocabularyDrill() {
      return { rawOutput: JSON.stringify(rawOutput) };
    },
    async reviewTransformationDrill() {
      return { rawOutput: JSON.stringify(rawOutput) };
    }
  };
}

test("shared review rejects unexpected raw fields before normalization", async () => {
  const runner = createReviewRunner({
    reviewerMethod: "reviewVocabularyDrill",
    promptBuilder: () => "prompt",
    requiredChecks: ["topicRelevant"],
    responseValidator: (response) => ({
      valid: true,
      parsedResponse: response.map(({ extraField, ...rest }) => rest)
    })
  });

  const result = await runner(
    buildAdapter([
      {
        id: "item-1",
        valid: true,
        checks: { topicRelevant: true },
        reason: null,
        extraField: "unexpected"
      }
    ]),
    buildItems(),
    { source: "free_topic" },
    "real"
  );

  assert.equal(result.ok, false);
  assert.ok((result.diagnostics || []).includes("validation_error_max_attempts"));
});

test("shared review rejects forbidden content fields before normalization", async () => {
  const runner = createReviewRunner({
    reviewerMethod: "reviewTransformationDrill",
    promptBuilder: () => "prompt",
    requiredChecks: ["meaningPreserved"],
    forbiddenReviewFields: ["sourcePromptJa", "answerJa", "englishMeaning"]
  });

  const result = await runner(
    buildAdapter([
      {
        id: "item-1",
        valid: true,
        checks: { meaningPreserved: true },
        reason: null,
        sourcePromptJa: "改変"
      }
    ]),
    buildItems(),
    {},
    "real"
  );

  assert.equal(result.ok, false);
  assert.ok((result.diagnostics || []).includes("validation_error_max_attempts"));
});

test("shared review reason typing is strict", async () => {
  const runner = createReviewRunner({
    reviewerMethod: "reviewVocabularyDrill",
    promptBuilder: () => "prompt",
    requiredChecks: ["topicRelevant"]
  });

  const result = await runner(
    buildAdapter([
      {
        id: "item-1",
        valid: false,
        checks: { topicRelevant: false },
        reason: { message: "not string" }
      }
    ]),
    buildItems(),
    { source: "free_topic" },
    "real"
  );

  assert.equal(result.ok, false);
  assert.ok((result.diagnostics || []).includes("validation_error_max_attempts"));
});

test("shared review supports context-dependent required checks", async () => {
  const runner = createReviewRunner({
    reviewerMethod: "reviewVocabularyDrill",
    promptBuilder: () => "prompt",
    requiredChecks: (context) => context.source === "manual_vocabulary_list"
      ? ["exactTermPreserved"]
      : ["topicRelevant"]
  });

  const freeResult = await runner(
    buildAdapter([
      {
        id: "item-1",
        valid: true,
        checks: { topicRelevant: true },
        reason: null
      }
    ]),
    buildItems(),
    { source: "free_topic" },
    "real"
  );
  assert.equal(freeResult.ok, true, JSON.stringify(freeResult, null, 2));

  const manualResult = await runner(
    buildAdapter([
      {
        id: "item-1",
        valid: true,
        checks: { exactTermPreserved: true },
        reason: null
      }
    ]),
    buildItems(),
    { source: "manual_vocabulary_list" },
    "real"
  );
  assert.equal(manualResult.ok, true, JSON.stringify(manualResult, null, 2));
});

test("shared review rejects missing topicRelevant for free_topic", async () => {
  const runner = createReviewRunner({
    reviewerMethod: "reviewVocabularyDrill",
    promptBuilder: () => "prompt",
    requiredChecks: (context) => context.source === "free_topic"
      ? ["topicRelevant"]
      : ["exactTermPreserved"]
  });

  const result = await runner(
    buildAdapter([
      {
        id: "item-1",
        valid: true,
        checks: {},
        reason: null
      }
    ]),
    buildItems(),
    { source: "free_topic" },
    "real"
  );

  assert.equal(result.ok, false);
  assert.ok((result.diagnostics || []).includes("validation_error_max_attempts"));
});

test("shared review rejects missing exactTermPreserved for manual list", async () => {
  const runner = createReviewRunner({
    reviewerMethod: "reviewVocabularyDrill",
    promptBuilder: () => "prompt",
    requiredChecks: (context) => context.source === "free_topic"
      ? ["topicRelevant"]
      : ["exactTermPreserved"]
  });

  const result = await runner(
    buildAdapter([
      {
        id: "item-1",
        valid: true,
        checks: {},
        reason: null
      }
    ]),
    buildItems(),
    { source: "manual_vocabulary_list" },
    "real"
  );

  assert.equal(result.ok, false);
  assert.ok((result.diagnostics || []).includes("validation_error_max_attempts"));
});

test("shared review supports per-item required checks unioned by item id", async () => {
  // The decisive property of mode-specific review: two items in one batch can
  // require *different* checks, selected per item. Each item's own check is
  // enforced for both boolean truthiness and valid/checks consistency.
  const runner = createReviewRunner({
    reviewerMethod: "reviewVocabularyDrill",
    promptBuilder: () => "prompt",
    requiredChecks: ["meaningAccurate"],
    perItemRequiredChecks: (item, index) => index === 0
      ? ["exactTermPreserved"]
      : ["requestedConceptAligned"]
  });

  const items = [
    { id: "item-1", sourcePromptJa: "文。", answerJa: "答え。", englishMeaning: "answer." },
    { id: "item-2", sourcePromptJa: "文。", answerJa: "答え。", englishMeaning: "answer." }
  ];

  // Both items pass when each carries its own mode-specific check.
  const okResult = await runner(
    buildAdapter([
      { id: "item-1", valid: true, checks: { meaningAccurate: true, exactTermPreserved: true }, reason: null },
      { id: "item-2", valid: true, checks: { meaningAccurate: true, requestedConceptAligned: true }, reason: null }
    ]),
    items,
    { source: "manual_vocabulary_list" },
    "real"
  );
  assert.equal(okResult.ok, true, JSON.stringify(okResult, null, 2));

  // The concept item is rejected if it is given the exact-term check instead of
  // its own requestedConceptAligned check.
  const wrongCheckResult = await runner(
    buildAdapter([
      { id: "item-1", valid: true, checks: { meaningAccurate: true, exactTermPreserved: true }, reason: null },
      { id: "item-2", valid: true, checks: { meaningAccurate: true, exactTermPreserved: true }, reason: null }
    ]),
    items,
    { source: "manual_vocabulary_list" },
    "real"
  );
  assert.equal(wrongCheckResult.ok, false);
  assert.ok((wrongCheckResult.diagnostics || []).includes("validation_error_max_attempts"));
});

// ---------------------------------------------------------------------------
// Strict closed check-set mechanism (opt-in per item).
// ---------------------------------------------------------------------------

const STRICT_COMMON_CHECKS = [
  "fullReadingCorrect",
  "latinPronunciationsCorrect",
  "pronunciationsConsistent",
  "meaningAccurate",
  "collocationNatural",
  "exampleUsesIntendedSense",
  "exampleMeaningAligned",
  "naturalJapanese",
  "learnerLevelAppropriate"
];

function strictSetFor(source, mode) {
  if (String(source).trim().toLowerCase() === "manual_vocabulary_list") {
    return [...STRICT_COMMON_CHECKS, mode === "requested_concept" ? "requestedConceptAligned" : "exactTermPreserved"];
  }
  return [...STRICT_COMMON_CHECKS, "topicRelevant"];
}

function strictChecks(names, overrides) {
  const checks = {};
  for (const name of names) {
    checks[name] = true;
  }
  return Object.assign(checks, overrides || {});
}

function buildStrictVocabularyRunner() {
  return createReviewRunner({
    reviewerMethod: "reviewVocabularyDrill",
    promptBuilder: () => "prompt",
    requiredChecks: [],
    perItemStrictChecks: (item, index, context) => {
      const modes = Array.isArray(context && context.itemModes) ? context.itemModes : [];
      return strictSetFor(context && context.source, modes[index]);
    }
  });
}

test("strict check set: correct exact_term check set passes", async () => {
  const runner = buildStrictVocabularyRunner();
  const result = await runner(
    buildAdapter([
      { id: "item-1", valid: true, checks: strictChecks(strictSetFor("manual_vocabulary_list", "exact_term")), reason: null }
    ]),
    buildItems(),
    { source: "manual_vocabulary_list", itemModes: ["exact_term"] },
    "real"
  );
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
});

test("strict check set: correct requested_concept check set passes", async () => {
  const runner = buildStrictVocabularyRunner();
  const result = await runner(
    buildAdapter([
      { id: "item-1", valid: true, checks: strictChecks(strictSetFor("manual_vocabulary_list", "requested_concept")), reason: null }
    ]),
    buildItems(),
    { source: "manual_vocabulary_list", itemModes: ["requested_concept"] },
    "real"
  );
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
});

test("strict check set: concept item carrying only exactTermPreserved fails", async () => {
  const runner = buildStrictVocabularyRunner();
  // requested_concept item supplies the exact-term check instead of its own
  // requestedConceptAligned check: the required check is missing AND the
  // exact-term check is unexpected.
  const checks = strictChecks(STRICT_COMMON_CHECKS, { exactTermPreserved: true });
  const result = await runner(
    buildAdapter([{ id: "item-1", valid: true, checks, reason: null }]),
    buildItems(),
    { source: "manual_vocabulary_list", itemModes: ["requested_concept"] },
    "real"
  );
  assert.equal(result.ok, false);
  assert.ok((result.diagnostics || []).includes("validation_error_max_attempts"));
});

test("strict check set: concept item carrying both mode checks fails", async () => {
  const runner = buildStrictVocabularyRunner();
  const checks = strictChecks(STRICT_COMMON_CHECKS, { requestedConceptAligned: true, exactTermPreserved: true });
  const result = await runner(
    buildAdapter([{ id: "item-1", valid: true, checks, reason: null }]),
    buildItems(),
    { source: "manual_vocabulary_list", itemModes: ["requested_concept"] },
    "real"
  );
  assert.equal(result.ok, false);
  assert.ok((result.diagnostics || []).includes("validation_error_max_attempts"));
});

test("strict check set: exact-term item carrying both mode checks fails", async () => {
  const runner = buildStrictVocabularyRunner();
  const checks = strictChecks(STRICT_COMMON_CHECKS, { exactTermPreserved: true, requestedConceptAligned: true });
  const result = await runner(
    buildAdapter([{ id: "item-1", valid: true, checks, reason: null }]),
    buildItems(),
    { source: "manual_vocabulary_list", itemModes: ["exact_term"] },
    "real"
  );
  assert.equal(result.ok, false);
  assert.ok((result.diagnostics || []).includes("validation_error_max_attempts"));
});

test("strict check set: free-topic item carrying either manual-mode check fails", async () => {
  const runner = buildStrictVocabularyRunner();

  const withExactTerm = await runner(
    buildAdapter([
      { id: "item-1", valid: true, checks: strictChecks(STRICT_COMMON_CHECKS, { topicRelevant: true, exactTermPreserved: true }), reason: null }
    ]),
    buildItems(),
    { source: "free_topic", itemModes: [] },
    "real"
  );
  assert.equal(withExactTerm.ok, false);
  assert.ok((withExactTerm.diagnostics || []).includes("validation_error_max_attempts"));

  const withConcept = await runner(
    buildAdapter([
      { id: "item-1", valid: true, checks: strictChecks(STRICT_COMMON_CHECKS, { topicRelevant: true, requestedConceptAligned: true }), reason: null }
    ]),
    buildItems(),
    { source: "free_topic", itemModes: [] },
    "real"
  );
  assert.equal(withConcept.ok, false);
  assert.ok((withConcept.diagnostics || []).includes("validation_error_max_attempts"));
});

test("strict check set: an arbitrary unknown check key fails", async () => {
  const runner = buildStrictVocabularyRunner();
  const checks = strictChecks(strictSetFor("free_topic"), { totallyMadeUpCheck: true });
  const result = await runner(
    buildAdapter([{ id: "item-1", valid: true, checks, reason: null }]),
    buildItems(),
    { source: "free_topic", itemModes: [] },
    "real"
  );
  assert.equal(result.ok, false);
  assert.ok((result.diagnostics || []).includes("validation_error_max_attempts"));
});

test("strict check set: non-strict reviewers tolerate extra check keys (unaffected)", async () => {
  // A reviewer that does NOT opt into strict mode keeps the prior behavior:
  // additional check keys beyond the required ones are tolerated.
  const runner = createReviewRunner({
    reviewerMethod: "reviewTransformationDrill",
    promptBuilder: () => "prompt",
    requiredChecks: ["meaningPreserved"]
  });

  const result = await runner(
    buildAdapter([
      { id: "item-1", valid: true, checks: { meaningPreserved: true, extraInformationalCheck: true }, reason: null }
    ]),
    buildItems(),
    {},
    "real"
  );
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
});

test("malformed mock fixture is rejected by shared validator", async () => {
  const runner = createReviewRunner({
    reviewerMethod: "reviewVocabularyDrill",
    promptBuilder: () => "prompt",
    requiredChecks: ["topicRelevant"],
    mockMaker: () => ({ not: "an array" })
  });

  const result = await runner(
    null,
    buildItems(),
    { source: "free_topic" },
    "mock"
  );

  assert.equal(result.ok, false);
  assert.ok((result.diagnostics || []).includes("mock_review_validation_error"));
});

test("missing mockMaker fails closed", async () => {
  const runner = createReviewRunner({
    reviewerMethod: "reviewVocabularyDrill",
    promptBuilder: () => "prompt",
    requiredChecks: ["topicRelevant"]
  });

  const result = await runner(null, buildItems(), { source: "free_topic" }, "mock");

  assert.equal(result.ok, false);
  assert.ok((result.diagnostics || []).includes("missing_mock_maker"));
});

test("transformation-style review behavior remains valid", async () => {
  const runner = createReviewRunner({
    reviewerMethod: "reviewTransformationDrill",
    promptBuilder: () => "prompt",
    requiredChecks: [
      "sourceFormCorrect",
      "targetFormCorrect",
      "tensePreserved",
      "polarityPreserved",
      "meaningPreserved",
      "naturalJapanese"
    ],
    forbiddenReviewFields: ["sourcePromptJa", "answerJa", "englishMeaning"]
  });

  const result = await runner(
    buildAdapter([
      {
        id: "item-1",
        valid: true,
        checks: {
          sourceFormCorrect: true,
          targetFormCorrect: true,
          tensePreserved: true,
          polarityPreserved: true,
          meaningPreserved: true,
          naturalJapanese: true
        },
        reason: null
      }
    ]),
    buildItems(),
    {},
    "real"
  );

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
});
