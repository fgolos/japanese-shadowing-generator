"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

const SUMMARY_SCHEMA_VERSION = "episode_evaluation_summary_v1";

const SCORE_DIMENSIONS = [
  "japaneseCorrectness",
  "naturalness",
  "grounding",
  "formatSuitability",
  "pedagogicalUsefulness",
  "progressionAndRepetition",
  "levelAppropriateness",
  "overallUsefulness"
];

const CSV_COLUMNS = [
  "RunId",
  "ExecutionId",
  "CaseId",
  "Repetition",
  "Tags",
  "InputMode",
  "RequestedPracticeFormat",
  "SelectedPracticeFormat",
  "CanonicalEpisodeType",
  "GroundingMode",
  "PlannerConfidence",
  "GenerationStatus",
  "DeterministicStatus",
  "DeterministicFailures",
  "DeterministicWarnings",
  "AiJudgeStatus",
  "AiJudgeErrorCode",
  "JapaneseCorrectness",
  "Naturalness",
  "Grounding",
  "FormatSuitability",
  "PedagogicalUsefulness",
  "ProgressionAndRepetition",
  "LevelAppropriateness",
  "OverallUsefulness",
  "ManualReviewPriority",
  "TargetDurationSec",
  "ActualDurationSec",
  "DurationRatio",
  "GenerationElapsedSec",
  "AudioBytes",
  "ScriptCharacters",
  "LessonId",
  "ErrorCodes",
  "JapaneseProductionWindows",
  "ShortestJapaneseProductionWindowMs",
  "ComprehensionWindows",
  "RepeatWindows",
  "ShadowWindows"
];

// What the automated outcome means, shown wherever it is displayed so a green
// status is not read as "this episode is good practice".
const STRUCTURAL_OUTCOME_NOTE =
  "These outcomes are structural: generation succeeded and the episode is well-formed and playable. "
  + "They do not show that the Japanese is natural or that the practice is useful. "
  + "Only listening to the episode can show that.";

// Escape text for safe inclusion in HTML text/attribute contexts. Generated
// content is never trusted; this prevents HTML/script injection.
function escapeHtml(value) {
  return String(value === null || typeof value === "undefined" ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function csvCell(value) {
  const text = value === null || typeof value === "undefined" ? "" : String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, "\"\"")}"`;
  }
  return text;
}

function readJsonIfExists(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (_error) {
    return null;
  }
}

// Classify a request by its input modality. Mirrors the corpus-level derivation
// in cli.js so that dry-run plans and produced runs agree.
//   - non-empty text + no images  -> text_only
//   - empty text + images         -> image_only
//   - non-empty text + images     -> text_plus_image
function deriveInputModeFromSummary(requestSummary) {
  const hasText = typeof requestSummary.text === "string" && requestSummary.text.trim().length > 0;
  const hasImages = Array.isArray(requestSummary.images) && requestSummary.images.length > 0;
  if (hasText && hasImages) {
    return "text_plus_image";
  }
  if (hasImages) {
    return "image_only";
  }
  return "text_only";
}

const INPUT_MODE_LABELS = {
  text_only: "text only",
  image_only: "image only",
  text_plus_image: "text + image"
};

// The five distinct outcome categories surfaced in reports and the dashboard.
// These replace the previously ambiguous "deterministic missing" bucket.
const DISPLAY_STATUS = Object.freeze({
  GENERATION_FAILED: "generation_failed",
  PASS: "pass",
  WARNING: "warning",
  FAIL: "fail",
  DATA_MISSING: "evaluation_data_missing"
});

// Distinguish failure types for an execution:
//   - generation_failed: generation itself failed (no episode produced).
//   - pass / warning / fail: a deterministic evaluation exists and graded it.
//   - evaluation_data_missing: run storage is incomplete or corrupted (no
//     deterministic evaluation was ever recorded for a non-failed execution).
function resolveDisplayStatus(record) {
  const det = record.deterministic;
  const generationFailed = record.generationStatus === "failed"
    || (det && det.generationSucceeded === false);
  if (generationFailed) {
    return DISPLAY_STATUS.GENERATION_FAILED;
  }
  if (!det) {
    return DISPLAY_STATUS.DATA_MISSING;
  }
  return det.status;
}

