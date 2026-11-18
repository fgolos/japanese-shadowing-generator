"use strict";

// Issue #9: a real guided lesson was rejected after three repair rounds with only
// "failed_check=targetAttributionCorrect / contrastOrVariationCoherent".
//
// Everything here is offline. Providers are stubbed; where a reviewer is needed,
// a scripted judge with ground truth taken from the fixtures stands in for the
// real one, so a genuinely wrong item still fails and a correct lesson passes.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { validateGuidedGrammarLessonContent, selectContrastMatrices, MAX_CONTRAST_MATRICES } = require("../../server/generation/guidedGrammarLessonContentContract");
const { buildGuidedGrammarLessonEpisode } = require("../../server/generation/guidedGrammarLessonEpisodeBuilder");
const { resolveGuidedGrammarLessonBudget } = require("../../server/generation/guidedGrammarLessonPolicy");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const {
  REVIEW_CHECKS,
  PROFILE_REVIEW_CHECKS,
  buildGuidedGrammarReviewPrompt,
  createGuidedGrammarSemanticReviewer
} = require("../../server/generation/guidedGrammarSemanticReviewer");
const { MAX_REVIEW_ROUNDS, createGuidedGrammarLessonGenerator } = require("../../server/generation/guidedGrammarLessonGenerator");
const {
  createGuidedGrammarTrace,
  formatGuidedGrammarTrace,
  findLatestGuidedGrammarTrace,
  resolveGuidedGrammarTraceConfig,
  redactTraceValue
} = require("../../server/generation/guidedGrammarTrace");
const { sanitizePlannedFailureDiagnostics } = require("../../server/generation/plannedFailureDiagnostics");
const {
  cloneFixtureContent,
  cloneMixedFixtureContent,
  WORD_CLASS_MATRICES
} = require("./fixtures/guidedGrammarLessonFixtures");

const REAL_ENV = { GENERATION_MODE: "real" };

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "guided-trace-test-"));
}

function withoutProfile(content) {
  const { grammarProfile: _profile, ...lesson } = content;
  return lesson;
}

function allChecks(names, overrides) {
  const checks = {};
  for (const name of names) {
    checks[name] = true;
  }
  return { ...checks, ...(overrides || {}) };
}

// ---------------------------------------------------------------------------
// Contract: a lesson whose targets span word classes.
// ---------------------------------------------------------------------------

test("targets that belong to different word classes are covered by one matrix per compatible group", () => {
  for (const id of ["word_class_targets", "conditional_concessive"]) {
    const content = cloneMixedFixtureContent(id);
    const result = validateGuidedGrammarLessonContent(content);
    assert.equal(result.valid, true, `${id}: ${result.diagnostics.join("; ")}`);
    assert.equal(content.phases.contrastOrVariation.matrices.length, 3);
  }
});

test("a single core forced onto word-class targets cannot produce correct Japanese, so it is rejected", () => {
  const content = cloneMixedFixtureContent("word_class_targets");
  // The only matrix the old contract allowed: one verb core, all six targets.
  // An adjective or noun target has no row that contains the verb's stem.
  const byTarget = Object.fromEntries(
    WORD_CLASS_MATRICES.flatMap((matrix) => matrix.rows).map((row) => [row.targetId, row])
  );
  content.phases.contrastOrVariation.matrices = [{
    lexicalCore: { kind: "verb", ja: "行く", stemJa: "行", ru: "идти" },
    rows: Object.keys(byTarget).sort().map((targetId) => byTarget[targetId])
  }];

  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("does not contain lexicalCore.stemJa")));
});

test("the matrices must together cover every target, and a target may not repeat inside a matrix", () => {
  const uncovered = cloneMixedFixtureContent("word_class_targets");
  uncovered.phases.contrastOrVariation.matrices.pop();
  const uncoveredResult = validateGuidedGrammarLessonContent(uncovered);
  assert.equal(uncoveredResult.valid, false);
  assert.ok(uncoveredResult.diagnostics.some((line) => line.includes("/phases/contrastOrVariation must practise target target_3")));

  const repeated = cloneMixedFixtureContent("word_class_targets");
  repeated.phases.contrastOrVariation.matrices[0].rows[1].targetId = "target_1";
  const repeatedResult = validateGuidedGrammarLessonContent(repeated);
  assert.equal(repeatedResult.valid, false);
  assert.ok(repeatedResult.diagnostics.some((line) => line.includes("must appear exactly once in a matrix")));
});

