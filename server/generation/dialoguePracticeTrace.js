"use strict";

// Optional local diagnostic trace for Dialogue Practice generation.
//
// WHY: a failed dialogue reports only an error code, the attempt count and how
// many lines were rejected. The candidate, which lines failed which checks, and
// what was sent back for the next attempt exist only in memory while the request
// runs, so a rejection could not be explained afterwards without paying again.
//
// WHAT: when explicitly enabled, one JSON file per request records each attempt:
// the structurally validated candidate, the per-line review (true/false checks,
// rejected positions, the reviewer's explanation), the whole-conversation review,
// and the exact feedback that was carried into the next prompt.
//
// HARD RULES (same principles as guidedGrammarTrace.js, whose redactor is reused):
// - Off by default. Nothing is written unless DIALOGUE_PRACTICE_TRACE is enabled,
//   and never when NODE_ENV=production.
// - Built only from parsed, validated objects the generator already holds. It
//   never receives prompts, provider envelopes, HTTP headers or environment
//   configuration, so none of them can end up in a file.
// - Every value passes the shared redactor, so a credential-looking string that
//   rides along in model output is replaced.
// - Bounded: strings, items and file size are capped.
// - Local only: the default directory is under the git-ignored runtime/ folder.
//   A trace is never returned by an endpoint or included in reports.
// - The reviewer's free-text explanation is recorded ONLY here, redacted and
//   capped. It is never used in regeneration prompts or public diagnostics.
// - A failure to write a trace never affects generation.

const fs = require("node:fs");
const path = require("node:path");

const { redactTraceValue } = require("./guidedGrammarTrace");

const DIALOGUE_PRACTICE_TRACE_SCHEMA_VERSION = "dialogue_practice_trace_v1";
const DEFAULT_DIALOGUE_PRACTICE_TRACE_DIR = path.resolve(
  __dirname,
  "..",
  "..",
  "runtime",
  "traces",
  "dialogue-practice"
);

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_REVIEWER_EXPLANATION_CHARS = 400;

function isTruthyFlag(value) {
  return ["1", "true", "yes", "on"].includes(String(value || "").trim().toLowerCase());
}

function resolveDialoguePracticeTraceConfig(env) {
  const source = env && typeof env === "object" ? env : {};
  const production = String(source.NODE_ENV || "").trim().toLowerCase() === "production";
  const enabled = !production && isTruthyFlag(source.DIALOGUE_PRACTICE_TRACE);
  const configuredDir = String(source.DIALOGUE_PRACTICE_TRACE_DIR || "").trim();
  return {
    enabled,
    dir: configuredDir ? path.resolve(configuredDir) : DEFAULT_DIALOGUE_PRACTICE_TRACE_DIR
  };
}

function timestampForFileName(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
}

// Reviewer prose is private and bounded even inside the trace.
function capReviewerExplanation(reason) {
  if (typeof reason !== "string") {
    return null;
  }
  const collapsed = reason.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!collapsed) {
    return null;
  }
  return collapsed.length > MAX_REVIEWER_EXPLANATION_CHARS
    ? `${collapsed.slice(0, MAX_REVIEWER_EXPLANATION_CHARS)}\u2026`
    : collapsed;
}

const NOOP_RUN = Object.freeze({
  enabled: false,
  filePath: null,
  record() {},
  finish() {}
});

