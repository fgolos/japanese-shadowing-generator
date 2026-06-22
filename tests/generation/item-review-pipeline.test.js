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
      ? ["requestedTermPreserved"]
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
        checks: { requestedTermPreserved: true },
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
      : ["requestedTermPreserved"]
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

test("shared review rejects missing requestedTermPreserved for manual list", async () => {
  const runner = createReviewRunner({
    reviewerMethod: "reviewVocabularyDrill",
    promptBuilder: () => "prompt",
    requiredChecks: (context) => context.source === "free_topic"
      ? ["topicRelevant"]
      : ["requestedTermPreserved"]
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
