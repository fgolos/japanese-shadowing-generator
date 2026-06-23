"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createRunStore } = require("./runStore");
const { loadRunRecords, escapeHtml } = require("./reportBuilder");

const COMPARISON_SCHEMA_VERSION = "episode_evaluation_comparison_v1";

const AI_DIMENSIONS = [
  "japaneseCorrectness",
  "naturalness",
  "grounding",
  "formatSuitability",
  "pedagogicalUsefulness",
  "progressionAndRepetition",
  "levelAppropriateness",
  "overallUsefulness"
];

const HUMAN_DIMENSIONS = AI_DIMENSIONS.concat(["audioAndShadowingExperience"]);

function readHumanReviews(runStore) {
  try {
    const raw = fs.readFileSync(path.join(runStore.runDir, "human-review.json"), "utf8");
    const parsed = JSON.parse(raw);
    return (parsed && parsed.reviews) || {};
  } catch (_error) {
    return {};
  }
}

function indexByExecutionId(records) {
  const map = new Map();
  for (const record of records) {
    map.set(record.executionId, record);
  }
  return map;
}

function average(values) {
  const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (nums.length === 0) {
    return null;
  }
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function criticalIssueCodes(record) {
  const issues = record && record.aiReview && record.aiReview.review
    && Array.isArray(record.aiReview.review.criticalIssues)
    ? record.aiReview.review.criticalIssues
    : [];
  return new Set(issues.filter((issue) => issue && issue.severity === "critical" && issue.code).map((issue) => issue.code));
}

// Compare a candidate run against a baseline run. Returns the comparison object.
function compareRecordSets(baselineRecords, candidateRecords, baselineHuman, candidateHuman, ids) {
  const baselineMap = indexByExecutionId(baselineRecords);
  const candidateMap = indexByExecutionId(candidateRecords);

  const allIds = new Set([...baselineMap.keys(), ...candidateMap.keys()]);
  const matched = [];
  const missingInCandidate = [];
  const extraInCandidate = [];

  const deterministicRegressions = [];
  const deterministicImprovements = [];
  const formatSelectionChanges = [];
  const durationRatioChanges = [];
  const newCriticalIssues = [];
  const resolvedCriticalIssues = [];

  const aiDeltas = {};
  const humanDeltas = {};
  AI_DIMENSIONS.forEach((d) => { aiDeltas[d] = []; });
  HUMAN_DIMENSIONS.forEach((d) => { humanDeltas[d] = []; });

  const rank = { pass: 0, warning: 1, fail: 2, missing: 3 };

  for (const executionId of [...allIds].sort()) {
    const baseRecord = baselineMap.get(executionId);
    const candRecord = candidateMap.get(executionId);

    if (baseRecord && !candRecord) {
      missingInCandidate.push(executionId);
      continue;
    }
    if (!baseRecord && candRecord) {
      extraInCandidate.push(executionId);
      continue;
    }

    matched.push(executionId);

    const baseStatus = baseRecord.deterministic ? baseRecord.deterministic.status : "missing";
    const candStatus = candRecord.deterministic ? candRecord.deterministic.status : "missing";
    if (rank[candStatus] > rank[baseStatus]) {
      deterministicRegressions.push({ executionId, from: baseStatus, to: candStatus });
    } else if (rank[candStatus] < rank[baseStatus]) {
      deterministicImprovements.push({ executionId, from: baseStatus, to: candStatus });
    }

    const baseSelected = baseRecord.metrics && baseRecord.metrics.selectedFormat;
    const candSelected = candRecord.metrics && candRecord.metrics.selectedFormat;
    const isAuto = (baseRecord.metrics && baseRecord.metrics.requestedFormat === "auto")
      || (candRecord.metrics && candRecord.metrics.requestedFormat === "auto");
    if (isAuto && baseSelected !== candSelected) {
      formatSelectionChanges.push({ executionId, from: baseSelected || null, to: candSelected || null });
    }

    const baseRatio = baseRecord.metrics && baseRecord.metrics.durationRatio;
    const candRatio = candRecord.metrics && candRecord.metrics.durationRatio;
    if (typeof baseRatio === "number" && typeof candRatio === "number") {
      durationRatioChanges.push({ executionId, from: baseRatio, to: candRatio, delta: candRatio - baseRatio });
    }

    const baseScores = baseRecord.aiReview && baseRecord.aiReview.review ? baseRecord.aiReview.review.scores || {} : {};
    const candScores = candRecord.aiReview && candRecord.aiReview.review ? candRecord.aiReview.review.scores || {} : {};
    AI_DIMENSIONS.forEach((d) => {
      if (typeof baseScores[d] === "number" && typeof candScores[d] === "number") {
        aiDeltas[d].push(candScores[d] - baseScores[d]);
      }
    });

    const baseHumanScores = (baselineHuman[executionId] && baselineHuman[executionId].scores) || {};
    const candHumanScores = (candidateHuman[executionId] && candidateHuman[executionId].scores) || {};
    HUMAN_DIMENSIONS.forEach((d) => {
      if (typeof baseHumanScores[d] === "number" && typeof candHumanScores[d] === "number") {
        humanDeltas[d].push(candHumanScores[d] - baseHumanScores[d]);
      }
    });

    const baseCodes = criticalIssueCodes(baseRecord);
    const candCodes = criticalIssueCodes(candRecord);
    for (const code of candCodes) {
      if (!baseCodes.has(code)) {
        newCriticalIssues.push({ executionId, code });
      }
    }
    for (const code of baseCodes) {
      if (!candCodes.has(code)) {
        resolvedCriticalIssues.push({ executionId, code });
      }
    }
  }

  const finalizeDeltas = (deltas, dims) => {
    const out = {};
    dims.forEach((d) => { out[d] = average(deltas[d]); });
    return out;
  };

  return {
    schemaVersion: COMPARISON_SCHEMA_VERSION,
    baselineRunId: ids.baselineRunId,
    candidateRunId: ids.candidateRunId,
    generatedAt: new Date().toISOString(),
    matchedCount: matched.length,
    missingInCandidate,
    extraInCandidate,
    deterministic: {
      regressions: deterministicRegressions,
      improvements: deterministicImprovements
    },
    averageAiScoreDeltas: finalizeDeltas(aiDeltas, AI_DIMENSIONS),
    averageHumanScoreDeltas: finalizeDeltas(humanDeltas, HUMAN_DIMENSIONS),
    formatSelectionChanges,
    durationRatioChanges,
    criticalIssues: {
      introduced: newCriticalIssues,
      resolved: resolvedCriticalIssues
    },
    evidenceNote: "Automated, AI, and human evidence are distinct. A candidate is never declared better solely from the AI judge."
  };
}

function renderList(items, formatter) {
  if (!items || items.length === 0) {
    return "<p>None.</p>";
  }
  return `<ul>${items.map((item) => `<li>${formatter(item)}</li>`).join("")}</ul>`;
}

function buildComparisonHtml(comparison) {
  const aiRows = AI_DIMENSIONS.map((d) =>
    `<tr><td>${escapeHtml(d)}</td><td>${escapeHtml(formatDelta(comparison.averageAiScoreDeltas[d]))}</td></tr>`).join("");
  const humanRows = HUMAN_DIMENSIONS.map((d) =>
    `<tr><td>${escapeHtml(d)}</td><td>${escapeHtml(formatDelta(comparison.averageHumanScoreDeltas[d]))}</td></tr>`).join("");

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8" />
<title>Comparison ${escapeHtml(comparison.candidateRunId)} vs ${escapeHtml(comparison.baselineRunId)}</title>
<style>
  body { font-family: -apple-system, Segoe UI, Roboto, sans-serif; margin: 1.5rem; }
  table { border-collapse: collapse; margin-bottom: 1.5rem; }
  th, td { border: 1px solid #ccc; padding: 0.4rem 0.7rem; }
</style></head><body>
<h1>Run comparison</h1>
<p>Candidate <strong>${escapeHtml(comparison.candidateRunId)}</strong> vs baseline <strong>${escapeHtml(comparison.baselineRunId)}</strong></p>
<p>${escapeHtml(comparison.evidenceNote)}</p>
<h2>Deterministic</h2>
<h3>Regressions</h3>${renderList(comparison.deterministic.regressions, (i) => `${escapeHtml(i.executionId)}: ${escapeHtml(i.from)} &rarr; ${escapeHtml(i.to)}`)}
<h3>Improvements</h3>${renderList(comparison.deterministic.improvements, (i) => `${escapeHtml(i.executionId)}: ${escapeHtml(i.from)} &rarr; ${escapeHtml(i.to)}`)}
<h2>Average AI score deltas</h2><table><thead><tr><th>Dimension</th><th>Delta</th></tr></thead><tbody>${aiRows}</tbody></table>
<h2>Average human score deltas</h2><table><thead><tr><th>Dimension</th><th>Delta</th></tr></thead><tbody>${humanRows}</tbody></table>
<h2>Auto format-selection changes</h2>${renderList(comparison.formatSelectionChanges, (i) => `${escapeHtml(i.executionId)}: ${escapeHtml(i.from)} &rarr; ${escapeHtml(i.to)}`)}
<h2>Critical issues introduced</h2>${renderList(comparison.criticalIssues.introduced, (i) => `${escapeHtml(i.executionId)}: ${escapeHtml(i.code)}`)}
<h2>Critical issues resolved</h2>${renderList(comparison.criticalIssues.resolved, (i) => `${escapeHtml(i.executionId)}: ${escapeHtml(i.code)}`)}
<h2>Missing in candidate</h2>${renderList(comparison.missingInCandidate, (i) => escapeHtml(i))}
<h2>Extra in candidate</h2>${renderList(comparison.extraInCandidate, (i) => escapeHtml(i))}
<h2>Per-case side-by-side</h2>
${renderList(comparison.durationRatioChanges, (i) =>
    `${escapeHtml(i.executionId)}: ratio ${escapeHtml(formatDelta(i.delta))} ` +
    `(<a href="../${escapeHtml(comparison.baselineRunId)}/executions/${escapeHtml(i.executionId)}/script.txt">baseline</a> · ` +
    `<a href="executions/${escapeHtml(i.executionId)}/script.txt">candidate</a>)`)}
</body></html>
`;
}

function formatDelta(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "n/a";
  }
  const rounded = Number(value.toFixed(3));
  return rounded > 0 ? `+${rounded}` : String(rounded);
}

async function runComparison(options) {
  const cfg = options && typeof options === "object" ? options : {};
  const runsRoot = cfg.runsRoot;
  const baselineRunId = cfg.baselineRunId;
  const candidateRunId = cfg.candidateRunId;

  const baselineStore = createRunStore({ runsRoot, runId: baselineRunId });
  const candidateStore = createRunStore({ runsRoot, runId: candidateRunId });

  const baselineRecords = loadRunRecords(baselineStore);
  const candidateRecords = loadRunRecords(candidateStore);
  const baselineHuman = readHumanReviews(baselineStore);
  const candidateHuman = readHumanReviews(candidateStore);

  const comparison = compareRecordSets(
    baselineRecords,
    candidateRecords,
    baselineHuman,
    candidateHuman,
    { baselineRunId, candidateRunId }
  );

  const html = buildComparisonHtml(comparison);
  const jsonPath = path.join(candidateStore.runDir, `comparison-to-${baselineRunId}.json`);
  const htmlPath = path.join(candidateStore.runDir, `comparison-to-${baselineRunId}.html`);
  await fsp.mkdir(candidateStore.runDir, { recursive: true });
  await fsp.writeFile(jsonPath, `${JSON.stringify(comparison, null, 2)}\n`, "utf8");
  await fsp.writeFile(htmlPath, html, "utf8");

  return { comparison, jsonPath, htmlPath, html };
}

module.exports = {
  COMPARISON_SCHEMA_VERSION,
  AI_DIMENSIONS,
  HUMAN_DIMENSIONS,
  compareRecordSets,
  buildComparisonHtml,
  runComparison
};
