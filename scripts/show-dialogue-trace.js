#!/usr/bin/env node
"use strict";

// Print a Dialogue Practice generation trace as readable text.
//
//   npm run trace:dialogue                     the newest trace
//   npm run trace:dialogue -- <path-to-trace>  a specific trace file
//
// Traces are written only when DIALOGUE_PRACTICE_TRACE=1 was set for the run
// (see docs/DIALOGUE_PRACTICE_FORMAT.md). This command reads files and makes no
// provider call.

const fs = require("node:fs");
const path = require("node:path");

const { loadEnvironment } = require("../server/config/environment");
const {
  findLatestDialoguePracticeTrace,
  formatDialoguePracticeTrace,
  resolveDialoguePracticeTraceConfig
} = require("../server/generation/dialoguePracticeTrace");

function main(argv) {
  loadEnvironment({ cwd: path.join(__dirname, "..") });
  const requested = argv[0] && argv[0] !== "latest" ? path.resolve(argv[0]) : null;
  const { dir } = resolveDialoguePracticeTraceConfig(process.env);
  const file = requested || findLatestDialoguePracticeTrace(dir);

  if (!file || !fs.existsSync(file)) {
    process.stderr.write(
      `No dialogue practice trace found${requested ? ` at ${requested}` : ` in ${dir}`}.\n`
      + "Run a generation with DIALOGUE_PRACTICE_TRACE=1 first.\n"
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
  process.stdout.write(`${file}\n\n${formatDialoguePracticeTrace(trace)}`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
