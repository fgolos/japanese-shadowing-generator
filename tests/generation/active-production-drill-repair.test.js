"use strict";

// Active Production Drill, Issue #21: targeted repair and the opt-in local trace.
//
// Everything runs offline with scripted providers and a scripted reviewer. A
// scripted reviewer says what the test tells it to say: these tests prove the
// repair MECHANICS (which items are regenerated, what is kept, what is reviewed
// again, how the budget is spent), never that any Japanese sentence is natural or
// that a cue is faithfully translated. The real reviewer remains the gate for that.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { buildMockItems } = require("../../server/generation/activeProductionDrillPolicy");
const { createActiveProductionDrillGenerator } = require("../../server/generation/activeProductionDrillGenerator");
const { ACTIVE_PRODUCTION_REVIEW_CHECKS } = require("../../server/generation/activeProductionDrillReviewer");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const {
  createActiveProductionTrace,
  formatActiveProductionTrace,
  findLatestActiveProductionTrace,
  resolveActiveProductionTraceConfig
} = require("../../server/generation/activeProductionTrace");

const REAL_ENV = { GENERATION_MODE: "real" };
const INPUT = { topic: "t", grammarFocus: "g", practiceLength: "normal" };

const base10 = () => buildMockItems(10);
const spare = (n) => buildMockItems(14).slice(10)[n];

function allChecks(failed) {
  return Object.fromEntries(ACTIVE_PRODUCTION_REVIEW_CHECKS.map((name) => [name, !failed.includes(name)]));
}

// A verdict that rejects the given 1-based positions on one check each.
function rejecting(positions, check = "modelRealizesCueMeaning", reason = "scripted") {
  return (items) => items.map((item, index) => {
    const bad = positions.includes(index + 1);
    return { id: item.id, valid: !bad, checks: allChecks(bad ? [check] : []), reason: bad ? reason : null };
  });
}
const accepting = rejecting([]);

// generate(call) receives { kind, replacePositions, prompt, attempt } and returns the
// raw provider object, a string, or throws.
function scriptedAdapter({ generate, reviews }) {
  const generationCalls = [];
  const reviewCalls = [];
  return {
    generationCalls,
    reviewCalls,
    generateActiveProductionDrill: async ({ prompt, input }) => {
      const call = { kind: input.kind, replacePositions: input.replacePositions, prompt, attempt: generationCalls.length + 1 };
      generationCalls.push(call);
      const out = await generate(call);
      return { rawOutput: typeof out === "string" ? out : JSON.stringify(out) };
    },
    reviewActiveProductionDrill: async ({ prompt, items }) => {
      reviewCalls.push({ prompt, items });
      const verdict = reviews[Math.min(reviewCalls.length - 1, reviews.length - 1)];
      return { rawOutput: JSON.stringify(verdict(items)) };
    }
  };
}

const full = (items) => ({ items });
const replacing = (...entries) => ({ replacements: entries.map(([position, item]) => ({ position, ...item })) });

function generator(adapter, extra) {
  return createActiveProductionDrillGenerator(REAL_ENV, { adapter, ...extra });
}

// ---------------------------------------------------------------------------
// Targeted repair
// ---------------------------------------------------------------------------

test("one rejected item of ten: only that item is regenerated, the nine accepted items are untouched", async () => {
  const first = base10();
  const adapter = scriptedAdapter({
    generate: ({ kind }) => (kind === "full" ? full(first) : replacing([9, spare(0)])),
    reviews: [rejecting([9]), accepting]
  });
  const result = await generator(adapter).generate(INPUT);

  assert.equal(result.ok, true);
  assert.deepEqual(adapter.generationCalls.map((call) => call.kind), ["full", "targeted"]);
  assert.deepEqual(adapter.generationCalls[1].replacePositions, [9]);
  assert.equal(adapter.generationCalls.length, 2, "no extra provider call");

  const expected = first.map((item, index) => (index === 8 ? spare(0) : item));
  assert.deepEqual(result.items, expected);
  for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 9]) {
    assert.deepEqual(result.items[index], first[index], `item ${index + 1} must be preserved exactly`);
  }
  assert.ok(result.diagnostics.includes("active_production_targeted_repairs=1"));
  assert.ok(result.diagnostics.includes("active_production_attempts=2"));
});

