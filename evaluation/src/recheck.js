"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { evaluateEpisode } = require("./deterministicEvaluator");
const { generateReports } = require("./reportBuilder");
const { EXECUTION_STATES } = require("./runStore");

function readJsonIfExists(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (_error) {
    return null;
  }
}

// Recompute the deterministic evaluation for ONE stored execution entirely from
// disk. Performs NO generation and makes NO network / AI / speech calls. The
// stored ai-review.json and human-review.json are never read or modified, so
// previously captured judgements are preserved. Returns an outcome descriptor.
async function recheckExecution(runStore, executionId) {
  const dir = runStore.executionDir(executionId);
  const response = readJsonIfExists(path.join(dir, "response.json"));
  const status = (await runStore.readExecutionStatus(executionId)) || {};
  const requestSummary = readJsonIfExists(path.join(dir, "request-summary.json")) || {};
  // The run's generation mode decides whether content expectations apply, so a
  // recheck grades a mock run the same way the run itself did.
  const manifest = (await runStore.readManifest()) || {};
  const generationMode = manifest.modes && typeof manifest.modes.generation === "string"
    ? manifest.modes.generation
    : null;

  // Genuinely incomplete / corrupted run storage: no response was ever recorded.
  // We must NOT fabricate a deterministic result; this is the one true case of
  // "evaluation data missing" and is left untouched.
  if (!response) {
    return { executionId, outcome: "evaluation_data_missing", updated: false };
  }

  let scriptText = "";
  try {
    scriptText = fs.readFileSync(path.join(dir, "script.txt"), "utf8");
  } catch (_error) {
    scriptText = "";
  }

  let audioByteLength = 0;
  try {
    audioByteLength = fs.statSync(path.join(dir, "audio.mp3")).size;
  } catch (_error) {
    audioByteLength = 0;
  }

  const savedLibraryResponse = readJsonIfExists(path.join(dir, "saved-library-response.json"));

  const errorCodes = Array.isArray(status.errorCodes) && status.errorCodes.length
    ? status.errorCodes
    : (Array.isArray(response.errorCodes) ? response.errorCodes : []);
  const orchestrationStage = status.orchestrationStage
    || (typeof response.orchestrationStage === "string" ? response.orchestrationStage : null)
    || null;

  const deterministic = evaluateEpisode({
    response,
    savedLibraryResponse,
    expectations: requestSummary.expectations || {},
    targetDurationSec: typeof requestSummary.targetDurationSec === "number"
      ? requestSummary.targetDurationSec
      : null,
    generationMode,
    audioByteLength,
    scriptText,
    errorCodes,
    orchestrationStage
  });

  await runStore.writeExecutionJson(executionId, "deterministic-evaluation.json", deterministic);

  // Update ONLY the deterministic-related fields of status.json. All other
  // fields (state, lessonId, judge, etc.) are preserved.
  const nextStatus = { ...status };
  delete nextStatus.executionId;
  delete nextStatus.updatedAt;
  nextStatus.deterministicStatus = deterministic.status;
  if (response.status !== "ok") {
    // A stored failed generation must be a deterministic failure, never missing.
    nextStatus.errorCodes = errorCodes;
    nextStatus.orchestrationStage = orchestrationStage;
    if (nextStatus.state !== EXECUTION_STATES.FAILED) {
      nextStatus.state = EXECUTION_STATES.FAILED;
    }
  }
  await runStore.writeExecutionStatus(executionId, nextStatus);

  return {
    executionId,
    outcome: deterministic.generationSucceeded === false ? "generation_failed" : deterministic.status,
    updated: true
  };
}

// Offline recheck of an entire run: recompute every execution's deterministic
// evaluation from stored files and regenerate summary.json / summary.csv /
// report.html. No generation, no server, no AI/speech calls.
async function recheckRun(runStore) {
  const executionIds = (await runStore.listExecutionIds()).sort();
  const results = [];
  for (const executionId of executionIds) {
    results.push(await recheckExecution(runStore, executionId));
  }
  const reports = await generateReports(runStore);
  return { runId: runStore.runId, executionCount: executionIds.length, results, reports };
}

module.exports = {
  recheckExecution,
  recheckRun
};
