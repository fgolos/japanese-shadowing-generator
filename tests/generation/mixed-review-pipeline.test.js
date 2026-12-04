"use strict";

// Mixed Review: the explicit intent through the request contract, the planner
// adapter, the planned-input contract, the executor, the real mock server, the saved
// source inputs and Reuse inputs. Offline: planner, generation and speech all run in
// mock mode; no provider is called.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { createAppServer } = require("../../server/index");
const { createCloudFixture, ownerHeaders, studyHeaders, commitPending } = require("./support/cloudFixture");
const { createStudyContextStore } = require("../../server/studyContextStore");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { normalizeEpisodeInputRequest, EPISODE_INPUT_ERROR_CODES } = require("../../server/generation/episodeInputContract");
const { adaptEpisodePlanToGenerationInput } = require("../../server/generation/episodePlanToGenerationInputAdapter");
const { validatePlannedGenerationInput } = require("../../server/generation/plannedGenerationInputContract");
const { buildGenerationServiceInput } = require("../../server/generation/plannedGenerationExecutor");
const { EPISODE_PLAN_SCHEMA_VERSION, GROUNDING_MODES } = require("../../server/generation/episodePlanContract");
const StudyContext = require("../../learning-app/scripts/study-context.js");

const MIXED = {
  currentTopicIds: ["mn-25-tara", "mn-25-temo"],
  reviewTopicIds: ["mn-23-toki-tense", "mn-23-to-conditional", "mn-24-te-form-give-receive"]
};
const TEXT = "Mixed review: lesson 25 plus earlier topics.";

function request(overrides) {
  return {
    input: { text: TEXT, images: [] },
    practiceFormat: "active_production_drill",
    practiceLength: "normal",
    mixedReview: MIXED,
    ...overrides
  };
}

// ---------------------------------------------------------------------------
// Request contract
// ---------------------------------------------------------------------------

test("a valid mixedReview is normalised (catalog order, no duplicates) and carried as ids only", () => {
  const result = normalizeEpisodeInputRequest(request({
    mixedReview: {
      currentTopicIds: ["mn-25-temo", "mn-25-tara", "mn-25-tara"],
      reviewTopicIds: ["mn-24-te-form-give-receive", "mn-23-toki-tense"]
    }
  }));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.normalizedRequest.mixedReview, {
    currentTopicIds: ["mn-25-tara", "mn-25-temo"],
    reviewTopicIds: ["mn-23-toki-tense", "mn-24-te-form-give-receive"]
  });
  // Re-normalising an already normalised request is stable (the adapter does this).
  assert.deepEqual(normalizeEpisodeInputRequest(result.normalizedRequest).normalizedRequest.mixedReview, result.normalizedRequest.mixedReview);
});

test("an ordinary request has no mixedReview, and the field is rejected unless the format is an explicit Active Production Drill", () => {
  const ordinary = normalizeEpisodeInputRequest({ input: { text: TEXT, images: [] }, practiceFormat: "active_production_drill" });
  assert.equal(ordinary.ok, true);
  assert.equal("mixedReview" in ordinary.normalizedRequest, false);

  for (const practiceFormat of ["auto", "dialogue_practice", "progressive_sentence_drill", "guided_grammar_lesson", undefined]) {
    const result = normalizeEpisodeInputRequest(request({ practiceFormat }));
    assert.equal(result.ok, false, String(practiceFormat));
    assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_MIXED_REVIEW_INVALID]);
    assert.match(result.userMessage, /requires the Active Production Drill/);
  }
});

