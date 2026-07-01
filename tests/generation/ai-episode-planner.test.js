const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { createAiEpisodePlanner, AI_EPISODE_PLANNER_ERROR_CODES } = require("../../server/generation/aiEpisodePlanner");
const {
  EPISODE_PLAN_SCHEMA_VERSION,
  GROUNDING_MODES
} = require("../../server/generation/episodePlanContract");
const { PRACTICE_FORMAT_IDS, AUTO_PRACTICE_FORMAT } = require("../../server/generation/episodePracticeFormatRegistry");

function buildBrief(format) {
  switch (format) {
    case PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL:
      return {
        kind: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
        learningTarget: "te-form",
        transformationDimension: "tense",
        sourceMaterialSummary: "supplied sentences",
        generationConstraints: ["keep it natural"]
      };
    case PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE:
      return {
        kind: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
        scenario: "ordering coffee",
        communicativeObjective: "make a request",
        targetLanguageOrMaterial: "polite requests",
        generationConstraints: ["two speakers"]
      };
    case PRACTICE_FORMAT_IDS.VOCABULARY_DRILL:
      return {
        kind: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
        vocabularySelectionObjective: "review supplied terms",
        suppliedVocabularyItems: [{ value: "term-a", mode: "exact_term" }],
        topicOrSourceScope: "fruit",
        generationConstraints: ["use each term"]
      };
    case PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL:
    default:
      return {
        kind: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
        targetStructureOrGoal: "build sentences",
        progressionObjective: "increase length",
        sourceMaterialSummary: "supplied grammar point",
        generationConstraints: ["one structure"]
      };
  }
}

function emptyMaterial() {
  return { grammarPoints: [], vocabulary: [], examples: [], instructions: [] };
}

function buildValidPlan(overrides) {
  const selectedPracticeFormat =
    (overrides && overrides.selectedPracticeFormat) || PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL;
  return Object.assign(
    {
      schemaVersion: EPISODE_PLAN_SCHEMA_VERSION,
      requestedPracticeFormat: AUTO_PRACTICE_FORMAT,
      selectedPracticeFormat,
      selectionReason: "Selected because it fits the interpreted goal.",
      confidence: 0.9,
      interpretedGoal: "Practise the target structure.",
      groundingMode: GROUNDING_MODES.SOURCE_PLUS_GENERATED,
      observedMaterial: emptyMaterial(),
      generatedSupportingMaterial: emptyMaterial(),
      generationBrief: buildBrief(selectedPracticeFormat)
    },
    overrides || {}
  );
}

function recordingProvider(responder) {
  const provider = {
    callCount: 0,
    lastArgs: null,
    async generateEpisodePlan(args) {
      provider.callCount += 1;
      provider.lastArgs = args;
      return responder(args, provider.callCount);
    }
  };
  return provider;
}

function succeedWith(plan) {
  return recordingProvider(async () => ({
    ok: true,
    rawOutput: JSON.stringify(plan),
    providerMeta: { provider: "azure_openai", transport: "azure_chat_completions", model: "gpt-4o" }
  }));
}

function buildRequest(overrides) {
  return Object.assign(
    { input: { text: "I want to practise ordering coffee politely." }, practiceFormat: AUTO_PRACTICE_FORMAT, targetDurationSec: 300 },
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
  test(`valid explicit request for ${format} succeeds`, async () => {
    const plan = buildValidPlan({ requestedPracticeFormat: format, selectedPracticeFormat: format });
    const provider = succeedWith(plan);
    const planner = createAiEpisodePlanner({}, { provider });
    const result = await planner.planEpisode(buildRequest({ practiceFormat: format }));

    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.plan.requestedPracticeFormat, format);
    assert.equal(result.plan.selectedPracticeFormat, format);
    assert.equal(provider.callCount, 1);
  });

  test(`valid auto request selecting ${format} succeeds`, async () => {
    const plan = buildValidPlan({ requestedPracticeFormat: AUTO_PRACTICE_FORMAT, selectedPracticeFormat: format });
    const provider = succeedWith(plan);
    const planner = createAiEpisodePlanner({}, { provider });
    const result = await planner.planEpisode(buildRequest({ practiceFormat: AUTO_PRACTICE_FORMAT }));

    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.plan.requestedPracticeFormat, AUTO_PRACTICE_FORMAT);
    assert.equal(result.plan.selectedPracticeFormat, format);
  });
}

test("planEpisode always returns a promise and is awaited", async () => {
  let resolveLater;
  const provider = recordingProvider(
    () => new Promise((resolve) => {
      resolveLater = () => resolve({ ok: true, rawOutput: JSON.stringify(buildValidPlan()), providerMeta: {} });
    })
  );
  const planner = createAiEpisodePlanner({}, { provider });
  const pending = planner.planEpisode(buildRequest());
  assert.ok(typeof pending.then === "function");
  resolveLater();
  const result = await pending;
  assert.equal(result.ok, true);
});

test("provider is called exactly once on success", async () => {
  const provider = succeedWith(buildValidPlan());
  const planner = createAiEpisodePlanner({}, { provider });
  await planner.planEpisode(buildRequest());
  assert.equal(provider.callCount, 1);
});

