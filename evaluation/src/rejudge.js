"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { runJudge } = require("./aiJudge");
const { generateReports } = require("./reportBuilder");
const { EXECUTION_STATES } = require("./runStore");
const { judgeIndependentDeployment } = require("./aiJudgeProvider");

function readJsonIfExists(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (_error) {
    return null;
  }
}

// Derive the AI judge status of ONE stored execution purely from disk. No
// generation, no AI/speech/network calls.
//   not_applicable -> no successful generation to judge
//   ok             -> ai-review.json with ok:true
//   failed         -> ai-review.json with ok:false
//   missing        -> judge was requested (status.judge === "ai") but there is
//                     no ai-review.json
//   off            -> judge was not requested for this execution and there is no
//                     ai-review.json
function currentAiStatus(response, aiReview, status) {
  if (!response || response.status !== "ok") {
    return "not_applicable";
  }
  if (aiReview) {
    return aiReview.ok === false ? "failed" : "ok";
  }
  const judge = status && typeof status.judge === "string" ? status.judge : null;
  return judge === "ai" ? "missing" : "off";
}

// Reconstruct judge image data URLs from the copied source-images files plus the
// mimeType metadata in request-summary.json. The run never stores data URLs, so
// they are rebuilt offline from bytes already on disk.
function loadSourceImageDataUrls(dir, requestSummary) {
  const images = Array.isArray(requestSummary.images) ? requestSummary.images : [];
  const urls = [];
  for (const meta of images) {
    if (!meta || typeof meta.name !== "string") {
      continue;
    }
    const filePath = path.join(dir, "source-images", meta.name);
    let buffer;
    try {
      buffer = fs.readFileSync(filePath);
    } catch (_error) {
      continue;
    }
    const mimeType = typeof meta.mimeType === "string" && meta.mimeType ? meta.mimeType : "image/png";
    urls.push(`data:${mimeType};base64,${buffer.toString("base64")}`);
  }
  return urls;
}

// Load the learner profile that was used for the run from the manifest's corpus
// file, if it is still readable. The judge prompt only consumes levelDescription
// / knownLanguages / goal, and tolerates an empty profile.
function loadLearnerProfile(runStore) {
  const manifest = readJsonIfExists(path.join(runStore.runDir, "manifest.json"));
  if (manifest && typeof manifest.corpusFile === "string") {
    const corpus = readJsonIfExists(manifest.corpusFile);
    if (corpus && corpus.learnerProfile && typeof corpus.learnerProfile === "object") {
      return corpus.learnerProfile;
    }
  }
  return {};
}

// Decide which stored executions are in scope for rejudging, reading only from
// disk. Only successfully generated episodes are eligible. Because invoking
// rejudge is an explicit request for AI reviews, by default this includes every
// eligible execution whose AI status is "missing", "failed", or "off" (i.e. it
// was generated with the judge off and has no review yet). It skips only "ok"
// (already reviewed, unless force) and "not_applicable" (no episode to judge).
// When options.caseIds is a non-empty list, only executions whose corpus case ID
// (status.caseId) is in that list are considered, so a single case can be
// rejudged without touching unrelated executions.
async function planRejudgeTargets(runStore, options) {
  const force = Boolean(options && options.force);
  const caseIds = options && Array.isArray(options.caseIds) && options.caseIds.length > 0
    ? new Set(options.caseIds)
    : null;
  const executionIds = (await runStore.listExecutionIds()).sort();
  const targets = [];
  for (const executionId of executionIds) {
    const dir = runStore.executionDir(executionId);
    const response = readJsonIfExists(path.join(dir, "response.json"));
    const aiReview = readJsonIfExists(path.join(dir, "ai-review.json"));
    const execStatus = (await runStore.readExecutionStatus(executionId)) || {};
    if (caseIds) {
      const caseId = typeof execStatus.caseId === "string" ? execStatus.caseId : null;
      if (!caseId || !caseIds.has(caseId)) {
        continue;
      }
    }
    const status = currentAiStatus(response, aiReview, execStatus);
    if (status === "not_applicable") {
      continue;
    }
    if (status === "ok" && !force) {
      continue;
    }
    targets.push(executionId);
  }
  return targets;
}

