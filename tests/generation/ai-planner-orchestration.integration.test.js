const test = require("node:test");
const assert = require("node:assert/strict");

const { createAiEpisodePlanner } = require("../../server/generation/aiEpisodePlanner");
const {
  createPlannedEpisodeGenerationOrchestrator
} = require("../../server/generation/plannedEpisodeGenerationOrchestrator");
const {
  EPISODE_PLAN_SCHEMA_VERSION,
  GROUNDING_MODES
} = require("../../server/generation/episodePlanContract");
const { PRACTICE_FORMAT_IDS, AUTO_PRACTICE_FORMAT } = require("../../server/generation/episodePracticeFormatRegistry");
const { FORMAT_TO_CANONICAL_EPISODE_TYPE } = require("../../server/generation/plannedGenerationInputContract");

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

function buildPlan(requestedPracticeFormat, selectedPracticeFormat) {
  return {
    schemaVersion: EPISODE_PLAN_SCHEMA_VERSION,
    requestedPracticeFormat,
    selectedPracticeFormat,
    selectionReason: "Selected because it fits the interpreted goal.",
    confidence: 0.8,
    interpretedGoal: "Practise the interpreted goal.",
    groundingMode: GROUNDING_MODES.SOURCE_PLUS_GENERATED,
    observedMaterial: emptyMaterial(),
    generatedSupportingMaterial: emptyMaterial(),
    generationBrief: buildBrief(selectedPracticeFormat)
  };
}

function readRequestedFormat(userPrompt) {
  const match = String(userPrompt).match(/requestedPracticeFormat:\s*(\S+)/);
  return match ? match[1] : "";
}

// Fixture provider: returns raw JSON for the plan the model "decided". For an
// explicit request it keeps that format; for auto it selects the configured
// format. It records the exact arguments it received.
function fixtureProvider(autoSelectedFormat) {
  const provider = {
    callCount: 0,
    lastArgs: null,
    async generateEpisodePlan(args) {
      provider.callCount += 1;
      provider.lastArgs = args;
      const requested = readRequestedFormat(args.userPrompt);
      const selected = requested === AUTO_PRACTICE_FORMAT ? autoSelectedFormat : requested;
      return {
        ok: true,
        rawOutput: JSON.stringify(buildPlan(requested, selected)),
        providerMeta: { provider: "azure_openai", transport: "azure_chat_completions", model: "gpt-4o" }
      };
    }
  };
  return provider;
}

function recordingExecutor(episodeType) {
  const calls = [];
  return {
    calls,
    async execute(plannedGenerationInput, runtimeOptions) {
      calls.push({ plannedGenerationInput, runtimeOptions });
      return {
        ok: true,
        generationResult: {
          status: "ok",
          requestId: "req-1",
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion: "episode_v1",
            episode: { episode_type: episodeType }
          },
          userMessage: "done"
        }
      };
    }
  };
}

