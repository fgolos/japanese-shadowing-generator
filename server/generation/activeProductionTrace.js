"use strict";

// Optional local diagnostic trace for Active Production Drill generation.
//
// WHY: a failed run reports only codes such as
// `attempt_3_rejected_item_9=modelRealizesCueMeaning`. The candidate, what the
// reviewer objected to and what was sent back for the next attempt existed only in
// memory, so the rejection could not be explained afterwards without paying again.
//
// WHAT: when explicitly enabled, one JSON file per request records every attempt:
// whether it was a full or a targeted generation, the cue/model pairs of the
// candidate (and which of them were kept from earlier or are new), the structural
// outcome, the per-item review checks, the reviewer's explanation (redacted and
// capped), the feedback carried into the next prompt, and the final outcome.
//
// HARD RULES (same principles as dialoguePracticeTrace.js and guidedGrammarTrace.js):
// - Off by default. Nothing is written unless ACTIVE_PRODUCTION_TRACE is enabled,
//   and never when NODE_ENV=production.
// - Built only from parsed, validated objects the generator already holds. It never
//   receives prompts, provider envelopes, HTTP headers or environment configuration.
// - Every value passes the shared redactor. Strings, items and file size are capped.
// - Local only: the default directory is under the git-ignored runtime/ folder. A
//   trace is never returned by an endpoint or included in reports.
// - Reviewer prose is recorded ONLY here. It never reaches a prompt or a public
//   diagnostic.
// - A failure to write a trace never affects generation.

const fs = require("node:fs");
const path = require("node:path");

const { redactTraceValue } = require("./guidedGrammarTrace");
const { capReviewerExplanation } = require("./dialoguePracticeTrace");

const ACTIVE_PRODUCTION_TRACE_SCHEMA_VERSION = "active_production_trace_v1";
const DEFAULT_ACTIVE_PRODUCTION_TRACE_DIR = path.resolve(
  __dirname,
  "..",
  "..",
  "runtime",
  "traces",
  "active-production"
);
const MAX_FILE_BYTES = 1024 * 1024;

function isTruthyFlag(value) {
  return ["1", "true", "yes", "on"].includes(String(value || "").trim().toLowerCase());
}

function resolveActiveProductionTraceConfig(env) {
  const source = env && typeof env === "object" ? env : {};
  const production = String(source.NODE_ENV || "").trim().toLowerCase() === "production";
  const configuredDir = String(source.ACTIVE_PRODUCTION_TRACE_DIR || "").trim();
  return {
    enabled: !production && isTruthyFlag(source.ACTIVE_PRODUCTION_TRACE),
    dir: configuredDir ? path.resolve(configuredDir) : DEFAULT_ACTIVE_PRODUCTION_TRACE_DIR
  };
}

function timestampForFileName(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
}

const NOOP_RUN = Object.freeze({
  enabled: false,
  filePath: null,
  record() {},
  finish() {}
});