test("a continuation after a comma may differ between rows, but the core clause may not", () => {
  // A condition and a concession need different outcomes: this is natural.
  const natural = cloneMixedFixtureContent("conditional_concessive");
  assert.notEqual(
    natural.phases.contrastOrVariation.matrices[0].rows[0].ja.split("、")[1],
    natural.phases.contrastOrVariation.matrices[0].rows[1].ja.split("、")[1]
  );
  assert.equal(validateGuidedGrammarLessonContent(natural).valid, true);

  // Without the comma the continuation reads as part of the core clause and the
  // diagnostic says how to repair it.
  const unseparated = cloneMixedFixtureContent("conditional_concessive");
  unseparated.phases.contrastOrVariation.matrices[0].rows[0].ja = "駅に行ったら電話します。";
  const unseparatedResult = validateGuidedGrammarLessonContent(unseparated);
  assert.equal(unseparatedResult.valid, false);
  assert.ok(unseparatedResult.diagnostics.some((line) => line.includes("separate the clauses with a comma")));

  // Swapping the core predicate before the comma is still a different proposition.
  const swapped = cloneMixedFixtureContent("conditional_concessive");
  swapped.phases.contrastOrVariation.matrices[0].rows[1].ja = "学校に行っても、会えません。";
  const swappedResult = validateGuidedGrammarLessonContent(swapped);
  assert.equal(swappedResult.valid, false);
  assert.ok(swappedResult.diagnostics.some((line) => line.includes("must keep the same core clause")));
});

test("matrix selection takes coverage before length, within the matrix ceiling", () => {
  const ids = ["a", "b", "c", "d"];
  const matrix = (...targetIds) => ({ rows: targetIds.map((targetId) => ({ targetId })) });

  // Every matrix covers everything: the length budget decides, in authored order.
  const full = [matrix(...ids), matrix(...ids), matrix(...ids)];
  assert.deepEqual(selectContrastMatrices(full, 1, ids), [full[0]]);
  assert.deepEqual(selectContrastMatrices(full, 2, ids), [full[0], full[1]]);

  // Targets split over word classes: a short lesson still keeps every group.
  const groups = [matrix("a", "b"), matrix("a", "b"), matrix("c", "d")];
  assert.deepEqual(selectContrastMatrices(groups, 1, ids), [groups[0], groups[2]]);
  assert.deepEqual(selectContrastMatrices(groups, 3, ids), groups);

  // Never above the ceiling.
  const many = ids.map((id) => matrix(id));
  assert.equal(selectContrastMatrices(many, 3, ids).length, MAX_CONTRAST_MATRICES);
});

test("matrix selection maximizes coverage within the ceiling instead of taking the first that fits", () => {
  const ids = ["a", "b", "c", "d"];
  const matrix = (...targetIds) => ({ rows: targetIds.map((targetId) => ({ targetId })) });
  const coveredBy = (selected) => new Set(selected.flatMap((entry) => entry.rows.map((row) => row.targetId)));

  // Three narrow matrices come first and a later one covers everything. First-fit
  // spends all three slots on the narrow ones and never reaches the last.
  const narrowFirst = [matrix("a"), matrix("b"), matrix("c"), matrix("a", "b", "c", "d")];
  const selected = selectContrastMatrices(narrowFirst, 1, ids);
  assert.deepEqual(Array.from(coveredBy(selected)).sort(), ids);
  assert.deepEqual(selected, [narrowFirst[3]]);

  // The same lesson at a larger length keeps the covering matrix and fills the
  // remaining slots in authored order.
  assert.deepEqual(selectContrastMatrices(narrowFirst, 3, ids), [narrowFirst[0], narrowFirst[1], narrowFirst[3]]);

  // Full coverage needs two matrices that are not the first two that add something.
  const split = [matrix("a", "b"), matrix("a", "c"), matrix("b", "d"), matrix("c", "d"), matrix("e")];
  const splitIds = ["a", "b", "c", "d"];
  assert.deepEqual(Array.from(coveredBy(selectContrastMatrices(split, 1, splitIds))).sort(), splitIds);
  assert.equal(selectContrastMatrices(split, 1, splitIds).length, 2);

  // When no selection can cover everything, the most coverage within the ceiling wins.
  const tooMany = [matrix("a"), matrix("b"), matrix("c"), matrix("d"), matrix("e", "f")];
  const best = selectContrastMatrices(tooMany, 1, ["a", "b", "c", "d", "e", "f"]);
  assert.equal(best.length, MAX_CONTRAST_MATRICES);
  assert.ok(best.includes(tooMany[4]));
  assert.equal(coveredBy(best).size, 4);
});

