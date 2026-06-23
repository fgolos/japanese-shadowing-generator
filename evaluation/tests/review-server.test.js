"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  resolveSafePath,
  validateReview,
  upsertReview,
  createReviewServer,
  buildDashboardHtml,
  buildStatePayload,
  REVIEW_HOST
} = require("../src/reviewServer");
const { createRunStore } = require("../src/runStore");

function tempRunsRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "review-test-"));
}

function request(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const headers = {};
    const payload = typeof body === "undefined" ? undefined : JSON.stringify(body);
    if (payload) {
      headers["Content-Type"] = "application/json";
    }
    const req = http.request({ host: REVIEW_HOST, port, path: urlPath, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    if (payload) {
      req.write(payload);
    }
    req.end();
  });
}

test("resolveSafePath rejects traversal and null bytes", () => {
  const runDir = path.resolve("/tmp/run-x");
  assert.equal(resolveSafePath(runDir, "/../../etc/passwd"), null);
  assert.equal(resolveSafePath(runDir, "/a/%00b"), null);
  assert.equal(resolveSafePath(runDir, "/summary.json"), path.join(runDir, "summary.json"));
});

test("validateReview enforces score ranges and verdicts", () => {
  assert.equal(validateReview({ scores: { naturalness: 9 } }).ok, false);
  assert.equal(validateReview({ verdict: "bogus" }).ok, false);
  const ok = validateReview({ scores: { naturalness: 4 }, verdict: "accept", notes: "good" });
  assert.equal(ok.ok, true);
  assert.equal(ok.review.scores.naturalness, 4);
  assert.equal(ok.review.verdict, "accept");
});

test("upsertReview merges new entries without dropping old ones", () => {
  const first = upsertReview(null, "run-x", "a__r01", { verdict: "accept" });
  const second = upsertReview(first, "run-x", "b__r01", { verdict: "reject" });
  assert.ok(second.reviews["a__r01"]);
  assert.ok(second.reviews["b__r01"]);
});

test("review server persists human reviews and rejects traversal", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "run-review" });
  await runStore.ensureRunDir();
  await runStore.writeExecutionStatus("case__r01", { caseId: "case", repetition: 1, state: "evaluated", judge: "off" });
  await runStore.writeExecutionJson("case__r01", "deterministic-evaluation.json", { status: "pass", failureCount: 0, warningCount: 0, metrics: {} });

  const server = createReviewServer({ runStore });
  await new Promise((resolve) => server.listen(0, REVIEW_HOST, resolve));
  const port = server.address().port;

  try {
    const post = await request(port, "POST", "/api/reviews/case__r01", {
      scores: { naturalness: 5 },
      verdict: "accept",
      notes: "great"
    });
    assert.equal(post.statusCode, 200);

    const stored = JSON.parse(fs.readFileSync(path.join(runStore.runDir, "human-review.json"), "utf8"));
    assert.equal(stored.reviews["case__r01"].verdict, "accept");
    assert.equal(stored.reviews["case__r01"].scores.naturalness, 5);

    // Path traversal attempt for static files must be refused (403/400/404).
    const traversal = await request(port, "GET", "/..%2f..%2f..%2fetc%2fpasswd");
    assert.ok([400, 403, 404].includes(traversal.statusCode), `unexpected status ${traversal.statusCode}`);

    // Invalid score is rejected.
    const bad = await request(port, "POST", "/api/reviews/case__r01", { scores: { naturalness: 99 } });
    assert.equal(bad.statusCode, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("review server binds to loopback only", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "run-loopback" });
  await runStore.ensureRunDir();
  const server = createReviewServer({ runStore });
  await new Promise((resolve) => server.listen(0, REVIEW_HOST, resolve));
  try {
    assert.equal(server.address().address, "127.0.0.1");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("buildStatePayload exposes review context and marks failed generations", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "run-state" });
  await runStore.ensureRunDir();

  // A successful, reviewable execution.
  await runStore.writeExecutionStatus("good__r01", { caseId: "good", repetition: 1, state: "evaluated", judge: "off" });
  await runStore.writeExecutionJson("good__r01", "request-summary.json", {
    caseId: "good",
    title: "Restaurant dialogue",
    text: "レストランで注文する",
    tags: ["dialogue"],
    requestedPracticeFormat: "dialogue_practice",
    targetDurationSec: 180
  });
  await runStore.writeExecutionJson("good__r01", "deterministic-evaluation.json", {
    status: "pass",
    generationSucceeded: true,
    failureCount: 0,
    warningCount: 0,
    checks: [],
    metrics: { requestedFormat: "dialogue_practice", selectedFormat: "dialogue_practice", actualDurationSec: 180 }
  });
  await runStore.writeExecutionFile("good__r01", "script.txt", "Aさん: こんにちは。");

  // A failed generation: must be flagged, not human-reviewable.
  await runStore.writeExecutionStatus("bad__r01", {
    caseId: "bad",
    repetition: 1,
    state: "failed",
    errorCodes: ["PROVIDER_ERROR"],
    orchestrationStage: "generation"
  });
  await runStore.writeExecutionJson("bad__r01", "request-summary.json", { caseId: "bad", title: "Broken", text: "x", tags: [] });
  await runStore.writeExecutionJson("bad__r01", "deterministic-evaluation.json", {
    status: "fail",
    generationSucceeded: false,
    failureCount: 1,
    warningCount: 0,
    checks: [{ id: "generation_succeeded", status: "fail", message: "failed" }],
    metrics: { errorCodes: ["PROVIDER_ERROR"], orchestrationStage: "generation" }
  });

  const records = buildStatePayload(runStore);
  const good = records.find((r) => r.executionId === "good__r01");
  const bad = records.find((r) => r.executionId === "bad__r01");

  assert.equal(good.generationFailed, false);
  assert.equal(good.requestText, "レストランで注文する");
  assert.equal(good.requestedFormat, "dialogue_practice");
  assert.equal(good.deterministicStatus, "pass");
  assert.match(good.scriptText, /こんにちは/);

  assert.equal(bad.generationFailed, true);
  assert.equal(bad.displayStatus, "generation_failed");
  assert.equal(bad.deterministicStatus, "fail");
  assert.deepEqual(bad.errorCodes, ["PROVIDER_ERROR"]);
  assert.equal(bad.orchestrationStage, "generation");
  assert.ok(bad.failingChecks.some((c) => c.id === "generation_succeeded"));
});

