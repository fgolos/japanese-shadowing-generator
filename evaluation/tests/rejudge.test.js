"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { planRejudgeTargets, rejudgeRun, currentAiStatus } = require("../src/rejudge");
const { commandRejudge } = require("../src/cli");
const { createRunStore, defaultRunsRoot } = require("../src/runStore");
const { JUDGE_SCHEMA_VERSION } = require("../src/aiJudge");

function tempRunsRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "rejudge-test-"));
}

function validReviewJson() {
  return JSON.stringify({
    schemaVersion: JUDGE_SCHEMA_VERSION,
    scores: {
      japaneseCorrectness: 4,
      naturalness: 4,
      grounding: 4,
      formatSuitability: 4,
      pedagogicalUsefulness: 4,
      progressionAndRepetition: 4,
      levelAppropriateness: 4,
      overallUsefulness: 4
    },
    criticalIssues: [],
    strengths: ["clear targets"],
    summary: "Solid drill.",
    manualReviewPriority: "low",
    confidence: 0.8
  });
}

// A judge provider that returns a valid review and records every prompt it saw.
// It makes NO network calls.
function fakeJudgeProvider(rawText) {
  return {
    calls: [],
    async complete(prompt) {
      this.calls.push(prompt);
      return { rawText: rawText || validReviewJson() };
    }
  };
}

// Guard: rejudge must make NO network / generation / speech calls. Trip any use
// of global.fetch and restore it afterwards.
async function withFetchForbidden(fn) {
  const original = global.fetch;
  let called = false;
  global.fetch = () => {
    called = true;
    throw new Error("rejudge must not make network calls");
  };
  try {
    await fn();
  } finally {
    global.fetch = original;
  }
  return called;
}

// Seed a successfully generated execution that is missing an AI review.
async function seedGenerated(store, id, { judge = "ai", state = "judge_failed", aiReview, caseId } = {}) {
  const corpusCaseId = caseId || id;
  await store.writeExecutionStatus(id, { caseId: corpusCaseId, repetition: 1, state, judge });
  await store.writeExecutionJson(id, "request-summary.json", {
    caseId: corpusCaseId,
    title: id,
    text: "レストランで注文する",
    targetDurationSec: 180,
    tags: [],
    images: []
  });
  await store.writeExecutionJson(id, "response.json", {
    status: "ok",
    generationResult: { episode: { title: id, sections: [] } }
  });
  await store.writeExecutionJson(id, "deterministic-evaluation.json", {
    status: "pass",
    generationSucceeded: true,
    failureCount: 0,
    warningCount: 0,
    metrics: { requestedFormat: "auto", selectedFormat: "dialogue_practice", actualDurationSec: 180, durationRatio: 1.0, sectionCount: 1, playbackInstanceCount: 1 }
  });
  await store.writeExecutionFile(id, "script.txt", "Aさん: こんにちは。");
  if (aiReview) await store.writeExecutionJson(id, "ai-review.json", aiReview);
}

test("currentAiStatus is derived from stored files only", () => {
  assert.equal(currentAiStatus(null, null, {}), "not_applicable");
  assert.equal(currentAiStatus({ status: "error" }, null, {}), "not_applicable");
  // No ai-review.json: distinguish judge requested (missing) from judge off (off).
  assert.equal(currentAiStatus({ status: "ok" }, null, { judge: "ai" }), "missing");
  assert.equal(currentAiStatus({ status: "ok" }, null, { judge: "off" }), "off");
  assert.equal(currentAiStatus({ status: "ok" }, null, {}), "off");
  assert.equal(currentAiStatus({ status: "ok" }, { ok: false, errorCode: "X" }, { judge: "ai" }), "failed");
  assert.equal(currentAiStatus({ status: "ok" }, { ok: true, review: {} }, { judge: "ai" }), "ok");
});

test("rejudge processes off executions by default (explicit invocation wants reviews)", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "rejudge-off" });
  await runStore.ensureRunDir();
  // Generated with the judge off and no ai-review.json -> status "off".
  await seedGenerated(runStore, "off__r01", { state: "evaluated", judge: "off" });
  // Generated with the judge requested but no review -> status "missing".
  await seedGenerated(runStore, "missing__r01", { state: "judge_failed", judge: "ai" });

  const targets = await planRejudgeTargets(runStore, { force: false });
  assert.deepEqual(targets.sort(), ["missing__r01", "off__r01"]);
});

