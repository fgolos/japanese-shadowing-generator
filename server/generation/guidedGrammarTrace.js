"use strict";

// Optional local diagnostic trace for guided grammar lesson generation.
//
// WHY: a failed lesson reports only the stage and the names of the failed review
// checks. The profile, every content candidate and the reviewer's item-level
// objections exist only in memory while the request runs, so a rejection cannot
// be explained afterwards without paying for the whole request again.
//
// WHAT: when explicitly enabled, one JSON file per request records the
// validated grammar profile, each content candidate, the reviewer's check
// results and issues, the corrections that were sent back, and the outcome.
//
// HARD RULES:
// - Off by default. Nothing is written unless GUIDED_GRAMMAR_TRACE is enabled.
// - Built only from parsed, validated objects the pipeline already holds. It
//   never receives prompts, provider envelopes, HTTP headers or environment
//   configuration, so none of them can end up in a file.
// - Every value still passes a redactor, so a credential-looking string that
//   somehow rides along in model output or request text is replaced.
// - Bounded: strings, items and file size are capped.
// - Local only. The default directory is under the git-ignored runtime/ folder.
//   The trace is never returned by an endpoint or included in reports.
// - A failure to write a trace never affects generation.

const fs = require("node:fs");
const path = require("node:path");

const { SENSITIVE_DIAGNOSTIC_PATTERN } = require("./plannedFailureDiagnostics");

const GUIDED_GRAMMAR_TRACE_SCHEMA_VERSION = "guided_grammar_trace_v1";
const DEFAULT_GUIDED_GRAMMAR_TRACE_DIR = path.resolve(
  __dirname,
  "..",
  "..",
  "runtime",
  "traces",
  "guided-grammar"
);

const MAX_STRING_CHARS = 20000;
const MAX_ARRAY_ITEMS = 500;
const MAX_DEPTH = 14;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const REDACTED = "[redacted]";

const SENSITIVE_KEY_RE = /^(authorization|cookie|set-cookie)$|api[-_]?key|secret|password|token|credential/i;
const BASE64_RUN_RE = /[A-Za-z0-9+/]{40,}={0,2}/;
const DATA_URL_RE = /data:/i;

function isTruthyFlag(value) {
  return ["1", "true", "yes", "on"].includes(String(value || "").trim().toLowerCase());
}

// Whether tracing is enabled and where it writes. Production never traces, in
// line with the existing prompt-debug switch.
function resolveGuidedGrammarTraceConfig(env) {
  const source = env && typeof env === "object" ? env : {};
  const production = String(source.NODE_ENV || "").trim().toLowerCase() === "production";
  const enabled = !production && isTruthyFlag(source.GUIDED_GRAMMAR_TRACE);
  const configuredDir = String(source.GUIDED_GRAMMAR_TRACE_DIR || "").trim();
  return {
    enabled,
    dir: configuredDir ? path.resolve(configuredDir) : DEFAULT_GUIDED_GRAMMAR_TRACE_DIR
  };
}

function redactString(text) {
  if (SENSITIVE_DIAGNOSTIC_PATTERN.test(text) || BASE64_RUN_RE.test(text) || DATA_URL_RE.test(text)) {
    return REDACTED;
  }
  return text.length > MAX_STRING_CHARS ? `${text.slice(0, MAX_STRING_CHARS)}\u2026` : text;
}

// Copy a value into plain JSON data with sensitive keys and strings replaced.
// A whole string is replaced rather than the matched part: the part that
// follows "api_key=" is exactly the part that must not survive.
function redactTraceValue(value, depth) {
  const level = Number.isInteger(depth) ? depth : 0;
  if (typeof value === "string") {
    return redactString(value);
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (level >= MAX_DEPTH) {
    return "[depth limit]";
  }
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_ITEMS).map((entry) => redactTraceValue(entry, level + 1));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value)) {
      out[key] = SENSITIVE_KEY_RE.test(key) ? REDACTED : redactTraceValue(value[key], level + 1);
    }
    return out;
  }
  return undefined;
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

// Create a trace recorder.
//
// options:
//   env       environment to read GUIDED_GRAMMAR_TRACE / _DIR from
//   enabled   explicit override (tests)
//   dir       explicit directory override (tests)
//   maxBytes  file size cap override (tests)
//   now       clock override (tests)
//   log       one-line notifier, called with the trace file path when a run starts
function createGuidedGrammarTrace(options) {
  const settings = options && typeof options === "object" ? options : {};
  const config = resolveGuidedGrammarTraceConfig(settings.env);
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
    const filePath = path.join(dir, `guided-${timestampForFileName(startedAt)}-${suffix}.json`);
    const trace = {
      schemaVersion: GUIDED_GRAMMAR_TRACE_SCHEMA_VERSION,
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
      log(`[guided-grammar-trace] ${filePath}`);
    } catch (_error) {
      // The notifier is optional too.
    }

    return {
      enabled: true,
      filePath,
      // Add one event. The first event that would push the file past its size
      // cap is replaced by a marker, and later events are dropped, so the file
      // always ends with the outcome and stays inspectable.
      record(type, data) {
        if (truncated) {
          return;
        }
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
      },
      finish(outcome) {
        trace.finishedAt = now().toISOString();
        trace.outcome = redactTraceValue(outcome || {});
        flush();
      }
    };
  }

  return { enabled, dir, start };
}

// ---------------------------------------------------------------------------
// Reading a trace.
// ---------------------------------------------------------------------------

function resolveJsonPointer(root, pointer) {
  const parts = String(pointer || "").split("/").filter((part) => part !== "");
  let node = root;
  for (const part of parts) {
    if (node === null || typeof node !== "object" || !(part in node)) {
      return undefined;
    }
    node = node[part];
  }
  return parts.length === 0 ? undefined : node;
}

