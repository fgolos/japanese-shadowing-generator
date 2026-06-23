"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { runEvaluation } = require("../src/evaluationRunner");
const { createRunStore, EXECUTION_STATES } = require("../src/runStore");
const { loadRunRecords, buildSummary, buildHtml } = require("../src/reportBuilder");
const { buildStatePayload } = require("../src/reviewServer");

// corpusDir is the evaluation/ folder so that "fixtures/images/*.png" resolves
// to the committed synthetic fixtures.
const EVAL_DIR = path.join(__dirname, "..");

function tempRunsRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "image-eval-test-"));
}

const LEARNER = { levelDescription: "Genki II L16", knownLanguages: ["English"], goal: "shadowing" };

// One image-only Auto case, one explicit image-only Transformation Drill, and
// one text-plus-image Transformation Drill — exercised offline through the mock
// planner, mock generation, and mock speech with the judge off (no network).
const CORPUS = {
  schemaVersion: "phase6_evaluation_corpus_v1",
  name: "image-eval",
  learnerProfile: LEARNER,
  cases: [
    {
      id: "img-auto",
      title: "Auto image-only grammar",
      input: { imagePaths: ["fixtures/images/grammar-nagara.png"] },
      practiceFormat: "auto",
      targetDurationSec: 180
    },
    {
      id: "img-transform",
      title: "Transformation image-only",
      input: { imagePaths: ["fixtures/images/polite-to-plain.png"] },
      practiceFormat: "transformation_drill",
      targetDurationSec: 180
    },
    {
      id: "img-text-transform",
      title: "Transformation text plus image",
      input: {
        text: "Use the attached worksheet to build a transformation drill from all sections.",
        imagePaths: ["fixtures/images/mixed-transformation.png"]
      },
      practiceFormat: "transformation_drill",
      targetDurationSec: 180
    }
  ]
};

// Fail the whole test if any network access is attempted.
async function withFetchForbidden(fn) {
  const original = global.fetch;
  global.fetch = () => { throw new Error("network access is forbidden in this test"); };
  try {
    return await fn();
  } finally {
    global.fetch = original;
  }
}

test("image fixtures flow through the mock pipeline and surface input modes", { timeout: 180000 }, async () => {
  const runsRoot = tempRunsRoot();
  const runStore = createRunStore({ runsRoot, runId: "image-eval" });

  const result = await withFetchForbidden(() => runEvaluation({
    runStore,
    corpus: CORPUS,
    corpusDir: EVAL_DIR,
    modes: { planner: "mock", generation: "mock", speech: "mock", judge: "off" },
    selectedCases: CORPUS.cases,
    env: process.env,
    concurrency: 1,
    retries: 0,
    resume: false
  }));

  assert.equal(result.interrupted, false);

  const ids = ["img-auto__r01", "img-transform__r01", "img-text-transform__r01"];
  for (const id of ids) {
    const status = await runStore.readExecutionStatus(id);
    assert.equal(status.state, EXECUTION_STATES.EVALUATED, `${id} did not evaluate`);
  }

  // Source images are copied into each execution's run directory for review.
  assert.ok(fs.existsSync(path.join(runStore.executionDir("img-auto__r01"), "source-images", "grammar-nagara.png")));
  assert.ok(fs.existsSync(path.join(runStore.executionDir("img-transform__r01"), "source-images", "polite-to-plain.png")));
  assert.ok(fs.existsSync(path.join(runStore.executionDir("img-text-transform__r01"), "source-images", "mixed-transformation.png")));

  // Records carry the derived input mode.
  const records = loadRunRecords(runStore);
  const byId = new Map(records.map((r) => [r.executionId, r]));
  assert.equal(byId.get("img-auto__r01").inputMode, "image_only");
  assert.equal(byId.get("img-transform__r01").inputMode, "image_only");
  assert.equal(byId.get("img-text-transform__r01").inputMode, "text_plus_image");

  // Summary counts input modes.
  const summary = buildSummary(runStore.runId, records);
  assert.equal(summary.inputModeCounts.image_only, 2);
  assert.equal(summary.inputModeCounts.text_plus_image, 1);
  assert.equal(summary.inputModeCounts.text_only, 0);

  // HTML report renders the input-mode summary and column.
  const html = buildHtml(summary, records);
  assert.match(html, /Input modes/);
  assert.match(html, /image only/);
  assert.match(html, /text \+ image/);

  // Dashboard payload exposes the input mode for filtering.
  const payload = buildStatePayload(runStore);
  const payloadById = new Map(payload.map((r) => [r.executionId, r]));
  assert.equal(payloadById.get("img-auto__r01").inputMode, "image_only");
  assert.equal(payloadById.get("img-text-transform__r01").inputMode, "text_plus_image");
});
