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
