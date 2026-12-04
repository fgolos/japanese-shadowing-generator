"use strict";

const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { createAppServer } = require("../../server/index");
const { createCloudLibraryService } = require("../../server/cloudLibrary/cloudLibraryService");
const { CONSENT_CATEGORIES } = require("../../server/cloudLibrary/cloudLibraryStore");
const { createMockCloudLibrary } = require("./mockCloudLibrary");

const { normalizeCase, buildImageDescriptor, resolveImagePath } = require("./corpusLoader");
const { buildExecutionId, EXECUTION_STATES } = require("./runStore");
const { evaluateEpisode } = require("./deterministicEvaluator");
const { runJudge } = require("./aiJudge");
const { createAiJudgeProvider, judgeIndependentDeployment } = require("./aiJudgeProvider");
const { generateReports } = require("./reportBuilder");

function modeToEnv(modes) {
  const generationMode = modes.generation === "real" ? "real" : "mock";
  const speechMode = modes.speech === "real" ? "azure" : "mock";
  const plannerMode = modes.planner === "ai" ? "ai" : "mock";
  return { generationMode, speechMode, plannerMode };
}

// Apply mode overrides to process.env for the lifetime of the run; return a
// restore function that puts previous values back.
function applyEnvOverrides(modes) {
  const { generationMode, speechMode, plannerMode } = modeToEnv(modes);
  const overrides = {
    GENERATION_MODE: generationMode,
    SPEECH_MODE: speechMode,
    EPISODE_PLANNER_MODE: plannerMode
  };
  const previous = {};
  for (const key of Object.keys(overrides)) {
    previous[key] = Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined;
    process.env[key] = overrides[key];
  }
  return function restore() {
    for (const key of Object.keys(previous)) {
      if (typeof previous[key] === "undefined") {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    }
  };
}

// The generation pipeline and cloud lifecycle are production code; only the
// remote is synthetic, and all local state belongs to this evaluation run.
function composeIsolatedServer(options) {
  const root = path.dirname(options.libraryRoot);
  const env = { ...(options.env || process.env), APP_MODE: "mock", ALLOW_MODE_OVERRIDES: "1",
    GENERATION_MODE: process.env.GENERATION_MODE, SPEECH_MODE: process.env.SPEECH_MODE,
    EPISODE_PLANNER_MODE: process.env.EPISODE_PLANNER_MODE,
    LIBRARY_ROOT: options.libraryRoot, ARTIFACT_ROOT: options.artifactRoot,
    PUBLICATION_ROOT: path.join(root, "publication"), STUDY_CONTEXT_PATH: path.join(root, "study.json"),
    CLOUD_LIBRARY_SPOOL_ROOT: path.join(root, "spool"), CLOUD_LIBRARY_CACHE_ROOT: path.join(root, "cache"),
    CLOUD_LIBRARY_CONSENT_PATH: path.join(root, "consent.json") };
  const artifactStore = createArtifactStore({ artifactRoot: options.artifactRoot, env });
  const libraryStore = createLibraryStore({ libraryRoot: options.libraryRoot });
  const remote = createMockCloudLibrary();
  const cloudLibraryService = createCloudLibraryService({ env, libraryStore, remote,
    spoolRoot: env.CLOUD_LIBRARY_SPOOL_ROOT, cacheRoot: env.CLOUD_LIBRARY_CACHE_ROOT,
    consentPath: env.CLOUD_LIBRARY_CONSENT_PATH });
  const server = createAppServer({ env, artifactStore, libraryStore, cloudLibraryRemote: remote, cloudLibraryService });

  return { server, artifactStore, libraryStore };
}

function httpRequest(port, method, route, body, accept, token) {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (typeof body === "string") {
      headers["Content-Type"] = "application/json";
    }
    if (accept) {
      headers.Accept = accept;
    }
    if (token) {
      headers.Origin = `http://127.0.0.1:${port}`;
      headers["X-Cloud-Library-Token"] = token;
    }
    const req = http.request({ host: "127.0.0.1", port, path: route, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    if (typeof body !== "undefined") {
      req.write(body);
    }
    req.end();
  });
}

// POST /api/generate-episode?streamProgress=1 and collect milestones + result.
function generateEpisodeStreaming(port, requestBody, token) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: "/api/generate-episode?streamProgress=1",
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}`, "X-Cloud-Library-Token": token }
    }, (res) => {
      let buffer = "";
      const milestones = [];
      let resultPayload = null;
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        buffer += chunk;
        let newlineIndex = buffer.indexOf("\n");
        while (newlineIndex >= 0) {
          const line = buffer.slice(0, newlineIndex).trim();
          buffer = buffer.slice(newlineIndex + 1);
          if (line) {
            try {
              const event = JSON.parse(line);
              if (event.type === "milestone") {
                milestones.push(event);
              } else if (event.type === "result") {
                resultPayload = event.payload;
              }
            } catch (_error) {
              // ignore malformed lines
            }
          }
          newlineIndex = buffer.indexOf("\n");
        }
      });
      res.on("end", () => resolve({ statusCode: res.statusCode, milestones, payload: resultPayload }));
    });
    req.on("error", reject);
    req.write(requestBody);
    req.end();
  });
}

// Build the live request body + image descriptors for a normalized case.
function buildRequestForCase(normalized, corpusDir) {
  const input = {};
  if (normalized.text && normalized.text.trim()) {
    input.text = normalized.text;
  }
  const descriptors = [];
  if (normalized.imagePaths.length > 0) {
    const images = [];
    for (const relativePath of normalized.imagePaths) {
      const absolutePath = resolveImagePath(corpusDir, relativePath);
      const descriptor = buildImageDescriptor(absolutePath);
      descriptors.push(descriptor);
      images.push({ mimeType: descriptor.mimeType, dataUrl: descriptor.dataUrl });
    }
    input.images = images;
  }
  const requestBody = {
    input,
    practiceFormat: normalized.practiceFormat,
    targetDurationSec: normalized.targetDurationSec
  };
  return { requestBody, descriptors };
}

// Build a request-summary that NEVER contains image data URLs (only metadata).
function buildRequestSummary(normalized, descriptors) {
  return {
    caseId: normalized.id,
    title: normalized.title,
    text: normalized.text,
    requestedPracticeFormat: normalized.practiceFormat,
    targetDurationSec: normalized.targetDurationSec,
    tags: normalized.tags,
    expectations: normalized.expectations,
    images: descriptors.map((descriptor) => ({
      name: descriptor.name,
      mimeType: descriptor.mimeType,
      byteLength: descriptor.byteLength,
      sha256: descriptor.sha256
    }))
  };
}

// Execute a single case repetition end to end.
async function executeOne(context, normalized, repetition) {
  const { port, token, runStore, corpusDir, modes, judgeProvider, learnerProfile, env } = context;
  const executionId = buildExecutionId(normalized.id, repetition);

  await runStore.writeExecutionStatus(executionId, {
    caseId: normalized.id,
    repetition,
    state: EXECUTION_STATES.RUNNING,
    judge: modes.judge
  });

  const { requestBody, descriptors } = buildRequestForCase(normalized, corpusDir);
  const requestSummary = buildRequestSummary(normalized, descriptors);
  await runStore.writeExecutionJson(executionId, "request-summary.json", requestSummary);

  // Copy source images into the (ignored) run directory for review.
  for (const descriptor of descriptors) {
    const buffer = fs.readFileSync(descriptor.absolutePath);
    await runStore.writeExecutionFile(executionId, path.join("source-images", descriptor.name), buffer);
  }

  const startedAt = Date.now();
  let generation;
  let transportError = null;
  try {
    generation = await generateEpisodeStreaming(port, JSON.stringify(requestBody), token);
  } catch (error) {
    transportError = error;
  }
  const elapsedGenerationMs = Date.now() - startedAt;

  // Transport/HTTP failure (no response received). Still produce a deterministic
  // result so the execution is recorded as a genuine FAIL, never "missing".
  if (transportError) {
    const failureResponse = {
      status: "error",
      retryable: false,
      errorCodes: ["GENERATION_REQUEST_FAILED"],
      userMessage: "Episode generation request failed before a response was received.",
      orchestrationStage: null
    };
    await runStore.writeExecutionJson(executionId, "response.json", failureResponse);
    const deterministic = evaluateEpisode({
      response: failureResponse,
      errorCodes: failureResponse.errorCodes,
      orchestrationStage: null,
      expectations: normalized.expectations,
      targetDurationSec: normalized.targetDurationSec,
      generationMode: modes.generation,
      audioByteLength: 0,
      scriptText: ""
    });
    await runStore.writeExecutionJson(executionId, "deterministic-evaluation.json", deterministic);
    await runStore.writeExecutionStatus(executionId, {
      caseId: normalized.id,
      repetition,
      state: EXECUTION_STATES.FAILED,
      deterministicStatus: deterministic.status,
      orchestrationStage: null,
      errorCodes: failureResponse.errorCodes,
      judge: modes.judge
    });
    return { executionId, state: EXECUTION_STATES.FAILED };
  }

  const payload = generation.payload || {};
  await runStore.writeExecutionJson(executionId, "response.json", payload);
  await runStore.writeExecutionJson(executionId, "progress.json", { milestones: generation.milestones });

  // Generation failure (planner / adaptation / generation / artifact stage).
  // Every failed generation receives a deterministic FAIL result with a hard
  // `generation_succeeded` failure and the remaining content checks skipped.
  // We never return before the deterministic result is written.
  if (payload.status !== "ok") {
    const errorCodes = Array.isArray(payload.errorCodes) && payload.errorCodes.length
      ? payload.errorCodes
      : ["GENERATION_FAILED"];
    const orchestrationStage = typeof payload.orchestrationStage === "string" ? payload.orchestrationStage : null;
    const deterministic = evaluateEpisode({
      response: payload,
      errorCodes,
      orchestrationStage,
      expectations: normalized.expectations,
      targetDurationSec: normalized.targetDurationSec,
      generationMode: modes.generation,
      audioByteLength: 0,
      scriptText: ""
    });
    await runStore.writeExecutionJson(executionId, "deterministic-evaluation.json", deterministic);
    await runStore.writeExecutionStatus(executionId, {
      caseId: normalized.id,
      repetition,
      state: EXECUTION_STATES.FAILED,
      deterministicStatus: deterministic.status,
      orchestrationStage,
      errorCodes,
      judge: modes.judge
    });
    return { executionId, state: EXECUTION_STATES.FAILED };
  }

  // Commit the staged episode through the cloud worker's normal retry route,
  // then read back the verified package through the same API as the desktop.
  let audioBuffer = null;
  let scriptText = "";
  let savedLibraryResponse = null;
  try {
    if (!String(payload.lessonId || "").startsWith("cloud-")) throw new Error("Missing cloud episode ID.");
    const statusRes = await httpRequest(port, "GET", "/api/cloud-library/status");
    if (statusRes.statusCode !== 200) throw new Error("Cloud status unavailable.");
    const status = JSON.parse(statusRes.body.toString("utf8"));
    const operation = status.pendingOperations.find(item => item.episodeId === payload.lessonId.slice(6));
    if (!operation) throw new Error("Cloud operation missing.");
    if (operation.state !== "committed") {
      const retry = await httpRequest(port, "POST", "/api/cloud-library/operations/retry",
        JSON.stringify({ operationId: operation.operationId }), null, token);
      if (retry.statusCode !== 200) throw new Error("Cloud operation did not commit.");
    }
    const episodeRes = await httpRequest(port, "GET", `/api/library/lessons/${encodeURIComponent(payload.lessonId)}`);
    if (episodeRes.statusCode !== 200) throw new Error("Cloud episode readback failed.");
    savedLibraryResponse = JSON.parse(episodeRes.body.toString("utf8"));
    audioBuffer = Buffer.from(savedLibraryResponse.audio.base64, "base64");
    scriptText = savedLibraryResponse.scriptText;
  } catch (error) {
    console.error(`Evaluation cloud readback failed: ${error.message}`);
  }
  if (audioBuffer) {
    await runStore.writeExecutionFile(executionId, "audio.mp3", audioBuffer);
  }
  await runStore.writeExecutionFile(executionId, "script.txt", Buffer.from(scriptText, "utf8"));

  if (savedLibraryResponse) {
    // Do not persist the full audio base64 twice; keep a playable-marker copy.
    const slim = { ...savedLibraryResponse };
    if (slim.audio && typeof slim.audio === "object") {
      slim.audio = {
        contentType: slim.audio.contentType,
        byteLength: slim.audio.byteLength,
        base64: typeof slim.audio.base64 === "string" && slim.audio.base64.length > 0 ? "[present]" : ""
      };
    }
    await runStore.writeExecutionJson(executionId, "saved-library-response.json", slim);
  }

  const audioByteLength = audioBuffer ? audioBuffer.length : 0;
  const deterministic = evaluateEpisode({
    response: payload,
    savedLibraryResponse,
    expectations: normalized.expectations,
    targetDurationSec: normalized.targetDurationSec,
    generationMode: modes.generation,
    audioByteLength,
    scriptText,
    elapsedGenerationMs
  });
  await runStore.writeExecutionJson(executionId, "deterministic-evaluation.json", deterministic);

  let finalState = EXECUTION_STATES.EVALUATED;

  if (modes.judge === "ai" && judgeProvider) {
    const judgeImages = descriptors.map((descriptor) => descriptor.dataUrl);
    const judgeResult = await runJudge({
      provider: judgeProvider,
      input: {
        learnerProfile,
        originalInputText: normalized.text,
        requestedFormat: deterministic.metrics.requestedFormat,
        selectedFormat: deterministic.metrics.selectedFormat,
        targetDurationSec: normalized.targetDurationSec,
        educationalContent: payload.generationResult ? payload.generationResult.episode : null,
        script: scriptText,
        images: judgeImages,
        structuralMetrics: {
          actualDurationSec: deterministic.metrics.actualDurationSec,
          durationRatio: deterministic.metrics.durationRatio,
          sectionCount: deterministic.metrics.sectionCount,
          playbackInstanceCount: deterministic.metrics.playbackInstanceCount
        }
      }
    });
    if (judgeResult.ok) {
      await runStore.writeExecutionJson(executionId, "ai-review.json", {
        ok: true,
        judgeIndependentDeployment: judgeIndependentDeployment(env),
        review: judgeResult.review
      });
    } else {
      finalState = EXECUTION_STATES.JUDGE_FAILED;
      await runStore.writeExecutionJson(executionId, "ai-review.json", {
        ok: false,
        errorCode: judgeResult.errorCode,
        message: judgeResult.message,
        ...(Array.isArray(judgeResult.validationErrors) ? { validationErrors: judgeResult.validationErrors } : {}),
        ...(judgeResult.diagnostics ? { diagnostics: judgeResult.diagnostics } : {})
      });
    }
  }

  await runStore.writeExecutionStatus(executionId, {
    caseId: normalized.id,
    repetition,
    state: finalState,
    lessonId: payload.lessonId || "",
    deterministicStatus: deterministic.status,
    orchestrationStage: null,
    errorCodes: [],
    judge: modes.judge
  });

  return { executionId, state: finalState };
}

// Build the ordered list of (case, repetition) executions for enabled cases.
function buildExecutionPlan(corpus, selectedCases) {
  const executions = [];
  for (const testCase of selectedCases) {
    const normalized = normalizeCase(corpus, testCase);
    if (!normalized.enabled) {
      continue;
    }
    for (let repetition = 1; repetition <= normalized.repetitions; repetition += 1) {
      executions.push({ normalized, repetition });
    }
  }
  return executions;
}

// Run the full evaluation. `options.shouldStop()` lets the CLI request a clean,
// resumable interruption (Ctrl+C): no new executions are scheduled.
async function runEvaluation(options) {
  const cfg = options && typeof options === "object" ? options : {};
  const runStore = cfg.runStore;
  const corpus = cfg.corpus;
  const corpusDir = cfg.corpusDir;
  const modes = cfg.modes;
  const env = cfg.env || process.env;
  const concurrency = Math.min(Math.max(Number(cfg.concurrency) || 1, 1), 3);
  const retries = Math.min(Math.max(Number(cfg.retries) || 0, 0), 1);
  const resume = Boolean(cfg.resume);
  const shouldStop = typeof cfg.shouldStop === "function" ? cfg.shouldStop : () => false;
  const learnerProfile = corpus.learnerProfile || {};

  await runStore.ensureRunDir();

  const restoreEnv = applyEnvOverrides(modes);

  const composeServer = typeof cfg.composeServer === "function" ? cfg.composeServer : composeIsolatedServer;
  let composed;
  try {
    composed = composeServer({
      env,
      artifactRoot: path.join(runStore.runDir, "artifact-store"),
      libraryRoot: path.join(runStore.runDir, "library-store")
    });
  } catch (error) {
    restoreEnv();
    throw error;
  }
  const server = composed.server;
  let context;
  let interrupted = false;
  let queue = [];

  const worker = async () => {
    while (queue.length > 0) {
      if (shouldStop()) {
        interrupted = true;
        return;
      }
      const item = queue.shift();
      if (!item) {
        return;
      }
      const executionId = buildExecutionId(item.normalized.id, item.repetition);

      if (resume) {
        const existing = await runStore.readExecutionStatus(executionId);
        if (runStore.isCompleted(existing)) {
          continue;
        }
      }

      let attempt = 0;
      let result = null;
      while (attempt <= retries) {
        result = await executeOne(context, item.normalized, item.repetition);
        if (result.state !== EXECUTION_STATES.FAILED) {
          break;
        }
        attempt += 1;
      }
    }
  };

  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => { server.removeListener("error", reject); resolve(); });
    });
    const port = server.address().port;
    const statusResponse = await httpRequest(port, "GET", "/api/cloud-library/status");
    if (statusResponse.statusCode !== 200) throw new Error("Evaluation cloud status unavailable.");
    const token = JSON.parse(statusResponse.body.toString("utf8")).token;
    if (!token) throw new Error("Evaluation cloud token missing.");
    const consent = await httpRequest(port, "POST", "/api/cloud-library/consent",
      JSON.stringify({ accepted: true, categories: CONSENT_CATEGORIES }), null, token);
    if (consent.statusCode !== 200) throw new Error("Evaluation cloud consent failed.");
    let judgeProvider = null;
    if (modes.judge === "ai") {
      judgeProvider = typeof cfg.judgeProviderFactory === "function"
        ? cfg.judgeProviderFactory({ env })
        : createAiJudgeProvider({ env });
    }
    context = { port, token, runStore, corpusDir, modes, judgeProvider, learnerProfile, env };
    queue = buildExecutionPlan(corpus, cfg.selectedCases || corpus.cases).slice();
    const workers = [];
    for (let i = 0; i < concurrency; i += 1) {
      workers.push(worker());
    }
    await Promise.all(workers);

    if (shouldStop()) {
      interrupted = true;
    }
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    restoreEnv();
  }

  // Mark any never-finished executions as interrupted (resumable).
  if (interrupted) {
    for (const item of queue) {
      const executionId = buildExecutionId(item.normalized.id, item.repetition);
      const existing = await runStore.readExecutionStatus(executionId);
      if (!runStore.isCompleted(existing)) {
        await runStore.writeExecutionStatus(executionId, {
          caseId: item.normalized.id,
          repetition: item.repetition,
          state: EXECUTION_STATES.INTERRUPTED,
          judge: modes.judge
        });
      }
    }
  }

  const manifest = await runStore.readManifest();
  await runStore.writeManifest({
    ...(manifest || {}),
    status: interrupted ? "interrupted" : "completed",
    interrupted
  });

  const reports = await generateReports(runStore);
  return { interrupted, reports };
}

module.exports = {
  modeToEnv,
  applyEnvOverrides,
  composeIsolatedServer,
  buildRequestForCase,
  buildRequestSummary,
  buildExecutionPlan,
  runEvaluation
};
