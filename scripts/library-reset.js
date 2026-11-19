"use strict";

// One-time, owner-triggered reset of the OLD local episode library.
//
//   npm run library:reset                dry run (default): lists what would be deleted
//   npm run library:reset -- --confirm   actually deletes it
//
// Stop the app server first. Only runtime\library episode folders and its index are
// removed; Study Context, the curriculum catalog, settings and .env are never touched.
// See docs/REAL_LIBRARY_METADATA.md.

const path = require("node:path");
const { planLibraryReset, executeLibraryReset } = require("../server/generation/libraryReset");

function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function printPlan(plan, log) {
  log(`Library folder: ${plan.root}`);
  if (!plan.exists) {
    log("It does not exist, so there is nothing to delete.");
    return;
  }
  for (const item of plan.items) {
    log(`  delete  ${item.kind.padEnd(7)} ${item.name}  (${item.files} files, ${formatBytes(item.bytes)})`);
  }
  for (const skipped of plan.skipped) {
    log(`  keep    ${skipped.name}  (${skipped.reason})`);
  }
  log(`Total to delete: ${plan.totals.episodes} episode folders, ${plan.totals.items} items, ${plan.totals.files} files, ${formatBytes(plan.totals.bytes)}.`);
}

async function main(argv, io) {
  const log = io && io.log ? io.log : console.log;
  const args = new Set(argv);
  const unknown = argv.filter((arg) => arg !== "--confirm" && arg !== "--help");
  if (args.has("--help") || unknown.length > 0) {
    log("Usage: npm run library:reset [-- --confirm]");
    log("Without --confirm nothing is deleted: the command only lists what would be.");
    return unknown.length > 0 ? 2 : 0;
  }

  // The folder is fixed; only tests inject another one (never a command-line option).
  const repoRoot = path.resolve(__dirname, "..");
  const libraryRoot = io && io.libraryRoot ? io.libraryRoot : path.join(repoRoot, "runtime", "library");
  const plan = await planLibraryReset({ libraryRoot });
  printPlan(plan, log);

  if (!args.has("--confirm")) {
    log("");
    log("DRY RUN: nothing was deleted. Stop the app server, then re-run with --confirm to delete the items above.");
    return 0;
  }
  if (plan.items.length === 0) {
    log("Nothing to delete.");
    return 0;
  }
  const result = await executeLibraryReset(plan);
  log(`Deleted ${result.removed.length} items. Study Context, the catalog, settings and .env were not touched.`);
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error) => {
      console.error(`Reset refused: ${error && error.message}`);
      process.exitCode = 1;
    }
  );
}

module.exports = { main };