test("the targeted prompt marks KEEP and REPLACE, shows the whole set, and never carries reviewer prose or a fresh-set request", async () => {
  const prose = "UNIQUE_REVIEWER_PROSE_ABOUT_NUANCE";
  const adapter = scriptedAdapter({
    generate: ({ kind }) => (kind === "full" ? full(base10()) : replacing([9, spare(0)])),
    reviews: [rejecting([9], "modelRealizesCueMeaning", prose), accepting]
  });
  await generator(adapter).generate(INPUT);

  const prompt = adapter.generationCalls[1].prompt;
  assert.match(prompt, /9\. \[REPLACE\]/);
  assert.equal((prompt.match(/\[REPLACE\]/g) || []).length, 1);
  assert.equal((prompt.match(/\[KEEP\]/g) || []).length, 9);
  for (const item of base10().filter((_, index) => index !== 8)) {
    assert.ok(prompt.includes(item.japaneseModel), "kept items are shown so the replacement avoids duplicates");
  }
  assert.match(prompt, /ONLY for position 9/);
  assert.match(prompt, /modelRealizesCueMeaning/);
  assert.equal(prompt.includes(prose), false);
  assert.equal(/fresh, complete set/.test(prompt), false);
  assert.equal(/Write exactly/.test(prompt), false);
  // The repaired set is judged as a whole: the reviewer sees all ten items again.
  assert.equal(adapter.reviewCalls.length, 2);
  assert.equal(adapter.reviewCalls[1].items.length, 10);
  assert.equal(adapter.reviewCalls[1].prompt.includes(prose), false);
});

test("several rejected items are all replaced in one targeted call", async () => {
  const adapter = scriptedAdapter({
    generate: ({ kind }) => (kind === "full" ? full(base10()) : replacing([2, spare(0)], [7, spare(1)])),
    reviews: [rejecting([2, 7], "naturalJapanese"), accepting]
  });
  const result = await generator(adapter).generate(INPUT);
  assert.equal(result.ok, true);
  assert.deepEqual(adapter.generationCalls[1].replacePositions, [2, 7]);
  assert.deepEqual(result.items[1], spare(0));
  assert.deepEqual(result.items[6], spare(1));
});