test("a lesson whose full matrix comes after three partial ones is accepted by the validator and the builder", () => {
  // Six targets that share one core. Three single-row matrices come first; the
  // matrix that covers all six comes fourth. Taking the first three that add a
  // target would reject this valid lesson as not covering targets 4 to 6.
  const content = cloneFixtureContent("contrast_set_reference");
  const full = content.phases.contrastOrVariation.matrices[0];
  const partial = (index) => ({ lexicalCore: full.lexicalCore, rows: [full.rows[index]] });
  content.phases.contrastOrVariation.matrices = [partial(0), partial(1), partial(2), full];

  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, true, result.diagnostics.join("; "));

  const episode = buildGuidedGrammarLessonEpisode({ content, practiceLength: "short" });
  assert.equal(validateEpisodeV1(episode).valid, true);
  const contrast = episode.sections.find((section) => section.id === "contrast_or_variation_drill");
  // Short budget is one matrix, and the one that covers everything is the one kept.
  assert.equal(contrast.steps.filter((step) => step.id.endsWith("-core-intro")).length, 1);
  assert.equal(contrast.steps.filter((step) => step.id.endsWith("-ja") && step.id.includes("-row-")).length, 6);
});

test("a short lesson built from word-class matrices keeps every group", () => {
  const content = cloneMixedFixtureContent("word_class_targets");
  const short = buildGuidedGrammarLessonEpisode({ content, practiceLength: "short" });
  assert.equal(validateEpisodeV1(short).valid, true);
  const contrast = short.sections.find((section) => section.id === "contrast_or_variation_drill");
  const coreIntros = contrast.steps.filter((step) => step.id.endsWith("-core-intro"));
  // One matrix would fit the short budget; coverage needs three.
  assert.equal(resolveGuidedGrammarLessonBudget({ practiceLength: "short", targetCount: 6 }).contrastMatrices, 1);
  assert.equal(coreIntros.length, 3);
});

// ---------------------------------------------------------------------------
// Reviewer: item-level output.
// ---------------------------------------------------------------------------

function reviewerReturning(payload) {
  return createGuidedGrammarSemanticReviewer({
    adapter: { async reviewGuidedGrammarLesson() { return { rawOutput: JSON.stringify(payload) }; } }
  });
}

test("a rejection names the check, the item and the reason, in corrections and diagnostics", async () => {
  const reviewer = reviewerReturning({
    valid: false,
    checks: allChecks(REVIEW_CHECKS, { targetAttributionCorrect: false, contrastOrVariationCoherent: false }),
    issues: [
      { check: "targetAttributionCorrect", pointer: "/phases/recognition/drills/0", problemRu: "Предложение не использует цель target_4." },
      { check: "contrastOrVariationCoherent", pointer: "/phases/contrastOrVariation/matrices/1", problemRu: "Ядро не подходит к цели." }
    ]
  });

  const result = await reviewer.review({ content: {} });
  assert.equal(result.valid, false);
  assert.deepEqual(result.failedChecks, ["targetAttributionCorrect", "contrastOrVariationCoherent"]);
  assert.deepEqual(result.corrections, [
    "[targetAttributionCorrect] /phases/recognition/drills/0: Предложение не использует цель target_4.",
    "[contrastOrVariationCoherent] /phases/contrastOrVariation/matrices/1: Ядро не подходит к цели."
  ]);
  assert.ok(result.diagnostics.includes("failed_check=targetAttributionCorrect"));
  assert.ok(result.diagnostics.includes("issue targetAttributionCorrect /phases/recognition/drills/0: Предложение не использует цель target_4."));
  assert.deepEqual(result.unexplainedChecks, []);
});

