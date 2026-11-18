const test = require("node:test");
const assert = require("node:assert/strict");

const {
  PLANNED_EXECUTION_ERROR_CODES,
  buildGenerationServiceInput,
  createPlannedGenerationExecutor
} = require("../../server/generation/plannedGenerationExecutor");
const {
  PLANNED_GENERATION_INPUT_SCHEMA_VERSION,
  FORMAT_TO_CANONICAL_EPISODE_TYPE,
  VOCABULARY_CONTENT_SOURCES
} = require("../../server/generation/plannedGenerationInputContract");
const { PRACTICE_FORMAT_IDS } = require("../../server/generation/episodePracticeFormatRegistry");
const { GROUNDING_MODES, VOCABULARY_ITEM_ORIGINS } = require("../../server/generation/episodePlanContract");
const { DEFAULT_GENERATION_SETTINGS } = require("../../server/generation/generationSettings");

const IMAGE_A = { mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" };
const IMAGE_B = { mimeType: "image/jpeg", dataUrl: "data:image/jpeg;base64,BBBB" };

function normalizedSettings(overrides) {
  return Object.assign({}, DEFAULT_GENERATION_SETTINGS, overrides || {});
}

function emptyMaterial() {
  return { grammarPoints: [], vocabulary: [], examples: [], instructions: [] };
}

function buildGeneratorInput(format, overrides) {
  let gi;
  switch (format) {
    case PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE:
      gi = {
        kind: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
        topic: "ordering coffee",
        grammarFocus: "polite requests",
        learnerBoundaryText: "Make a polite request.",
        bannedConcepts: ["keigo"]
      };
      break;
    case PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL:
      gi = {
        kind: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
        topic: "daily routine",
        grammarTarget: "te-form",
        learnerLevel: DEFAULT_GENERATION_SETTINGS.learnerLevel,
        topicPreferences: ["Progression objective: increase length"]
      };
      break;
    case PRACTICE_FORMAT_IDS.VOCABULARY_DRILL:
      gi = {
        kind: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
        topic: "fruit",
        learnerLevel: DEFAULT_GENERATION_SETTINGS.learnerLevel,
        contentSource: VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST,
        vocabularyTerms: "りんご\nバナナ",
        vocabularyItemModes: ["exact_term", "exact_term"],
        vocabularyItemOrigin: VOCABULARY_ITEM_ORIGINS.SUPPLIED_SOURCE
      };
      break;
    case PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL:
    default:
      gi = {
        kind: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
        topic: "tense shift",
        images: [IMAGE_A],
        optionalInstruction: "Transform each sentence.",
        requiresAnalysis: true
      };
      break;
  }
  return Object.assign(gi, overrides || {});
}

function buildPlannedInput(format, overrides) {
  const opts = overrides || {};
  const base = {
    schemaVersion: PLANNED_GENERATION_INPUT_SCHEMA_VERSION,
    selectedPracticeFormat: format,
    canonicalEpisodeType: FORMAT_TO_CANONICAL_EPISODE_TYPE[format],
    targetDurationSec: 300,
    practiceLength: DEFAULT_GENERATION_SETTINGS.practiceLength,
    settings: normalizedSettings(),
    grounding: {
      mode: GROUNDING_MODES.SOURCE_PLUS_GENERATED,
      observedMaterial: emptyMaterial(),
      generatedSupportingMaterial: emptyMaterial()
    },
    generatorInput: buildGeneratorInput(format, opts.generatorInput),
    planningMetadata: {
      requestedPracticeFormat: "auto",
      selectionReason: "Selected because it fits the interpreted goal.",
      confidence: 0.9,
      interpretedGoal: "Practise the target structure."
    },
    adaptationDiagnostics: {
      appliedPlanFields: [],
      unappliedPlanFields: [],
      warnings: []
    }
  };
  const topLevelOverrides = Object.assign({}, opts);
  delete topLevelOverrides.generatorInput;
  return Object.assign(base, topLevelOverrides);
}

function recordingService(impl) {
  const calls = [];
  return {
    calls,
    generateLesson(input, runtimeOptions) {
      calls.push({ input, runtimeOptions });
      if (typeof impl === "function") {
        return impl(input, runtimeOptions);
      }
      return { status: "ok", generationResult: { kind: "episode_v1_podcast_drill_real" } };
    }
  };
}

// --- input validation ---

test("rejects malformed planned input before calling the service", async () => {
  const service = recordingService();
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const result = await executor.execute({ not: "valid" });
  assert.equal(result.ok, false);
  assert.equal(result.stage, "validation");
  assert.equal(result.errorCodes[0], PLANNED_EXECUTION_ERROR_CODES.PLANNED_EXECUTION_INPUT_INVALID);
  assert.equal(service.calls.length, 0, "service must not be called for invalid input");
});

test("reports the service as unavailable when none is injected", async () => {
  const executor = createPlannedGenerationExecutor({});
  const result = await executor.execute(buildPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.errorCodes[0], PLANNED_EXECUTION_ERROR_CODES.PLANNED_EXECUTION_SERVICE_UNAVAILABLE);
});

// --- exact translation ---

test("buildGenerationServiceInput translates dialogue exactly", () => {
  const planned = buildPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
  const input = buildGenerationServiceInput(planned);
  assert.deepEqual(input, {
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    canonicalEpisodeType: "dialogue_practice",
    targetDurationSec: 300,
    settings: planned.settings,
    grounding: planned.grounding,
    topic: "ordering coffee",
    grammarFocus: "polite requests",
    learnerBoundaryText: "Make a polite request.",
    bannedConcepts: ["keigo"]
  });
});

test("buildGenerationServiceInput keeps progressive canonical type and fields", () => {
  const planned = buildPlannedInput(PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL);
  const input = buildGenerationServiceInput(planned);
  assert.equal(input.canonicalEpisodeType, "progressive_grammar_drill");
  assert.equal(input.topic, "daily routine");
  assert.equal(input.grammarTarget, "te-form");
  assert.equal(input.learnerLevel, DEFAULT_GENERATION_SETTINGS.learnerLevel);
  assert.deepEqual(input.topicPreferences, ["Progression objective: increase length"]);
});

test("buildGenerationServiceInput forwards the private vocabulary contentSource", () => {
  const planned = buildPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  const input = buildGenerationServiceInput(planned);
  assert.equal(input.canonicalEpisodeType, "vocabulary_drill");
  assert.equal(input.contentSource, VOCABULARY_CONTENT_SOURCES.MANUAL_VOCABULARY_LIST);
  assert.equal(input.vocabularyTerms, "りんご\nバナナ");
  assert.equal(input.topic, "fruit");
  assert.equal(input.learnerLevel, DEFAULT_GENERATION_SETTINGS.learnerLevel);
});

// Part 1, test 1: buildGenerationServiceInput forwards vocabularyItemModes
// exactly (same values, same order) for a manual list.
test("buildGenerationServiceInput forwards vocabularyItemModes in exact order", () => {
  const planned = buildPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generatorInput: {
      vocabularyTerms: "改札\n座席\n切符",
      vocabularyItemModes: ["exact_term", "requested_concept", "exact_term"]
    }
  });
  const input = buildGenerationServiceInput(planned);
  assert.deepEqual(input.vocabularyItemModes, ["exact_term", "requested_concept", "exact_term"]);
  assert.equal(input.vocabularyTerms, "改札\n座席\n切符");
});