test("dashboard html explains scoring, verdicts, failures and unresolved navigation", () => {
  const html = buildDashboardHtml("run-state");
  // Explanation of the three review layers and what deterministic status means.
  assert.match(html, /How to use this dashboard/);
  assert.match(html, /Deterministic evaluation/);
  assert.match(html, /does <strong>not<\/strong> automatically mean you should reject/);
  // Score anchors and verdict definitions.
  assert.match(html, /Score anchors:/);
  assert.match(html, /Verdicts:/);
  // Generation failures excluded from completion.
  assert.match(html, /not human-reviewable/);
  assert.match(html, /excluded from review completion/);
  // Prev/next unresolved navigation in both directions.
  assert.match(html, /Prev unresolved/);
  assert.match(html, /Next unresolved/);
  // Technical-failure filter is present.
  assert.match(html, /technical failures only/);
});

// --- AI judge status exposure on the dashboard (Phase 6 review correction) ---

const PASS_DET = {
  status: "pass",
  generationSucceeded: true,
  failureCount: 0,
  warningCount: 0,
  checks: [],
  metrics: { requestedFormat: "auto", selectedFormat: "dialogue_practice", actualDurationSec: 180 }
};

async function seedAiExecution(store, id, { state, judge, response, deterministic, aiReview }) {
  await store.writeExecutionStatus(id, { caseId: id, repetition: 1, state, judge });
  await store.writeExecutionJson(id, "request-summary.json", { caseId: id, title: id, text: "x", tags: [] });
  if (response) await store.writeExecutionJson(id, "response.json", response);
  if (deterministic) await store.writeExecutionJson(id, "deterministic-evaluation.json", deterministic);
  if (aiReview) await store.writeExecutionJson(id, "ai-review.json", aiReview);
}

test("buildStatePayload exposes every AI judge status with structured/safe fields", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "run-ai-status" });
  await runStore.ensureRunDir();

  await seedAiExecution(runStore, "off__r01", { state: "evaluated", judge: "off", response: { status: "ok" }, deterministic: PASS_DET });
  await seedAiExecution(runStore, "missing__r01", { state: "evaluated", judge: "ai", response: { status: "ok" }, deterministic: PASS_DET });
  await seedAiExecution(runStore, "ok__r01", {
    state: "evaluated",
    judge: "ai",
    response: { status: "ok" },
    deterministic: PASS_DET,
    aiReview: { ok: true, judgeIndependentDeployment: true, review: { summary: "Great drill", scores: { japaneseCorrectness: 5 }, manualReviewPriority: "low", confidence: 0.9, strengths: ["clear"], criticalIssues: [] } }
  });
  await seedAiExecution(runStore, "failed__r01", {
    state: "judge_failed",
    judge: "ai",
    response: { status: "ok" },
    deterministic: PASS_DET,
    aiReview: { ok: false, errorCode: "JUDGE_OUTPUT_INVALID", message: "Judge output failed validation after one repair attempt." }
  });
  await seedAiExecution(runStore, "na__r01", {
    state: "failed",
    judge: "ai",
    response: { status: "error", errorCodes: ["PROVIDER_ERROR"] },
    deterministic: { status: "fail", generationSucceeded: false, failureCount: 1, warningCount: 0, checks: [], metrics: {} }
  });

  const records = buildStatePayload(runStore);
  const byId = Object.fromEntries(records.map((r) => [r.executionId, r]));

  assert.equal(byId["off__r01"].aiStatus, "off");
  assert.equal(byId["missing__r01"].aiStatus, "missing");

  // ok: structured review body exposed (not just raw JSON).
  assert.equal(byId["ok__r01"].aiStatus, "ok");
  assert.equal(byId["ok__r01"].aiReview.summary, "Great drill");
  assert.equal(byId["ok__r01"].aiReview.manualReviewPriority, "low");

  // failed: safe error code + message exposed, no review body.
  assert.equal(byId["failed__r01"].aiStatus, "failed");
  assert.equal(byId["failed__r01"].aiErrorCode, "JUDGE_OUTPUT_INVALID");
  assert.match(byId["failed__r01"].aiMessage, /failed validation/);
  assert.equal(byId["failed__r01"].aiReview, null);

  // generation failure -> not_applicable.
  assert.equal(byId["na__r01"].aiStatus, "not_applicable");
});

test("dashboard html renders AI reviews structurally with an AI filter and collapsible raw JSON", () => {
  const html = buildDashboardHtml("run-ai-status");
  // A dedicated AI judge status filter exists with all five statuses.
  assert.match(html, /id="filterAi"/);
  assert.match(html, /not_applicable/);
  // Structured renderer (not raw-JSON-as-primary) with collapsible raw view.
  assert.match(html, /function renderAiReview/);
  assert.match(html, /Manual review priority/);
  assert.match(html, /Critical issues:/);
  assert.match(html, /Raw AI review JSON/);
  // Explanatory text for the non-ok statuses.
  assert.match(html, /AI judging was not requested/);
  assert.match(html, /nothing for the AI judge to review/);
});

