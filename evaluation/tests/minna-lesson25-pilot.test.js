"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { loadCorpus, normalizeCase } = require("../src/corpusLoader");
const { runEvaluation } = require("../src/evaluationRunner");
const { createRunStore, buildExecutionId, EXECUTION_STATES } = require("../src/runStore");

const PILOT_CORPUS = path.join(__dirname, "..", "corpus", "minna-lesson25-pilot.json");
const PILOT_DOC = path.join(__dirname, "..", "..", "docs", "MINNA_LESSON25_PILOT.md");

function loadPilotCases() {
  const loaded = loadCorpus(PILOT_CORPUS);
  assert.equal(loaded.ok, true, JSON.stringify(loaded.errors));
  return {
    loaded,
    cases: loaded.corpus.cases.map((testCase) => normalizeCase(loaded.corpus, testCase))
  };
}

test("the pilot corpus holds the five lesson 25 cases, each with the learner boundary and no images", () => {
  const { cases } = loadPilotCases();

  assert.deepEqual(cases.map((c) => c.practiceFormat).sort(), [
    "active_production_drill",
    "dialogue_practice",
    "guided_grammar_lesson",
    "guided_grammar_lesson",
    "progressive_sentence_drill"
  ]);

  for (const pilotCase of cases) {
    assert.equal(pilotCase.enabled, true, pilotCase.id);
    // Original prompts only: no scans or other images are part of the pilot.
    assert.deepEqual(pilotCase.imagePaths, [], pilotCase.id);
    // The app has no learner profile, so each prompt has to carry the boundary.
    assert.match(pilotCase.text, /Minna no Nihongo I/, pilotCase.id);
    assert.match(pilotCase.text, /1–24/, pilotCase.id);
    assert.match(pilotCase.text, /25/, pilotCase.id);
    assert.match(pilotCase.text, /です／ます/, pilotCase.id);
  }
});

test("the copy-ready prompts in the pilot guide are the corpus prompts", () => {
  const { cases } = loadPilotCases();
  const guide = fs.readFileSync(PILOT_DOC, "utf8").replace(/\r\n/g, "\n");
  const promptBlocks = Array.from(guide.matchAll(/```text\n([\s\S]*?)\n```/g), (match) => match[1]);

  for (const pilotCase of cases) {
    assert.ok(
      promptBlocks.includes(pilotCase.text),
      `docs/MINNA_LESSON25_PILOT.md has no copy-ready prompt equal to the "${pilotCase.id}" corpus text`
    );
  }
});

test("the pilot runs offline end to end and leaves reviewable artifacts", { timeout: 240000 }, async () => {
  const { loaded, cases } = loadPilotCases();
  const runsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-test-"));
  const runStore = createRunStore({ runsRoot, runId: "pilot-mock" });

  const result = await runEvaluation({
    runStore,
    corpus: loaded.corpus,
    corpusDir: loaded.corpusDir,
    modes: { planner: "mock", generation: "mock", speech: "mock", judge: "off" },
    selectedCases: loaded.corpus.cases,
    env: process.env,
    concurrency: 1,
    retries: 0,
    resume: false
  });
  assert.equal(result.interrupted, false);

  for (const pilotCase of cases) {
    const executionId = buildExecutionId(pilotCase.id, 1);
    const status = await runStore.readExecutionStatus(executionId);
    assert.equal(status.state, EXECUTION_STATES.EVALUATED, pilotCase.id);

    const deterministic = await runStore.readExecutionJson(executionId, "deterministic-evaluation.json");
    assert.equal(
      deterministic.failureCount,
      0,
      `${pilotCase.id}: ${JSON.stringify(deterministic.checks.filter((c) => c.status === "fail"))}`
    );
    assert.equal(deterministic.metrics.selectedFormat, pilotCase.practiceFormat, pilotCase.id);

    for (const artifact of ["audio.mp3", "script.txt", "response.json"]) {
      const artifactPath = path.join(runStore.executionDir(executionId), artifact);
      assert.ok(fs.statSync(artifactPath).size > 0, `${pilotCase.id}: ${artifact}`);
    }

    // The guided lessons and the active production drill are the pilot's
    // independent-production cases: the structural expectation holds even for
    // canned mock content.
    if (pilotCase.practiceFormat === "guided_grammar_lesson" || pilotCase.practiceFormat === "active_production_drill") {
      assert.equal(deterministic.metrics.canonicalEpisodeType, pilotCase.practiceFormat);
      const production = deterministic.checks.find((c) => c.id === "japanese_production_windows_expected");
      assert.equal(production.status, "pass", pilotCase.id);
    }
  }

  for (const report of ["report.html", "summary.json", "summary.csv"]) {
    assert.ok(fs.existsSync(path.join(runStore.runDir, report)), report);
  }
});