// Part 1, test 2: the planned executor passes the modes array through to the
// injected service unchanged, in order.
test("planned executor forwards vocabularyItemModes to the injected service unchanged", async () => {
  const service = recordingService();
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const planned = buildPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generatorInput: {
      vocabularyTerms: "改札\n座席\n切符",
      vocabularyItemModes: ["exact_term", "requested_concept", "exact_term"]
    }
  });
  const result = await executor.execute(planned);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(service.calls.length, 1);
  assert.deepEqual(
    service.calls[0].input.vocabularyItemModes,
    ["exact_term", "requested_concept", "exact_term"]
  );
});

// Part 1, test 8: a service that mutates the modes array it receives cannot
// alter the caller's planned input (deep-clone isolation).
test("a mutating service cannot alter the original vocabularyItemModes array", async () => {
  const service = {
    calls: [],
    generateLesson(input) {
      this.calls.push(input);
      if (Array.isArray(input.vocabularyItemModes)) {
        input.vocabularyItemModes.push("requested_concept");
        input.vocabularyItemModes[0] = "MUTATED";
      }
      return { status: "ok", generationResult: { kind: "episode_v1_podcast_drill_real" } };
    }
  };
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const planned = buildPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL, {
    generatorInput: {
      vocabularyTerms: "改札\n座席",
      vocabularyItemModes: ["exact_term", "requested_concept"]
    }
  });
  const snapshot = JSON.parse(JSON.stringify(planned));
  const result = await executor.execute(planned);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(service.calls.length, 1);
  // The service mutated its own isolated copy.
  assert.equal(service.calls[0].vocabularyItemModes[0], "MUTATED");
  // The caller's planned input is byte-for-byte unchanged.
  assert.deepEqual(planned, snapshot);
  assert.deepEqual(
    planned.generatorInput.vocabularyItemModes,
    ["exact_term", "requested_concept"]
  );
});

