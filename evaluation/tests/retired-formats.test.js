"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { runEvaluation } = require("../src/evaluationRunner");
const { createRunStore, EXECUTION_STATES } = require("../src/runStore");
const { loadRunRecords } = require("../src/reportBuilder");

// Retired formats (issue #36): the corpus loader refuses to enable them, and if a run is built
// around one anyway (a developer or historical check), the application refuses it. It is never
// quietly evaluated as some other format.

const EVAL_DIR = path.join(__dirname, "..");
const CORPUS = {
  schemaVersion: "phase6_evaluation_corpus_v1",
  name: "retired-formats",
  learnerProfile: { levelDescription: "Minna no Nihongo L25", knownLanguages: ["Russian"], goal: "speaking" },
  cases: [
    { id: "retired-vocabulary", title: "Vocabulary", input: { text: "果物の名前を練習したいです。\nりんご\nみかん" }, practiceFormat: "vocabulary_drill", targetDurationSec: 180 },
    { id: "retired-transformation", title: "Transformation", input: { text: "Change polite forms to plain forms." }, practiceFormat: "transformation_drill", targetDurationSec: 180 }
  ]
};

test("an explicit retired-format case is refused by the application, not evaluated as another format", { timeout: 120000 }, async () => {
  const original = global.fetch;
  global.fetch = () => { throw new Error("network access is forbidden in this test"); };
  const runsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "retired-eval-"));
  const runStore = createRunStore({ runsRoot, runId: "retired" });
  try {
    await runEvaluation({
      runStore,
      corpus: CORPUS,
      corpusDir: EVAL_DIR,
      modes: { planner: "mock", generation: "mock", speech: "mock", judge: "off" },
      selectedCases: CORPUS.cases,
      env: process.env,
      concurrency: 1,
      retries: 0,
      resume: false
    });
  } finally {
    global.fetch = original;
  }

  for (const id of ["retired-vocabulary__r01", "retired-transformation__r01"]) {
    const status = await runStore.readExecutionStatus(id);
    assert.equal(status.state, EXECUTION_STATES.FAILED, `${id} must not be evaluated`);
  }
  const records = loadRunRecords(runStore);
  assert.equal(records.length, 2);
  for (const record of records) {
    const text = JSON.stringify(record);
    assert.match(text, /EPISODE_INPUT_PRACTICE_FORMAT_DISABLED/, `${record.executionId} names the refusal`);
    assert.doesNotMatch(text, /"selectedPracticeFormat":"(progressive_sentence_drill|dialogue_practice|active_production_drill|guided_grammar_lesson)"/, "no substitute format was used");
  }
});