test("when every item is rejected there is nothing to keep, so a full set is requested", async () => {
  const adapter = scriptedAdapter({
    generate: ({ kind }) => (kind === "full" ? full(base10()) : full(base10())),
    reviews: [rejecting([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), accepting]
  });
  const result = await generator(adapter).generate(INPUT);
  assert.equal(result.ok, true);
  assert.deepEqual(adapter.generationCalls.map((call) => call.kind), ["full", "full"]);
});

test("a replacement that duplicates an accepted item is rejected before review and only the replacement is retried", async () => {
  const adapter = scriptedAdapter({
    generate: ({ kind, attempt }) => {
      if (kind === "full") return full(base10());
      // Attempt 2 copies item 3 (a kept item); attempt 3 is genuinely new.
      return replacing([9, attempt === 2 ? base10()[2] : spare(0)]);
    },
    reviews: [rejecting([9]), accepting]
  });
  const result = await generator(adapter).generate(INPUT);

  assert.equal(result.ok, true);
  assert.deepEqual(adapter.generationCalls.map((call) => call.kind), ["full", "targeted", "targeted"]);
  assert.deepEqual(adapter.generationCalls[2].replacePositions, [9]);
  assert.equal(adapter.reviewCalls.length, 2, "the duplicate never reached the reviewer");
  assert.match(adapter.generationCalls[2].prompt, /item 9 repeats item 3: every item needs its own situation and sentence/);
  assert.deepEqual(result.items[8], spare(0));
});

test("a replacement that duplicates a LATER item is blamed on the replacement, not on the accepted item", async () => {
  const adapter = scriptedAdapter({
    generate: ({ kind, attempt }) => {
      if (kind === "full") return full(base10());
      return replacing([2, attempt === 2 ? base10()[4] : spare(0)]); // copies item 5
    },
    reviews: [rejecting([2]), accepting]
  });
  const result = await generator(adapter).generate(INPUT);
  assert.equal(result.ok, true);
  assert.deepEqual(adapter.generationCalls[2].replacePositions, [2]);
  assert.deepEqual(result.items[4], base10()[4], "the accepted later item stays");
  // The feedback is about the item being replaced, not the KEEP item it collides with.
  const prompt = adapter.generationCalls[2].prompt;
  assert.match(prompt, /item 2 repeats item 5: every item needs its own situation and sentence/);
  assert.equal(/- item 5:/.test(prompt), false);
  assert.match(prompt, /5\. \[KEEP\]/);
  assert.deepEqual(result.items[1], spare(0));
});

test("a new rejection of a previously accepted item is handled: that item is replaced next, earlier repairs stay", async () => {
  const adapter = scriptedAdapter({
    generate: ({ kind, replacePositions }) => {
      if (kind === "full") return full(base10());
      return replacing([replacePositions[0], replacePositions[0] === 9 ? spare(0) : spare(1)]);
    },
    reviews: [rejecting([9]), rejecting([4], "notDuplicateOrNearDuplicate"), accepting]
  });
  const result = await generator(adapter).generate(INPUT);

  assert.equal(result.ok, true);
  assert.deepEqual(adapter.generationCalls.map((call) => call.replacePositions), [[], [9], [4]]);
  assert.deepEqual(result.items[8], spare(0), "the first repair survives");
  assert.deepEqual(result.items[3], spare(1));
  assert.deepEqual(result.items[0], base10()[0]);
  assert.equal(adapter.reviewCalls.length, 3);
});

test("repeated rejection fails after the same three attempts, with no full regeneration and code-only diagnostics", async () => {
  const prose = "PRIVATE_REVIEWER_REASON";
  const adapter = scriptedAdapter({
    generate: ({ kind, attempt }) => (kind === "full" ? full(base10()) : replacing([9, spare(attempt === 2 ? 0 : 1)])),
    reviews: [rejecting([9], "modelRealizesCueMeaning", prose)]
  });
  const result = await generator(adapter).generate(INPUT);

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "ACTIVE_PRODUCTION_DRILL_REVIEW_REJECTED");
  assert.equal(adapter.generationCalls.length, 3, "the attempt budget is unchanged");
  assert.deepEqual(adapter.generationCalls.map((call) => call.kind), ["full", "targeted", "targeted"]);
  assert.ok(result.diagnostics.includes("attempt_3_rejected_item_9=modelRealizesCueMeaning"));
  assert.equal(JSON.stringify(result).includes(prose), false);
  assert.equal(JSON.stringify(result).includes(base10()[0].japaneseModel), false, "diagnostics do not echo content");
});

// ---------------------------------------------------------------------------
// Unusable responses
// ---------------------------------------------------------------------------

const BAD_TARGETED_RESPONSES = {
  "not JSON": () => "this is not json",
  "no replacements key": () => ({ items: base10() }),
  "an unrequested position": () => replacing([9, spare(0)], [3, spare(1)]),
  "a missing position": () => replacing([9, spare(0)]),
  "a duplicated position": () => replacing([9, spare(0)], [9, spare(1)]),
  "a malformed entry": () => ({ replacements: [{ position: 9, russianCue: "Да." }] }),
  "a non-integer position": () => ({ replacements: [{ position: "9", ...spare(0) }] })
};

for (const [name, badResponse] of Object.entries(BAD_TARGETED_RESPONSES)) {
  test(`a targeted response with ${name} spends an attempt and is retried as targeted, never as a full set`, async () => {
    const wantedPositions = name === "a missing position" ? [8, 9] : [9];
    const adapter = scriptedAdapter({
      generate: ({ kind, attempt }) => {
        if (kind === "full") return full(base10());
        return attempt === 2
          ? badResponse()
          : replacing(...wantedPositions.map((position, index) => [position, spare(index)]));
      },
      reviews: [rejecting(wantedPositions), accepting]
    });
    const result = await generator(adapter).generate(INPUT);

    assert.equal(result.ok, true);
    assert.deepEqual(adapter.generationCalls.map((call) => call.kind), ["full", "targeted", "targeted"]);
    assert.deepEqual(adapter.generationCalls[2].replacePositions, wantedPositions);
    assert.equal(adapter.reviewCalls.length, 2, "an unusable response is never reviewed");
    for (const index of [0, 1, 2]) {
      assert.deepEqual(result.items[index], base10()[index]);
    }
  });
}

