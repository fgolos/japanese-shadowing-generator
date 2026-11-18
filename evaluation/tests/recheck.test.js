"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { recheckExecution, recheckRun } = require("../src/recheck");
const { createRunStore } = require("../src/runStore");

function tempRunsRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "recheck-test-"));
}

// Guard: recheck must make NO network / AI / speech calls. We trip any attempt
// to use global.fetch and restore it afterwards.
async function withFetchForbidden(fn) {
  const original = global.fetch;
  let called = false;
  global.fetch = () => {
    called = true;
    throw new Error("recheck must not make network calls");
  };
  try {
    await fn();
  } finally {
    global.fetch = original;
  }
  return called;
}

test("recheck turns a stored failed generation into a deterministic failure without regeneration", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "recheck-fail" });
  await runStore.ensureRunDir();

  // A previously paid run recorded a failed generation but never a deterministic result.
  await runStore.writeExecutionJson("case__r01", "response.json", {
    status: "error",
    retryable: false,
    errorCodes: ["PROVIDER_ERROR"],
    userMessage: "Internal server error"
  });
  await runStore.writeExecutionJson("case__r01", "request-summary.json", {
    caseId: "case",
    title: "t",
    expectations: {}
  });
  await runStore.writeExecutionStatus("case__r01", {
    caseId: "case",
    repetition: 1,
    state: "generated",
    orchestrationStage: "generation"
  });
  // Pre-existing human + AI reviews must be preserved untouched.
  await runStore.writeExecutionJson("case__r01", "ai-review.json", { verdict: "reject", note: "keep me" });
  await runStore.writeExecutionJson("case__r01", "human-review.json", { verdict: "needs_fix", scores: { fidelity: 3 } });

  let result;
  const fetchCalled = await withFetchForbidden(async () => {
    result = await recheckExecution(runStore, "case__r01");
  });
  assert.equal(fetchCalled, false);

  assert.equal(result.outcome, "generation_failed");
  assert.equal(result.updated, true);

  const deterministic = await runStore.readExecutionJson("case__r01", "deterministic-evaluation.json");
  assert.equal(deterministic.status, "fail");
  assert.equal(deterministic.generationSucceeded, false);

  const status = await runStore.readExecutionStatus("case__r01");
  assert.equal(status.deterministicStatus, "fail");
  assert.equal(status.state, "failed");
  assert.deepEqual(status.errorCodes, ["PROVIDER_ERROR"]);

  // Reviews are preserved exactly.
  const ai = await runStore.readExecutionJson("case__r01", "ai-review.json");
  assert.deepEqual(ai, { verdict: "reject", note: "keep me" });
  const human = await runStore.readExecutionJson("case__r01", "human-review.json");
  assert.deepEqual(human, { verdict: "needs_fix", scores: { fidelity: 3 } });
});

test("recheck reports evaluation_data_missing without fabricating a result", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "recheck-missing" });
  await runStore.ensureRunDir();
  // Status exists but no response.json was ever written: genuinely incomplete storage.
  await runStore.writeExecutionStatus("case__r01", { caseId: "case", repetition: 1, state: "interrupted" });

  const result = await recheckExecution(runStore, "case__r01");
  assert.equal(result.outcome, "evaluation_data_missing");
  assert.equal(result.updated, false);
  // No deterministic result was fabricated.
  const deterministic = await runStore.readExecutionJson("case__r01", "deterministic-evaluation.json");
  assert.equal(deterministic, null);
});

test("recheck grades content expectations the way the original mock run did", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "recheck-mock" });
  await runStore.ensureRunDir();
  await runStore.writeManifest({ modes: { planner: "mock", generation: "mock", speech: "mock", judge: "off" } });
  await runStore.writeExecutionJson("case__r01", "response.json", { status: "ok" });
  await runStore.writeExecutionJson("case__r01", "request-summary.json", {
    caseId: "case",
    title: "t",
    expectations: { requiredStrings: ["たら"] }
  });
  await runStore.writeExecutionStatus("case__r01", { caseId: "case", repetition: 1, state: "evaluated" });

  await recheckExecution(runStore, "case__r01");
  const requiredStrings = async () => (await runStore.readExecutionJson("case__r01", "deterministic-evaluation.json"))
    .checks.find((c) => c.id === "required_strings_present");
  assert.equal((await requiredStrings()).status, "skip");

  // The same stored execution in a real-generation run is held to the expectation.
  await runStore.writeManifest({ modes: { planner: "ai", generation: "real", speech: "mock", judge: "off" } });
  await recheckExecution(runStore, "case__r01");
  assert.equal((await requiredStrings()).status, "fail");
});

test("recheckRun recomputes every execution and regenerates reports with no network", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "recheck-run" });
  await runStore.ensureRunDir();
  await runStore.writeExecutionJson("case__r01", "response.json", {
    status: "error",
    errorCodes: ["GENERATION_FAILED"]
  });
  await runStore.writeExecutionJson("case__r01", "request-summary.json", { caseId: "case", title: "t", expectations: {} });
  await runStore.writeExecutionStatus("case__r01", { caseId: "case", repetition: 1, state: "generated" });

  let result;
  const fetchCalled = await withFetchForbidden(async () => {
    result = await recheckRun(runStore);
  });
  assert.equal(fetchCalled, false);
  assert.equal(result.executionCount, 1);
  assert.ok(fs.existsSync(path.join(runStore.runDir, "summary.json")));
  assert.ok(fs.existsSync(path.join(runStore.runDir, "summary.csv")));
  assert.ok(fs.existsSync(path.join(runStore.runDir, "report.html")));
});
