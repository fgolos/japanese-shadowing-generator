"use strict";

const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { writeJsonAtomic } = require("./runStore");
const { loadRunRecords, describeResponseWindows, STRUCTURAL_OUTCOME_NOTE } = require("./reportBuilder");

const HUMAN_REVIEW_SCHEMA_VERSION = "episode_human_review_v1";
const REVIEW_HOST = "127.0.0.1";

const HUMAN_SCORE_DIMENSIONS = [
  "japaneseCorrectness",
  "naturalness",
  "grounding",
  "formatSuitability",
  "pedagogicalUsefulness",
  "progressionAndRepetition",
  "levelAppropriateness",
  "audioAndShadowingExperience",
  "overallUsefulness"
];

// Friendly names and one-line descriptions for each human scoring dimension,
// shown in the dashboard so reviewers do not have to interpret camelCase keys.
const HUMAN_SCORE_DIMENSION_META = [
  { key: "japaneseCorrectness", label: "Japanese correctness", description: "Grammar, particles, conjugation, and word choice are correct." },
  { key: "naturalness", label: "Naturalness", description: "Sounds like natural Japanese a native speaker would actually say." },
  { key: "grounding", label: "Grounding", description: "Faithful to the source text/images and the requested topic." },
  { key: "formatSuitability", label: "Format suitability", description: "Content fits the selected practice format." },
  { key: "pedagogicalUsefulness", label: "Pedagogical usefulness", description: "Actually helps the learner practise and improve." },
  { key: "progressionAndRepetition", label: "Progression & repetition", description: "Sensible ordering and useful, not excessive, repetition." },
  { key: "levelAppropriateness", label: "Level appropriateness", description: "Matches a lower-intermediate (Genki II ~L16) learner." },
  { key: "audioAndShadowingExperience", label: "Audio & shadowing experience", description: "Pacing, pauses, and audio support comfortable shadowing." },
  { key: "overallUsefulness", label: "Overall usefulness", description: "Overall, how useful is this episode for the learner." }
];

const VERDICTS = new Set(["accept", "needs_work", "reject"]);

// Friendly labels for the AI judge's eight scoring dimensions, used to render a
// structured (non-raw-JSON) AI review in the dashboard.
const AI_SCORE_DIMENSION_META = [
  { key: "japaneseCorrectness", label: "Japanese correctness" },
  { key: "naturalness", label: "Naturalness" },
  { key: "grounding", label: "Grounding" },
  { key: "formatSuitability", label: "Format suitability" },
  { key: "pedagogicalUsefulness", label: "Pedagogical usefulness" },
  { key: "progressionAndRepetition", label: "Progression & repetition" },
  { key: "levelAppropriateness", label: "Level appropriateness" },
  { key: "overallUsefulness", label: "Overall usefulness" }
];

const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif"
};

// Resolve a request path safely under the run directory. Returns the absolute
// path only when it stays inside runDir; otherwise null (path traversal). The
// leading "/" is stripped and the path is normalized before containment check.
function resolveSafePath(runDir, requestPath) {
  const decoded = (() => {
    try {
      return decodeURIComponent(requestPath);
    } catch (_error) {
      return null;
    }
  })();
  if (decoded === null) {
    return null;
  }
  if (decoded.includes("\0")) {
    return null;
  }
  const relative = decoded.replace(/^\/+/, "");
  const resolved = path.resolve(runDir, relative);
  const normalizedRoot = path.resolve(runDir);
  if (resolved !== normalizedRoot && !resolved.startsWith(normalizedRoot + path.sep)) {
    return null;
  }
  return resolved;
}

function validateReview(review) {
  if (!review || typeof review !== "object") {
    return { ok: false, error: "Review must be an object." };
  }
  const scores = review.scores && typeof review.scores === "object" ? review.scores : {};
  const cleanScores = {};
  for (const dim of HUMAN_SCORE_DIMENSIONS) {
    const value = scores[dim];
    if (typeof value !== "undefined" && value !== null) {
      if (!Number.isInteger(value) || value < 1 || value > 5) {
        return { ok: false, error: `Score ${dim} must be an integer 1-5.` };
      }
      cleanScores[dim] = value;
    }
  }
  if (typeof review.verdict !== "undefined" && review.verdict !== null && !VERDICTS.has(review.verdict)) {
    return { ok: false, error: "Verdict must be accept, needs_work, or reject." };
  }
  return {
    ok: true,
    review: {
      scores: cleanScores,
      verdict: review.verdict || null,
      notes: typeof review.notes === "string" ? review.notes : "",
      reviewedAt: new Date().toISOString()
    }
  };
}