// Rejudge ONE stored execution. Reads request-summary.json, response.json,
// script.txt, deterministic-evaluation.json and copied source images, then runs
// the injected judge provider. Writes ai-review.json atomically and updates only
// the judge-related status fields. Never touches deterministic-evaluation.json
// or human-review.json.
async function rejudgeExecution(runStore, executionId, options) {
  const cfg = options || {};
  const judgeProvider = cfg.judgeProvider;
  const learnerProfile = cfg.learnerProfile || {};
  const env = cfg.env || {};

  const dir = runStore.executionDir(executionId);
  const response = readJsonIfExists(path.join(dir, "response.json"));
  const requestSummary = readJsonIfExists(path.join(dir, "request-summary.json")) || {};
  const deterministic = readJsonIfExists(path.join(dir, "deterministic-evaluation.json")) || {};
  const metrics = deterministic.metrics || {};
  const status = (await runStore.readExecutionStatus(executionId)) || {};

  let scriptText = "";
  try {
    scriptText = fs.readFileSync(path.join(dir, "script.txt"), "utf8");
  } catch (_error) {
    scriptText = "";
  }

  const images = loadSourceImageDataUrls(dir, requestSummary);

  const judgeResult = await runJudge({
    provider: judgeProvider,
    input: {
      learnerProfile,
      originalInputText: typeof requestSummary.text === "string" ? requestSummary.text : "",
      requestedFormat: metrics.requestedFormat,
      selectedFormat: metrics.selectedFormat,
      targetDurationSec: typeof requestSummary.targetDurationSec === "number"
        ? requestSummary.targetDurationSec
        : null,
      educationalContent: response && response.generationResult ? response.generationResult.episode : null,
      script: scriptText,
      images,
      structuralMetrics: {
        actualDurationSec: metrics.actualDurationSec,
        durationRatio: metrics.durationRatio,
        sectionCount: metrics.sectionCount,
        playbackInstanceCount: metrics.playbackInstanceCount
      }
    }
  });

  // Preserve all non-judge status fields; only adjust judge state.
  const nextStatus = { ...status };
  delete nextStatus.executionId;
  delete nextStatus.updatedAt;
  nextStatus.judge = "ai";

  if (judgeResult.ok) {
    await runStore.writeExecutionJson(executionId, "ai-review.json", {
      ok: true,
      judgeIndependentDeployment: judgeIndependentDeployment(env),
      review: judgeResult.review
    });
    if (nextStatus.state === EXECUTION_STATES.JUDGE_FAILED) {
      nextStatus.state = EXECUTION_STATES.EVALUATED;
    }
    await runStore.writeExecutionStatus(executionId, nextStatus);
    return { executionId, outcome: "judged", judged: true };
  }

  await runStore.writeExecutionJson(executionId, "ai-review.json", {
    ok: false,
    errorCode: judgeResult.errorCode,
    message: judgeResult.message,
    ...(Array.isArray(judgeResult.validationErrors) ? { validationErrors: judgeResult.validationErrors } : {}),
    ...(judgeResult.diagnostics ? { diagnostics: judgeResult.diagnostics } : {})
  });
  nextStatus.state = EXECUTION_STATES.JUDGE_FAILED;
  await runStore.writeExecutionStatus(executionId, nextStatus);
  return { executionId, outcome: "judge_failed", judged: false };
}

// Offline rejudge of an entire run. Judges only the in-scope targets, then
// regenerates summary.json / summary.csv / report.html. Makes NO generation and
// NO speech calls, and starts no production server.
async function rejudgeRun(runStore, options) {
  const cfg = options || {};
  const force = Boolean(cfg.force);
  const targets = Array.isArray(cfg.targets)
    ? cfg.targets
    : await planRejudgeTargets(runStore, { force });

  const results = [];
  let judgedCount = 0;
  for (const executionId of targets) {
    const result = await rejudgeExecution(runStore, executionId, {
      judgeProvider: cfg.judgeProvider,
      learnerProfile: cfg.learnerProfile,
      env: cfg.env
    });
    if (result.judged) {
      judgedCount += 1;
    }
    results.push(result);
  }

  const reports = await generateReports(runStore);
  return { runId: runStore.runId, intended: targets.length, judgedCount, results, reports };
}

module.exports = {
  currentAiStatus,
  loadSourceImageDataUrls,
  loadLearnerProfile,
  planRejudgeTargets,
  rejudgeExecution,
  rejudgeRun
};