const IMG_A = { mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" };
const IMG_B = { mimeType: "image/png", dataUrl: "data:image/png;base64,BBBB" };
const IMG_C = { mimeType: "image/png", dataUrl: "data:image/png;base64,CCCC" };

// Transformation and vocabulary drills are retired from the product: see learner-format-policy.test.js.
const EXPLICIT_FORMATS = [
  PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
  PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL
];

// (A) explicit formats run the full real pipeline.
for (const format of EXPLICIT_FORMATS) {
  test(`explicit ${format} request flows through the real ai planner and orchestrator`, async () => {
    const provider = fixtureProvider(PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL);
    const planner = createAiEpisodePlanner({}, { provider });
    const executor = recordingExecutor(FORMAT_TO_CANONICAL_EPISODE_TYPE[format]);
    const orchestrator = createPlannedEpisodeGenerationOrchestrator({ planner, executor });

    const request =
      format === PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL
        ? { input: { images: [IMG_A] }, practiceFormat: format, targetDurationSec: 300 }
        : { input: { text: "Practise the target." }, practiceFormat: format, targetDurationSec: 300 };

    const result = await orchestrator.generate(request);

    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(provider.callCount, 1);
    assert.equal(executor.calls.length, 1);
    assert.equal(result.orchestrationMeta.requestedPracticeFormat, format);
    assert.equal(result.orchestrationMeta.selectedPracticeFormat, format);
    assert.equal(result.orchestrationMeta.canonicalEpisodeType, FORMAT_TO_CANONICAL_EPISODE_TYPE[format]);
    assert.equal(executor.calls[0].plannedGenerationInput.selectedPracticeFormat, format);
  });
}

// (B) auto preserves the requested "auto" and uses the provider's selected format.
test("auto request keeps requestedPracticeFormat auto and uses the model's selected format", async () => {
  const provider = fixtureProvider(PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL);
  const planner = createAiEpisodePlanner({}, { provider });
  const executor = recordingExecutor(FORMAT_TO_CANONICAL_EPISODE_TYPE[PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL]);
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({ planner, executor });

  const result = await orchestrator.generate({
    input: { text: "Help me practise." },
    practiceFormat: AUTO_PRACTICE_FORMAT,
    targetDurationSec: 300
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.orchestrationMeta.requestedPracticeFormat, AUTO_PRACTICE_FORMAT);
  assert.equal(result.orchestrationMeta.selectedPracticeFormat, PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL);
  assert.equal(executor.calls.length, 1);
});

// (C) source text and every image reach the provider in original order.
test("the provider receives the source text and all images in original order", async () => {
  const provider = fixtureProvider(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
  const planner = createAiEpisodePlanner({}, { provider });
  const executor = recordingExecutor(FORMAT_TO_CANONICAL_EPISODE_TYPE[PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE]);
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({ planner, executor });

  const SOURCE_TEXT = "Convert these polite forms to plain form, please.";
  const result = await orchestrator.generate({
    input: { text: SOURCE_TEXT, images: [IMG_A, IMG_B, IMG_C] },
    practiceFormat: AUTO_PRACTICE_FORMAT,
    targetDurationSec: 300
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(provider.lastArgs.userPrompt.includes(SOURCE_TEXT));
  assert.equal(provider.lastArgs.images.length, 3);
  assert.deepEqual(
    provider.lastArgs.images.map((image) => image.dataUrl),
    [IMG_A.dataUrl, IMG_B.dataUrl, IMG_C.dataUrl]
  );
  // Success metadata must not echo image data.
  assert.ok(!JSON.stringify(result).includes("base64,"));
});

// (D) failure propagation stops before execution and leaks nothing.
test("an invalid ai response stops before execution without leaking source", async () => {
  const SOURCE_TEXT = "private-source-text-do-not-leak";
  const DATA_URL = "data:image/png;base64,SECRETIMAGE";
  const provider = {
    callCount: 0,
    async generateEpisodePlan() {
      this.callCount += 1;
      return { ok: true, rawOutput: "{not valid json", providerMeta: {} };
    }
  };
  const planner = createAiEpisodePlanner({}, { provider });
  const executor = recordingExecutor("dialogue_practice");
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({ planner, executor });

  const result = await orchestrator.generate({
    input: { text: SOURCE_TEXT, images: [{ mimeType: "image/png", dataUrl: DATA_URL }] },
    practiceFormat: AUTO_PRACTICE_FORMAT,
    targetDurationSec: 300
  });

  assert.equal(result.ok, false);
  assert.equal(executor.calls.length, 0);
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(SOURCE_TEXT));
  assert.ok(!serialized.includes("SECRETIMAGE"));
});

test("an explicit/selected mismatch stops before execution", async () => {
  const provider = {
    callCount: 0,
    async generateEpisodePlan(args) {
      this.callCount += 1;
      const requested = readRequestedFormat(args.userPrompt);
      // Re-select a different format than explicitly requested.
      const plan = buildPlan(requested, PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
      return { ok: true, rawOutput: JSON.stringify(plan), providerMeta: {} };
    }
  };
  const planner = createAiEpisodePlanner({}, { provider });
  const executor = recordingExecutor("transformation_drill");
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({ planner, executor });

  const result = await orchestrator.generate({
    input: { images: [IMG_A] },
    practiceFormat: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
    targetDurationSec: 300
  });

  assert.equal(result.ok, false);
  assert.equal(executor.calls.length, 0);
});

test("a provider failure stops before execution", async () => {
  const provider = {
    callCount: 0,
    async generateEpisodePlan() {
      this.callCount += 1;
      return { ok: false, errorCodes: ["EPISODE_PLANNER_PROVIDER_TIMEOUT"] };
    }
  };
  const planner = createAiEpisodePlanner({}, { provider });
  const executor = recordingExecutor("dialogue_practice");
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({ planner, executor });

  const result = await orchestrator.generate({
    input: { text: "practise" },
    practiceFormat: AUTO_PRACTICE_FORMAT,
    targetDurationSec: 300
  });

  assert.equal(result.ok, false);
  assert.equal(executor.calls.length, 0);
  assert.equal(provider.callCount, 1);
});
