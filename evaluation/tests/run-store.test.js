"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  createRunStore,
  buildExecutionId,
  writeJsonAtomicSync,
  EXECUTION_STATES
} = require("../src/runStore");

function tempRunsRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "runstore-test-"));
}

test("buildExecutionId is stable and zero-padded", () => {
  assert.equal(buildExecutionId("auto-toii", 1), "auto-toii__r01");
  assert.equal(buildExecutionId("auto-toii", 12), "auto-toii__r12");
  // Same inputs always produce the same id (resume relies on this).
  assert.equal(buildExecutionId("case", 3), buildExecutionId("case", 3));
});

test("run store rejects unsafe run ids", () => {
  assert.throws(() => createRunStore({ runsRoot: tempRunsRoot(), runId: "../escape" }));
  assert.throws(() => createRunStore({ runsRoot: tempRunsRoot(), runId: "" }));
});

test("execution status round-trips through disk", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "run-a" });
  await runStore.ensureRunDir();
  const executionId = buildExecutionId("case", 1);
  await runStore.writeExecutionStatus(executionId, { caseId: "case", repetition: 1, state: EXECUTION_STATES.EVALUATED });
  const status = await runStore.readExecutionStatus(executionId);
  assert.equal(status.state, EXECUTION_STATES.EVALUATED);
  assert.equal(status.caseId, "case");
  assert.ok(status.updatedAt);
});

test("isCompleted reflects terminal states for resume", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "run-b" });
  assert.equal(runStore.isCompleted({ state: EXECUTION_STATES.EVALUATED }), true);
  assert.equal(runStore.isCompleted({ state: EXECUTION_STATES.FAILED }), true);
  assert.equal(runStore.isCompleted({ state: EXECUTION_STATES.RUNNING }), false);
  assert.equal(runStore.isCompleted({ state: EXECUTION_STATES.INTERRUPTED }), false);
  assert.equal(runStore.isCompleted(null), false);
});

test("resume skips completed executions but keeps unfinished ones", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "run-c" });
  await runStore.ensureRunDir();
  await runStore.writeExecutionStatus(buildExecutionId("done", 1), { state: EXECUTION_STATES.EVALUATED });
  await runStore.writeExecutionStatus(buildExecutionId("partial", 1), { state: EXECUTION_STATES.INTERRUPTED });

  const completed = await runStore.readExecutionStatus(buildExecutionId("done", 1));
  const partial = await runStore.readExecutionStatus(buildExecutionId("partial", 1));
  assert.equal(runStore.isCompleted(completed), true);
  assert.equal(runStore.isCompleted(partial), false);
});

test("writeJsonAtomicSync never leaves a temp file behind", () => {
  const dir = tempRunsRoot();
  const target = path.join(dir, "nested", "value.json");
  writeJsonAtomicSync(target, { a: 1 });
  assert.deepEqual(JSON.parse(fs.readFileSync(target, "utf8")), { a: 1 });
  const leftovers = fs.readdirSync(path.dirname(target)).filter((n) => n.includes(".tmp-"));
  assert.equal(leftovers.length, 0);
});

test("manifest write injects schema version and run id", async () => {
  const runStore = createRunStore({ runsRoot: tempRunsRoot(), runId: "run-d" });
  await runStore.ensureRunDir();
  await runStore.writeManifest({ status: "running" });
  const manifest = await runStore.readManifest();
  assert.equal(manifest.runId, "run-d");
  assert.equal(manifest.schemaVersion, "episode_evaluation_run_v1");
  assert.equal(manifest.status, "running");
});

test("runDirExists and removeRunDir delete only the contained run directory", async () => {
  const runsRoot = tempRunsRoot();
  const runStore = createRunStore({ runsRoot, runId: "run-force" });
  assert.equal(runStore.runDirExists(), false);
  await runStore.ensureRunDir();
  await runStore.writeExecutionStatus(buildExecutionId("case", 1), { state: EXECUTION_STATES.EVALUATED });
  assert.equal(runStore.runDirExists(), true);

  // A sibling run directory must be untouched by the deletion.
  const sibling = createRunStore({ runsRoot, runId: "run-keep" });
  await sibling.ensureRunDir();

  await runStore.removeRunDir();
  assert.equal(runStore.runDirExists(), false);
  assert.equal(fs.existsSync(runsRoot), true, "runs root must remain");
  assert.equal(sibling.runDirExists(), true, "sibling run must remain");
});