test("buildGenerationServiceInput maps a single transformation image", () => {
  const planned = buildPlannedInput(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL);
  const input = buildGenerationServiceInput(planned);
  assert.equal(input.canonicalEpisodeType, "transformation_drill");
  assert.deepEqual(input.images, [IMAGE_A]);
  assert.equal(input.optionalInstruction, "Transform each sentence.");
});

// --- transformation image forwarding ---

test("transformation with zero images runs the instruction-only path and calls the service", async () => {
  const service = recordingService();
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const planned = buildPlannedInput(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL, {
    generatorInput: { images: [] }
  });
  const result = await executor.execute(planned);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(service.calls.length, 1);
  // No image is forwarded; the service resolves the instruction-only analysis
  // path from optionalInstruction.
  assert.ok(!Object.prototype.hasOwnProperty.call(service.calls[0].input, "image"),
    "zero-image transformation must not forward an image object");
  assert.ok(!Object.prototype.hasOwnProperty.call(service.calls[0].input, "images"),
    "zero-image transformation must not forward an images array");
  assert.equal(service.calls[0].input.optionalInstruction, "Transform each sentence.");
});

test("transformation with one image forwards exactly that image", async () => {
  const service = recordingService();
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const planned = buildPlannedInput(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL, {
    generatorInput: { images: [IMAGE_B] }
  });
  const result = await executor.execute(planned);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(service.calls.length, 1);
  assert.deepEqual(service.calls[0].input.images, [IMAGE_B]);
});

test("transformation with multiple images forwards every image in order", async () => {
  const service = recordingService();
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const planned = buildPlannedInput(PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL, {
    generatorInput: { images: [IMAGE_B, IMAGE_A] }
  });
  const result = await executor.execute(planned);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(service.calls.length, 1);
  assert.deepEqual(service.calls[0].input.images, [IMAGE_B, IMAGE_A]);
});

// --- result normalization ---

test("generation-service success output is preserved unchanged", async () => {
  const serviceOutput = {
    status: "ok",
    requestId: "req-1",
    generationResult: { kind: "episode_v1_podcast_drill_real", episode: { episode_type: "dialogue_practice" } },
    userMessage: "done"
  };
  const service = recordingService(() => serviceOutput);
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const result = await executor.execute(buildPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, true);
  assert.equal(result.generationResult, serviceOutput, "service output must be preserved by reference and unchanged");
});

test("known service failure is normalized to a sanitized summary", async () => {
  const serviceOutput = {
    status: "error",
    requestId: "req-1",
    retryable: true,
    errorCodes: ["PROVIDER_ERROR"],
    userMessage: "Generation failed.",
    generationResult: { kind: "episode_v1_podcast_drill_real", episode: null }
  };
  const service = recordingService(() => serviceOutput);
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const result = await executor.execute(buildPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.stage, "generation");
  assert.equal(result.errorCodes[0], PLANNED_EXECUTION_ERROR_CODES.PLANNED_EXECUTION_GENERATION_FAILED);
  assert.ok(result.errorCodes.includes("PROVIDER_ERROR"));
  assert.equal(result.userMessage, "Planned episode generation failed.");
  // The full service result must NOT be forwarded. Only a safe summary survives.
  assert.notEqual(result.generationResult, serviceOutput);
  assert.deepEqual(result.generationResult, {
    status: "error",
    requestId: "req-1",
    retryable: true,
    errorCodes: ["PROVIDER_ERROR"]
  });
});

