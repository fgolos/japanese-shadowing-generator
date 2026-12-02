"use strict";

// Owner-run, offline publication tool (issue #39). It lists which saved episodes could be
// published, records an explicit approval, and writes a local package folder. It NEVER uploads
// anything, never calls a network and never changes the library.
//
//   npm run publication -- list
//   npm run publication -- approve <episode-id> [--note "text"]
//   npm run publication -- revoke  <episode-id>
//   npm run publication -- export  --out <new-or-empty-folder> [--allow-empty]
//   npm run publication -- verify  <package-folder>
//
// LIBRARY_ROOT (isolated library) and PUBLICATION_ROOT (where approvals live) are honoured.
// See docs/CLOUD_LISTENING_PLAN.md.

const path = require("node:path");

const { createLibraryStore } = require("../server/generation/libraryStore");
const { requestsCanonicalRuntime } = require("../server/config/canonicalRuntime");
const { createApprovalStore } = require("../server/publication/approvalStore");
const {
  STATUS, inspectEpisodes, approveEpisode, exportPackage, verifyPackage
} = require("../server/publication/publicationPackage");

const USAGE = [
  "Usage:",
  "  npm run publication -- list",
  "  npm run publication -- approve <episode-id> [--note \"text\"]",
  "  npm run publication -- revoke <episode-id>",
  "  npm run publication -- export --out <new-or-empty-folder> [--allow-empty]",
  "  npm run publication -- verify <package-folder>",
  "Nothing is uploaded: this tool only reads the library and writes local files."
];

const STATUS_TEXT = Object.freeze({
  [STATUS.NOT_STUDY_READY]: "not eligible",
  [STATUS.AUDIO_MISSING]: "audio missing",
  [STATUS.NOT_APPROVED]: "eligible, NOT approved",
  [STATUS.APPROVED]: "APPROVED",
  [STATUS.NEEDS_REAPPROVAL]: "CHANGED since approval, needs approval again"
});

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--allow-empty") {
      flags.allowEmpty = true;
    } else if (arg === "--out" || arg === "--note") {
      flags[arg.slice(2)] = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--")) {
      return { error: `Unknown option ${arg}.` };
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

async function main(argv, io) {
  const log = io && io.log ? io.log : console.log;
  const parsed = parseArgs(argv);
  const [command, argument] = parsed.positional || [];
  if (parsed.error || !["list", "approve", "revoke", "export", "verify"].includes(command)) {
    if (parsed.error) log(parsed.error);
    USAGE.forEach((line) => log(line));
    return 2;
  }

  // The folders come from the environment (isolated runs) or the defaults; tests inject stores.
  const env = (io && io.env) || process.env;
  if (requestsCanonicalRuntime(env)) { log("Manual publication is disabled for a canonical runtime."); return 2; }
  const libraryStore = (io && io.libraryStore) || createLibraryStore({ env, repoRoot: path.resolve(__dirname, "..") });
  const approvalStore = (io && io.approvalStore)
    || createApprovalStore({ filePath: undefined, env, libraryRoot: libraryStore.libraryRoot });

  if (command === "verify") {
    if (!argument) { USAGE.forEach((line) => log(line)); return 2; }
    const result = await verifyPackage(argument);
    log(result.ok ? `Package OK: ${result.episodes} episode(s).` : "Package has problems:");
    result.problems.forEach((problem) => log(`  - ${problem}`));
    return result.ok ? 0 : 1;
  }

  if (command === "list") {
    log(`Library:   ${libraryStore.libraryRoot}`);
    log(`Approvals: ${approvalStore.filePath}`);
    const rows = await inspectEpisodes({ libraryStore, approvalStore });
    if (rows.length === 0) log("The library has no episodes.");
    for (const row of rows) {
      const why = row.status === STATUS.NOT_STUDY_READY
        ? ` (${row.reason === "test_audio" ? "test audio, never publishable" : "no audio"})`
        : (row.status === STATUS.NEEDS_REAPPROVAL ? ` (${row.changes.join(", ")})` : "");
      log(`${row.id}  ${STATUS_TEXT[row.status]}${why}  ${row.record.title}`);
    }
    log("");
    log("Only study-ready real-speech episodes can be approved. Nothing is published by this tool.");
    return 0;
  }

  if (command === "approve" || command === "revoke") {
    if (!argument) { USAGE.forEach((line) => log(line)); return 2; }
    if (command === "approve") {
      const result = await approveEpisode({ libraryStore, approvalStore, lessonId: argument, note: parsed.flags.note });
      const details = result.metadata;
      log(`Approved ${result.id} at revision ${result.revision} with exactly these details:`);
      log(`  title: ${details.title}`);
      log(`  lesson: ${details.lessonNumber === null ? "none" : details.lessonNumber}, goal: ${details.goal || "none"}, topics: ${details.requestedTopicIds.join(", ") || "none"}`);
      log("A change to the recording or to these details needs a new approval. Nothing is published: export a package to take the next step.");
    } else {
      log((await approvalStore.revoke(argument)) ? `Approval revoked for ${argument}.` : `${argument} had no approval.`);
    }
    return 0;
  }

  // export
  const outDir = parsed.flags.out;
  if (!outDir) { USAGE.forEach((line) => log(line)); return 2; }
  const result = await exportPackage({ libraryStore, approvalStore, outDir, allowEmpty: parsed.flags.allowEmpty === true });
  log(`Package written to ${result.outDir}: ${result.manifest.episodes.length} episode(s). Nothing was uploaded.`);
  result.skipped.forEach((item) => log(`  left out: ${item.id} (${item.reason}) ${item.title}`));
  result.orphanedApprovals.forEach((id) => log(`  approval for a missing episode: ${id} (run revoke to remove it)`));
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error) => {
      console.error(`Publication tool stopped: ${error && error.message}`);
      process.exitCode = 1;
    }
  );
}

module.exports = { main };
