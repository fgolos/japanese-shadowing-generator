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
  loadRunRecords,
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

test("the report shows speaking windows and says its outcomes are structural", () => {
  const withWindows = sampleRecord({
    metrics: {
      ...sampleRecord().metrics,
      japaneseProductionWindowCount: 6,
      shortestJapaneseProductionWindowMs: 4120,
      comprehensionWindowCount: 12,
      repeatWindowCount: 10,
      shadowWindowCount: 0
    }
  });
  // A run stored before these counts existed has none to show.
  const older = sampleRecord({ executionId: "older__r01" });
  const records = [withWindows, older];
  const html = buildHtml(buildSummary("run-x", records), records);

  assert.match(html, /say Japanese before the answer: 6 \(shortest 4\.1 s\) · say the meaning: 12 · repeat: 10 · shadow: 0/);
  assert.match(html, /structural checks pass: 2/);
  assert.match(html, /do not show that the Japanese is natural or that the practice is useful/);

  const csv = buildCsv("run-x", records);
  const header = csv.split("\n")[0].split(",");
  const row = csv.split("\n")[1].split(",");
  assert.equal(row[header.indexOf("JapaneseProductionWindows")], "6");
  assert.equal(row[header.indexOf("RepeatWindows")], "10");
});

test("buildCsv quotes cells containing commas or quotes", () => {
  const record = sampleRecord({ caseId: "a,b\"c" });
  const csv = buildCsv("run-x", [record]);
  assert.match(csv, /"a,b""c"/);
});

test("buildCsv keeps RequestedPracticeFormat for a failed record without deterministic metrics", () => {
  // A failed generation has no deterministic-evaluation.json, so metrics is
  // empty; the requested format must still come from request-summary, which
  // loadRunRecords preserves on record.requestedPracticeFormat.
  const record = sampleRecord({
    executionId: "case__r01",
    generationStatus: "failed",
    requestedPracticeFormat: "dialogue_practice",
    metrics: {},
    deterministic: null,
    displayStatus: "generation_failed"
  });
  const csv = buildCsv("run-x", [record]);
  const header = csv.split("\n")[0].split(",");
  const dataRow = csv.split("\n")[1].split(",");
  const col = header.indexOf("RequestedPracticeFormat");
  assert.equal(dataRow[col], "dialogue_practice");
});

test("buildCsv RequestedPracticeFormat survives into a failed execution report row", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "run-failed-format" });
  await runStore.ensureRunDir();
  // A failed execution: status failed, request-summary has the requested format,
  // and there is no deterministic-evaluation.json (so no metrics.requestedFormat).
  await runStore.writeExecutionStatus("case__r01", {
    caseId: "case",
    repetition: 1,
    state: "failed",
    judge: "off",
    errorCodes: ["GENERATION_FAILED"]
  });
  await runStore.writeExecutionJson("case__r01", "request-summary.json", {
    caseId: "case",
    title: "t",
    tags: ["grammar"],
    requestedPracticeFormat: "vocabulary_drill"
  });

  const result = await generateReports(runStore);
  assert.equal(result.summary.executionCount, 1);
  const csv = fs.readFileSync(path.join(runStore.runDir, "summary.csv"), "utf8");
  const header = csv.split("\n")[0].split(",");
  const dataRow = csv.split("\n")[1].split(",");
  const col = header.indexOf("RequestedPracticeFormat");
  assert.equal(dataRow[col], "vocabulary_drill");
  // The generation-status column still reflects the failure.
  assert.equal(dataRow[header.indexOf("GenerationStatus")], "failed");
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

// --- AI judge status semantics (Phase 6 review correction) ---

const PASS_DET = {
  status: "pass",
  generationSucceeded: true,
  failureCount: 0,
  warningCount: 0,
  metrics: { requestedFormat: "auto", selectedFormat: "dialogue_practice", durationRatio: 1.0 }
};

async function seedExecution(store, executionId, { state, judge, response, deterministic, aiReview }) {
  await store.writeExecutionStatus(executionId, { caseId: "case", repetition: 1, state, judge });
  await store.writeExecutionJson(executionId, "request-summary.json", { caseId: "case", title: "t", tags: [] });
  if (response) await store.writeExecutionJson(executionId, "response.json", response);
  if (deterministic) await store.writeExecutionJson(executionId, "deterministic-evaluation.json", deterministic);
  if (aiReview) await store.writeExecutionJson(executionId, "ai-review.json", aiReview);
}

test("aiStatus is off when judging was not requested", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "ai-off" });
  await runStore.ensureRunDir();
  await seedExecution(runStore, "case__r01", { state: "evaluated", judge: "off", response: { status: "ok" }, deterministic: PASS_DET });
  const [record] = await loadRunRecords(runStore);
  assert.equal(record.aiStatus, "off");
});

test("aiStatus is missing when judging was requested but no review recorded", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "ai-missing" });
  await runStore.ensureRunDir();
  await seedExecution(runStore, "case__r01", { state: "evaluated", judge: "ai", response: { status: "ok" }, deterministic: PASS_DET });
  const [record] = await loadRunRecords(runStore);
  assert.equal(record.aiStatus, "missing");
});

test("aiStatus is ok and exposes the review body when judging succeeded", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "ai-ok" });
  await runStore.ensureRunDir();
  await seedExecution(runStore, "case__r01", {
    state: "evaluated",
    judge: "ai",
    response: { status: "ok" },
    deterministic: PASS_DET,
    aiReview: { ok: true, judgeIndependentDeployment: true, review: { summary: "Good", scores: { japaneseCorrectness: 4 }, manualReviewPriority: "low", confidence: 0.8, criticalIssues: [], strengths: [] } }
  });
  const [record] = await loadRunRecords(runStore);
  assert.equal(record.aiStatus, "ok");
  assert.equal(record.aiReview.review.summary, "Good");
});

test("aiStatus is failed and exposes the safe error code", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "ai-failed" });
  await runStore.ensureRunDir();
  await seedExecution(runStore, "case__r01", {
    state: "judge_failed",
    judge: "ai",
    response: { status: "ok" },
    deterministic: PASS_DET,
    aiReview: { ok: false, errorCode: "JUDGE_OUTPUT_INVALID", message: "Judge output failed validation after one repair attempt." }
  });
  const [record] = await loadRunRecords(runStore);
  assert.equal(record.aiStatus, "failed");
  assert.equal(record.aiErrorCode, "JUDGE_OUTPUT_INVALID");

  const csv = buildCsv("ai-failed", [record]);
  const header = csv.split("\n")[0].split(",");
  const rowCells = csv.split("\n")[1].split(",");
  const idx = header.indexOf("AiJudgeErrorCode");
  assert.ok(idx >= 0);
  assert.equal(rowCells[idx], "JUDGE_OUTPUT_INVALID");

  const html = buildHtml(buildSummary("ai-failed", [record]), [record]);
  assert.match(html, /JUDGE_OUTPUT_INVALID/);
});

test("aiStatus is not_applicable for a failed generation even when judge=ai", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "ai-na" });
  await runStore.ensureRunDir();
  await seedExecution(runStore, "case__r01", {
    state: "failed",
    judge: "ai",
    response: { status: "error", errorCodes: ["PROVIDER_ERROR"] },
    deterministic: { status: "fail", generationSucceeded: false, failureCount: 1, warningCount: 0, metrics: {} }
  });
  const [record] = await loadRunRecords(runStore);
  assert.equal(record.aiStatus, "not_applicable");
});
