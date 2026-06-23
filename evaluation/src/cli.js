"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { loadEnvironment } = require("../../server/config/environment");
const { loadCorpus, normalizeCase } = require("./corpusLoader");
const {
  createRunStore,
  buildExecutionId,
  defaultRunsRoot,
  sha256OfFile,
  tryGetGitCommitSha
} = require("./runStore");
const { runEvaluation, modeToEnv } = require("./evaluationRunner");
const { generateReports } = require("./reportBuilder");
const { recheckRun } = require("./recheck");
const { planRejudgeTargets, rejudgeRun, loadLearnerProfile } = require("./rejudge");
const { createReviewServer, REVIEW_HOST } = require("./reviewServer");
const { runComparison } = require("./compareRuns");
const { judgeIndependentDeployment, createAiJudgeProvider } = require("./aiJudgeProvider");

const REPO_ROOT = path.join(__dirname, "..", "..");
const DEFAULT_CORPUS = path.join(__dirname, "..", "corpus", "phase6-baseline.json");

const REPEATABLE_FLAGS = new Set(["--case", "--tag"]);
const VALUE_FLAGS = new Set([
  "--corpus", "--run-id", "--case", "--tag", "--max-cases",
  "--planner", "--generation", "--speech", "--judge",
  "--concurrency", "--retries", "--baseline", "--candidate", "--run", "--port"
]);
const BOOLEAN_FLAGS = new Set(["--resume", "--force", "--allow-paid-calls", "--dry-run"]);

function parseArgs(argv) {
  const options = { cases: [], tags: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (BOOLEAN_FLAGS.has(token)) {
      options[token.slice(2).replace(/-([a-z])/g, (_m, c) => c.toUpperCase())] = true;
      continue;
    }
    if (VALUE_FLAGS.has(token)) {
      const value = argv[i + 1];
      i += 1;
      if (token === "--case") {
        options.cases.push(value);
      } else if (token === "--tag") {
        options.tags.push(value);
      } else {
        const key = token.slice(2).replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
        options[key] = value;
      }
      continue;
    }
  }
  return options;
}

function resolveModes(options) {
  const oneOf = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
  return {
    planner: oneOf(options.planner, ["mock", "ai"], "mock"),
    generation: oneOf(options.generation, ["mock", "real"], "mock"),
    speech: oneOf(options.speech, ["mock", "real"], "mock"),
    judge: oneOf(options.judge, ["off", "ai"], "off")
  };
}

// A run is "paid" when any selected mode contacts an external paid provider.
function isPaid(modes) {
  return modes.planner === "ai"
    || modes.generation === "real"
    || modes.speech === "real"
    || modes.judge === "ai";
}