test("an unusable targeted response keeps the per-item reasons for the next targeted attempt", async () => {
  const adapter = scriptedAdapter({
    generate: ({ kind, attempt }) => (kind === "full" ? full(base10()) : (attempt === 2 ? "not json" : replacing([9, spare(0)]))),
    reviews: [rejecting([9], "modelRealizesCueMeaning"), accepting]
  });
  const result = await generator(adapter).generate(INPUT);
  assert.equal(result.ok, true);
  const prompt = adapter.generationCalls[2].prompt;
  assert.match(prompt, /item 9: modelRealizesCueMeaning/);
  assert.match(prompt, /the previous response was not valid JSON/);
});

test("if every remaining attempt returns an unusable targeted response the run fails closed, still without a full regeneration", async () => {
  const adapter = scriptedAdapter({
    generate: ({ kind }) => (kind === "full" ? full(base10()) : "not json"),
    reviews: [rejecting([9])]
  });
  const result = await generator(adapter).generate(INPUT);
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "ACTIVE_PRODUCTION_DRILL_GENERATION_INVALID");
  assert.deepEqual(adapter.generationCalls.map((call) => call.kind), ["full", "targeted", "targeted"]);
  assert.ok(result.diagnostics.includes("attempt_3_structural_output_not_json"));
});

test("a first response with the wrong number of items has nothing to repair, so the full set is requested again", async () => {
  const adapter = scriptedAdapter({
    generate: ({ attempt }) => full(attempt === 1 ? base10().slice(0, 7) : base10()),
    reviews: [accepting]
  });
  const result = await generator(adapter).generate(INPUT);
  assert.equal(result.ok, true);
  assert.deepEqual(adapter.generationCalls.map((call) => call.kind), ["full", "full"]);
  assert.match(adapter.generationCalls[1].prompt, /write exactly 10 items/);
});

test("a structurally bad item in the first full set is repaired as a targeted replacement before any review", async () => {
  const broken = base10();
  broken[2] = { russianCue: "Да, I'll come tomorrow.", japaneseModel: "明日行きます。" };
  const adapter = scriptedAdapter({
    generate: ({ kind }) => (kind === "full" ? full(broken) : replacing([3, spare(0)])),
    reviews: [accepting]
  });
  const result = await generator(adapter).generate(INPUT);
  assert.equal(result.ok, true);
  assert.deepEqual(adapter.generationCalls.map((call) => call.replacePositions), [[], [3]]);
  assert.equal(adapter.reviewCalls.length, 1);
  assert.deepEqual(result.items[2], spare(0));
});

test("provider errors and malformed or unavailable reviews fail closed without regenerating", async () => {
  const throwing = scriptedAdapter({
    generate: ({ kind }) => { if (kind === "targeted") { const error = new Error("down"); error.code = "PROVIDER_ERROR"; throw error; } return full(base10()); },
    reviews: [rejecting([9])]
  });
  const providerFailure = await generator(throwing).generate(INPUT);
  assert.equal(providerFailure.ok, false);
  assert.equal(providerFailure.errorCode, "PROVIDER_ERROR");
  assert.equal(throwing.generationCalls.length, 2);

  const malformed = scriptedAdapter({
    generate: () => full(base10()),
    reviews: [(items) => items.map((item) => ({ id: item.id, valid: true, checks: { naturalJapanese: true }, reason: null }))]
  });
  const malformedReview = await generator(malformed).generate(INPUT);
  assert.equal(malformedReview.ok, false);
  assert.equal(malformed.generationCalls.length, 1);

  const noReviewer = { generateActiveProductionDrill: async () => ({ rawOutput: JSON.stringify(full(base10())) }) };
  const unavailable = await generator(noReviewer).generate(INPUT);
  assert.equal(unavailable.errorCode, "ACTIVE_PRODUCTION_DRILL_REVIEWER_UNAVAILABLE");
});

test("the repaired set still builds the unchanged Active Production episode", async () => {
  const adapter = scriptedAdapter({
    generate: ({ kind }) => (kind === "full" ? full(base10()) : replacing([9, spare(0)])),
    reviews: [rejecting([9]), accepting]
  });
  const result = await generator(adapter).generate(INPUT);
  const validation = validateEpisodeV1(result.episode);
  assert.equal(validation.valid, true, validation.diagnostics.join(" | "));

  const steps = result.episode.sections[1].steps;
  assert.equal(steps.length, 20);
  assert.deepEqual(
    steps.filter((step) => step.role === "narrator_ru").map((step) => step.text),
    result.items.map((item) => item.russianCue)
  );
  for (let index = 0; index < steps.length; index += 2) {
    assert.equal(steps[index].interaction, "answer");
    assert.equal(steps[index + 1].interaction, "repeat");
    assert.equal(steps[index + 1].role, "speaker_female_ja");
  }
});

