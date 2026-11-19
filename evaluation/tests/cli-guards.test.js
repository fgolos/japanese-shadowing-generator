"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  parseArgs,
  resolveModes,
  isPaid,
  buildPlan,
  commandDryRun,
  commandRun
} = require("../src/cli");
const { runEvaluation } = require("../src/evaluationRunner");
const { createRunStore, EXECUTION_STATES } = require("../src/runStore");

const BASELINE_CORPUS = path.join(__dirname, "..", "corpus", "phase6-baseline.json");

function tempRunsRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cli-test-"));
}

test("default modes are fully mock/off (safe)", () => {
  const modes = resolveModes(parseArgs([]));
  assert.deepEqual(modes, { planner: "mock", generation: "mock", speech: "mock", judge: "off" });
  assert.equal(isPaid(modes), false);
});

test("any external mode is classified as paid", () => {
  assert.equal(isPaid({ planner: "ai", generation: "mock", speech: "mock", judge: "off" }), true);
  assert.equal(isPaid({ planner: "mock", generation: "real", speech: "mock", judge: "off" }), true);
  assert.equal(isPaid({ planner: "mock", generation: "mock", speech: "real", judge: "off" }), true);
  assert.equal(isPaid({ planner: "mock", generation: "mock", speech: "mock", judge: "ai" }), true);
});

test("parseArgs collects repeatable flags and booleans", () => {
  const options = parseArgs(["--case", "a", "--case", "b", "--tag", "grammar", "--resume", "--allow-paid-calls"]);
  assert.deepEqual(options.cases, ["a", "b"]);
  assert.deepEqual(options.tags, ["grammar"]);
  assert.equal(options.resume, true);
  assert.equal(options.allowPaidCalls, true);
});