test("rejudge reads stored outputs, judges, and makes no generation/speech/network calls", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "rejudge-basic" });
  await runStore.ensureRunDir();
  await seedGenerated(runStore, "good__r01", { state: "judge_failed", judge: "ai" });

  const judgeProvider = fakeJudgeProvider();
  let result;
  const fetchCalled = await withFetchForbidden(async () => {
    result = await rejudgeRun(runStore, { judgeProvider, learnerProfile: {}, env: {}, force: false });
  });

  assert.equal(fetchCalled, false);
  assert.equal(result.intended, 1);
  assert.equal(result.judgedCount, 1);
  assert.equal(judgeProvider.calls.length, 1);

  // ai-review.json written as a success.
  const ai = await runStore.readExecutionJson("good__r01", "ai-review.json");
  assert.equal(ai.ok, true);
  assert.equal(ai.review.summary, "Solid drill.");

  // judge_failed -> evaluated.
  const status = await runStore.readExecutionStatus("good__r01");
  assert.equal(status.state, "evaluated");
  assert.equal(status.judge, "ai");

  // Reports regenerated.
  assert.ok(fs.existsSync(path.join(runStore.runDir, "summary.json")));
  assert.ok(fs.existsSync(path.join(runStore.runDir, "summary.csv")));
  assert.ok(fs.existsSync(path.join(runStore.runDir, "report.html")));
});

test("planRejudgeTargets and commandRejudge target by corpus case ID, not execution ID", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "rejudge-case-filter" });
  await runStore.ensureRunDir();
  // Two repetitions of one corpus case, plus one execution of another case.
  await seedGenerated(runStore, "auto-film__r01", { state: "judge_failed", judge: "ai", caseId: "auto-film" });
  await seedGenerated(runStore, "auto-film__r02", { state: "judge_failed", judge: "ai", caseId: "auto-film" });
  await seedGenerated(runStore, "auto-other__r01", { state: "judge_failed", judge: "ai", caseId: "auto-other" });

  // --case values are corpus case IDs (status.caseId), not execution IDs.
  const filtered = await planRejudgeTargets(runStore, { caseIds: ["auto-film"] });
  assert.deepEqual(filtered.sort(), ["auto-film__r01", "auto-film__r02"]);

  // Repeated --case flags are supported via a list of case IDs.
  const multiple = await planRejudgeTargets(runStore, { caseIds: ["auto-film", "auto-other"] });
  assert.deepEqual(multiple.sort(), ["auto-film__r01", "auto-film__r02", "auto-other__r01"]);

  // No filter keeps every eligible execution.
  const all = await planRejudgeTargets(runStore, {});
  assert.deepEqual(all.sort(), ["auto-film__r01", "auto-film__r02", "auto-other__r01"]);
});