test("thrown service error is sanitized", async () => {
  const service = recordingService(() => {
    throw new Error("data:image/png;base64,SECRET raw provider output");
  });
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const result = await executor.execute(buildPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(result.ok, false);
  assert.equal(result.stage, "generation");
  assert.deepEqual(result.errorCodes, [PLANNED_EXECUTION_ERROR_CODES.PLANNED_EXECUTION_SERVICE_THROWN]);
  assert.equal(result.userMessage, "Planned episode generation failed.");
  assert.ok(!JSON.stringify(result).includes("SECRET"), "thrown details must not leak");
});

test("service failure secrets in every channel never reach the executor result", async () => {
  const SECRET = "TOPSECRET_leak_marker_42";
  const serviceOutput = {
    status: "error",
    requestId: `req with ${SECRET} and spaces`,
    retryable: false,
    userMessage: `Provider failed because ${SECRET} was rejected.`,
    errorCodes: ["PROVIDER_ERROR", `LEAK ${SECRET}`, `data:image/png;base64,${SECRET}`],
    validationMeta: { promptTopicLine: `Topic: ${SECRET}` },
    diagnostics: [`diagnostic mentioning ${SECRET}`],
    promptTopicLine: `Topic line ${SECRET}`,
    requestedTopic: `Requested ${SECRET}`,
    errorMessage: `Error message ${SECRET}`,
    generationResult: {
      kind: "episode_v1_podcast_drill_real",
      episode: null,
      diagnostics: [`nested provider output ${SECRET}`],
      prompt: `generated prompt ${SECRET}`,
      image: { dataUrl: `data:image/png;base64,${SECRET}` }
    }
  };
  const service = recordingService(() => serviceOutput);
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const result = await executor.execute(buildPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));

  assert.equal(result.ok, false);
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(SECRET), `secret leaked: ${serialized}`);
  // Only the safe, sanitized fields survive.
  assert.deepEqual(Object.keys(result.generationResult).sort(), [
    "errorCodes",
    "requestId",
    "retryable",
    "status"
  ]);
  assert.equal(result.generationResult.status, "error");
  assert.equal(result.generationResult.requestId, null, "unsafe requestId must become null");
  assert.deepEqual(result.generationResult.errorCodes, ["PROVIDER_ERROR"]);
  assert.equal(result.userMessage, "Planned episode generation failed.");
  // The outer errorCodes must also drop the malformed/secret-bearing codes.
  assert.deepEqual(result.errorCodes, [
    PLANNED_EXECUTION_ERROR_CODES.PLANNED_EXECUTION_GENERATION_FAILED,
    "PROVIDER_ERROR"
  ]);
});

// --- purity + passthrough ---

test("the planned input is not mutated", async () => {
  const service = recordingService();
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const planned = buildPlannedInput(PRACTICE_FORMAT_IDS.VOCABULARY_DRILL);
  const snapshot = JSON.parse(JSON.stringify(planned));
  await executor.execute(planned);
  assert.deepEqual(planned, snapshot);
});

test("runtimeOptions are passed through to the service unchanged", async () => {
  const service = recordingService();
  const executor = createPlannedGenerationExecutor({ generationService: service });
  const runtimeOptions = { onProgress: () => {}, marker: "passthrough" };
  await executor.execute(buildPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE), runtimeOptions);
  assert.equal(service.calls.length, 1);
  assert.equal(service.calls[0].runtimeOptions, runtimeOptions);
});

test("the service is invoked at most once (no retries)", async () => {
  const service = recordingService(() => ({ status: "error", errorCodes: ["PROVIDER_ERROR"], userMessage: "x" }));
  const executor = createPlannedGenerationExecutor({ generationService: service });
  await executor.execute(buildPlannedInput(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE));
  assert.equal(service.calls.length, 1);
});

// --- adversarial mutation: a mutating service must not alter the planned input ---

// A service that aggressively mutates every mutable part of the input it
// receives, then returns success.
function mutatingService() {
  return {
    calls: [],
    generateLesson(input) {
      this.calls.push(input);
      if (input.settings && typeof input.settings === "object") {
        input.settings.learnerLevel = "MUTATED_LEVEL";
        input.settings.targetDurationSec = 999;
      }
      if (Array.isArray(input.bannedConcepts)) {
        input.bannedConcepts.push("MUTATED_BANNED");
      }
      if (Array.isArray(input.topicPreferences)) {
        input.topicPreferences.push("MUTATED_PREFERENCE");
      }
      if (input.image && typeof input.image === "object") {
        input.image.dataUrl = "data:image/png;base64,MUTATED";
        input.image.mimeType = "image/MUTATED";
      }
      input.topic = "MUTATED_TOPIC";
      return { status: "ok", generationResult: { kind: "episode_v1_podcast_drill_real" } };
    }
  };
}

for (const format of [
  PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
  PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
  PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL
]) {
  test(`a mutating service cannot alter the ${format} planned input`, async () => {
    const service = mutatingService();
    const executor = createPlannedGenerationExecutor({ generationService: service });
    const planned = buildPlannedInput(format);
    const snapshot = JSON.parse(JSON.stringify(planned));

    const result = await executor.execute(planned);
    assert.equal(result.ok, true, JSON.stringify(result));
    // The service did receive (and mutate) its own isolated copy.
    assert.equal(service.calls.length, 1);
    assert.equal(service.calls[0].topic, "MUTATED_TOPIC");
    // The caller's planned input is byte-for-byte unchanged.
    assert.deepEqual(planned, snapshot);
  });
}