function generateRunId() {
  const now = new Date();
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
  return `run-${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}

function selectCases(corpus, options) {
  const cases = Array.isArray(corpus.cases) ? corpus.cases : [];
  let selected = cases.filter((testCase) => testCase.enabled !== false);

  if (options.cases.length > 0) {
    const wanted = new Set(options.cases);
    selected = selected.filter((testCase) => wanted.has(testCase.id));
  }
  if (options.tags.length > 0) {
    const wanted = new Set(options.tags);
    selected = selected.filter((testCase) => (testCase.tags || []).some((tag) => wanted.has(tag)));
  }
  const maxCases = Number(options.maxCases);
  if (Number.isFinite(maxCases) && maxCases > 0) {
    selected = selected.slice(0, maxCases);
  }
  return selected;
}

function computeCounts(corpus, selectedCases, modes) {
  let enabledCaseCount = 0;
  let totalGenerationCalls = 0;
  const inputModeCounts = { text_only: 0, image_only: 0, text_plus_image: 0 };
  const byRequestedFormat = {};
  let imageBearingCases = 0;
  let totalSourceImages = 0;
  for (const testCase of selectedCases) {
    const normalized = normalizeCase(corpus, testCase);
    enabledCaseCount += 1;
    totalGenerationCalls += normalized.repetitions;

    const hasText = typeof normalized.text === "string" && normalized.text.trim().length > 0;
    const hasImages = Array.isArray(normalized.imagePaths) && normalized.imagePaths.length > 0;
    const inputMode = hasText && hasImages
      ? "text_plus_image"
      : (hasImages ? "image_only" : "text_only");
    inputModeCounts[inputMode] += 1;
    if (hasImages) {
      imageBearingCases += 1;
      totalSourceImages += normalized.imagePaths.length;
    }

    const requestedFormat = normalized.practiceFormat || "unknown";
    byRequestedFormat[requestedFormat] = (byRequestedFormat[requestedFormat] || 0) + 1;
  }
  const totalJudgeCalls = modes.judge === "ai" ? totalGenerationCalls : 0;
  return {
    enabledCaseCount,
    totalGenerationCalls,
    totalJudgeCalls,
    inputModeCounts,
    byRequestedFormat,
    imageBearingCases,
    totalSourceImages
  };
}

// Build the run plan without performing any external calls.
function buildPlan(options, env) {
  const corpusPath = options.corpus ? path.resolve(options.corpus) : DEFAULT_CORPUS;
  const loaded = loadCorpus(corpusPath);
  if (!loaded.ok) {
    return { ok: false, errors: loaded.errors };
  }
  const modes = resolveModes(options);
  const selectedCases = selectCases(loaded.corpus, options);
  const counts = computeCounts(loaded.corpus, selectedCases, modes);
  const runId = (options.runId && /^[A-Za-z0-9_.-]+$/.test(options.runId)) ? options.runId : generateRunId();
  const runsRoot = defaultRunsRoot();
  const runDir = path.join(runsRoot, runId);
  const sameDeployment = !judgeIndependentDeployment(env);

  // Disabled cases (with reasons) so dry-run can explain why coverage is reduced.
  const disabledCases = (Array.isArray(loaded.corpus.cases) ? loaded.corpus.cases : [])
    .map((testCase) => normalizeCase(loaded.corpus, testCase))
    .filter((normalized) => !normalized.enabled)
    .map((normalized) => ({
      id: normalized.id,
      title: normalized.title,
      reason: normalized.disabledReason || "Disabled (no reason provided)."
    }));

  return {
    ok: true,
    corpusPath,
    corpus: loaded.corpus,
    corpusDir: loaded.corpusDir,
    selectedCases,
    disabledCases,
    modes,
    counts,
    runId,
    runsRoot,
    runDir,
    paid: isPaid(modes),
    judgeSharesGenerationDeployment: modes.judge === "ai" ? sameDeployment : null,
    concurrency: Math.min(Math.max(Number(options.concurrency) || 1, 1), 3),
    retries: Math.min(Math.max(Number(options.retries) || 0, 0), 1)
  };
}

function printPlan(plan, options) {
  const lines = [];
  lines.push("Episode evaluation plan");
  lines.push(`  corpus:                 ${plan.corpusPath}`);
  lines.push(`  enabled cases:          ${plan.counts.enabledCaseCount}`);
  lines.push(`    text-only:            ${plan.counts.inputModeCounts.text_only}`);
  lines.push(`    image-only:           ${plan.counts.inputModeCounts.image_only}`);
  lines.push(`    text-plus-image:      ${plan.counts.inputModeCounts.text_plus_image}`);
  lines.push(`    image-bearing cases:  ${plan.counts.imageBearingCases}`);
  lines.push(`  source images to load:  ${plan.counts.totalSourceImages}`);
  lines.push("  enabled by requested practice format:");
  for (const format of Object.keys(plan.counts.byRequestedFormat).sort()) {
    lines.push(`    - ${format}: ${plan.counts.byRequestedFormat[format]}`);
  }
  lines.push(`  generation calls:       ${plan.counts.totalGenerationCalls} (including repetitions)`);
  lines.push(`  AI judge calls:         ${plan.counts.totalJudgeCalls}`);
  lines.push(`  modes:                  planner=${plan.modes.planner} generation=${plan.modes.generation} speech=${plan.modes.speech} judge=${plan.modes.judge}`);
  lines.push(`  concurrency:            ${plan.concurrency}`);
  lines.push(`  retries:                ${plan.retries}`);
  lines.push(`  run directory:          ${plan.runDir}`);
  if (plan.modes.judge === "ai") {
    lines.push(`  judge == generation deployment: ${plan.judgeSharesGenerationDeployment ? "yes (not independent)" : "no"}`);
  }
  if (Array.isArray(plan.disabledCases) && plan.disabledCases.length > 0) {
    lines.push(`  disabled cases:         ${plan.disabledCases.length} (excluded from this run)`);
    for (const disabled of plan.disabledCases) {
      lines.push(`    - ${disabled.id}: ${disabled.reason}`);
    }
  }
  if (plan.paid) {
    lines.push("  WARNING: this configuration will make PAID external provider calls.");
    if (!options.allowPaidCalls) {
      lines.push("           Pass --allow-paid-calls to proceed.");
    }
  } else {
    lines.push("  All modes are mock/off: no external or paid calls will be made.");
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

function commandDryRun(options, env) {
  const plan = buildPlan(options, env);
  if (!plan.ok) {
    process.stderr.write(`Corpus validation failed:\n  ${plan.errors.join("\n  ")}\n`);
    return { ok: false, exitCode: 1, plan };
  }
  printPlan(plan, options);
  process.stdout.write("Dry-run only: corpus and enabled image files validated; no server started; no external calls made.\n");
  return { ok: true, exitCode: 0, plan };
}

async function commandRun(options, env, deps) {
  const plan = buildPlan(options, env);
  if (!plan.ok) {
    process.stderr.write(`Corpus validation failed:\n  ${plan.errors.join("\n  ")}\n`);
    return { ok: false, exitCode: 1, refusedPaid: false, plan };
  }

  printPlan(plan, options);

  if (plan.paid && !options.allowPaidCalls) {
    process.stderr.write("Refusing to start: paid modes selected without --allow-paid-calls.\n");
    return { ok: false, exitCode: 2, refusedPaid: true, plan };
  }

  if (options.dryRun) {
    process.stdout.write("Dry-run requested: not executing.\n");
    return { ok: true, exitCode: 0, refusedPaid: false, plan, dryRun: true };
  }

  const runStore = createRunStore({ runsRoot: plan.runsRoot, runId: plan.runId });

  // Run-directory collision handling:
  //   - neither --resume nor --force: refuse (never silently overwrite).
  //   - --resume: keep the existing directory; completed executions/reviews are
  //     preserved by runEvaluation's resume logic.
  //   - --force: safely delete and recreate ONLY this run's directory (the
  //     deletion is contained within evaluation/runs).
  if (runStore.runDirExists()) {
    if (options.force && !options.resume) {
      await runStore.removeRunDir();
      process.stdout.write(`--force: removed existing run directory ${runStore.runDir}\n`);
    } else if (!options.resume) {
      process.stderr.write(
        `Run directory already exists: ${runStore.runDir}\n` +
        "Pass --resume to continue it, or --force to delete and recreate it.\n"
      );
      return { ok: false, exitCode: 2, refusedExisting: true, plan };
    }
  }

  await runStore.ensureRunDir();

  await runStore.writeManifest({
    runId: plan.runId,
    createdAt: new Date().toISOString(),
    gitCommitSha: tryGetGitCommitSha(REPO_ROOT),
    corpusFile: plan.corpusPath,
    corpusSha256: sha256OfFile(plan.corpusPath),
    modes: plan.modes,
    plannerEnv: modeToEnv(plan.modes),
    judgeIndependentDeployment: plan.modes.judge === "ai" ? !plan.judgeSharesGenerationDeployment : null,
    caseCounts: plan.counts,
    status: "running",
    interrupted: false
  });

  let stopRequested = false;
  const onSigint = () => {
    if (!stopRequested) {
      stopRequested = true;
      process.stdout.write("\nInterrupt received: finishing in-flight work, then stopping (resumable).\n");
    }
  };
  process.on("SIGINT", onSigint);

  try {
    const result = await runEvaluation({
      runStore,
      corpus: plan.corpus,
      corpusDir: plan.corpusDir,
      modes: plan.modes,
      selectedCases: plan.selectedCases,
      env,
      concurrency: plan.concurrency,
      retries: plan.retries,
      resume: Boolean(options.resume),
      shouldStop: () => stopRequested,
      judgeProviderFactory: deps && deps.judgeProviderFactory,
      composeServer: deps && deps.composeServer
    });
    process.stdout.write(`Run ${result.interrupted ? "interrupted" : "complete"}. Reports written to ${runStore.runDir}\n`);
    return { ok: true, exitCode: result.interrupted ? 0 : 0, plan, runStore, result };
  } finally {
    process.removeListener("SIGINT", onSigint);
  }
}

function resolveRunId(runsRoot, requested) {
  if (requested && requested !== "latest") {
    return requested;
  }
  let entries = [];
  try {
    entries = fs.readdirSync(runsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({ name: entry.name, mtime: fs.statSync(path.join(runsRoot, entry.name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
  } catch (_error) {
    entries = [];
  }
  return entries.length > 0 ? entries[0].name : null;
}

async function commandReport(options) {
  const runsRoot = defaultRunsRoot();
  const runId = resolveRunId(runsRoot, options.run);
  if (!runId) {
    process.stderr.write("No run found to report.\n");
    return { ok: false, exitCode: 1 };
  }
  const runStore = createRunStore({ runsRoot, runId });
  await generateReports(runStore);
  process.stdout.write(`Reports regenerated for ${runId} at ${runStore.runDir}\n`);
  return { ok: true, exitCode: 0, runId };
}

// Offline recheck: recompute deterministic evaluations for a stored run and
// regenerate reports. Performs NO generation and makes NO external calls. Used
// to correct an already-paid run without regeneration.
async function commandRecheck(options) {
  const runsRoot = defaultRunsRoot();
  const runId = resolveRunId(runsRoot, options.run);
  if (!runId) {
    process.stderr.write("No run found to recheck.\n");
    return { ok: false, exitCode: 1 };
  }
  const runStore = createRunStore({ runsRoot, runId });
  if (!runStore.runDirExists()) {
    process.stderr.write(`Run directory not found: ${runStore.runDir}\n`);
    return { ok: false, exitCode: 1 };
  }
  const result = await recheckRun(runStore);
  process.stdout.write(
    `Rechecked ${result.executionCount} execution(s) for ${runId} (no generation, no external calls).\n` +
    `Reports regenerated at ${runStore.runDir}\n`
  );
  return { ok: true, exitCode: 0, runId, result };
}

// Offline rejudge: re-run the AI judge over the SUCCESSFULLY generated episodes
// of a stored run, reading stored outputs only. Performs NO generation and makes
// NO speech calls; it never starts a production generation server. AI judging is
// a paid call, so it is guarded by --allow-paid-calls. Because invoking rejudge
// is an explicit request for AI reviews, by default AI status "missing",
// "failed", and "off" executions are all processed (executions generated with
// the judge off receive new AI reviews); --force also re-runs "ok" ones.
// Repeated --case <corpusCaseId> flags narrow rejudging to specific corpus cases
// (matched against status.json caseId), leaving unrelated executions untouched.
async function commandRejudge(options, env, deps) {
  const dependencies = deps || {};
  const runsRoot = defaultRunsRoot();
  const runId = resolveRunId(runsRoot, options.run);
  if (!runId) {
    process.stderr.write("No run found to rejudge.\n");
    return { ok: false, exitCode: 1 };
  }
  const runStore = createRunStore({ runsRoot, runId });
  if (!runStore.runDirExists()) {
    process.stderr.write(`Run directory not found: ${runStore.runDir}\n`);
    return { ok: false, exitCode: 1 };
  }

  const force = Boolean(options.force);
  const caseIds = Array.isArray(options.cases) ? options.cases.filter((id) => typeof id === "string" && id) : [];
  const targets = await planRejudgeTargets(runStore, { force, caseIds });
  if (caseIds.length > 0) {
    process.stdout.write(`Targeted rejudge for case(s): ${caseIds.join(", ")}\n`);
  }
  process.stdout.write(
    `Selected execution(s): ${targets.length > 0 ? targets.join(", ") : "(none)"}\n` +
    `Intended AI judge calls: ${targets.length}` +
    (force ? " (including already-successful reviews via --force)" : "") + "\n" +
    "Executions generated with the judge off will receive new AI reviews.\n"
  );

  // Normal paid-call guard: AI judging is paid. Refuse unless explicitly allowed.
  if (targets.length > 0 && !options.allowPaidCalls) {
    process.stderr.write(
      "Refusing to rejudge: AI judging is a paid call. Pass --allow-paid-calls to proceed.\n"
    );
    return { ok: false, exitCode: 2, refusedPaid: true, runId, intended: targets.length };
  }

  const judgeProvider = dependencies.judgeProviderFactory
    ? dependencies.judgeProviderFactory({ env })
    : createAiJudgeProvider({ env });
  const learnerProfile = loadLearnerProfile(runStore);

  const result = await rejudgeRun(runStore, {
    judgeProvider,
    learnerProfile,
    env,
    force,
    targets
  });
  process.stdout.write(
    `Rejudged ${result.judgedCount} of ${targets.length} target execution(s) for ${runId} ` +
    "(no generation, no speech calls).\n" +
    `Reports regenerated at ${runStore.runDir}\n`
  );
  return { ok: true, exitCode: 0, runId, result };
}

async function commandReview(options) {
  const runsRoot = defaultRunsRoot();
  const runId = resolveRunId(runsRoot, options.run);
  if (!runId) {
    process.stderr.write("No run found to review.\n");
    return { ok: false, exitCode: 1 };
  }
  const runStore = createRunStore({ runsRoot, runId });
  const server = createReviewServer({ runStore });
  const port = Number(options.port) || 4500;
  await new Promise((resolve) => server.listen(port, REVIEW_HOST, resolve));
  const actualPort = server.address().port;
  process.stdout.write(`Review dashboard for ${runId}: http://${REVIEW_HOST}:${actualPort}/\n`);
  process.stdout.write("Press Ctrl+C to stop.\n");
  return { ok: true, server, runId, port: actualPort };
}