test("the normalized request drives the prompt", async () => {
  const provider = succeedWith(buildValidPlan());
  const planner = createAiEpisodePlanner({}, { provider });
  // targetDurationSec omitted -> normalized to the default, which must appear in the prompt.
  await planner.planEpisode({ input: { text: "hello" }, practiceFormat: AUTO_PRACTICE_FORMAT });
  assert.ok(provider.lastArgs.userPrompt.includes("targetDurationSec:"));
  assert.ok(Array.isArray(provider.lastArgs.images));
});

test("auto request with non-auto requestedPracticeFormat fails as mismatch", async () => {
  const plan = buildValidPlan({
    requestedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
    selectedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE
  });
  const provider = succeedWith(plan);
  const planner = createAiEpisodePlanner({}, { provider });
  const result = await planner.planEpisode(buildRequest({ practiceFormat: AUTO_PRACTICE_FORMAT }));

  assert.equal(result.ok, false);
  assert.ok(result.errorCodes.includes(AI_EPISODE_PLANNER_ERROR_CODES.REQUEST_PLAN_MISMATCH));
});

test("explicit request that re-selects a different format fails", async () => {
  const plan = buildValidPlan({
    requestedPracticeFormat: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
    selectedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE
  });
  const provider = succeedWith(plan);
  const planner = createAiEpisodePlanner({}, { provider });
  const result = await planner.planEpisode(buildRequest({ practiceFormat: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL }));

  assert.equal(result.ok, false);
  assert.ok(result.errorCodes.includes(AI_EPISODE_PLANNER_ERROR_CODES.PLAN_INVALID));
});

test("a plan that selects an unknown format fails", async () => {
  const plan = buildValidPlan();
  plan.selectedPracticeFormat = "no_such_format";
  plan.generationBrief = { kind: "no_such_format", generationConstraints: ["x"] };
  const provider = succeedWith(plan);
  const planner = createAiEpisodePlanner({}, { provider });
  const result = await planner.planEpisode(buildRequest());

  assert.equal(result.ok, false);
  assert.ok(result.errorCodes.includes(AI_EPISODE_PLANNER_ERROR_CODES.PLAN_INVALID));
});

test("a malformed generation brief fails", async () => {
  const plan = buildValidPlan({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL });
  plan.generationBrief = { kind: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, suppliedVocabularyItems: [{ value: "", mode: "exact_term" }], generationConstraints: ["x"] };
  const provider = succeedWith(plan);
  const planner = createAiEpisodePlanner({}, { provider });
  const result = await planner.planEpisode(buildRequest());

  assert.equal(result.ok, false);
  assert.ok(result.errorCodes.includes(AI_EPISODE_PLANNER_ERROR_CODES.PLAN_INVALID));
});

test("malformed observed material fails", async () => {
  const plan = buildValidPlan();
  plan.observedMaterial = { grammarPoints: [""], vocabulary: [], examples: [], instructions: [] };
  const provider = succeedWith(plan);
  const planner = createAiEpisodePlanner({}, { provider });
  const result = await planner.planEpisode(buildRequest());

  assert.equal(result.ok, false);
  assert.ok(result.errorCodes.includes(AI_EPISODE_PLANNER_ERROR_CODES.PLAN_INVALID));
});

test("empty provider output fails", async () => {
  const provider = recordingProvider(async () => ({ ok: true, rawOutput: "   ", providerMeta: {} }));
  const planner = createAiEpisodePlanner({}, { provider });
  const result = await planner.planEpisode(buildRequest());

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [AI_EPISODE_PLANNER_ERROR_CODES.RESPONSE_EMPTY]);
});

test("fenced JSON output is accepted", async () => {
  const fenced = "```json\n" + JSON.stringify(buildValidPlan()) + "\n```";
  const provider = recordingProvider(async () => ({ ok: true, rawOutput: fenced, providerMeta: {} }));
  const planner = createAiEpisodePlanner({}, { provider });
  const result = await planner.planEpisode(buildRequest());

  assert.equal(result.ok, true, JSON.stringify(result));
});

test("prose mixed with JSON is rejected (no extraction)", async () => {
  const prose = "Here is your plan: " + JSON.stringify(buildValidPlan());
  const provider = recordingProvider(async () => ({ ok: true, rawOutput: prose, providerMeta: {} }));
  const planner = createAiEpisodePlanner({}, { provider });
  const result = await planner.planEpisode(buildRequest());

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [AI_EPISODE_PLANNER_ERROR_CODES.RESPONSE_INVALID_JSON]);
});

test("invalid JSON is rejected", async () => {
  const provider = recordingProvider(async () => ({ ok: true, rawOutput: "{not valid json", providerMeta: {} }));
  const planner = createAiEpisodePlanner({}, { provider });
  const result = await planner.planEpisode(buildRequest());

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [AI_EPISODE_PLANNER_ERROR_CODES.RESPONSE_INVALID_JSON]);
});