test("an invalid intent is rejected with its own error code and a specific message", () => {
  const cases = [
    [{ currentTopicIds: ["mn-25-tara"] }, /reviewTopicIds must be a list/],
    [{ currentTopicIds: ["mn-25-tara"], reviewTopicIds: ["mn-26-n-desu"] }, /not from a lesson before lesson 25/],
    [{ currentTopicIds: ["mn-25-moshi"], reviewTopicIds: MIXED.reviewTopicIds }, /standalone grammar target/],
    [{ currentTopicIds: ["mn-25-tara"], reviewTopicIds: ["mn-23-nope"] }, /Unknown catalog topic/],
    [{ currentTopicIds: ["mn-25-tara"], reviewTopicIds: MIXED.reviewTopicIds, text: "from the text" }, /Unsupported mixedReview field/],
    ["mn-25-tara", /must be an object/]
  ];
  for (const [mixedReview, pattern] of cases) {
    const result = normalizeEpisodeInputRequest(request({ mixedReview }));
    assert.equal(result.ok, false, JSON.stringify(mixedReview));
    assert.deepEqual(result.errorCodes, [EPISODE_INPUT_ERROR_CODES.EPISODE_INPUT_MIXED_REVIEW_INVALID]);
    assert.match(result.userMessage, pattern);
  }
});

test("the intent is never inferred from the text: topic ids written in the text change nothing", () => {
  const result = normalizeEpisodeInputRequest({
    input: { text: "Mixed Review please. Catalog topic ids (reference): mn-25-tara, mn-23-toki-tense.", images: [] },
    practiceFormat: "active_production_drill"
  });
  assert.equal(result.ok, true);
  assert.equal("mixedReview" in result.normalizedRequest, false);
});

// ---------------------------------------------------------------------------
// Adapter, planned-input contract and executor
// ---------------------------------------------------------------------------

function activePlan() {
  const empty = { grammarPoints: [], vocabulary: [], examples: [], instructions: [] };
  return {
    schemaVersion: EPISODE_PLAN_SCHEMA_VERSION,
    requestedPracticeFormat: "active_production_drill",
    selectedPracticeFormat: "active_production_drill",
    selectionReason: "The learner asked for this format.",
    confidence: 0.9,
    interpretedGoal: "Review grammar from several lessons.",
    groundingMode: GROUNDING_MODES.TOPIC_INSPIRED,
    observedMaterial: empty,
    generatedSupportingMaterial: empty,
    generationBrief: {
      kind: "active_production_drill",
      productionObjective: "choose the right grammar from the meaning",
      targetLanguageOrMaterial: "～たら, ～ても",
      learnerScope: "Minna no Nihongo 2nd edition, lesson 25",
      generationConstraints: ["Minna no Nihongo 2nd edition, lesson 25; no grammar from later lessons"]
    }
  };
}

test("the intent travels request -> adapter -> planned input -> service input, from the request and never from the planner", () => {
  const normalized = normalizeEpisodeInputRequest(request()).normalizedRequest;
  const adapted = adaptEpisodePlanToGenerationInput(normalized, activePlan());
  assert.equal(adapted.ok, true, JSON.stringify(adapted));
  const planned = adapted.plannedGenerationInput;
  assert.deepEqual(planned.generatorInput.mixedReview, MIXED);
  assert.equal(validatePlannedGenerationInput(planned).ok, true);
  assert.deepEqual(buildGenerationServiceInput(planned).mixedReview, MIXED);
  // The learner scope still comes from the plan, with no default level next to it.
  assert.equal("learnerLevel" in planned.generatorInput, false);

  // Without an intent nothing is added anywhere.
  const ordinary = adaptEpisodePlanToGenerationInput(
    normalizeEpisodeInputRequest({ input: { text: TEXT, images: [] }, practiceFormat: "active_production_drill" }).normalizedRequest,
    activePlan()
  );
  assert.equal(ordinary.ok, true);
  assert.equal("mixedReview" in ordinary.plannedGenerationInput.generatorInput, false);
  assert.equal("mixedReview" in buildGenerationServiceInput(ordinary.plannedGenerationInput), false);
});