function extractChecks(record, statuses) {
  const det = record.deterministic;
  if (!det || !Array.isArray(det.checks)) {
    return [];
  }
  return det.checks
    .filter((check) => statuses.includes(check.status))
    .map((check) => ({ id: check.id, message: check.message || "" }));
}

// Assemble per-execution records from a run directory on disk.
function loadRunRecords(runStore) {
  const records = [];
  let executionIds = [];
  try {
    executionIds = fs.readdirSync(runStore.executionsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch (_error) {
    executionIds = [];
  }

  for (const executionId of executionIds) {
    const dir = runStore.executionDir(executionId);
    const status = readJsonIfExists(path.join(dir, "status.json")) || {};
    const requestSummary = readJsonIfExists(path.join(dir, "request-summary.json")) || {};
    const deterministic = readJsonIfExists(path.join(dir, "deterministic-evaluation.json"));
    const aiReview = readJsonIfExists(path.join(dir, "ai-review.json"));
    const metrics = deterministic && deterministic.metrics ? deterministic.metrics : {};

    // AI judge status is one of: ok | failed | missing | off | not_applicable.
    //   - generation failed         -> not_applicable (no episode to judge)
    //   - judge mode off            -> off
    //   - ai-review.json ok:true    -> ok
    //   - ai-review.json ok:false   -> failed
    //   - judge requested, no file  -> missing
    const generationFailed = status.state === "failed"
      || (deterministic && deterministic.generationSucceeded === false);
    let aiStatus;
    if (generationFailed) {
      aiStatus = "not_applicable";
    } else if (aiReview) {
      aiStatus = aiReview.ok === false ? "failed" : "ok";
    } else {
      aiStatus = status.judge === "ai" ? "missing" : "off";
    }
    const aiErrorCode = aiReview && aiReview.ok === false && typeof aiReview.errorCode === "string"
      ? aiReview.errorCode
      : "";
    const aiMessage = aiReview && aiReview.ok === false && typeof aiReview.message === "string"
      ? aiReview.message
      : "";
    const scores = aiReview && aiReview.review && aiReview.review.scores ? aiReview.review.scores : {};

    const errorCodes = Array.isArray(status.errorCodes) && status.errorCodes.length
      ? status.errorCodes
      : (Array.isArray(metrics.errorCodes) ? metrics.errorCodes : []);
    const orchestrationStage = status.orchestrationStage
      || (metrics && metrics.orchestrationStage)
      || null;

    const record = {
      executionId,
      caseId: status.caseId || requestSummary.caseId || "",
      repetition: status.repetition || 1,
      title: requestSummary.title || "",
      requestText: typeof requestSummary.text === "string" ? requestSummary.text : "",
      inputMode: deriveInputModeFromSummary(requestSummary),
      requestedPracticeFormat: requestSummary.requestedPracticeFormat || (metrics && metrics.requestedFormat) || "",
      targetDurationSec: typeof requestSummary.targetDurationSec === "number" ? requestSummary.targetDurationSec : null,
      tags: Array.isArray(requestSummary.tags) ? requestSummary.tags : [],
      generationStatus: status.state || "",
      orchestrationStage,
      lessonId: status.lessonId || "",
      errorCodes,
      hasAudio: fs.existsSync(path.join(dir, "audio.mp3")),
      hasScript: fs.existsSync(path.join(dir, "script.txt")),
      hasResponse: fs.existsSync(path.join(dir, "response.json")),
      hasAiReviewFile: fs.existsSync(path.join(dir, "ai-review.json")),
      hasDeterministicFile: fs.existsSync(path.join(dir, "deterministic-evaluation.json")),
      sourceImages: listSourceImages(dir),
      metrics,
      deterministic: deterministic || null,
      aiStatus,
      aiErrorCode,
      aiMessage,
      aiReview: aiReview || null,
      scores
    };
    record.displayStatus = resolveDisplayStatus(record);
    record.failingChecks = extractChecks(record, ["fail"]);
    record.warningChecks = extractChecks(record, ["warning"]);
    records.push(record);
  }

  return records;
}

function listSourceImages(dir) {
  try {
    return fs.readdirSync(path.join(dir, "source-images"))
      .filter((name) => /\.(png|jpe?g|webp|gif)$/i.test(name))
      .sort();
  } catch (_error) {
    return [];
  }
}

function average(values) {
  const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (nums.length === 0) {
    return null;
  }
  return nums.reduce((sum, v) => sum + v, 0) / nums.length;
}

function buildSummary(runId, records) {
  const deterministicCounts = { pass: 0, warning: 0, fail: 0, generationFailed: 0, evaluationDataMissing: 0 };
  const errorCodeDistribution = {};
  const autoFormatSelection = {};
  const durationRatioBuckets = { "<0.6": 0, "0.6-0.8": 0, "0.8-1.2": 0, "1.2-1.4": 0, ">1.4": 0, "n/a": 0 };
  const inputModeCounts = { text_only: 0, image_only: 0, text_plus_image: 0 };
  const byFormat = {};
  const byTag = {};

  for (const record of records) {
    const inputMode = record.inputMode || "text_only";
    inputModeCounts[inputMode] = (inputModeCounts[inputMode] || 0) + 1;
    const displayStatus = record.displayStatus || resolveDisplayStatus(record);
    if (displayStatus === DISPLAY_STATUS.GENERATION_FAILED) {
      deterministicCounts.generationFailed += 1;
    } else if (displayStatus === DISPLAY_STATUS.DATA_MISSING) {
      deterministicCounts.evaluationDataMissing += 1;
    } else {
      deterministicCounts[displayStatus] = (deterministicCounts[displayStatus] || 0) + 1;
    }

    for (const code of record.errorCodes) {
      errorCodeDistribution[code] = (errorCodeDistribution[code] || 0) + 1;
    }

    const metrics = record.metrics || {};
    if (metrics.requestedFormat === "auto" && metrics.selectedFormat) {
      autoFormatSelection[metrics.selectedFormat] = (autoFormatSelection[metrics.selectedFormat] || 0) + 1;
    }

    const ratio = metrics.durationRatio;
    if (typeof ratio !== "number" || !Number.isFinite(ratio)) {
      durationRatioBuckets["n/a"] += 1;
    } else if (ratio < 0.6) {
      durationRatioBuckets["<0.6"] += 1;
    } else if (ratio < 0.8) {
      durationRatioBuckets["0.6-0.8"] += 1;
    } else if (ratio <= 1.2) {
      durationRatioBuckets["0.8-1.2"] += 1;
    } else if (ratio <= 1.4) {
      durationRatioBuckets["1.2-1.4"] += 1;
    } else {
      durationRatioBuckets[">1.4"] += 1;
    }

    const scores = record.scores || {};
    const formatKey = metrics.selectedFormat || "unknown";
    if (!byFormat[formatKey]) {
      byFormat[formatKey] = { count: 0, scoreLists: {} };
      SCORE_DIMENSIONS.forEach((d) => { byFormat[formatKey].scoreLists[d] = []; });
    }
    byFormat[formatKey].count += 1;
    SCORE_DIMENSIONS.forEach((d) => {
      if (typeof scores[d] === "number") {
        byFormat[formatKey].scoreLists[d].push(scores[d]);
      }
    });

    for (const tag of record.tags) {
      if (!byTag[tag]) {
        byTag[tag] = { count: 0, scoreLists: {} };
        SCORE_DIMENSIONS.forEach((d) => { byTag[tag].scoreLists[d] = []; });
      }
      byTag[tag].count += 1;
      SCORE_DIMENSIONS.forEach((d) => {
        if (typeof scores[d] === "number") {
          byTag[tag].scoreLists[d].push(scores[d]);
        }
      });
    }
  }

  const finalizeGroup = (group) => {
    const out = {};
    for (const key of Object.keys(group)) {
      const averages = {};
      SCORE_DIMENSIONS.forEach((d) => { averages[d] = average(group[key].scoreLists[d]); });
      out[key] = { count: group[key].count, averageScores: averages };
    }
    return out;
  };

  return {
    schemaVersion: SUMMARY_SCHEMA_VERSION,
    runId,
    generatedAt: new Date().toISOString(),
    executionCount: records.length,
    deterministicCounts,
    inputModeCounts,
    errorCodeDistribution,
    autoFormatSelection,
    durationRatioBuckets,
    byFormat: finalizeGroup(byFormat),
    byTag: finalizeGroup(byTag)
  };
}

function round(value, digits) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "";
  }
  return Number(value.toFixed(digits));
}