test("commandRejudge honors repeated --case flags and judges only those executions", async () => {
  const runsRoot = defaultRunsRoot();
  const runId = `test-rejudge-case-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const runStore = createRunStore({ runsRoot, runId });
  await runStore.ensureRunDir();
  try {
    await seedGenerated(runStore, "film__r01", { state: "judge_failed", judge: "ai", caseId: "film" });
    await seedGenerated(runStore, "talk__r01", { state: "judge_failed", judge: "ai", caseId: "talk" });
    await seedGenerated(runStore, "news__r01", { state: "judge_failed", judge: "ai", caseId: "news" });

    const provider = fakeJudgeProvider();
    let result;
    const fetchCalled = await withFetchForbidden(async () => {
      result = await commandRejudge(
        { run: runId, allowPaidCalls: true, cases: ["film", "news"] },
        {},
        { judgeProviderFactory: () => provider }
      );
    });

    // No generation / speech / network calls during rejudge.
    assert.equal(fetchCalled, false);
    assert.equal(result.ok, true);
    assert.equal(result.result.intended, 2);
    assert.equal(provider.calls.length, 2);

    // The unrelated execution is never judged or written.
    assert.equal(
      fs.existsSync(path.join(runStore.runDir, "executions", "talk__r01", "ai-review.json")),
      false
    );
    // The selected executions are judged.
    assert.equal((await runStore.readExecutionJson("film__r01", "ai-review.json")).ok, true);
    assert.equal((await runStore.readExecutionJson("news__r01", "ai-review.json")).ok, true);
  } finally {
    fs.rmSync(runStore.runDir, { recursive: true, force: true });
  }
});

test("rejudge persists safe diagnostics on JUDGE_OUTPUT_INVALID", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "rejudge-diagnostics" });
  await runStore.ensureRunDir();
  await seedGenerated(runStore, "good__r01", { state: "judge_failed", judge: "ai" });

  // Provider returns invalid JSON twice -> JUDGE_OUTPUT_INVALID with diagnostics.
  const judgeProvider = fakeJudgeProvider("not json at all");
  await rejudgeRun(runStore, { judgeProvider, learnerProfile: {}, env: {}, force: false });

  const ai = await runStore.readExecutionJson("good__r01", "ai-review.json");
  assert.equal(ai.ok, false);
  assert.equal(ai.errorCode, "JUDGE_OUTPUT_INVALID");
  assert.ok(ai.diagnostics && Array.isArray(ai.diagnostics.attempts));
  assert.equal(ai.diagnostics.attempts.length, 2);
  const attempt = ai.diagnostics.attempts[0];
  assert.ok(Array.isArray(attempt.parseErrors));
  assert.equal(attempt.rawOutputPreview, "not json at all");
  // No raw provider body or review object leaks into the stored failure.
  assert.equal(ai.review, undefined);
});

test("rejudge skips successful reviews unless --force", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "rejudge-skip" });
  await runStore.ensureRunDir();
  await seedGenerated(runStore, "done__r01", {
    state: "evaluated",
    judge: "ai",
    aiReview: { ok: true, judgeIndependentDeployment: true, review: { summary: "old" } }
  });
  await seedGenerated(runStore, "fail__r01", {
    state: "judge_failed",
    judge: "ai",
    aiReview: { ok: false, errorCode: "JUDGE_OUTPUT_INVALID", message: "bad" }
  });

  const defaultTargets = await planRejudgeTargets(runStore, { force: false });
  assert.deepEqual(defaultTargets.sort(), ["fail__r01"]);

  const forcedTargets = await planRejudgeTargets(runStore, { force: true });
  assert.deepEqual(forcedTargets.sort(), ["done__r01", "fail__r01"]);
});

test("rejudge preserves deterministic and human reviews", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "rejudge-preserve" });
  await runStore.ensureRunDir();
  await seedGenerated(runStore, "good__r01", { state: "judge_failed", judge: "ai" });

  const detBefore = await runStore.readExecutionJson("good__r01", "deterministic-evaluation.json");
  // Human review is stored once per run at <run-dir>/human-review.json (NOT in
  // the execution directory). Seed the real run-level file and verify rejudge
  // never touches it.
  const human = { reviews: { "good__r01": { verdict: "needs_work", scores: { japaneseCorrectness: 3 }, notes: "keep me" } } };
  const humanReviewPath = path.join(runStore.runDir, "human-review.json");
  fs.writeFileSync(humanReviewPath, JSON.stringify(human));

  const judgeProvider = fakeJudgeProvider();
  await rejudgeRun(runStore, { judgeProvider, learnerProfile: {}, env: {}, force: false });

  const detAfter = await runStore.readExecutionJson("good__r01", "deterministic-evaluation.json");
  assert.deepEqual(detAfter, detBefore);
  const humanAfter = JSON.parse(fs.readFileSync(humanReviewPath, "utf8"));
  assert.deepEqual(humanAfter, human);
});

test("rejudge writes a safe error and stays judge_failed when the judge fails", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "rejudge-failure" });
  await runStore.ensureRunDir();
  await seedGenerated(runStore, "good__r01", { state: "judge_failed", judge: "ai" });

  // Provider returns invalid JSON twice -> JUDGE_OUTPUT_INVALID.
  const judgeProvider = fakeJudgeProvider("not json");
  const result = await rejudgeRun(runStore, { judgeProvider, learnerProfile: {}, env: {}, force: false });
  assert.equal(result.judgedCount, 0);

  const ai = await runStore.readExecutionJson("good__r01", "ai-review.json");
  assert.equal(ai.ok, false);
  assert.equal(typeof ai.errorCode, "string");
  assert.ok(ai.errorCode.length > 0);
  // No raw provider body leaks into the stored review.
  assert.equal(ai.review, undefined);

  const status = await runStore.readExecutionStatus("good__r01");
  assert.equal(status.state, "judge_failed");
});

test("commandRejudge refuses to make paid judge calls without --allow-paid-calls", async () => {
  const runsRoot = defaultRunsRoot();
  const runId = `test-rejudge-guard-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const runStore = createRunStore({ runsRoot, runId });
  await runStore.ensureRunDir();
  try {
    await seedGenerated(runStore, "good__r01", { state: "judge_failed", judge: "ai" });

    let factoryCalled = false;
    const result = await commandRejudge(
      { run: runId },
      {},
      { judgeProviderFactory: () => { factoryCalled = true; return fakeJudgeProvider(); } }
    );

    assert.equal(result.ok, false);
    assert.equal(result.refusedPaid, true);
    assert.equal(result.exitCode, 2);
    assert.equal(result.intended, 1);
    // Guard fires before any provider is created or any review is written.
    assert.equal(factoryCalled, false);
    assert.equal(fs.existsSync(path.join(runStore.runDir, "executions", "good__r01", "ai-review.json")), false);
  } finally {
    fs.rmSync(runStore.runDir, { recursive: true, force: true });
  }
});

test("commandRejudge runs with an injected provider when paid calls are allowed", async () => {
  const runsRoot = defaultRunsRoot();
  const runId = `test-rejudge-run-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const runStore = createRunStore({ runsRoot, runId });
  await runStore.ensureRunDir();
  try {
    await seedGenerated(runStore, "good__r01", { state: "judge_failed", judge: "ai" });

    let result;
    const fetchCalled = await withFetchForbidden(async () => {
      result = await commandRejudge(
        { run: runId, allowPaidCalls: true },
        {},
        { judgeProviderFactory: () => fakeJudgeProvider() }
      );
    });

    assert.equal(fetchCalled, false);
    assert.equal(result.ok, true);
    assert.equal(result.result.judgedCount, 1);
    const ai = await runStore.readExecutionJson("good__r01", "ai-review.json");
    assert.equal(ai.ok, true);
  } finally {
    fs.rmSync(runStore.runDir, { recursive: true, force: true });
  }
});
