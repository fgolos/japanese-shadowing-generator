#!/usr/bin/env node
"use strict";

// Print an Active Production Drill generation trace as readable text.
//
//   npm run trace:active                     the newest trace
//   npm run trace:active -- <path-to-trace>  a specific trace file
//
// Traces are written only when ACTIVE_PRODUCTION_TRACE=1 was set for the run
// (see docs/ACTIVE_PRODUCTION_DRILL.md). This command reads files and makes no
// provider call.

const fs = require("node:fs");
const path = require("node:path");

const { loadEnvironment } = require("../server/config/environment");
const {
  findLatestActiveProductionTrace,
  formatActiveProductionTrace,
  resolveActiveProductionTraceConfig
} = require("../server/generation/activeProductionTrace");

function main(argv) {
  loadEnvironment({ cwd: path.join(__dirname, "..") });
  const requested = argv[0] && argv[0] !== "latest" ? path.resolve(argv[0]) : null;
  const { dir } = resolveActiveProductionTraceConfig(process.env);
  const file = requested || findLatestActiveProductionTrace(dir);

  if (!file || !fs.existsSync(file)) {
    process.stderr.write(
      `No active production trace found${requested ? ` at ${requested}` : ` in ${dir}`}.\n`
      + "Run a generation with ACTIVE_PRODUCTION_TRACE=1 first.\n"
    );
    return 1;
  }

  let trace;
  try {
    trace = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    process.stderr.write(`Could not read ${file}: ${error.message}\n`);
    return 1;
  }
  process.stdout.write(`${file}\n\n${formatActiveProductionTrace(trace)}`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