test("trailing garbage after JSON is not repaired", async () => {
  const broken = JSON.stringify(buildValidPlan()) + " trailing tokens";
  const provider = recordingProvider(async () => ({ ok: true, rawOutput: broken, providerMeta: {} }));
  const planner = createAiEpisodePlanner({}, { provider });
  const result = await planner.planEpisode(buildRequest());

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [AI_EPISODE_PLANNER_ERROR_CODES.RESPONSE_INVALID_JSON]);
  assert.equal(provider.callCount, 1);
});

test("a thrown provider yields a sanitized failure", async () => {
  const SECRET = "secret-source-text-and-key";
  const provider = recordingProvider(async () => {
    throw new Error(SECRET);
  });
  const planner = createAiEpisodePlanner({}, { provider });
  const result = await planner.planEpisode(buildRequest());

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [AI_EPISODE_PLANNER_ERROR_CODES.PROVIDER_THROWN]);
  assert.ok(!JSON.stringify(result).includes(SECRET));
});

test("a provider failure is surfaced as PROVIDER_FAILED with sanitized codes", async () => {
  const provider = recordingProvider(async () => ({
    ok: false,
    errorCodes: ["EPISODE_PLANNER_PROVIDER_TIMEOUT", "leak: secret value", { evil: true }]
  }));
  const planner = createAiEpisodePlanner({}, { provider });
  const result = await planner.planEpisode(buildRequest());

  assert.equal(result.ok, false);
  assert.ok(result.errorCodes.includes(AI_EPISODE_PLANNER_ERROR_CODES.PROVIDER_FAILED));
  assert.ok(result.errorCodes.includes("EPISODE_PLANNER_PROVIDER_TIMEOUT"));
  assert.ok(!result.errorCodes.some((code) => code.includes(" ")));
  assert.ok(!JSON.stringify(result).includes("secret value"));
});

test("failures never expose source text or image data URLs", async () => {
  const SOURCE = "extremely-private-source-text";
  const DATA_URL = "data:image/png;base64,SECRETIMAGEDATA";
  const provider = recordingProvider(async () => ({ ok: true, rawOutput: "{not json", providerMeta: {} }));
  const planner = createAiEpisodePlanner({}, { provider });
  const result = await planner.planEpisode({
    input: { text: SOURCE, images: [{ mimeType: "image/png", dataUrl: DATA_URL }] },
    practiceFormat: AUTO_PRACTICE_FORMAT,
    targetDurationSec: 300
  });

  assert.equal(result.ok, false);
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(SOURCE));
  assert.ok(!serialized.includes("SECRETIMAGEDATA"));
});

test("an invalid request fails before any provider call", async () => {
  const provider = succeedWith(buildValidPlan());
  const planner = createAiEpisodePlanner({}, { provider });
  const result = await planner.planEpisode({ input: { text: "" }, practiceFormat: AUTO_PRACTICE_FORMAT });

  assert.equal(result.ok, false);
  assert.ok(result.errorCodes.includes(AI_EPISODE_PLANNER_ERROR_CODES.REQUEST_INVALID));
  assert.equal(provider.callCount, 0);
});

test("a thrown normalizer is sanitized and the provider is never called", async () => {
  const SECRET = "secret-thrown-by-normalizer";
  const provider = succeedWith(buildValidPlan());
  const planner = createAiEpisodePlanner(
    {},
    {
      provider,
      normalizeRequest: () => {
        throw new Error(SECRET);
      }
    }
  );
  const result = await planner.planEpisode(buildRequest());

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [AI_EPISODE_PLANNER_ERROR_CODES.REQUEST_INVALID]);
  assert.equal(provider.callCount, 0);
  assert.ok(!JSON.stringify(result).includes(SECRET));
});

test("a thrown validator is sanitized to PLAN_INVALID only", async () => {
  const SECRET = "secret-thrown-by-validator";
  const provider = succeedWith(buildValidPlan());
  const planner = createAiEpisodePlanner(
    {},
    {
      provider,
      validatePlan: () => {
        throw new Error(SECRET);
      }
    }
  );
  const result = await planner.planEpisode(buildRequest());

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [AI_EPISODE_PLANNER_ERROR_CODES.PLAN_INVALID]);
  assert.equal(provider.callCount, 1);
  assert.ok(!JSON.stringify(result).includes(SECRET));
});

test("the request and provider result are not mutated", async () => {
  const plan = buildValidPlan();
  const provider = succeedWith(plan);
  const planner = createAiEpisodePlanner({}, { provider });
  const request = buildRequest();
  const requestSnapshot = JSON.parse(JSON.stringify(request));
  const planSnapshot = JSON.parse(JSON.stringify(plan));
  await planner.planEpisode(request);
  assert.deepEqual(request, requestSnapshot);
  assert.deepEqual(plan, planSnapshot);
});

test("the planner source contains no keyword tables or router calls", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "..", "server", "generation", "aiEpisodePlanner.js"),
    "utf8"
  );
  assert.ok(!/contentSourcePracticeRouter/.test(source));
  assert.ok(!/keyword/i.test(source));
  assert.ok(!/PRACTICE_FORMAT_KEYWORDS/.test(source));
});