// options: env, enabled, dir, maxBytes, now, log (test overrides, as in the other traces)
function createActiveProductionTrace(options) {
  const settings = options && typeof options === "object" ? options : {};
  const config = resolveActiveProductionTraceConfig(settings.env);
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
    const filePath = path.join(dir, `active-production-${timestampForFileName(startedAt)}-${suffix}.json`);
    const trace = {
      schemaVersion: ACTIVE_PRODUCTION_TRACE_SCHEMA_VERSION,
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
      log(`[active-production-trace] ${filePath}`);
    } catch (_error) {
      // The notifier is optional too.
    }

    return {
      enabled: true,
      filePath,
      // The first event that would push the file past its cap is replaced by a
      // marker and later events are dropped, so the file always ends with the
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

function describeReview(review) {
  if (!review) {
    return ["  review: did not run"];
  }
  const lines = [`  review: ${review.status}`];
  for (const diagnostic of review.diagnostics || []) {
    lines.push(`    - ${diagnostic}`);
  }
  for (const item of review.items || []) {
    if (item.valid) {
      continue;
    }
    lines.push(`    item ${item.position} REJECTED: ${(item.failedChecks || []).join(", ") || "(no check named)"}`);
    if (item.reviewerExplanation) {
      lines.push(`      reviewer says: ${item.reviewerExplanation}`);
    }
  }
  return lines;
}

// Render a trace as plain text. No provider call is made.
function formatActiveProductionTrace(trace) {
  const source = trace && typeof trace === "object" ? trace : {};
  const out = [];
  const outcome = source.outcome || {};
  const request = source.request || {};

  out.push(`Active production trace (${source.schemaVersion || "unknown schema"})`);
  out.push(`started:  ${source.startedAt || "?"}`);
  out.push(`finished: ${source.finishedAt || "(not finished: the request was interrupted)"}`);
  if (outcome.ok === true) {
    out.push(`outcome:  items accepted on attempt ${outcome.attempt || "?"}`);
  } else if (outcome.ok === false) {
    out.push(`outcome:  FAILED (${outcome.errorCode || "no error code"})`);
  }
  out.push("");
  out.push("Request");
  out.push(`  topic:               ${request.topic || "?"}`);
  out.push(`  grammar focus:       ${request.grammarFocus || "(none)"}`);
  out.push(`  learner boundary:    ${request.learnerBoundaryText || "(none)"}`);
  out.push(`  requested items:     ${request.requestedCount || "?"}`);
  out.push(`  generation attempts: ${request.generationAttempts || "?"}`);
  if (request.mixedReview) {
    const mixed = request.mixedReview;
    out.push(`  mixed review:        lesson ${mixed.currentLesson}, current/review quota ${mixed.quota}`);
    for (const slot of mixed.slots || []) {
      out.push(`    ${String(slot.position).padStart(2, " ")}. ${slot.group}: ${slot.topicId}`);
    }
    if (Array.isArray(mixed.reviewTopicsNotSampled) && mixed.reviewTopicsNotSampled.length > 0) {
      out.push(`    review topics not sampled this time: ${mixed.reviewTopicsNotSampled.join(", ")}`);
    }
  }

  for (const event of source.events || []) {
    out.push("");
    if (event.type === "attempt") {
      const positions = Array.isArray(event.replacedPositions) && event.replacedPositions.length > 0
        ? ` (replacing item${event.replacedPositions.length > 1 ? "s" : ""} ${event.replacedPositions.join(", ")}; the others are kept)`
        : "";
      out.push(`Attempt ${event.attempt}: ${event.kind === "targeted" ? "targeted repair" : "full generation"}${positions}`);
      if (Array.isArray(event.feedbackInPrompt) && event.feedbackInPrompt.length > 0) {
        out.push("  feedback carried into this attempt's prompt:");
        for (const line of event.feedbackInPrompt) out.push(`    - ${line}`);
      } else {
        out.push("  no feedback in this attempt's prompt");
      }
      out.push(`  response: ${event.response ? event.response.status : "?"}${event.response && event.response.problem ? ` (${event.response.problem})` : ""}`);
      out.push(`  structural: ${event.structural ? event.structural.status : "?"}`);
      for (const code of (event.structural && event.structural.codes) || []) {
        out.push(`    - ${code}`);
      }
      for (const item of event.candidate || []) {
        const attribution = item.assignedTopicId
          ? ` {assigned ${item.assignedTopicId}${item.topicId === item.assignedTopicId ? "" : `, model wrote ${item.topicId || "no topicId"}`}}`
          : "";
        out.push(`    ${String(item.position).padStart(2, " ")}. [${item.origin}]${attribution} ${item.japaneseModel}`);
        out.push(`        ${item.russianCue}`);
      }
      out.push(...describeReview(event.review));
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
function findLatestActiveProductionTrace(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^active-production-.*\.json$/.test(entry.name))
      .map((entry) => ({ name: entry.name, mtime: fs.statSync(path.join(dir, entry.name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
  } catch (_error) {
    return null;
  }
  return entries.length > 0 ? path.join(dir, entries[0].name) : null;
}

module.exports = {
  ACTIVE_PRODUCTION_TRACE_SCHEMA_VERSION,
  DEFAULT_ACTIVE_PRODUCTION_TRACE_DIR,
  resolveActiveProductionTraceConfig,
  capReviewerExplanation,
  createActiveProductionTrace,
  formatActiveProductionTrace,
  findLatestActiveProductionTrace
};