test("mock mode still makes one pass with no provider and no trace file", async () => {
  const result = await createActiveProductionDrillGenerator({ GENERATION_MODE: "mock" }, {})
    .generate(INPUT);
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 10);
});

// ---------------------------------------------------------------------------
// Local diagnostic trace
// ---------------------------------------------------------------------------

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ap-trace-"));
}

function readOnlyTrace(dir) {
  const files = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, 1, `expected one trace file, found ${files.join(", ")}`);
  return { file: path.join(dir, files[0]), trace: JSON.parse(fs.readFileSync(path.join(dir, files[0]), "utf8")) };
}

test("tracing is off by default and in production, and on only with ACTIVE_PRODUCTION_TRACE", () => {
  assert.equal(resolveActiveProductionTraceConfig({}).enabled, false);
  assert.equal(resolveActiveProductionTraceConfig({ ACTIVE_PRODUCTION_TRACE: "0" }).enabled, false);
  assert.equal(resolveActiveProductionTraceConfig({ ACTIVE_PRODUCTION_TRACE: "1" }).enabled, true);
  assert.equal(resolveActiveProductionTraceConfig({ ACTIVE_PRODUCTION_TRACE: "1", NODE_ENV: "production" }).enabled, false);
  assert.match(
    resolveActiveProductionTraceConfig({}).dir.replace(/\\/g, "/"),
    /runtime\/traces\/active-production$/
  );
});