test("a check that fails without any item becomes an explicit correction, not a blind retry", async () => {
  const reviewer = reviewerReturning({
    valid: false,
    checks: allChecks(REVIEW_CHECKS, { contrastOrVariationCoherent: false }),
    issues: []
  });

  const result = await reviewer.review({ content: {} });
  assert.deepEqual(result.unexplainedChecks, ["contrastOrVariationCoherent"]);
  assert.ok(result.diagnostics.includes("check_without_issue=contrastOrVariationCoherent"));
  assert.equal(result.corrections.length, 1);
  assert.match(result.corrections[0], /^\[contrastOrVariationCoherent\] The reviewer rejected this without naming an item/);
  // The correction restates what the check requires, so the generator is not guessing.
  assert.match(result.corrections[0], /together the matrices cover every declared target/);
});

test("the review prompt defines the checks that failed in the real run and asks for the check per issue", () => {
  const content = cloneMixedFixtureContent("word_class_targets");
  const prompt = buildGuidedGrammarReviewPrompt({ request: { grammarFocus: "x" }, content });
  assert.match(prompt, /targetAttributionCorrect: every drill, matrix row and dialogue line lists/);
  assert.match(prompt, /may also be acceptable under another target; that is not an error/);
  assert.match(prompt, /contrastOrVariationCoherent: the matrices form one purposeful/);
  assert.match(prompt, /a form that belongs to another word class, must not appear in that matrix/);
  assert.match(prompt, /A clause after a comma is a continuation and may differ between rows/);
  assert.match(prompt, /Every failed check needs at least one issue/);
  // The earlier "each of them covers every declared target exactly once" demand is gone.
  assert.equal(prompt.includes("covers every declared target exactly once"), false);
});

// ---------------------------------------------------------------------------
// Generator with stubbed providers and a scripted ground-truth reviewer.
// ---------------------------------------------------------------------------

// Ground truth for the recognition phase of the word-class fixture.
function groundTruthByJapanese() {
  const content = cloneMixedFixtureContent("word_class_targets");
  const truth = new Map();
  for (const drill of content.phases.recognition.drills) {
    truth.set(drill.promptSegments[0].text, { ru: drill.answerSegments[0].text, targetIds: drill.targetIds });
  }
  return truth;
}

// A reviewer that knows what is correct. It accepts the lesson unless a
// recognition item has a Russian meaning or a target attribution that differs
// from the ground truth, and then reports that item the way the real one is told to.
function scriptedAdapter(options) {
  const truth = groundTruthByJapanese();
  const settings = options || {};
  const calls = { analysis: 0, content: 0, review: 0, contentPrompts: [] };

  return {
    calls,
    async analyzeGuidedGrammar() {
      calls.analysis += 1;
      return { rawOutput: JSON.stringify(cloneMixedFixtureContent("word_class_targets").grammarProfile) };
    },
    async generateGuidedGrammarLessonContent({ prompt }) {
      calls.content += 1;
      calls.contentPrompts.push(prompt);
      const produce = settings.contentFor || (() => withoutProfile(cloneMixedFixtureContent("word_class_targets")));
      return { rawOutput: JSON.stringify(produce(calls.content, prompt)) };
    },
    async reviewGuidedGrammarLesson({ prompt }) {
      calls.review += 1;
      if (prompt.includes("Grammar profile to review:")) {
        return { rawOutput: JSON.stringify({ valid: true, checks: allChecks(PROFILE_REVIEW_CHECKS), issues: [] }) };
      }
      const lesson = JSON.parse(prompt.split("Lesson content to review:\n")[1].split("\n")[0]);
      const issues = [];
      lesson.phases.recognition.drills.forEach((drill, index) => {
        const expected = truth.get(drill.promptSegments[0].text);
        const pointer = `/phases/recognition/drills/${index}`;
        if (expected && drill.answerSegments[0].text !== expected.ru) {
          issues.push({ check: "russianMeaningFaithful", pointer, problemRu: "Русский перевод не соответствует японскому предложению." });
        }
        if (expected && JSON.stringify(drill.targetIds) !== JSON.stringify(expected.targetIds)) {
          issues.push({ check: "targetAttributionCorrect", pointer, problemRu: "Предложение не использует заявленную вторую цель." });
        }
      });
      const failed = new Set(issues.map((issue) => issue.check));
      return {
        rawOutput: JSON.stringify({
          valid: issues.length === 0,
          checks: allChecks(REVIEW_CHECKS, Object.fromEntries(Array.from(failed).map((check) => [check, false]))),
          issues
        })
      };
    }
  };
}