test("the planned-input contract rejects an intent that does not resolve against the catalog", () => {
  const planned = adaptEpisodePlanToGenerationInput(normalizeEpisodeInputRequest(request()).normalizedRequest, activePlan()).plannedGenerationInput;
  for (const bad of [
    { currentTopicIds: ["mn-25-tara"], reviewTopicIds: ["mn-26-n-desu"] },
    { currentTopicIds: ["mn-25-moshi"], reviewTopicIds: MIXED.reviewTopicIds },
    { currentTopicIds: [], reviewTopicIds: MIXED.reviewTopicIds },
    "x"
  ]) {
    const copy = JSON.parse(JSON.stringify(planned));
    copy.generatorInput.mixedReview = bad;
    assert.equal(validatePlannedGenerationInput(copy).ok, false, JSON.stringify(bad));
  }
  // The key is not accepted for any other format.
  const dialogue = JSON.parse(JSON.stringify(planned));
  dialogue.generatorInput = { kind: "dialogue_practice", topic: "t", grammarFocus: "g", learnerBoundaryText: "b", bannedConcepts: [], mixedReview: MIXED };
  dialogue.selectedPracticeFormat = "dialogue_practice";
  dialogue.canonicalEpisodeType = "dialogue_practice";
  assert.equal(validatePlannedGenerationInput(dialogue).ok, false);
});

// ---------------------------------------------------------------------------
// The real server in mock mode: generation, saved inputs, Reuse inputs
// ---------------------------------------------------------------------------

async function call(port, method, route, body) {
  const headers = method === "POST" ? await ownerHeaders(port) : {};
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      { host: "127.0.0.1", port, path: route, method, headers },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "null") }));
      }
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