async function commandCompare(options) {
  if (!options.baseline || !options.candidate) {
    process.stderr.write("compare requires --baseline <run-id> and --candidate <run-id>.\n");
    return { ok: false, exitCode: 1 };
  }
  const runsRoot = defaultRunsRoot();
  const result = await runComparison({
    runsRoot,
    baselineRunId: options.baseline,
    candidateRunId: options.candidate
  });
  process.stdout.write(`Comparison written:\n  ${result.jsonPath}\n  ${result.htmlPath}\n`);
  return { ok: true, exitCode: 0, result };
}

async function main(argv) {
  const command = argv[0];
  const options = parseArgs(argv.slice(1));
  const env = loadEnvironment({ cwd: REPO_ROOT });

  switch (command) {
    case "dry-run":
      return commandDryRun(options, env);
    case "run":
      return commandRun(options, env);
    case "report":
      return commandReport(options);
    case "recheck":
      return commandRecheck(options);
    case "rejudge":
      return commandRejudge(options, env);
    case "review":
      return commandReview(options);
    case "compare":
      return commandCompare(options);
    default:
      process.stderr.write("Usage: cli.js <dry-run|run|report|recheck|rejudge|review|compare> [options]\n");
      return { ok: false, exitCode: 1 };
  }
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then((result) => {
      if (result && typeof result.exitCode === "number" && result.exitCode !== 0) {
        process.exitCode = result.exitCode;
      }
    })
    .catch((error) => {
      process.stderr.write(`Evaluation CLI error: ${error && error.message ? error.message : "unknown"}\n`);
      process.exitCode = 1;
    });
}

module.exports = {
  parseArgs,
  resolveModes,
  isPaid,
  selectCases,
  computeCounts,
  buildPlan,
  printPlan,
  commandDryRun,
  commandRun,
  commandReport,
  commandRecheck,
  commandRejudge,
  commandReview,
  commandCompare,
  resolveRunId,
  generateRunId,
  main
};