// A lesson that is structurally valid but wrong where it matters: the first
// recognition item carries the Russian meaning of another sentence and also
// claims a second target it does not use.
function wrongRecognitionContent() {
  const content = withoutProfile(cloneMixedFixtureContent("word_class_targets"));
  const [first, , , fourth] = content.phases.recognition.drills;
  first.answerSegments = JSON.parse(JSON.stringify(fourth.answerSegments));
  first.targetIds = ["target_1", "target_4"];
  return content;
}

function createGenerator(adapter, extra) {
  return createGuidedGrammarLessonGenerator(REAL_ENV, {
    adapter,
    trace: createGuidedGrammarTrace({ enabled: false }),
    ...(extra || {})
  });
}

const REQUEST = {
  grammarFocus: "условие и уступка",
  learnerLevel: "genki_16",
  practiceLength: "normal"
};

test("a mixed word-class lesson passes end to end under the corrected contract", async () => {
  const adapter = scriptedAdapter();
  const result = await createGenerator(adapter).generate(REQUEST);

  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.equal(adapter.calls.review, 2);
  assert.equal(result.lessonContent.phases.contrastOrVariation.matrices.length, 3);
  assert.equal(validateEpisodeV1(result.episode).valid, true);
});

test("a wrong translation and a wrong target attribution still fail review, with the item named", async () => {
  const adapter = scriptedAdapter({ contentFor: wrongRecognitionContent });
  const result = await createGenerator(adapter).generate(REQUEST);

  assert.equal(result.ok, false);
  assert.equal(result.stage, "guided_grammar_semantic_review");
  assert.ok(result.diagnostics.includes("failed_check=targetAttributionCorrect"));
  assert.ok(result.diagnostics.includes("failed_check=russianMeaningFaithful"));
  const itemLines = result.diagnostics.filter((line) => line.startsWith("issue "));
  assert.ok(itemLines.some((line) => line.startsWith("issue targetAttributionCorrect /phases/recognition/drills/0:")));
  assert.ok(itemLines.some((line) => line.startsWith("issue russianMeaningFaithful /phases/recognition/drills/0:")));
});

test("a reviewer objection is repaired in the next round from the preserved attempt", async () => {
  const adapter = scriptedAdapter({
    contentFor: (call) => (call === 1
      ? wrongRecognitionContent()
      : withoutProfile(cloneMixedFixtureContent("word_class_targets")))
  });
  const result = await createGenerator(adapter).generate(REQUEST);

  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.equal(adapter.calls.content, 2);
  const [firstPrompt, repairPrompt] = adapter.calls.contentPrompts;
  assert.equal(firstPrompt.includes("Your previous attempt:"), false);
  assert.ok(repairPrompt.includes("Your previous attempt:"));
  assert.ok(repairPrompt.includes("[targetAttributionCorrect] /phases/recognition/drills/0: "));
  assert.ok(repairPrompt.includes("[russianMeaningFaithful] /phases/recognition/drills/0: "));
  assert.ok(result.diagnostics.includes("review_rounds=2"));
});