async function withServer(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mixed-review-"));
  const libraryStore = createLibraryStore({ libraryRoot: path.join(base, "library") });
  const cloud = await createCloudFixture(base, libraryStore);
  const server = createAppServer({
    ...cloud,
    env: { ...process.env, EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" },
    artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    libraryStore,
    studyContextStore: createStudyContextStore({ filePath: path.join(base, "study-context.json") })
  });
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    await fn({ port: server.address().port, base, service: cloud.service });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
}

function collectStrings(value, out) {
  if (typeof value === "string") {
    out.push(value);
  } else if (Array.isArray(value)) {
    value.forEach((entry) => collectStrings(entry, out));
  } else if (value && typeof value === "object") {
    Object.values(value).forEach((entry) => collectStrings(entry, out));
  }
  return out;
}

test("a Mixed Review generates end to end in mock mode with the 4/6 quota recorded and the ordinary audio structure", async () => {
  await withServer(async ({ port }) => {
    const response = await call(port, "POST", "/api/generate-episode", request());
    assert.equal(response.status, 200, JSON.stringify(response.body).slice(0, 500));
    const episode = response.body.generationResult.episode;
    assert.equal(episode.episode_type, "active_production_drill");

    const steps = episode.sections[1].steps;
    assert.equal(steps.length, 20);
    assert.equal(steps.filter((step) => step.interaction === "answer").length, 10);
    assert.equal(steps.filter((step) => step.interaction === "repeat").length, 10);
    assert.equal(steps[0].role, "narrator_ru");
    for (let index = 0; index < steps.length; index += 2) {
      assert.doesNotMatch(steps[index].text, /[\u3040-\u30FF\u4E00-\u9FFF]/, "no Japanese before the production window");
      assert.ok(steps[index + 1].pauseAfterMs >= 3000 && steps[index + 1].pauseAfterMs <= 5000);
    }

    // The quota and per-item attribution are in the episode diagnostics.
    const strings = collectStrings(response.body, []);
    const lines = strings.filter((line) => /^mixed_review_/.test(line));
    assert.ok(lines.includes("mixed_review_quota=4/6"), lines.join(" | "));
    const items = lines.filter((line) => /^mixed_review_item_\d+=/.test(line));
    assert.equal(items.length, 10);
    assert.equal(items.filter((line) => line.includes("=current:")).length, 4);
    assert.equal(items.filter((line) => line.includes("=review:")).length, 6);
    const listed = items.map((line) => line.split(":")[1]);
    for (const id of MIXED.reviewTopicIds) assert.ok(listed.includes(id), id);
    for (const id of MIXED.currentTopicIds) assert.ok(listed.includes(id), id);
  });
});

test("the saved episode keeps the topic ids with its inputs, and Reuse inputs can restore them", async () => {
  await withServer(async ({ port, service }) => {
    const generated = await call(port, "POST", "/api/generate-episode", request());
    assert.equal(generated.status, 200);
    await commitPending(service);
    const lessonId = generated.body.lessonId;
    const saved = (await call(port, "GET", `/api/library/lessons/${encodeURIComponent(lessonId)}/source-inputs`)).body;
    assert.equal(saved.sourceInputs.input.text, TEXT);
    assert.equal(saved.sourceInputs.practiceFormat, "active_production_drill");
    assert.deepEqual(saved.sourceInputs.mixedReview, MIXED);

    // An ordinary episode saves no intent.
    await call(port, "POST", "/api/generate-episode", { input: { text: "Ordering coffee.", images: [] }, practiceFormat: "active_production_drill" });
    await commitPending(service);
    const lessons = (await call(port, "GET", "/api/library/episodes")).body.episodes;
    const ordinary = lessons.find((lesson) => lesson.id !== lessonId);
    const ordinarySaved = (await call(port, "GET", `/api/library/lessons/${encodeURIComponent(ordinary.id)}/source-inputs`)).body;
    assert.equal("mixedReview" in ordinarySaved.sourceInputs, false);
  });
});

test("an invalid Mixed Review is refused at the API with its error code, before any generation", async () => {
  await withServer(async ({ port }) => {
    for (const body of [
      request({ mixedReview: { currentTopicIds: ["mn-25-tara"], reviewTopicIds: ["mn-26-n-desu"] } }),
      request({ mixedReview: { currentTopicIds: ["mn-25-moshi"], reviewTopicIds: MIXED.reviewTopicIds } }),
      request({ practiceFormat: "dialogue_practice" }),
      request({ practiceFormat: "auto" })
    ]) {
      const response = await call(port, "POST", "/api/generate-episode", body);
      assert.equal(response.status, 400, JSON.stringify(response.body).slice(0, 300));
      assert.ok(JSON.stringify(response.body).includes("EPISODE_INPUT_MIXED_REVIEW_INVALID"), JSON.stringify(response.body).slice(0, 300));
    }
    assert.equal((await call(port, "GET", "/api/library/episodes")).body.episodes.length, 0, "nothing was saved");
  });
});

test("Study Context and the prepared Mixed Review request describe the same topics that the API receives", async () => {
  await withServer(async ({ port }) => {
    const catalog = StudyContext.indexCatalog((await call(port, "GET", "/api/minna-catalog")).body.catalog);
    const context = {
      currentLesson: 25,
      currentLessonStatus: "studying",
      currentFocusTopicIds: ["mn-25-tara", "mn-25-temo", "mn-25-moshi"],
      reviewTopicIds: ["mn-23-toki-tense", "mn-23-to-conditional", "mn-24-te-form-give-receive"],
      legacyFocusText: []
    };
    const prepared = StudyContext.buildMixedReviewRequest(context, catalog);
    assert.equal(prepared.ok, true);
    // The explicit intent is the ticked topics; the supporting word is part of it as context.
    assert.deepEqual(prepared.intent.currentTopicIds, ["mn-25-tara", "mn-25-temo", "mn-25-moshi"]);
    const response = await call(port, "POST", "/api/generate-episode", {
      input: { text: prepared.text, images: [] },
      practiceFormat: "active_production_drill",
      practiceLength: "normal",
      mixedReview: { currentTopicIds: prepared.intent.currentTopicIds, reviewTopicIds: prepared.intent.reviewTopicIds }
    });
    assert.equal(response.status, 200, JSON.stringify(response.body).slice(0, 400));
    const lines = collectStrings(response.body, []).filter((line) => /^mixed_review_/.test(line));
    assert.ok(lines.includes("mixed_review_context_only=mn-25-moshi"), lines.join(" | "));
    assert.ok(lines.includes("mixed_review_quota=4/6"));
  });
});