// options:
//   env       environment to read DIALOGUE_PRACTICE_TRACE / _DIR from
//   enabled   explicit override (tests)
//   dir       explicit directory override (tests)
//   maxBytes  file size cap override (tests)
//   now       clock override (tests)
//   log       one-line notifier, called with the trace file path when a run starts
function createDialoguePracticeTrace(options) {
  const settings = options && typeof options === "object" ? options : {};
  const config = resolveDialoguePracticeTraceConfig(settings.env);
  const enabled = typeof settings.enabled === "boolean" ? settings.enabled : config.enabled;
  const dir = settings.dir ? path.resolve(settings.dir) : config.dir;
  const maxBytes = Number.isInteger(settings.maxBytes) && settings.maxBytes > 0 ? settings.maxBytes : MAX_FILE_BYTES;
  const now = typeof settings.now === "function" ? settings.now : () => new Date();
  const log = typeof settings.log === "function"
    ? settings.log
    : (line) => process.stderr.write(`${line}\n`);

  function start(request) {
    if (!enabled) {
      return NOOP_RUN;
    }

    const startedAt = now();
    const suffix = Math.random().toString(36).slice(2, 6);
    const filePath = path.join(dir, `dialogue-${timestampForFileName(startedAt)}-${suffix}.json`);
    const trace = {
      schemaVersion: DIALOGUE_PRACTICE_TRACE_SCHEMA_VERSION,
      startedAt: startedAt.toISOString(),
      finishedAt: null,
      request: redactTraceValue(request),
      events: [],
      outcome: null
    };
    let usedBytes = 0;
    let truncated = false;

    function flush() {
      try {
        fs.mkdirSync(dir, { recursive: true });
        const tmpPath = `${filePath}.tmp`;
        fs.writeFileSync(tmpPath, `${JSON.stringify(trace, null, 2)}\n`, "utf8");
        fs.renameSync(tmpPath, filePath);
      } catch (_error) {
        // Tracing is a diagnostic aid. It must never break generation.
      }
    }

    flush();
    try {
      log(`[dialogue-practice-trace] ${filePath}`);
    } catch (_error) {
      // The notifier is optional too.
    }

    return {
      enabled: true,
      filePath,
      // The first event that would push the file past its size cap is replaced by
      // a marker and later events are dropped, so the file always ends with the
      // outcome and stays inspectable.
      record(type, data) {
        if (truncated) {
          return;
        }
        try {
          const event = { seq: trace.events.length + 1, at: now().toISOString(), type, ...redactTraceValue(data || {}) };
          const size = JSON.stringify(event).length;
          if (usedBytes + size > maxBytes) {
            truncated = true;
            trace.events.push({ seq: trace.events.length + 1, at: event.at, type: "truncated", reason: "trace size limit reached" });
          } else {
            usedBytes += size;
            trace.events.push(event);
          }
          flush();
        } catch (_error) {
          // Never let recording break generation.
        }
      },
      finish(outcome) {
        try {
          trace.finishedAt = now().toISOString();
          trace.outcome = redactTraceValue(outcome || {});
          flush();
        } catch (_error) {
          // Never let recording break generation.
        }
      }
    };
  }

  return { enabled, dir, start };
}

// ---------------------------------------------------------------------------
// Reading a trace.
// ---------------------------------------------------------------------------

function describeLineReview(lineReview, candidate) {
  const lines = [];
  if (!lineReview) {
    lines.push("  line review: did not run");
    return lines;
  }
  lines.push(`  line review: ${lineReview.status}`);
  for (const diagnostic of lineReview.diagnostics || []) {
    lines.push(`    - ${diagnostic}`);
  }
  const byPosition = new Map(((candidate && candidate.lines) || []).map((line) => [line.position, line]));
  for (const review of lineReview.lines || []) {
    if (review.valid) {
      continue;
    }
    const line = byPosition.get(review.position) || {};
    lines.push(`    line ${review.position} REJECTED: ${(review.failedChecks || []).join(", ") || "(no check named)"}`);
    lines.push(`      ${line.speaker || "?"}: ${line.japaneseText || "(text not recorded)"}`);
    if (line.englishMeaning) {
      lines.push(`      meaning: ${line.englishMeaning}`);
    }
    if (review.reviewerExplanation) {
      lines.push(`      reviewer says: ${review.reviewerExplanation}`);
    }
  }
  return lines;
}