test("an unrepairable rejection stops once the lesson and the objection stop changing", async () => {
  const adapter = scriptedAdapter({ contentFor: wrongRecognitionContent });
  const result = await createGenerator(adapter).generate(REQUEST);

  // Round 2 returned the same lesson and met the same objections: a third round
  // would only repeat it, so it is not spent.
  assert.equal(adapter.calls.content, 2);
  assert.ok(2 < MAX_REVIEW_ROUNDS);
  assert.ok(result.diagnostics.includes("review_not_converging"));
  assert.ok(result.diagnostics.includes("review_round=2"));
});

test("a lesson that keeps changing still gets every repair round, then fails with its last objections", async () => {
  const adapter = scriptedAdapter({
    contentFor: (call) => {
      // The lesson changes every round, but not in the item the judge rejects.
      const content = wrongRecognitionContent();
      content.dialogue.titleRu = `Планы на выходные${"!".repeat(call)}`;
      return content;
    }
  });
  const result = await createGenerator(adapter).generate(REQUEST);

  assert.equal(adapter.calls.content, MAX_REVIEW_ROUNDS);
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.includes(`review_round=${MAX_REVIEW_ROUNDS}`));
  assert.equal(result.diagnostics.includes("review_not_converging"), false);
});

test("a structural repair inside content generation is recorded and does not reach the reviewer", async () => {
  const adapter = scriptedAdapter({
    contentFor: (call) => {
      const content = withoutProfile(cloneMixedFixtureContent("word_class_targets"));
      if (call === 1) {
        content.phases.contrastOrVariation.matrices.pop();
      }
      return content;
    }
  });
  const result = await createGenerator(adapter).generate(REQUEST);

  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.equal(adapter.calls.review, 2);
  assert.ok(result.diagnostics.includes("GUIDED_GRAMMAR_CONTENT_OK attempts=2"));
  assert.ok(adapter.calls.contentPrompts[1].includes("/phases/contrastOrVariation must practise target target_3"));
});

test("item-level failure diagnostics pass the public sanitizer, and credentials in them do not", async () => {
  const adapter = scriptedAdapter({ contentFor: wrongRecognitionContent });
  const result = await createGenerator(adapter).generate(REQUEST);

  const publicDiagnostics = sanitizePlannedFailureDiagnostics({
    stage: result.stage,
    validationErrors: result.diagnostics
  });
  assert.ok(publicDiagnostics.validationErrors.some((line) => line.startsWith("issue targetAttributionCorrect /phases/recognition/drills/0:")));

  const poisoned = sanitizePlannedFailureDiagnostics({
    validationErrors: ["issue contrastOrVariationCoherent /x: api_key=SECRET123 Authorization: Bearer abc.def", "issue fine /y: ok"]
  });
  assert.deepEqual(poisoned.validationErrors, ["issue fine /y: ok"]);
});

// ---------------------------------------------------------------------------
// Optional local trace.
// ---------------------------------------------------------------------------

test("tracing is off unless explicitly enabled, and writes nothing then", async () => {
  assert.equal(resolveGuidedGrammarTraceConfig({}).enabled, false);
  assert.equal(resolveGuidedGrammarTraceConfig({ GUIDED_GRAMMAR_TRACE: "0" }).enabled, false);
  assert.equal(resolveGuidedGrammarTraceConfig({ GUIDED_GRAMMAR_TRACE: "1", NODE_ENV: "production" }).enabled, false);
  assert.equal(resolveGuidedGrammarTraceConfig({ GUIDED_GRAMMAR_TRACE: "1" }).enabled, true);

  const dir = path.join(tempDir(), "never-created");
  const generator = createGuidedGrammarLessonGenerator(REAL_ENV, {
    adapter: scriptedAdapter(),
    trace: createGuidedGrammarTrace({ env: { GUIDED_GRAMMAR_TRACE_DIR: dir }, log() {} })
  });
  const result = await generator.generate(REQUEST);
  assert.equal(result.ok, true);
  assert.equal(fs.existsSync(dir), false);
});