function compactItem(value) {
  const text = JSON.stringify(value);
  if (text === undefined) {
    return "(not found in this candidate)";
  }
  return text.length > 400 ? `${text.slice(0, 400)}\u2026` : text;
}

function describeReview(review, root, indent) {
  if (!review) {
    return [];
  }
  const lines = [];
  lines.push(`${indent}reviewer: ${review.valid ? "accepted" : "REJECTED"}`);
  if (Array.isArray(review.failedChecks) && review.failedChecks.length > 0) {
    lines.push(`${indent}failed checks: ${review.failedChecks.join(", ")}`);
  }
  for (const check of review.unexplainedChecks || []) {
    lines.push(`${indent}  ! ${check} failed with no item named by the reviewer`);
  }
  for (const issue of review.issues || []) {
    lines.push(`${indent}  issue [${issue.check || "unspecified"}] ${issue.pointer || "-"}`);
    if (issue.problemRu) {
      lines.push(`${indent}    reviewer says: ${issue.problemRu}`);
    }
    if (issue.pointer && root) {
      lines.push(`${indent}    item: ${compactItem(resolveJsonPointer(root, issue.pointer))}`);
    }
  }
  return lines;
}

// Render a trace as plain text, resolving each reviewer pointer to the item it
// names. No provider call is made.
function formatGuidedGrammarTrace(trace) {
  const source = trace && typeof trace === "object" ? trace : {};
  const lines = [];
  const outcome = source.outcome || {};
  const request = source.request || {};

  lines.push(`Guided grammar trace (${source.schemaVersion || "unknown schema"})`);
  lines.push(`started:  ${source.startedAt || "?"}`);
  lines.push(`finished: ${source.finishedAt || "(not finished: the request was interrupted)"}`);
  if (outcome.ok === true) {
    lines.push("outcome:  lesson content accepted");
  } else if (outcome.ok === false) {
    lines.push(`outcome:  FAILED at ${outcome.stage || "?"} (${outcome.errorCode || "no error code"})`);
  }
  lines.push("");
  lines.push("Request");
  lines.push(`  grammar focus: ${request.grammarFocus || "?"}`);
  if (request.learnerLevel) lines.push(`  learner level: ${request.learnerLevel}`);
  if (request.learnerBoundaryText) lines.push(`  boundary:      ${request.learnerBoundaryText}`);
  if (request.sourceMaterial) lines.push(`  source notes:  ${request.sourceMaterial}`);
  if (request.practiceLength) lines.push(`  length:        ${request.practiceLength}`);

  for (const event of source.events || []) {
    lines.push("");
    if (event.type === "analysis_round") {
      lines.push(`Analysis round ${event.round}`);
      const profile = event.profile;
      if (profile) {
        lines.push(`  profile: ${profile.titleRu || "?"} (${profile.focusKind || "?"}), ${(profile.targets || []).length} target(s)`);
        for (const target of profile.targets || []) {
          lines.push(`    ${target.id}  ${target.patternJa}  \u2014 ${target.labelRu}`);
        }
        for (const warning of profile.warnings || []) {
          lines.push(`    warning: ${warning}`);
        }
      }
      for (const attempt of event.attempts || []) {
        if (attempt.outcome !== "ok") {
          lines.push(`  analyzer attempt ${attempt.attempt}: ${attempt.outcome}`);
          for (const diagnostic of attempt.diagnostics || []) lines.push(`    - ${diagnostic}`);
        }
      }
      lines.push(...describeReview(event.profileReview, event.profile, "  "));
    } else if (event.type === "budget") {
      lines.push(`Budget: ${JSON.stringify(event.budget)}`);
    } else if (event.type === "content_round") {
      lines.push(`Content round ${event.round}`);
      for (const attempt of event.attempts || []) {
        lines.push(`  structural attempt ${attempt.attempt}: ${attempt.outcome}`);
        for (const diagnostic of attempt.diagnostics || []) lines.push(`    - ${diagnostic}`);
      }
      if (!event.content) {
        lines.push("  no content candidate survived structural validation");
      }
      lines.push(...describeReview(event.review, event.content, "  "));
      if (event.stalled) {
        lines.push("  stopped: the candidate and the objections are identical to the previous round");
      }
      if (Array.isArray(event.correctionsSent) && event.correctionsSent.length > 0) {
        lines.push(`  corrections sent into this round: ${event.correctionsSent.length}`);
      }
    } else if (event.type === "truncated") {
      lines.push(`(${event.reason})`);
    } else {
      lines.push(`${event.type}: ${compactItem(event)}`);
    }
  }

  if (outcome.diagnostics && outcome.diagnostics.length > 0) {
    lines.push("");
    lines.push("Public failure diagnostics");
    for (const diagnostic of outcome.diagnostics) lines.push(`  ${diagnostic}`);
  }
  return `${lines.join("\n")}\n`;
}

// The newest trace file in a directory, or null.
function findLatestGuidedGrammarTrace(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^guided-.*\.json$/.test(entry.name))
      .map((entry) => ({ name: entry.name, mtime: fs.statSync(path.join(dir, entry.name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
  } catch (_error) {
    return null;
  }
  return entries.length > 0 ? path.join(dir, entries[0].name) : null;
}

module.exports = {
  GUIDED_GRAMMAR_TRACE_SCHEMA_VERSION,
  DEFAULT_GUIDED_GRAMMAR_TRACE_DIR,
  resolveGuidedGrammarTraceConfig,
  redactTraceValue,
  createGuidedGrammarTrace,
  formatGuidedGrammarTrace,
  findLatestGuidedGrammarTrace,
  resolveJsonPointer
};