test("buildPlan counts enabled cases and repetitions without side effects", () => {
  const plan = buildPlan({ corpus: BASELINE_CORPUS, cases: [], tags: [] }, {});
  assert.equal(plan.ok, true);
  assert.equal(plan.counts.enabledCaseCount, 16);
  assert.ok(plan.counts.totalGenerationCalls >= 16);
  assert.equal(plan.counts.totalJudgeCalls, 0);
  // Image coverage is part of the standard baseline.
  assert.equal(plan.counts.inputModeCounts.text_only, 14);
  assert.equal(plan.counts.inputModeCounts.image_only, 2);
  assert.equal(plan.counts.inputModeCounts.text_plus_image, 0);
  assert.equal(plan.counts.imageBearingCases, 2);
  assert.equal(plan.counts.totalSourceImages, 2);
  // Only Auto and the accepted formats are evaluated; the eight retired-format cases are disabled with a reason.
  assert.deepEqual(Object.keys(plan.counts.byRequestedFormat).sort(), ["auto", "dialogue_practice", "progressive_sentence_drill"]);
  assert.equal(plan.disabledCases.length, 8);
  assert.ok(plan.disabledCases.every((entry) => /Retired format \(issue #36\)/.test(entry.reason)));
  assert.equal(plan.paid, false);
  // The plan computes a run directory but must not create it.
  assert.equal(fs.existsSync(plan.runDir), false);
});

test("dry-run validates and makes no calls and creates no run directory", () => {
  const result = commandDryRun({ corpus: BASELINE_CORPUS, cases: [], tags: [], maxCases: "2" }, {});
  assert.equal(result.ok, true);
  assert.equal(result.plan.paid, false);
  assert.equal(fs.existsSync(result.plan.runDir), false);
});

test("run refuses paid modes without --allow-paid-calls", async () => {
  const result = await commandRun(
    { corpus: BASELINE_CORPUS, cases: ["dialogue-restaurant"], tags: [], generation: "real" },
    {}
  );
  assert.equal(result.ok, false);
  assert.equal(result.refusedPaid, true);
  assert.equal(result.exitCode, 2);
  // Refusal happens before any run directory is created.
  assert.equal(fs.existsSync(result.plan.runDir), false);
});

test("run refuses an existing run directory unless --resume or --force", async () => {
  const runsRoot = path.join(__dirname, "..", "runs");
  const runId = `test-existing-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const runDir = path.join(runsRoot, runId);
  fs.mkdirSync(runDir, { recursive: true });
  const marker = path.join(runDir, "keep-me.txt");
  fs.writeFileSync(marker, "preserve");

  try {
    const result = await commandRun(
      { corpus: BASELINE_CORPUS, cases: ["dialogue-restaurant"], tags: [], runId },
      {}
    );
    assert.equal(result.ok, false);
    assert.equal(result.refusedExisting, true);
    assert.equal(result.exitCode, 2);
    // The existing directory and its contents are left intact (no overwrite).
    assert.equal(fs.existsSync(marker), true);
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
});

test("offline mock run executes the full pipeline with no network", { timeout: 180000 }, async () => {
  const runsRoot = tempRunsRoot();
  const runStore = createRunStore({ runsRoot, runId: "mock-e2e" });
  const corpus = {
    schemaVersion: "phase6_evaluation_corpus_v1",
    name: "e2e",
    learnerProfile: { levelDescription: "Genki II L16", knownLanguages: ["English"], goal: "shadowing" },
    cases: [
      { id: "e2e-dialogue", title: "Restaurant dialogue", input: { text: "レストランで料理を注文する" }, practiceFormat: "dialogue_practice", targetDurationSec: 180 }
    ]
  };

  const result = await runEvaluation({
    runStore,
    corpus,
    corpusDir: runsRoot,
    modes: { planner: "mock", generation: "mock", speech: "mock", judge: "off" },
    selectedCases: corpus.cases,
    env: process.env,
    concurrency: 1,
    retries: 0,
    resume: false
  });

  assert.equal(result.interrupted, false);
  const status = await runStore.readExecutionStatus("e2e-dialogue__r01");
  assert.equal(status.state, EXECUTION_STATES.EVALUATED);

  const deterministic = await runStore.readExecutionJson("e2e-dialogue__r01", "deterministic-evaluation.json");
  assert.ok(deterministic);
  assert.equal(deterministic.failureCount, 0);

  // Artifacts were preserved.
  assert.ok(fs.existsSync(path.join(runStore.executionDir("e2e-dialogue__r01"), "audio.mp3")));
  assert.ok(fs.existsSync(path.join(runStore.executionDir("e2e-dialogue__r01"), "script.txt")));
  assert.ok(fs.existsSync(path.join(runStore.runDir, "summary.json")));

  // The persisted response must not leak image data urls or plan internals.
  const response = await runStore.readExecutionJson("e2e-dialogue__r01", "response.json");
  const serialized = JSON.stringify(response);
  assert.doesNotMatch(serialized, /data:image\//);
  assert.doesNotMatch(serialized, /episodePlan/);
});

test("resume skips an already-completed execution on a second pass", { timeout: 180000 }, async () => {
  const runsRoot = tempRunsRoot();
  const runStore = createRunStore({ runsRoot, runId: "mock-resume" });
  const corpus = {
    schemaVersion: "phase6_evaluation_corpus_v1",
    name: "resume",
    learnerProfile: { levelDescription: "L16", knownLanguages: ["English"], goal: "shadowing" },
    cases: [
      { id: "resume-case", title: "Vocab", input: { text: "果物の名前" }, practiceFormat: "vocabulary_drill", targetDurationSec: 180 }
    ]
  };
  const config = {
    runStore,
    corpus,
    corpusDir: runsRoot,
    modes: { planner: "mock", generation: "mock", speech: "mock", judge: "off" },
    selectedCases: corpus.cases,
    env: process.env,
    concurrency: 1,
    retries: 0,
    resume: true
  };

  await runEvaluation(config);
  const firstStatus = await runStore.readExecutionStatus("resume-case__r01");
  const firstUpdatedAt = firstStatus.updatedAt;

  // Second pass with resume must not re-run the completed execution.
  await runEvaluation(config);
  const secondStatus = await runStore.readExecutionStatus("resume-case__r01");
  assert.equal(secondStatus.updatedAt, firstUpdatedAt);
});