test("an enabled trace records the profile, each candidate, the review issues and the outcome", async () => {
  const dir = tempDir();
  const logged = [];
  const adapter = scriptedAdapter({
    contentFor: (call) => (call === 1
      ? wrongRecognitionContent()
      : withoutProfile(cloneMixedFixtureContent("word_class_targets")))
  });
  const generator = createGuidedGrammarLessonGenerator(REAL_ENV, {
    adapter,
    trace: createGuidedGrammarTrace({ enabled: true, dir, log: (line) => logged.push(line) })
  });
  const result = await generator.generate({ ...REQUEST, sourceMaterial: "учебник, урок 25" });
  assert.equal(result.ok, true);

  const file = findLatestGuidedGrammarTrace(dir);
  assert.ok(file, "a trace file exists");
  assert.equal(logged.length, 1);
  assert.ok(logged[0].includes(path.basename(file)));

  const trace = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(trace.schemaVersion, "guided_grammar_trace_v1");
  assert.equal(trace.request.grammarFocus, REQUEST.grammarFocus);
  assert.equal(trace.outcome.ok, true);

  const analysis = trace.events.find((event) => event.type === "analysis_round");
  assert.equal(analysis.profile.targets.length, 6);
  assert.equal(analysis.profileReview.valid, true);

  const rounds = trace.events.filter((event) => event.type === "content_round");
  assert.equal(rounds.length, 2);
  assert.equal(rounds[0].review.valid, false);
  assert.deepEqual(rounds[0].review.failedChecks.sort(), ["russianMeaningFaithful", "targetAttributionCorrect"]);
  assert.equal(rounds[0].review.issues[0].pointer, "/phases/recognition/drills/0");
  assert.deepEqual(rounds[0].correctionsSent, []);
  // The candidate the reviewer rejected is kept as the model wrote it.
  assert.deepEqual(rounds[0].content.phases.recognition.drills[0].targetIds, ["target_1", "target_4"]);
  // The profile is recorded once, with the analysis, not again per candidate.
  assert.equal("grammarProfile" in rounds[0].content, false);
  // What the second round was told to repair.
  assert.equal(rounds[1].correctionsSent.length, 2);
  assert.equal(rounds[1].review.valid, true);
});

test("a trace never contains prompts, credentials or environment settings", async () => {
  const dir = tempDir();
  const adapter = scriptedAdapter({ contentFor: wrongRecognitionContent });
  const generator = createGuidedGrammarLessonGenerator(
    { ...REAL_ENV, AZURE_OPENAI_API_KEY: "KEY-FROM-ENV-123456", AZURE_SPEECH_KEY: "SPEECH-KEY-654321" },
    { adapter, trace: createGuidedGrammarTrace({ enabled: true, dir, log() {} }) }
  );
  await generator.generate({
    ...REQUEST,
    sourceMaterial: "Authorization: Bearer abc.def.ghi and api_key=SECRETVALUE999",
    learnerBoundaryText: "x".repeat(25000)
  });

  const text = fs.readFileSync(findLatestGuidedGrammarTrace(dir), "utf8");
  for (const forbidden of [
    "KEY-FROM-ENV-123456", "SPEECH-KEY-654321", "SECRETVALUE999", "Bearer abc",
    "Return ONLY one JSON object", "You review a Japanese grammar lesson", "You write a Japanese grammar lesson"
  ]) {
    assert.equal(text.includes(forbidden), false, `trace must not contain: ${forbidden}`);
  }
  const trace = JSON.parse(text);
  assert.equal(trace.request.sourceMaterial, "[redacted]");
  // Long text is bounded rather than copied whole.
  assert.ok(trace.request.learnerBoundaryText.length < 25000);
});

test("the redactor replaces sensitive keys and credential-like values, and keeps lesson text", () => {
  const redacted = redactTraceValue({
    apiKey: "abc",
    headers: { Authorization: "Bearer zzz" },
    nested: [{ password: "p", text: "駅に行ったら、電話します。" }],
    note: "api-key: 12345",
    blob: `data:image/png;base64,${"A".repeat(60)}`,
    count: 3
  });
  assert.equal(redacted.apiKey, "[redacted]");
  assert.equal(redacted.headers.Authorization, "[redacted]");
  assert.equal(redacted.nested[0].password, "[redacted]");
  assert.equal(redacted.nested[0].text, "駅に行ったら、電話します。");
  assert.equal(redacted.note, "[redacted]");
  assert.equal(redacted.blob, "[redacted]");
  assert.equal(redacted.count, 3);
});

