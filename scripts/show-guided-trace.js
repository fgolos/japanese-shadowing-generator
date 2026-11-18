#!/usr/bin/env node
"use strict";

// Print a guided grammar generation trace as readable text.
//
//   npm run trace:guided                     the newest trace
//   npm run trace:guided -- <path-to-trace>  a specific trace file
//
// Traces are written only when GUIDED_GRAMMAR_TRACE=1 was set for the run
// (see docs/GUIDED_GRAMMAR_LESSON_FORMAT.md). This command reads files and
// makes no provider call.

const fs = require("node:fs");
const path = require("node:path");

const { loadEnvironment } = require("../server/config/environment");
const {
  findLatestGuidedGrammarTrace,
  formatGuidedGrammarTrace,
  resolveGuidedGrammarTraceConfig
} = require("../server/generation/guidedGrammarTrace");

function main(argv) {
  loadEnvironment({ cwd: path.join(__dirname, "..") });
  const requested = argv[0] && argv[0] !== "latest" ? path.resolve(argv[0]) : null;
  const { dir } = resolveGuidedGrammarTraceConfig(process.env);
  const file = requested || findLatestGuidedGrammarTrace(dir);

  if (!file || !fs.existsSync(file)) {
    process.stderr.write(
      `No guided grammar trace found${requested ? ` at ${requested}` : ` in ${dir}`}.\n`
      + "Run a generation with GUIDED_GRAMMAR_TRACE=1 first.\n"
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
  process.stdout.write(`${file}\n\n${formatGuidedGrammarTrace(trace)}`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