// One line saying how many times the episode asks the learner to speak, by what
// they are asked to do. Empty for runs recorded before these counts existed and
// for failed generations.
function describeResponseWindows(metrics) {
  const source = metrics && typeof metrics === "object" ? metrics : {};
  if (!Number.isInteger(source.japaneseProductionWindowCount)) {
    return "";
  }
  const shortestMs = source.shortestJapaneseProductionWindowMs;
  const shortest = Number.isFinite(shortestMs) ? ` (shortest ${round(shortestMs / 1000, 1)} s)` : "";
  return [
    `say Japanese before the answer: ${source.japaneseProductionWindowCount}${shortest}`,
    `say the meaning: ${source.comprehensionWindowCount ?? 0}`,
    `repeat: ${source.repeatWindowCount ?? 0}`,
    `shadow: ${source.shadowWindowCount ?? 0}`
  ].join(" · ");
}

function buildCsv(runId, records) {
  const lines = [CSV_COLUMNS.join(",")];
  for (const record of records) {
    const metrics = record.metrics || {};
    const scores = record.scores || {};
    const review = record.aiReview && record.aiReview.review ? record.aiReview.review : {};
    const row = [
      runId,
      record.executionId,
      record.caseId,
      record.repetition,
      record.tags.join("|"),
      record.inputMode,
      // Precedence: deterministic metrics requestedFormat first; otherwise the
      // request-summary requestedPracticeFormat (preserved on record), so failed
      // generations without deterministic metrics still report the format.
      metrics.requestedFormat || record.requestedPracticeFormat || "",
      metrics.selectedFormat || "",
      metrics.canonicalEpisodeType || "",
      metrics.groundingMode || "",
      round(metrics.plannerConfidence, 3),
      record.generationStatus,
      record.displayStatus || resolveDisplayStatus(record),
      record.deterministic ? record.deterministic.failureCount : "",
      record.deterministic ? record.deterministic.warningCount : "",
      record.aiStatus,
      record.aiErrorCode || "",
      scores.japaneseCorrectness ?? "",
      scores.naturalness ?? "",
      scores.grounding ?? "",
      scores.formatSuitability ?? "",
      scores.pedagogicalUsefulness ?? "",
      scores.progressionAndRepetition ?? "",
      scores.levelAppropriateness ?? "",
      scores.overallUsefulness ?? "",
      review.manualReviewPriority || "",
      metrics.targetDurationSec ?? "",
      round(metrics.actualDurationSec, 2),
      round(metrics.durationRatio, 3),
      round(metrics.elapsedGenerationSec, 2),
      metrics.audioBytes ?? "",
      metrics.scriptCharacters ?? "",
      record.lessonId,
      record.errorCodes.join("|"),
      metrics.japaneseProductionWindowCount ?? "",
      metrics.shortestJapaneseProductionWindowMs ?? "",
      metrics.comprehensionWindowCount ?? "",
      metrics.repeatWindowCount ?? "",
      metrics.shadowWindowCount ?? ""
    ];
    lines.push(row.map(csvCell).join(","));
  }
  return `${lines.join("\n")}\n`;
}

