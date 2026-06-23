"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");

const RUN_MANIFEST_SCHEMA_VERSION = "episode_evaluation_run_v1";

const EXECUTION_STATES = Object.freeze({
  PENDING: "pending",
  RUNNING: "running",
  GENERATED: "generated",
  EVALUATED: "evaluated",
  JUDGE_FAILED: "judge_failed",
  FAILED: "failed",
  SKIPPED: "skipped",
  INTERRUPTED: "interrupted"
});

const TERMINAL_COMPLETED_STATES = new Set([
  EXECUTION_STATES.EVALUATED,
  EXECUTION_STATES.JUDGE_FAILED,
  EXECUTION_STATES.FAILED,
  EXECUTION_STATES.SKIPPED
]);

function defaultRunsRoot() {
  return path.join(__dirname, "..", "runs");
}

// Build a deterministic execution id: <case-id>__rNN (1-based, zero-padded).
function buildExecutionId(caseId, repetition) {
  const padded = String(repetition).padStart(2, "0");
  return `${caseId}__r${padded}`;
}

function sha256OfFile(filePath) {
  const buffer = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function tryGetGitCommitSha(repoRoot) {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "ignore"]
    }).toString("utf8").trim();
  } catch (_error) {
    return null;
  }
}

// Atomic JSON write: write to a temp file, then rename over the target. An
// interruption cannot leave a half-written JSON file at the destination path.
async function writeJsonAtomic(targetPath, value) {
  await fsp.mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  await fsp.writeFile(tmpPath, serialized, "utf8");
  await fsp.rename(tmpPath, targetPath);
}

function writeJsonAtomicSync(targetPath, value) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  fs.writeFileSync(tmpPath, serialized, "utf8");
  fs.renameSync(tmpPath, targetPath);
}

async function readJsonIfExists(filePath) {
  try {
    const raw = await fsp.readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch (_error) {
    return null;
  }
}

// A run store manages a single run directory:
//   <runsRoot>/<runId>/
//     manifest.json
//     summary.json / summary.csv / report.html
//     human-review.json
//     executions/<execution-id>/
//       status.json, request-summary.json, response.json, progress.json,
//       script.txt, audio.mp3, deterministic-evaluation.json, ai-review.json,
//       source-images/*
function createRunStore(options) {
  const cfg = options && typeof options === "object" ? options : {};
  const runsRoot = path.resolve(cfg.runsRoot || defaultRunsRoot());
  const runId = String(cfg.runId || "").trim();
  if (!runId || !/^[A-Za-z0-9_.-]+$/.test(runId)) {
    throw new Error("runStore requires a safe runId.");
  }
  const runDir = path.join(runsRoot, runId);
  const executionsDir = path.join(runDir, "executions");

  function executionDir(executionId) {
    return path.join(executionsDir, executionId);
  }

  async function ensureRunDir() {
    await fsp.mkdir(executionsDir, { recursive: true });
  }

  async function readManifest() {
    return readJsonIfExists(path.join(runDir, "manifest.json"));
  }

  async function writeManifest(manifest) {
    const next = {
      ...manifest,
      schemaVersion: RUN_MANIFEST_SCHEMA_VERSION,
      runId,
      updatedAt: new Date().toISOString()
    };
    await writeJsonAtomic(path.join(runDir, "manifest.json"), next);
    return next;
  }

  async function readExecutionStatus(executionId) {
    return readJsonIfExists(path.join(executionDir(executionId), "status.json"));
  }

  async function writeExecutionStatus(executionId, status) {
    const next = {
      executionId,
      ...status,
      updatedAt: new Date().toISOString()
    };
    await writeJsonAtomic(path.join(executionDir(executionId), "status.json"), next);
    return next;
  }

  function writeExecutionStatusSync(executionId, status) {
    const next = {
      executionId,
      ...status,
      updatedAt: new Date().toISOString()
    };
    writeJsonAtomicSync(path.join(executionDir(executionId), "status.json"), next);
    return next;
  }

  async function writeExecutionJson(executionId, fileName, value) {
    await writeJsonAtomic(path.join(executionDir(executionId), fileName), value);
  }

  async function readExecutionJson(executionId, fileName) {
    return readJsonIfExists(path.join(executionDir(executionId), fileName));
  }

  async function writeExecutionFile(executionId, fileName, data) {
    const targetPath = path.join(executionDir(executionId), fileName);
    await fsp.mkdir(path.dirname(targetPath), { recursive: true });
    await fsp.writeFile(targetPath, data);
  }

  async function listExecutionIds() {
    try {
      const entries = await fsp.readdir(executionsDir, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch (_error) {
      return [];
    }
  }

  function isCompleted(status) {
    return Boolean(status && TERMINAL_COMPLETED_STATES.has(status.state));
  }

  function runDirExists() {
    return fs.existsSync(runDir);
  }

  // Safely delete THIS run's directory. The deletion target is verified to be
  // strictly contained within the runs root; deleting the runs root itself or
  // any path outside it (e.g. via a ".." runId) is refused. Used by --force.
  async function removeRunDir() {
    const resolvedRoot = path.resolve(runsRoot);
    const resolvedRunDir = path.resolve(runDir);
    const rel = path.relative(resolvedRoot, resolvedRunDir);
    const contained = rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
    if (!contained) {
      throw new Error(`Refusing to delete a run directory outside the runs root: ${resolvedRunDir}`);
    }
    await fsp.rm(runDir, { recursive: true, force: true });
  }

  return {
    runId,
    runDir,
    executionsDir,
    executionDir,
    ensureRunDir,
    readManifest,
    writeManifest,
    readExecutionStatus,
    writeExecutionStatus,
    writeExecutionStatusSync,
    writeExecutionJson,
    readExecutionJson,
    writeExecutionFile,
    listExecutionIds,
    isCompleted,
    runDirExists,
    removeRunDir
  };
}

module.exports = {
  RUN_MANIFEST_SCHEMA_VERSION,
  EXECUTION_STATES,
  TERMINAL_COMPLETED_STATES,
  createRunStore,
  buildExecutionId,
  writeJsonAtomic,
  writeJsonAtomicSync,
  sha256OfFile,
  tryGetGitCommitSha,
  defaultRunsRoot
};