async function readHumanReview(runStore) {
  try {
    const raw = await fsp.readFile(path.join(runStore.runDir, "human-review.json"), "utf8");
    return JSON.parse(raw);
  } catch (_error) {
    return { schemaVersion: HUMAN_REVIEW_SCHEMA_VERSION, runId: runStore.runId, reviews: {} };
  }
}

function upsertReview(existing, runId, executionId, review) {
  const base = existing && typeof existing === "object" ? existing : {};
  const reviews = base.reviews && typeof base.reviews === "object" ? { ...base.reviews } : {};
  reviews[executionId] = review;
  return {
    schemaVersion: HUMAN_REVIEW_SCHEMA_VERSION,
    runId,
    reviews
  };
}

async function writeHumanReview(runStore, data) {
  await writeJsonAtomic(path.join(runStore.runDir, "human-review.json"), data);
}

function buildHumanReviewCsv(humanReview) {
  const header = ["ExecutionId", ...HUMAN_SCORE_DIMENSIONS.map((d) => d[0].toUpperCase() + d.slice(1)), "Verdict", "Notes", "ReviewedAt"];
  const lines = [header.join(",")];
  const reviews = (humanReview && humanReview.reviews) || {};
  for (const executionId of Object.keys(reviews).sort()) {
    const review = reviews[executionId] || {};
    const scores = review.scores || {};
    const cells = [
      executionId,
      ...HUMAN_SCORE_DIMENSIONS.map((d) => scores[d] ?? ""),
      review.verdict || "",
      review.notes || "",
      review.reviewedAt || ""
    ];
    lines.push(cells.map((cell) => {
      const text = String(cell);
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, "\"\"")}"` : text;
    }).join(","));
  }
  return `${lines.join("\n")}\n`;
}

function sendJson(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(body);
}