function renderDistribution(distribution) {
  const keys = Object.keys(distribution);
  if (keys.length === 0) {
    return "<p>None.</p>";
  }
  const rows = keys.map((key) =>
    `<tr><td>${escapeHtml(key)}</td><td>${escapeHtml(distribution[key])}</td></tr>`).join("");
  return `<table><thead><tr><th>Key</th><th>Count</th></tr></thead><tbody>${rows}</tbody></table>`;
}

const DISPLAY_STATUS_LABELS = {
  generation_failed: "generation failed",
  pass: "structural checks pass",
  warning: "structural checks warning",
  fail: "structural checks fail",
  evaluation_data_missing: "evaluation data missing"
};

function statusClass(displayStatus) {
  if (displayStatus === "pass") return "status-pass";
  if (displayStatus === "warning") return "status-warning";
  if (displayStatus === "fail" || displayStatus === "generation_failed") return "status-fail";
  return "status-missing";
}

// Render a table of average scores by group key (format or tag).
function renderScoreAverages(group) {
  const keys = Object.keys(group || {});
  if (keys.length === 0) {
    return "<p>No scored executions.</p>";
  }
  const head = `<tr><th>Key</th><th>Count</th>${SCORE_DIMENSIONS
    .map((d) => `<th>${escapeHtml(d)}</th>`).join("")}</tr>`;
  const rows = keys.sort().map((key) => {
    const entry = group[key] || { count: 0, averageScores: {} };
    const cells = SCORE_DIMENSIONS.map((d) => {
      const value = entry.averageScores ? entry.averageScores[d] : null;
      return `<td>${escapeHtml(round(value, 2))}</td>`;
    }).join("");
    return `<tr><td>${escapeHtml(key)}</td><td>${escapeHtml(entry.count)}</td>${cells}</tr>`;
  }).join("");
  return `<table><thead>${head}</thead><tbody>${rows}</tbody></table>`;
}