// Render a trace as plain text. No provider call is made.
function formatDialoguePracticeTrace(trace) {
  const source = trace && typeof trace === "object" ? trace : {};
  const out = [];
  const outcome = source.outcome || {};
  const request = source.request || {};

  out.push(`Dialogue practice trace (${source.schemaVersion || "unknown schema"})`);
  out.push(`started:  ${source.startedAt || "?"}`);
  out.push(`finished: ${source.finishedAt || "(not finished: the request was interrupted)"}`);
  if (outcome.ok === true) {
    out.push(`outcome:  dialogue accepted on attempt ${outcome.attempt || "?"}`);
  } else if (outcome.ok === false) {
    out.push(`outcome:  FAILED (${outcome.errorCode || "no error code"})`);
  }
  out.push("");
  out.push("Request");
  out.push(`  topic:               ${request.topic || "?"}`);
  out.push(`  grammar focus:       ${request.grammarFocus || "(none)"}`);
  out.push(`  learner boundary:    ${request.learnerBoundaryText || "(none)"}`);
  out.push(`  objective:           ${request.communicativeObjective || "(none)"}`);
  out.push(`  requested lines:     ${request.requestedLineCount || "?"}`);
  out.push(`  generation attempts: ${request.generationAttempts || "?"}`);

  for (const event of source.events || []) {
    out.push("");
    if (event.type === "attempt") {
      out.push(`Attempt ${event.attempt}`);
      if (Array.isArray(event.feedbackInPrompt) && event.feedbackInPrompt.length > 0) {
        out.push("  feedback carried into this attempt's prompt:");
        for (const line of event.feedbackInPrompt) out.push(`    - ${line}`);
      } else {
        out.push("  no feedback in this attempt's prompt");
      }
      out.push(`  structural: ${event.structural ? event.structural.status : "?"}${event.structural && event.structural.errorCode ? ` (${event.structural.errorCode})` : ""}`);
      if (event.candidate) {
        out.push(`  scenario: ${event.candidate.scenarioEn || "?"} / ${event.candidate.scenarioJa || "?"}`);
        for (const line of event.candidate.lines || []) {
          out.push(`    ${String(line.position).padStart(2, " ")}. ${line.speaker}: ${line.japaneseText}`);
          out.push(`        ${line.englishMeaning}`);
        }
      }
      out.push(...describeLineReview(event.lineReview, event.candidate));
      if (event.conversationReview) {
        const review = event.conversationReview;
        out.push(`  conversation review: ${review.status}${review.reasonCode ? ` (${review.reasonCode})` : ""}`);
        if (Array.isArray(review.failedChecks) && review.failedChecks.length > 0) {
          out.push(`    failed checks: ${review.failedChecks.join(", ")}`);
        }
      } else {
        out.push("  conversation review: did not run");
      }
      if (Array.isArray(event.feedbackForNextAttempt) && event.feedbackForNextAttempt.length > 0) {
        out.push("  feedback sent into the next attempt:");
        for (const line of event.feedbackForNextAttempt) out.push(`    - ${line}`);
      }
    } else if (event.type === "truncated") {
      out.push(`(${event.reason})`);
    } else {
      out.push(`${event.type}: ${JSON.stringify(event)}`);
    }
  }

  if (outcome.diagnostics && outcome.diagnostics.length > 0) {
    out.push("");
    out.push("Public failure diagnostics");
    for (const diagnostic of outcome.diagnostics) out.push(`  ${diagnostic}`);
  }
  return `${out.join("\n")}\n`;
}

// The newest trace file in a directory, or null.
function findLatestDialoguePracticeTrace(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^dialogue-.*\.json$/.test(entry.name))
      .map((entry) => ({ name: entry.name, mtime: fs.statSync(path.join(dir, entry.name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
  } catch (_error) {
    return null;
  }
  return entries.length > 0 ? path.join(dir, entries[0].name) : null;
}

module.exports = {
  DIALOGUE_PRACTICE_TRACE_SCHEMA_VERSION,
  DEFAULT_DIALOGUE_PRACTICE_TRACE_DIR,
  resolveDialoguePracticeTraceConfig,
  capReviewerExplanation,
  createDialoguePracticeTrace,
  formatDialoguePracticeTrace,
  findLatestDialoguePracticeTrace
};