test("with tracing off a failing run writes nothing", async () => {
  const dir = tempDir();
  const adapter = scriptedAdapter({
    generate: ({ kind }) => (kind === "full" ? full(base10()) : replacing([9, spare(0)])),
    reviews: [rejecting([9])]
  });
  await generator(adapter, {
    trace: createActiveProductionTrace({ env: { ACTIVE_PRODUCTION_TRACE_DIR: dir }, log: () => {} })
  }).generate(INPUT);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("with tracing on, a rejected run records every attempt, the kept/replaced items and the review checks, and explains it without a provider call", async () => {
  const dir = tempDir();
  const prose = "The model says the verb is past tense but the cue is future.";
  const adapter = scriptedAdapter({
    generate: ({ kind, attempt }) => (kind === "full" ? full(base10()) : replacing([9, spare(attempt === 2 ? 0 : 1)])),
    reviews: [rejecting([9], "modelRealizesCueMeaning", prose)]
  });
  const result = await generator(adapter, {
    trace: createActiveProductionTrace({ env: { ACTIVE_PRODUCTION_TRACE: "1", ACTIVE_PRODUCTION_TRACE_DIR: dir }, log: () => {} })
  }).generate(INPUT);
  assert.equal(result.ok, false);

  const { trace } = readOnlyTrace(dir);
  assert.equal(trace.schemaVersion, "active_production_trace_v1");
  assert.equal(trace.outcome.ok, false);
  assert.equal(trace.outcome.errorCode, "ACTIVE_PRODUCTION_DRILL_REVIEW_REJECTED");
  assert.equal(trace.request.requestedCount, 10);
  assert.equal(trace.events.length, 3);

  const [first, second, third] = trace.events;
  assert.equal(first.kind, "full");
  assert.equal(first.candidate.length, 10);
  assert.ok(first.candidate.every((item) => item.origin === "generated"));
  assert.equal(second.kind, "targeted");
  assert.deepEqual(second.replacedPositions, [9]);
  assert.equal(second.candidate[8].origin, "replacement");
  assert.equal(second.candidate[0].origin, "kept");
  assert.equal(third.candidate[8].japaneseModel, spare(1).japaneseModel);

  const rejected = second.review.items.find((item) => !item.valid);
  assert.equal(rejected.position, 9);
  assert.deepEqual(rejected.failedChecks, ["modelRealizesCueMeaning"]);
  assert.equal(rejected.checks.modelRealizesCueMeaning, false);
  assert.equal(rejected.checks.naturalJapanese, true);
  assert.equal(rejected.reviewerExplanation, prose, "the reviewer's reason is kept in the trace only");
  assert.ok(second.feedbackInPrompt.length > 0);
  assert.ok(second.feedbackForNextAttempt.length > 0);

  const text = formatActiveProductionTrace(trace);
  assert.match(text, /Attempt 1: full generation/);
  assert.match(text, /Attempt 2: targeted repair \(replacing item 9; the others are kept\)/);
  assert.match(text, /item 9 REJECTED: modelRealizesCueMeaning/);
  assert.ok(text.includes(prose));
  assert.ok(text.includes(spare(1).japaneseModel));
  assert.match(text, /FAILED \(ACTIVE_PRODUCTION_DRILL_REVIEW_REJECTED\)/);
  assert.match(text, /attempt_3_rejected_item_9=modelRealizesCueMeaning/);
});

test("a trace never holds prompts, credentials or provider envelopes, and redacts secret-looking model output", async () => {
  const dir = tempDir();
  const leaky = base10();
  leaky[4] = { russianCue: "Скажи, что ты забыл api_key=sk-live-123456 дома.", japaneseModel: "家に忘れました。" };
  const adapter = scriptedAdapter({
    generate: () => full(leaky),
    reviews: [accepting]
  });
  const env = {
    GENERATION_MODE: "real",
    ACTIVE_PRODUCTION_TRACE: "1",
    ACTIVE_PRODUCTION_TRACE_DIR: dir,
    AZURE_OPENAI_API_KEY: "SUPER_SECRET_KEY_VALUE",
    AZURE_OPENAI_ENDPOINT: "https://secret.example.invalid"
  };
  await createActiveProductionDrillGenerator(env, { adapter, trace: createActiveProductionTrace({ env, log: () => {} }) }).generate(INPUT);

  const raw = fs.readFileSync(readOnlyTrace(dir).file, "utf8");
  for (const forbidden of ["SUPER_SECRET_KEY_VALUE", "secret.example.invalid", "sk-live-123456", "You write items for", "Return ONLY valid JSON", "Authorization"]) {
    assert.equal(raw.includes(forbidden), false, `trace must not contain ${forbidden}`);
  }
  assert.ok(raw.includes("[redacted]"));
});

test("a successful run is traced with its accepted attempt, and a trace that cannot be written never breaks generation", async () => {
  const dir = tempDir();
  const adapter = scriptedAdapter({ generate: () => full(base10()), reviews: [accepting] });
  const ok = await generator(adapter, {
    trace: createActiveProductionTrace({ env: { ACTIVE_PRODUCTION_TRACE: "1", ACTIVE_PRODUCTION_TRACE_DIR: dir }, log: () => {} })
  }).generate(INPUT);
  assert.equal(ok.ok, true);
  const { trace } = readOnlyTrace(dir);
  assert.equal(trace.outcome.ok, true);
  assert.equal(trace.outcome.attempt, 1);
  assert.match(formatActiveProductionTrace(trace), /items accepted on attempt 1/);

  // A path that is a file, so the directory cannot be created.
  const blocker = path.join(tempDir(), "blocker");
  fs.writeFileSync(blocker, "x");
  const survives = await generator(scriptedAdapter({ generate: () => full(base10()), reviews: [accepting] }), {
    trace: createActiveProductionTrace({ env: { ACTIVE_PRODUCTION_TRACE: "1", ACTIVE_PRODUCTION_TRACE_DIR: path.join(blocker, "sub") }, log: () => {} })
  }).generate(INPUT);
  assert.equal(survives.ok, true);
});

test("the trace is size-bounded and keeps its outcome, and the newest trace can be found", () => {
  const dir = tempDir();
  const tracer = createActiveProductionTrace({ enabled: true, dir, maxBytes: 600, log: () => {} });
  const run = tracer.start({ topic: "t" });
  for (let index = 0; index < 5; index += 1) {
    run.record("attempt", { attempt: index + 1, kind: "full", candidate: [{ position: 1, origin: "generated", russianCue: "x".repeat(300), japaneseModel: "あ" }] });
  }
  run.finish({ ok: false, errorCode: "X", diagnostics: [] });

  const { file, trace } = readOnlyTrace(dir);
  assert.ok(trace.events.some((event) => event.type === "truncated"));
  assert.equal(trace.outcome.errorCode, "X");
  assert.equal(findLatestActiveProductionTrace(dir), file);
  assert.equal(findLatestActiveProductionTrace(path.join(dir, "missing")), null);
});

// ---------------------------------------------------------------------------
// Imperative cues (real failure, trace active-production-20261119-101450-oinx)
// ---------------------------------------------------------------------------

test("the generation and repair prompts forbid bare-command cues and ask for a clearly named request instead", async () => {
  const adapter = scriptedAdapter({
    generate: ({ kind }) => (kind === "full" ? full(base10()) : replacing([3, spare(0)])),
    reviews: [rejecting([3]), accepting]
  });
  await generator(adapter).generate(INPUT);

  for (const call of adapter.generationCalls) {
    assert.match(call.prompt, /Never write the cue as a bare command to the listener/, call.kind);
    assert.match(call.prompt, /Попроси друга позвонить/, call.kind);
    assert.match(call.prompt, /polite request unless the cue clearly says otherwise/, call.kind);
    assert.match(call.prompt, /one clear Japanese counterpart/, call.kind);
  }
});

test("a rejected modelRealizesCueMeaning item gets a fixed hint about request cues, still without reviewer prose", async () => {
  const prose = "REVIEWER_SAID_POLITE_REQUEST_VS_ORDER";
  const adapter = scriptedAdapter({
    generate: ({ kind }) => (kind === "full" ? full(base10()) : replacing([3, spare(0)])),
    reviews: [rejecting([3], "modelRealizesCueMeaning", prose), accepting]
  });
  await generator(adapter).generate(INPUT);

  const prompt = adapter.generationCalls[1].prompt;
  assert.match(prompt, /item 3: modelRealizesCueMeaning/);
  assert.match(prompt, /the model is that request itself/);
  assert.match(prompt, /a pronoun Japanese leaves implicit is not an omission/);
  assert.match(prompt, /rewrite the cue as well as the model/);
  assert.equal(prompt.includes(prose), false, "the invariant that reviewer prose never reaches a prompt holds");
});

test("the reviewer accepts a polite request for an imperative cue but still rejects real meaning differences", () => {
  const { buildActiveProductionReviewPrompt } = require("../../server/generation/activeProductionDrillReviewer");
  const prompt = buildActiveProductionReviewPrompt({}, [
    { id: "ap-item-1", russianCue: "Позвони мне, когда закончишь работу.", japaneseModel: "しごとがおわったら、でんわしてください。" }
  ]);
  assert.match(prompt, /imperative or request cue/);
  assert.match(prompt, /polite request such as 〜てください/);
  assert.match(prompt, /unless the learner scope includes them/);
  // Strictness is kept: meaning, condition, tense and polarity still decide.
  assert.match(prompt, /same meaning, tense, polarity, nuance and degree of respect/);
  assert.match(prompt, /a different event, condition, tense or polarity, a missing or added fact/);
  assert.match(prompt, /clearly ruder or more polite than the situation/);
});

// Real failure, trace active-production-20261119-102841-q19x: the reviewer rejected
// correct Japanese for leaving out "me" / "from me", and for not saying "ask".
test("the reviewer prompt tells the model that Japanese leaves pronouns implicit and that an instruction cue is the utterance itself", () => {
  const { buildActiveProductionReviewPrompt } = require("../../server/generation/activeProductionDrillReviewer");
  const prompt = buildActiveProductionReviewPrompt({}, [
    { id: "ap-item-1", russianCue: "Попроси друга позвонить тебе, когда он придёт домой.", japaneseModel: "家に帰ったら、電話してください。" }
  ]);
  assert.match(prompt, /Japanese leaves pronouns and obvious subjects or objects implicit/);
  assert.match(prompt, /よろしく伝えてください is "give my regards"/);
  assert.match(prompt, /never reject merely because such an implicit pronoun or idiom-internal element is not spelled out/);
  assert.match(prompt, /the model must be the utterance itself/);
  assert.match(prompt, /NOT a failure that the model does not contain the words ask, tell or suggest/);
  // Real differences still fail.
  assert.match(prompt, /a different event, condition, tense or polarity/);
});

test("the generation prompt makes the model the request itself and keeps pronoun-only or idiom-internal facts out of the cue", () => {
  const { buildActiveProductionDrillPrompt } = require("../../server/generation/activeProductionDrillPromptBuilder");
  const prompt = buildActiveProductionDrillPrompt({ requestedCount: 10 });
  assert.match(prompt, /exactly what the learner says to that person, the request or invitation itself/);
  assert.match(prompt, /Put in the cue only facts that the Japanese sentence will really say/);
  assert.match(prompt, /от меня/);
});