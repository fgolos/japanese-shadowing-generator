"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  buildSummary,
  buildCsv,
  buildHtml,
  generateReports,
  CSV_COLUMNS
} = require("../src/reportBuilder");
const { createRunStore } = require("../src/runStore");
const { runComparison } = require("../src/compareRuns");

function tempRunsRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "report-test-"));
}

function sampleRecord(overrides) {
  return {
    executionId: "case__r01",
    caseId: "case",
    repetition: 1,
    title: "Sample title",
    tags: ["grammar"],
    generationStatus: "evaluated",
    lessonId: "lesson-1",
    errorCodes: [],
    hasAudio: true,
    hasScript: true,
    sourceImages: [],
    metrics: {
      requestedFormat: "auto",
      selectedFormat: "dialogue_practice",
      canonicalEpisodeType: "dialogue_practice",
      groundingMode: "source_plus_generated",
      plannerConfidence: 0.8,
      durationRatio: 1.0,
      targetDurationSec: 300,
      actualDurationSec: 300,
      audioBytes: 4096,
      scriptCharacters: 400
    },
    deterministic: { status: "pass", failureCount: 0, warningCount: 0 },
    aiStatus: "off",
    aiReview: null,
    scores: {},
    ...(overrides || {})
  };
}

test("buildHtml escapes untrusted generated content", () => {
  const record = sampleRecord({ title: "<script>alert('x')</script>", tags: ["<img src=x>"] });
  const summary = buildSummary("run-x", [record]);
  const html = buildHtml(summary, [record]);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;/);
});

test("buildCsv emits the canonical column header", () => {
  const csv = buildCsv("run-x", [sampleRecord()]);
  const header = csv.split("\n")[0];
  assert.equal(header, CSV_COLUMNS.join(","));
});

test("buildCsv quotes cells containing commas or quotes", () => {
  const record = sampleRecord({ caseId: "a,b\"c" });
  const csv = buildCsv("run-x", [record]);
  assert.match(csv, /"a,b""c"/);
});

test("buildSummary aggregates deterministic counts and auto-format selection", () => {
  const summary = buildSummary("run-x", [
    sampleRecord(),
    sampleRecord({ executionId: "case__r02", deterministic: { status: "warning", failureCount: 0, warningCount: 1 } })
  ]);
  assert.equal(summary.deterministicCounts.pass, 1);
  assert.equal(summary.deterministicCounts.warning, 1);
  assert.equal(summary.autoFormatSelection.dialogue_practice, 2);
});

test("generateReports writes summary.json, summary.csv and report.html", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "run-reports" });
  await runStore.ensureRunDir();
  await runStore.writeExecutionStatus("case__r01", { caseId: "case", repetition: 1, state: "evaluated", lessonId: "l1", judge: "off" });
  await runStore.writeExecutionJson("case__r01", "request-summary.json", { caseId: "case", title: "t", tags: ["grammar"] });
  await runStore.writeExecutionJson("case__r01", "deterministic-evaluation.json", {
    status: "pass",
    failureCount: 0,
    warningCount: 0,
    metrics: { requestedFormat: "auto", selectedFormat: "dialogue_practice", durationRatio: 1.0 }
  });

  const result = await generateReports(runStore);
  assert.equal(result.summary.executionCount, 1);
  assert.ok(fs.existsSync(path.join(runStore.runDir, "summary.json")));
  assert.ok(fs.existsSync(path.join(runStore.runDir, "summary.csv")));
  assert.ok(fs.existsSync(path.join(runStore.runDir, "report.html")));
});

test("runComparison reports a deterministic regression between two runs", async () => {
  const runsRoot = tempRunsRoot();
  const baseline = createRunStore({ runsRoot, runId: "baseline" });
  const candidate = createRunStore({ runsRoot, runId: "candidate" });
  await baseline.ensureRunDir();
  await candidate.ensureRunDir();

  const writeExecution = async (store, status) => {
    await store.writeExecutionStatus("case__r01", { caseId: "case", repetition: 1, state: "evaluated", judge: "off" });
    await store.writeExecutionJson("case__r01", "request-summary.json", { caseId: "case", tags: [] });
    await store.writeExecutionJson("case__r01", "deterministic-evaluation.json", {
      status,
      failureCount: status === "fail" ? 1 : 0,
      warningCount: 0,
      metrics: { requestedFormat: "auto", selectedFormat: "dialogue_practice", durationRatio: 1.0 }
    });
  };
  await writeExecution(baseline, "pass");
  await writeExecution(candidate, "fail");

  const result = await runComparison({ runsRoot, baselineRunId: "baseline", candidateRunId: "candidate" });
  assert.equal(result.comparison.deterministic.regressions.length, 1);
  assert.equal(result.comparison.deterministic.regressions[0].executionId, "case__r01");
  assert.ok(fs.existsSync(result.jsonPath));
  assert.ok(fs.existsSync(result.htmlPath));
});

test("runComparison detects missing and extra executions", async () => {
  const runsRoot = tempRunsRoot();
  const baseline = createRunStore({ runsRoot, runId: "base2" });
  const candidate = createRunStore({ runsRoot, runId: "cand2" });
  await baseline.ensureRunDir();
  await candidate.ensureRunDir();

  await baseline.writeExecutionStatus("only-base__r01", { caseId: "only-base", repetition: 1, state: "evaluated", judge: "off" });
  await baseline.writeExecutionJson("only-base__r01", "deterministic-evaluation.json", { status: "pass", failureCount: 0, warningCount: 0, metrics: {} });
  await candidate.writeExecutionStatus("only-cand__r01", { caseId: "only-cand", repetition: 1, state: "evaluated", judge: "off" });
  await candidate.writeExecutionJson("only-cand__r01", "deterministic-evaluation.json", { status: "pass", failureCount: 0, warningCount: 0, metrics: {} });

  const result = await runComparison({ runsRoot, baselineRunId: "base2", candidateRunId: "cand2" });
  assert.deepEqual(result.comparison.missingInCandidate, ["only-base__r01"]);
  assert.deepEqual(result.comparison.extraInCandidate, ["only-cand__r01"]);
});
