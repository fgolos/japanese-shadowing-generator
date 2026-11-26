"use strict";

// CI helper: runs one test directory through `node --test`, optionally one shard of it and
// optionally without the slowest UI tests. `npm test` still runs everything; the skipped files
// run on master (see .github/workflows/ci.yml).
//
// Usage: node scripts/run-tests.js <dir> [--shard 1/2] [--skip-heavy]

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

// jsdom UI suites that each take 25 s or more; together about 100 s of the Learning App suite.
const HEAVY_TESTS = new Set([
  "learning-app/tests/study-context.ui.test.js",
  "learning-app/tests/publish-ui.test.js",
  "learning-app/tests/learning-app.ui.test.js"
]);

function parseArgs(argv) {
  const options = { dir: null, shard: null, skipHeavy: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--skip-heavy") {
      options.skipHeavy = true;
    } else if (arg === "--shard") {
      options.shard = argv[index + 1];
      index += 1;
    } else if (!options.dir) {
      options.dir = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  if (!options.dir) {
    throw new Error("Usage: node scripts/run-tests.js <dir> [--shard 1/2] [--skip-heavy]");
  }
  if (options.shard !== null && !/^[1-9]\d*\/[1-9]\d*$/.test(options.shard)) {
    throw new Error(`--shard must look like 1/2, got: ${options.shard}`);
  }
  return options;
}

function listTestFiles(dir, skipHeavy) {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".test.js"))
    .sort()
    .map((name) => path.posix.join(dir.replace(/\\/g, "/"), name))
    .filter((file) => !(skipHeavy && HEAVY_TESTS.has(file)));
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const files = listTestFiles(options.dir, options.skipHeavy);
  if (files.length === 0) {
    throw new Error(`No test files found in ${options.dir}`);
  }
  const args = ["--test"];
  if (options.shard) {
    args.push(`--test-shard=${options.shard}`);
  }
  args.push(...files);
  const result = spawnSync(process.execPath, args, { stdio: "inherit" });
  process.exit(result.status === null ? 1 : result.status);
}

main();