function buildDashboardHtml(runId) {
  // The dashboard fetches state from the local API and renders all controls
  // client-side. All generated content is inserted via textContent / safe DOM
  // APIs, never innerHTML, so generated text cannot inject markup.
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Human review — ${runId.replace(/[<>&"']/g, "")}</title>
<style>
  body { font-family: -apple-system, Segoe UI, Roboto, sans-serif; margin: 1rem; color: #1c1c1c; }
  header { display: flex; gap: 1rem; align-items: center; flex-wrap: wrap; }
  .filters { display: flex; gap: 0.5rem; flex-wrap: wrap; margin: 0.75rem 0; align-items: center; }
  .card { border: 1px solid #d0d0d0; border-radius: 6px; padding: 1rem; margin-bottom: 1rem; }
  .card.failed { background: #fcf3f2; border-color: #e6b4ae; }
  .scores { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 0.6rem; margin: 0.6rem 0; }
  .score label { font-size: 0.85rem; display: block; font-weight: 600; }
  .score .desc { font-size: 0.75rem; color: #555; font-weight: 400; }
  label { font-size: 0.85rem; display: block; }
  pre { background: #f6f6f6; padding: 0.5rem; overflow:auto; max-height: 240px; font-size: 0.8rem; white-space: pre-wrap; }
  audio { width: 320px; }
  .thumb { max-width: 120px; max-height: 120px; border: 1px solid #ccc; margin-right: 4px; }
  .done { opacity: 0.65; }
  button { cursor: pointer; }
  .pill { padding: 1px 6px; border-radius: 10px; font-size: 0.75rem; margin-right: 4px; }
  .status-pass { background:#d8f2de; } .status-warning { background:#fbf0c6; }
  .status-fail { background:#f7d6d3; } .status-missing { background:#e3e3e3; }
  .status-generation_failed { background:#f7d6d3; }
  .ai-ok { background:#d8f2de; } .ai-failed { background:#f7d6d3; }
  .ai-missing { background:#fbf0c6; } .ai-off { background:#e3e3e3; } .ai-not_applicable { background:#e3e3e3; }
  .ai-panel { border:1px solid #cdd9e6; border-radius:6px; padding:0.5rem 0.75rem; margin:0.5rem 0; background:#f7fafe; }
  .ai-panel h4 { margin:0.2rem 0; font-size:0.9rem; }
  .ai-scores { display:grid; grid-template-columns:repeat(auto-fill,minmax(200px,1fr)); gap:0.2rem 0.8rem; font-size:0.8rem; }
  .ai-issue { border-left:3px solid #b3261e; padding-left:0.5rem; margin:0.4rem 0; }
  .ai-issue.minor { border-left-color:#8a6d00; }
  .ai-issue.major { border-left-color:#d2601a; }
  .ai-note { font-size:0.85rem; color:#555; }
  details.raw summary { cursor:pointer; font-size:0.8rem; color:#555; }
  .panel { background:#eef4fb; border:1px solid #c5d8ef; border-radius:6px; padding:0.75rem 1rem; margin-bottom:1rem; }
  .panel h2 { margin: 0.2rem 0; font-size: 1rem; }
  .panel ul { margin: 0.3rem 0; padding-left: 1.2rem; }
  .meta-row { margin: 0.3rem 0; font-size: 0.85rem; }
  .checks li.fail { color:#b3261e; } .checks li.warning { color:#8a6d00; }
  .failed-banner { font-weight:600; color:#b3261e; margin:0.4rem 0; }
  .saved-note { font-size:0.8rem; color:#176f2c; margin-left:0.5rem; }
</style>
</head>
<body>
<header>
  <h1>Human review</h1>
  <span id="completion"></span>
  <button id="prevUnresolved">◀ Prev unresolved</button>
  <button id="nextUnresolved">Next unresolved ▶</button>
  <a href="/api/export/human-review.json" download>Export JSON</a>
  <a href="/api/export/human-review.csv" download>Export CSV</a>
  <a href="/report.html">Open report</a>
</header>

<section class="panel" id="explanation">
  <h2>How to use this dashboard</h2>
  <ul>
    <li><strong>Deterministic evaluation</strong> (structural checks) — automated, objective checks (status ok, canonical formats, sync ordering, library playability, privacy, etc.). <em>pass</em> = all checks passed; <em>warning</em> = soft-quality concerns; <em>fail</em> = a hard rule was violated; <em>generation failed</em> = no episode was produced. A deterministic failure does <strong>not</strong> automatically mean you should reject the episode — it flags something to look at. A pass is <strong>not</strong> a quality judgement. ${STRUCTURAL_OUTCOME_NOTE}</li>
    <li><strong>Speaking windows</strong> — a count of the pauses in which the episode asks you to speak, by what you are asked to do: say Japanese <em>before</em> the model answer is played, say the meaning, repeat, or shadow. It is a count, not a judgement of whether the pauses are well placed or long enough.</li>
    <li><strong>AI review</strong> — an automated LLM judge's opinion (summary, per-dimension scores, strengths, and issues). It is advisory input, not a verdict.</li>
    <li><strong>Human review (you)</strong> — listen to the audio, read the transcript, and score the episode on each dimension (1–5), then record a verdict. Your judgement is the source of truth.</li>
  </ul>
  <div class="meta-row"><strong>Score anchors:</strong> 1 = unusable · 2 = weak · 3 = acceptable · 4 = good · 5 = excellent.</div>
  <div class="meta-row"><strong>Verdicts:</strong> <em>accept</em> = good enough to use as-is · <em>needs_work</em> = usable idea but requires fixes · <em>reject</em> = not usable.</div>
  <div class="meta-row">Generation failures are shown for diagnosis but are <strong>not human-reviewable</strong> and are excluded from review completion.</div>
</section>

<div class="filters">
  <input id="filterTag" placeholder="filter tag" />
  <input id="filterFormat" placeholder="filter selected format" />
  <select id="filterDet"><option value="">any deterministic</option><option>pass</option><option>warning</option><option>fail</option></select>
  <select id="filterVerdict"><option value="">any verdict</option><option>accept</option><option>needs_work</option><option>reject</option><option value="__none">unreviewed</option></select>
  <select id="filterType">
    <option value="">all executions</option>
    <option value="reviewable">reviewable only</option>
    <option value="technical">technical failures only</option>
  </select>
  <select id="filterInputMode">
    <option value="">any input mode</option>
    <option value="text_only">text only</option>
    <option value="image_only">image only</option>
    <option value="text_plus_image">text + image</option>
  </select>
  <select id="filterAi">
    <option value="">any AI judge</option>
    <option value="ok">ai ok</option>
    <option value="failed">ai failed</option>
    <option value="missing">ai missing</option>
    <option value="off">ai off</option>
    <option value="not_applicable">ai n/a</option>
  </select>
</div>
<div id="list"></div>
<script>
const DIMS = ${JSON.stringify(HUMAN_SCORE_DIMENSION_META)};
const AI_DIMS = ${JSON.stringify(AI_SCORE_DIMENSION_META)};
let state = { records: [], reviews: {} };
const cardIndex = new Map();   // executionId -> { el, setSaved }
let visibleOrder = [];         // executionIds in current visible order
let focusIndex = -1;           // pointer for prev/next unresolved navigation

async function load() {
  const res = await fetch('/api/state');
  state = await res.json();
  render();
}

function isReviewable(r) { return !r.generationFailed; }
function isReviewed(r) {
  const rev = state.reviews[r.executionId];
  return Boolean(rev && rev.verdict);
}

function passesFilters(r) {
  const tag = document.getElementById('filterTag').value.trim();
  const fmt = document.getElementById('filterFormat').value.trim();
  const det = document.getElementById('filterDet').value;
  const verdict = document.getElementById('filterVerdict').value;
  const type = document.getElementById('filterType').value;
  const ai = document.getElementById('filterAi').value;
  const inputMode = document.getElementById('filterInputMode').value;
  if (tag && !(r.tags || []).includes(tag)) return false;
  if (fmt && r.selectedFormat !== fmt) return false;
  if (det && (r.deterministicStatus || '') !== det) return false;
  if (ai && (r.aiStatus || '') !== ai) return false;
  if (inputMode && (r.inputMode || 'text_only') !== inputMode) return false;
  if (type === 'reviewable' && !isReviewable(r)) return false;
  if (type === 'technical' && isReviewable(r)) return false;
  const rev = state.reviews[r.executionId];
  if (verdict === '__none' && rev && rev.verdict) return false;
  if (verdict && verdict !== '__none' && (!rev || rev.verdict !== verdict)) return false;
  return true;
}

function updateCompletion() {
  const reviewable = state.records.filter(isReviewable);
  const reviewed = reviewable.filter(isReviewed).length;
  document.getElementById('completion').textContent =
    reviewed + ' / ' + reviewable.length + ' reviewable episodes reviewed';
}

function render() {
  const list = document.getElementById('list');
  list.textContent = '';
  cardIndex.clear();
  const visible = state.records.filter(passesFilters);
  visibleOrder = visible.map((r) => r.executionId);
  focusIndex = -1;
  for (const r of visible) { list.appendChild(renderCard(r)); }
  updateCompletion();
}

function addMeta(card, labelText, valueText) {
  if (!valueText && valueText !== 0) return;
  const div = document.createElement('div');
  div.className = 'meta-row';
  const b = document.createElement('strong');
  b.textContent = labelText + ': ';
  div.appendChild(b);
  const span = document.createElement('span');
  span.textContent = String(valueText);
  div.appendChild(span);
  card.appendChild(div);
}

function renderChecks(card, title, checks, cls) {
  if (!checks || checks.length === 0) return;
  const h = document.createElement('div');
  h.className = 'meta-row';
  const b = document.createElement('strong');
  b.textContent = title + ':';
  h.appendChild(b);
  card.appendChild(h);
  const ul = document.createElement('ul');
  ul.className = 'checks';
  for (const c of checks) {
    const li = document.createElement('li');
    li.className = cls;
    li.textContent = c.id + ' — ' + (c.message || '');
    ul.appendChild(li);
  }
  card.appendChild(ul);
}

// Render a collapsed diagnostics section for a failed AI review: the sanitized
// validation errors and, per attempt, the finish reason, output length, and a
// length-capped, redacted preview of the model output. Collapsed by default so
// it never dominates the card.
function renderAiDiagnostics(wrap, r) {
  const errors = Array.isArray(r.aiValidationErrors) ? r.aiValidationErrors : [];
  const diagnostics = r.aiDiagnostics && typeof r.aiDiagnostics === 'object' ? r.aiDiagnostics : null;
  const attempts = diagnostics && Array.isArray(diagnostics.attempts) ? diagnostics.attempts : [];
  if (errors.length === 0 && attempts.length === 0) {
    return;
  }
  const details = document.createElement('details');
  details.className = 'raw';
  const summary = document.createElement('summary');
  summary.textContent = 'Judge diagnostics';
  details.appendChild(summary);

  if (errors.length > 0) {
    const sh = document.createElement('strong');
    sh.textContent = 'Validation errors:';
    details.appendChild(sh);
    const ul = document.createElement('ul');
    ul.className = 'checks';
    for (const message of errors) {
      const li = document.createElement('li');
      li.textContent = String(message);
      ul.appendChild(li);
    }
    details.appendChild(ul);
  }

  attempts.forEach((attempt, index) => {
    const box = document.createElement('div');
    box.className = 'ai-issue';
    const title = document.createElement('strong');
    title.textContent = 'Attempt ' + (index + 1);
    box.appendChild(title);
    if (attempt && attempt.finishReason) addMeta(box, 'Finish reason', String(attempt.finishReason));
    if (attempt && typeof attempt.outputCharacters === 'number') addMeta(box, 'Output characters', String(attempt.outputCharacters));
    if (attempt && Array.isArray(attempt.parseErrors) && attempt.parseErrors.length) {
      const ul = document.createElement('ul');
      ul.className = 'checks';
      for (const message of attempt.parseErrors) {
        const li = document.createElement('li');
        li.textContent = String(message);
        ul.appendChild(li);
      }
      box.appendChild(ul);
    }
    if (attempt && attempt.rawOutputPreview) {
      const pre = document.createElement('pre');
      pre.textContent = String(attempt.rawOutputPreview);
      box.appendChild(pre);
    }
    details.appendChild(box);
  });

  wrap.appendChild(details);
}

function renderAiReview(card, r) {
  const wrap = document.createElement('div');
  wrap.className = 'ai-panel ai-' + (r.aiStatus || 'off');
  const head = document.createElement('h4');
  head.textContent = 'AI judge: ' + (r.aiStatus || 'off');
  wrap.appendChild(head);

  const note = (text) => {
    const p = document.createElement('div');
    p.className = 'ai-note';
    p.textContent = text;
    wrap.appendChild(p);
  };

  if (r.aiStatus === 'not_applicable') {
    note('No episode was generated for this execution, so there was nothing for the AI judge to review.');
    card.appendChild(wrap);
    return;
  }
  if (r.aiStatus === 'off') {
    note('AI judging was not requested for this execution.');
    card.appendChild(wrap);
    return;
  }
  if (r.aiStatus === 'missing') {
    note('AI judging was requested, but no AI review result was recorded for this execution. Run eval:rejudge to produce one.');
    card.appendChild(wrap);
    return;
  }
  if (r.aiStatus === 'failed') {
    note('The AI judge failed to produce a review for this execution.');
    if (r.aiErrorCode) addMeta(wrap, 'Error code', r.aiErrorCode);
    if (r.aiMessage) addMeta(wrap, 'Message', r.aiMessage);
    renderAiDiagnostics(wrap, r);
    card.appendChild(wrap);
    return;
  }

  // aiStatus === 'ok' — render a structured, friendly review.
  const review = r.aiReview || {};
  if (review.summary) {
    const p = document.createElement('div');
    p.className = 'ai-note';
    p.textContent = review.summary;
    wrap.appendChild(p);
  }
  addMeta(wrap, 'Manual review priority', review.manualReviewPriority);
  if (typeof review.confidence === 'number') addMeta(wrap, 'Confidence', String(review.confidence));

  const scores = review.scores || {};
  const scoreKeys = AI_DIMS.filter((d) => scores[d.key] != null);
  if (scoreKeys.length) {
    const sh = document.createElement('strong');
    sh.textContent = 'Scores (1–5):';
    wrap.appendChild(sh);
    const grid = document.createElement('div');
    grid.className = 'ai-scores';
    for (const d of scoreKeys) {
      const cell = document.createElement('div');
      cell.textContent = d.label + ': ' + scores[d.key];
      grid.appendChild(cell);
    }
    wrap.appendChild(grid);
  }

  if (Array.isArray(review.strengths) && review.strengths.length) {
    const sh = document.createElement('strong');
    sh.textContent = 'Strengths:';
    wrap.appendChild(sh);
    const ul = document.createElement('ul');
    ul.className = 'checks';
    for (const s of review.strengths) {
      const li = document.createElement('li');
      li.textContent = String(s);
      ul.appendChild(li);
    }
    wrap.appendChild(ul);
  }

  if (Array.isArray(review.criticalIssues) && review.criticalIssues.length) {
    const sh = document.createElement('strong');
    sh.textContent = 'Critical issues:';
    wrap.appendChild(sh);
    for (const issue of review.criticalIssues) {
      const box = document.createElement('div');
      box.className = 'ai-issue ' + (issue.severity || '');
      const title = document.createElement('div');
      const sev = document.createElement('strong');
      sev.textContent = '[' + (issue.severity || 'issue') + '] ' + (issue.code || '');
      title.appendChild(sev);
      box.appendChild(title);
      if (issue.location) addMeta(box, 'Location', issue.location);
      if (issue.explanation) addMeta(box, 'Explanation', issue.explanation);
      if (issue.suggestedFix) addMeta(box, 'Suggested fix', issue.suggestedFix);
      wrap.appendChild(box);
    }
  }

  // Collapsible raw JSON remains available for diagnosis only.
  const details = document.createElement('details');
  details.className = 'raw';
  const summary = document.createElement('summary');
  summary.textContent = 'Raw AI review JSON';
  details.appendChild(summary);
  const pre = document.createElement('pre');
  pre.textContent = JSON.stringify(review, null, 2);
  details.appendChild(pre);
  wrap.appendChild(details);

  card.appendChild(wrap);
}

function renderCard(r) {
  const dir = 'executions/' + encodeURIComponent(r.executionId);
  const card = document.createElement('div');
  card.className = 'card';
  const failed = r.generationFailed;
  if (failed) card.classList.add('failed');
  const existing = state.reviews[r.executionId] || { scores: {}, verdict: '', notes: '' };
  if (!failed && existing.verdict) card.classList.add('done');

  const h = document.createElement('h3');
  h.textContent = r.executionId + ' — ' + (r.title || '');
  card.appendChild(h);

  const meta = document.createElement('div');
  const detPill = document.createElement('span');
  detPill.className = 'pill status-' + (failed ? 'generation_failed' : (r.deterministicStatus || 'missing'));
  detPill.textContent = failed ? 'generation failed' : ('structural checks: ' + (r.deterministicStatus || 'missing'));
  meta.appendChild(detPill);
  card.appendChild(meta);

  addMeta(card, 'Original request', r.requestText || '(none)');
  addMeta(card, 'Format', (r.requestedFormat || '(auto)') + ' \\u2192 ' + (r.selectedFormat || '(n/a)'));
  addMeta(card, 'Generation status', r.generationStatus || '(unknown)');
  if (r.orchestrationStage) addMeta(card, 'Orchestration stage', r.orchestrationStage);
  if (r.errorCodes && r.errorCodes.length) addMeta(card, 'Error codes', r.errorCodes.join(', '));
  const durText = (r.targetDurationSec != null ? r.targetDurationSec + 's target' : 'target n/a')
    + ' / ' + (r.actualDurationSec != null ? Math.round(r.actualDurationSec) + 's actual' : 'actual n/a');
  addMeta(card, 'Duration', durText);
  if (r.responseWindows) addMeta(card, 'Speaking windows', r.responseWindows);
  const inputModeLabels = { text_only: 'text only', image_only: 'image only', text_plus_image: 'text + image' };
  addMeta(card, 'Input mode', inputModeLabels[r.inputMode] || r.inputMode || 'text only');

  renderChecks(card, 'Failing checks', r.failingChecks, 'fail');
  renderChecks(card, 'Warning checks', r.warningChecks, 'warning');

  // Source fixture thumbnails are shown BEFORE the AI review and transcript so a
  // reviewer can ground the generated content against the actual input image.
  if ((r.sourceImages || []).length) {
    const imgLabel = document.createElement('div');
    imgLabel.className = 'meta-row';
    const ib = document.createElement('strong');
    ib.textContent = 'Source images:';
    imgLabel.appendChild(ib);
    card.appendChild(imgLabel);
  }
  for (const name of (r.sourceImages || [])) {
    const img = document.createElement('img');
    img.className = 'thumb'; img.alt = 'source image'; img.src = dir + '/source-images/' + name;
    card.appendChild(img);
  }

  renderAiReview(card, r);

  if (failed) {
    const banner = document.createElement('div');
    banner.className = 'failed-banner';
    banner.textContent = 'Generation failed — not human-reviewable. No quality score is collected for this execution.';
    card.appendChild(banner);
    cardIndex.set(r.executionId, { el: card, setSaved: () => {} });
    return card;
  }

  if (r.hasAudio) {
    const audio = document.createElement('audio');
    audio.controls = true; audio.preload = 'none'; audio.src = dir + '/audio.mp3';
    card.appendChild(audio);
  }
  const transcript = document.createElement('pre');
  transcript.textContent = r.scriptText || '(no transcript)';
  card.appendChild(transcript);

  const scores = document.createElement('div');
  scores.className = 'scores';
  const inputs = {};
  for (const dim of DIMS) {
    const wrap = document.createElement('div');
    wrap.className = 'score';
    const label = document.createElement('label');
    label.textContent = dim.label;
    const desc = document.createElement('span');
    desc.className = 'desc';
    desc.textContent = dim.description;
    label.appendChild(document.createElement('br'));
    label.appendChild(desc);
    const select = document.createElement('select');
    const blank = document.createElement('option'); blank.value=''; blank.textContent='—'; select.appendChild(blank);
    for (let n = 1; n <= 5; n++) { const o = document.createElement('option'); o.value=String(n); o.textContent=String(n); select.appendChild(o); }
    if (existing.scores && existing.scores[dim.key]) select.value = String(existing.scores[dim.key]);
    wrap.appendChild(label); wrap.appendChild(select); scores.appendChild(wrap); inputs[dim.key] = select;
  }
  card.appendChild(scores);

  const verdictLabel = document.createElement('label'); verdictLabel.textContent = 'verdict';
  const verdict = document.createElement('select');
  for (const v of ['', 'accept', 'needs_work', 'reject']) { const o=document.createElement('option'); o.value=v; o.textContent=v||'—'; verdict.appendChild(o); }
  verdict.value = existing.verdict || '';
  verdictLabel.appendChild(verdict); card.appendChild(verdictLabel);

  const notes = document.createElement('textarea');
  notes.rows = 2; notes.style.width = '100%'; notes.placeholder = 'notes';
  notes.value = existing.notes || '';
  card.appendChild(notes);

  const saveBtn = document.createElement('button');
  saveBtn.textContent = 'Save review';
  const savedNote = document.createElement('span');
  savedNote.className = 'saved-note';
  const refreshSavedNote = () => {
    const rev = state.reviews[r.executionId];
    savedNote.textContent = rev && rev.reviewedAt
      ? 'Saved ' + new Date(rev.reviewedAt).toLocaleString() + (rev.verdict ? ' · ' + rev.verdict : '')
      : '';
  };
  refreshSavedNote();

  saveBtn.addEventListener('click', async () => {
    const payload = { scores: {}, verdict: verdict.value || null, notes: notes.value };
    for (const dim of DIMS) { if (inputs[dim.key].value) payload.scores[dim.key] = Number(inputs[dim.key].value); }
    saveBtn.disabled = true;
    savedNote.textContent = ' saving…';
    try {
      const res = await fetch('/api/reviews/' + encodeURIComponent(r.executionId), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (data.status === 'ok') {
        // Update internal state only; do NOT rebuild the list or jump the page.
        state.reviews[r.executionId] = data.review;
        if (data.review.verdict) card.classList.add('done'); else card.classList.remove('done');
        refreshSavedNote();
        updateCompletion();
      } else {
        savedNote.textContent = ' error: ' + (data.message || 'save failed');
      }
    } catch (_e) {
      savedNote.textContent = ' error saving';
    } finally {
      saveBtn.disabled = false;
    }
  });

  const actionRow = document.createElement('div');
  actionRow.appendChild(saveBtn);
  actionRow.appendChild(savedNote);
  card.appendChild(actionRow);

  cardIndex.set(r.executionId, { el: card, setSaved: refreshSavedNote });
  return card;
}

// Navigate to the next/prev unresolved reviewable card among visible cards.
// Both directions genuinely move relative to the current focus position.
function jumpUnresolved(direction) {
  const isUnresolved = (executionId) => {
    const r = state.records.find((x) => x.executionId === executionId);
    return r && isReviewable(r) && !isReviewed(r);
  };
  const n = visibleOrder.length;
  if (n === 0) return;
  let idx = focusIndex;
  for (let step = 0; step < n; step++) {
    idx += direction;
    if (idx < 0) idx = n - 1;
    if (idx >= n) idx = 0;
    if (isUnresolved(visibleOrder[idx])) {
      focusIndex = idx;
      const entry = cardIndex.get(visibleOrder[idx]);
      if (entry && entry.el) entry.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
  }
}

['filterTag','filterFormat','filterDet','filterVerdict','filterType'].forEach((id)=>document.getElementById(id).addEventListener('input', render));
['filterDet','filterVerdict','filterType','filterAi','filterInputMode'].forEach((id)=>document.getElementById(id).addEventListener('change', render));
document.getElementById('nextUnresolved').addEventListener('click', ()=>jumpUnresolved(1));
document.getElementById('prevUnresolved').addEventListener('click', ()=>jumpUnresolved(-1));
load();
</script>
</body>
</html>
`;
}

function buildStatePayload(runStore) {
  const records = loadRunRecords(runStore);
  const slim = records.map((record) => {
    let scriptText = "";
    try {
      scriptText = fs.readFileSync(path.join(runStore.executionDir(record.executionId), "script.txt"), "utf8");
    } catch (_error) {
      scriptText = "";
    }
    const metrics = record.metrics || {};
    const aiReviewBody = record.aiReview && record.aiReview.review ? record.aiReview.review : null;
    return {
      executionId: record.executionId,
      title: record.title,
      tags: record.tags,
      inputMode: record.inputMode || "text_only",
      requestText: record.requestText || "",
      requestedFormat: record.requestedPracticeFormat || metrics.requestedFormat || "",
      selectedFormat: metrics.selectedFormat || "",
      generationStatus: record.generationStatus || "",
      displayStatus: record.displayStatus,
      generationFailed: record.displayStatus === "generation_failed",
      orchestrationStage: record.orchestrationStage || null,
      errorCodes: Array.isArray(record.errorCodes) ? record.errorCodes : [],
      targetDurationSec: record.targetDurationSec,
      actualDurationSec: typeof metrics.actualDurationSec === "number" ? metrics.actualDurationSec : null,
      deterministicStatus: record.deterministic ? record.deterministic.status : "missing",
      responseWindows: describeResponseWindows(metrics),
      failingChecks: record.failingChecks || [],
      warningChecks: record.warningChecks || [],
      hasAudio: record.hasAudio,
      sourceImages: record.sourceImages,
      scriptText,
      aiStatus: record.aiStatus,
      aiErrorCode: record.aiErrorCode || "",
      aiMessage: record.aiMessage || "",
      aiReview: aiReviewBody,
      aiValidationErrors: record.aiReview && Array.isArray(record.aiReview.validationErrors)
        ? record.aiReview.validationErrors
        : [],
      aiDiagnostics: record.aiReview && record.aiReview.diagnostics && typeof record.aiReview.diagnostics === "object"
        ? record.aiReview.diagnostics
        : null
    };
  });
  return slim;
}

function createReviewServer(options) {
  const cfg = options && typeof options === "object" ? options : {};
  const runStore = cfg.runStore;
  if (!runStore) {
    throw new Error("createReviewServer requires a runStore.");
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${REVIEW_HOST}`);
      const pathname = url.pathname;

      if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(buildDashboardHtml(runStore.runId));
        return;
      }

      if (req.method === "GET" && pathname === "/api/state") {
        const records = buildStatePayload(runStore);
        const humanReview = await readHumanReview(runStore);
        sendJson(res, 200, { runId: runStore.runId, records, reviews: humanReview.reviews || {} });
        return;
      }

      if (req.method === "GET" && pathname === "/api/export/human-review.json") {
        const humanReview = await readHumanReview(runStore);
        sendJson(res, 200, humanReview);
        return;
      }

      if (req.method === "GET" && pathname === "/api/export/human-review.csv") {
        const humanReview = await readHumanReview(runStore);
        res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8" });
        res.end(buildHumanReviewCsv(humanReview));
        return;
      }

      const reviewMatch = /^\/api\/reviews\/([^/]+)$/.exec(pathname);
      if (reviewMatch && req.method === "POST") {
        let executionId;
        try {
          executionId = decodeURIComponent(reviewMatch[1]);
        } catch (_error) {
          sendJson(res, 400, { status: "error", message: "Invalid execution id." });
          return;
        }
        if (!/^[A-Za-z0-9_.-]+__r\d{2}$/.test(executionId)) {
          sendJson(res, 400, { status: "error", message: "Unknown execution id." });
          return;
        }
        const body = await readBody(req);
        let parsed;
        try {
          parsed = JSON.parse(body || "{}");
        } catch (_error) {
          sendJson(res, 400, { status: "error", message: "Invalid JSON." });
          return;
        }
        const validation = validateReview(parsed);
        if (!validation.ok) {
          sendJson(res, 400, { status: "error", message: validation.error });
          return;
        }
        const existing = await readHumanReview(runStore);
        const next = upsertReview(existing, runStore.runId, executionId, validation.review);
        await writeHumanReview(runStore, next);
        sendJson(res, 200, { status: "ok", review: validation.review });
        return;
      }

      if (req.method === "GET") {
        const safePath = resolveSafePath(runStore.runDir, pathname);
        if (!safePath) {
          sendJson(res, 403, { status: "error", message: "Forbidden." });
          return;
        }
        let stat;
        try {
          stat = fs.statSync(safePath);
        } catch (_error) {
          sendJson(res, 404, { status: "error", message: "Not found." });
          return;
        }
        if (!stat.isFile()) {
          sendJson(res, 404, { status: "error", message: "Not found." });
          return;
        }
        const ext = path.extname(safePath).toLowerCase();
        res.writeHead(200, { "Content-Type": MIME_BY_EXT[ext] || "application/octet-stream" });
        fs.createReadStream(safePath).pipe(res);
        return;
      }

      sendJson(res, 405, { status: "error", message: "Method not allowed." });
    } catch (_error) {
      sendJson(res, 500, { status: "error", message: "Internal server error." });
    }
  });

  return server;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        reject(new Error("Body too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

module.exports = {
  HUMAN_REVIEW_SCHEMA_VERSION,
  HUMAN_SCORE_DIMENSIONS,
  REVIEW_HOST,
  resolveSafePath,
  validateReview,
  upsertReview,
  readHumanReview,
  writeHumanReview,
  buildHumanReviewCsv,
  buildDashboardHtml,
  buildStatePayload,
  createReviewServer
};