test("the trace stays bounded, and a write failure never breaks generation", async () => {
  const dir = tempDir();
  const adapter = scriptedAdapter({ contentFor: wrongRecognitionContent });
  const small = createGuidedGrammarLessonGenerator(REAL_ENV, {
    adapter,
    trace: createGuidedGrammarTrace({ enabled: true, dir, maxBytes: 3000, log() {} })
  });
  await small.generate(REQUEST);
  const trace = JSON.parse(fs.readFileSync(findLatestGuidedGrammarTrace(dir), "utf8"));
  assert.ok(trace.events.some((event) => event.type === "truncated"));
  assert.ok(trace.outcome, "the outcome is still recorded after truncation");

  // A path that cannot be a directory: every write fails, generation does not.
  const blocker = path.join(tempDir(), "file-not-dir");
  fs.writeFileSync(blocker, "x");
  const broken = createGuidedGrammarLessonGenerator(REAL_ENV, {
    adapter: scriptedAdapter(),
    trace: createGuidedGrammarTrace({ enabled: true, dir: path.join(blocker, "sub"), log() {} })
  });
  const result = await broken.generate(REQUEST);
  assert.equal(result.ok, true);
});

test("the trace viewer shows each rejected item next to the reviewer's reason, without any provider call", async () => {
  const dir = tempDir();
  const adapter = scriptedAdapter({ contentFor: wrongRecognitionContent });
  const generator = createGuidedGrammarLessonGenerator(REAL_ENV, {
    adapter,
    trace: createGuidedGrammarTrace({ enabled: true, dir, log() {} })
  });
  await generator.generate(REQUEST);
  const callsBefore = adapter.calls.review + adapter.calls.content + adapter.calls.analysis;

  const trace = JSON.parse(fs.readFileSync(findLatestGuidedGrammarTrace(dir), "utf8"));
  const text = formatGuidedGrammarTrace(trace);

  assert.match(text, /outcome:  FAILED at guided_grammar_semantic_review/);
  assert.match(text, /target_1 {2}動詞＋たら/);
  assert.match(text, /failed checks: .*targetAttributionCorrect/);
  assert.match(text, /issue \[targetAttributionCorrect\] \/phases\/recognition\/drills\/0/);
  // The pointer is resolved to the actual drill: its Japanese and its wrong target list.
  assert.match(text, /item: .*"target_1","target_4".*家に帰ったら、すぐ寝ます。/);
  assert.match(text, /stopped: the candidate and the objections are identical to the previous round/);
  assert.equal(adapter.calls.review + adapter.calls.content + adapter.calls.analysis, callsBefore);
});

test("the trace command prints the newest trace for the configured directory", async () => {
  const { spawnSync } = require("node:child_process");
  const dir = tempDir();
  const generator = createGuidedGrammarLessonGenerator(REAL_ENV, {
    adapter: scriptedAdapter({ contentFor: wrongRecognitionContent }),
    trace: createGuidedGrammarTrace({ enabled: true, dir, log() {} })
  });
  await generator.generate(REQUEST);

  const script = path.join(__dirname, "..", "..", "scripts", "show-guided-trace.js");
  const latest = spawnSync(process.execPath, [script], {
    env: { ...process.env, GUIDED_GRAMMAR_TRACE_DIR: dir },
    encoding: "utf8"
  });
  assert.equal(latest.status, 0, latest.stderr);
  assert.match(latest.stdout, /Guided grammar trace/);
  assert.match(latest.stdout, /issue \[targetAttributionCorrect\]/);

  const empty = spawnSync(process.execPath, [script], {
    env: { ...process.env, GUIDED_GRAMMAR_TRACE_DIR: path.join(tempDir(), "none") },
    encoding: "utf8"
  });
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /No guided grammar trace found/);
});