function buildHtml(summary, records) {
  const det = summary.deterministicCounts;
  const inputModes = summary.inputModeCounts || { text_only: 0, image_only: 0, text_plus_image: 0 };
  const executionRows = records.map((record) => {
    const metrics = record.metrics || {};
    const dir = `executions/${encodeURIComponent(record.executionId)}`;
    const displayStatus = record.displayStatus || resolveDisplayStatus(record);
    const audioCell = record.hasAudio
      ? `<audio controls preload="none" src="${escapeHtml(`${dir}/audio.mp3`)}"></audio>`
      : "—";
    const imageCells = record.sourceImages.map((name) =>
      `<img class="thumb" alt="source image" src="${escapeHtml(`${dir}/source-images/${name}`)}" />`).join(" ");

    const statusLabel = DISPLAY_STATUS_LABELS[displayStatus] || displayStatus;
    const errorCodeText = record.errorCodes.length
      ? `<div><small>error codes: ${escapeHtml(record.errorCodes.join(", "))}</small></div>`
      : "";
    const stageText = record.orchestrationStage
      ? `<div><small>stage: ${escapeHtml(record.orchestrationStage)}</small></div>`
      : "";
    const failingChecks = record.failingChecks || extractChecks(record, ["fail"]);
    const warningChecks = record.warningChecks || extractChecks(record, ["warning"]);
    const failingIds = failingChecks.map((c) => c.id);
    const warningIds = warningChecks.map((c) => c.id);
    const failingText = failingIds.length
      ? `<div><small>failing checks: ${escapeHtml(failingIds.join(", "))}</small></div>`
      : "";
    const warningText = warningIds.length
      ? `<div><small>warning checks: ${escapeHtml(warningIds.join(", "))}</small></div>`
      : "";

    // Only link to artifacts that actually exist on disk.
    const links = [];
    if (record.hasScript) links.push(`<a href="${escapeHtml(`${dir}/script.txt`)}">script</a>`);
    if (record.hasResponse) links.push(`<a href="${escapeHtml(`${dir}/response.json`)}">response</a>`);
    if (record.hasDeterministicFile) links.push(`<a href="${escapeHtml(`${dir}/deterministic-evaluation.json`)}">checks</a>`);
    if (record.hasAiReviewFile) links.push(`<a href="${escapeHtml(`${dir}/ai-review.json`)}">ai</a>`);
    const linksCell = links.length ? links.join(" · ") : "—";

    const aiCell = record.aiStatus === "failed" && record.aiErrorCode
      ? `${escapeHtml(record.aiStatus)}<br/><small>${escapeHtml(record.aiErrorCode)}</small>`
      : escapeHtml(record.aiStatus);

    return `<tr>
      <td>${escapeHtml(record.executionId)}<br/><small>${escapeHtml(record.title)}</small></td>
      <td>${escapeHtml(record.tags.join(", "))}</td>
      <td>${escapeHtml(INPUT_MODE_LABELS[record.inputMode] || record.inputMode || "")}</td>
      <td>${escapeHtml(record.requestedPracticeFormat || metrics.requestedFormat)} &rarr; ${escapeHtml(metrics.selectedFormat)}</td>
      <td class="${statusClass(displayStatus)}">${escapeHtml(statusLabel)}${errorCodeText}${stageText}${failingText}${warningText}</td>
      <td>${aiCell}</td>
      <td>${escapeHtml(round(metrics.durationRatio, 2))}</td>
      <td>${escapeHtml(describeResponseWindows(metrics) || "—")}</td>
      <td>${audioCell}</td>
      <td>${imageCells}</td>
      <td>${linksCell}</td>
    </tr>`;
  }).join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Evaluation report ${escapeHtml(summary.runId)}</title>
<style>
  body { font-family: -apple-system, Segoe UI, Roboto, sans-serif; margin: 1.5rem; color: #1c1c1c; }
  h1, h2 { font-weight: 600; }
  table { border-collapse: collapse; width: 100%; margin-bottom: 1.5rem; }
  th, td { border: 1px solid #d0d0d0; padding: 0.4rem 0.6rem; text-align: left; vertical-align: top; font-size: 0.9rem; }
  th { background: #f3f3f3; }
  .thumb { max-width: 90px; max-height: 90px; border: 1px solid #ccc; }
  audio { width: 220px; }
  .status-pass { color: #176f2c; font-weight: 600; }
  .status-warning { color: #8a6d00; font-weight: 600; }
  .status-fail { color: #b3261e; font-weight: 600; }
  .status-missing { color: #555; font-weight: 600; }
  .grid { display: flex; flex-wrap: wrap; gap: 2rem; }
  .grid > div { min-width: 220px; }
</style>
</head>
<body>
<h1>Episode evaluation report</h1>
<p>Run: <strong>${escapeHtml(summary.runId)}</strong> · Generated: ${escapeHtml(summary.generatedAt)} · Executions: ${escapeHtml(summary.executionCount)}</p>
<h2>Outcomes</h2>
<p>
  <span class="status-fail">generation failed: ${escapeHtml(det.generationFailed || 0)}</span> ·
  <span class="status-pass">structural checks pass: ${escapeHtml(det.pass || 0)}</span> ·
  <span class="status-warning">structural checks warning: ${escapeHtml(det.warning || 0)}</span> ·
  <span class="status-fail">structural checks fail: ${escapeHtml(det.fail || 0)}</span> ·
  <span class="status-missing">evaluation data missing: ${escapeHtml(det.evaluationDataMissing || 0)}</span>
</p>
<p><small>${escapeHtml(STRUCTURAL_OUTCOME_NOTE)}</small></p>
<h2>Input modes</h2>
<p>
  text only: ${escapeHtml(inputModes.text_only || 0)} ·
  image only: ${escapeHtml(inputModes.image_only || 0)} ·
  text + image: ${escapeHtml(inputModes.text_plus_image || 0)}
</p>
<div class="grid">
  <div><h2>Auto format selection</h2>${renderDistribution(summary.autoFormatSelection)}</div>
  <div><h2>Error codes</h2>${renderDistribution(summary.errorCodeDistribution)}</div>
  <div><h2>Duration ratio</h2>${renderDistribution(summary.durationRatioBuckets)}</div>
</div>
<h2>Average scores by practice format</h2>
${renderScoreAverages(summary.byFormat)}
<h2>Average scores by tag</h2>
${renderScoreAverages(summary.byTag)}
<h2>Executions</h2>
<table>
  <thead><tr>
    <th>Execution</th><th>Tags</th><th>Input</th><th>Format</th><th>Outcome</th><th>AI</th>
    <th>Ratio</th><th>Speaking windows</th><th>Audio</th><th>Images</th><th>Artifacts</th>
  </tr></thead>
  <tbody>${executionRows}</tbody>
</table>
<p><small>Reports are produced from local files only. No external CDN or analytics is used.</small></p>
</body>
</html>
`;
}

async function generateReports(runStore) {
  const records = loadRunRecords(runStore);
  const summary = buildSummary(runStore.runId, records);
  const csv = buildCsv(runStore.runId, records);
  const html = buildHtml(summary, records);

  await fsp.mkdir(runStore.runDir, { recursive: true });
  await fsp.writeFile(path.join(runStore.runDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  await fsp.writeFile(path.join(runStore.runDir, "summary.csv"), csv, "utf8");
  await fsp.writeFile(path.join(runStore.runDir, "report.html"), html, "utf8");

  return { summary, csv, html, records };
}

module.exports = {
  SUMMARY_SCHEMA_VERSION,
  SCORE_DIMENSIONS,
  CSV_COLUMNS,
  DISPLAY_STATUS,
  STRUCTURAL_OUTCOME_NOTE,
  describeResponseWindows,
  resolveDisplayStatus,
  deriveInputModeFromSummary,
  extractChecks,
  escapeHtml,
  csvCell,
  loadRunRecords,
  buildSummary,
  buildCsv,
  buildHtml,
  generateReports
};
