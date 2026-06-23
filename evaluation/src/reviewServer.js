"use strict";

const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { writeJsonAtomic } = require("./runStore");
const { loadRunRecords } = require("./reportBuilder");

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

const VERDICTS = new Set(["accept", "needs_work", "reject"]);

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
  .filters { display: flex; gap: 0.5rem; flex-wrap: wrap; margin: 0.75rem 0; }
  .card { border: 1px solid #d0d0d0; border-radius: 6px; padding: 1rem; margin-bottom: 1rem; }
  .scores { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 0.5rem; }
  label { font-size: 0.85rem; display: block; }
  pre { background: #f6f6f6; padding: 0.5rem; overflow:auto; max-height: 220px; font-size: 0.8rem; }
  audio { width: 320px; }
  .thumb { max-width: 120px; max-height: 120px; border: 1px solid #ccc; margin-right: 4px; }
  .done { opacity: 0.6; }
  button { cursor: pointer; }
  .pill { padding: 1px 6px; border-radius: 10px; font-size: 0.75rem; }
  .status-pass { background:#d8f2de; } .status-warning { background:#fbf0c6; } .status-fail { background:#f7d6d3; }
</style>
</head>
<body>
<header>
  <h1>Human review</h1>
  <span id="completion"></span>
  <button id="prevUnresolved">Prev unresolved</button>
  <button id="nextUnresolved">Next unresolved</button>
  <a href="/api/export/human-review.json" download>Export JSON</a>
  <a href="/api/export/human-review.csv" download>Export CSV</a>
  <a href="/report.html">Open report</a>
</header>
<div class="filters">
  <input id="filterTag" placeholder="filter tag" />
  <input id="filterFormat" placeholder="filter selected format" />
  <select id="filterDet"><option value="">any deterministic</option><option>pass</option><option>warning</option><option>fail</option></select>
  <select id="filterVerdict"><option value="">any verdict</option><option>accept</option><option>needs_work</option><option>reject</option><option value="__none">unreviewed</option></select>
</div>
<div id="list"></div>
<script>
const DIMS = ${JSON.stringify(HUMAN_SCORE_DIMENSIONS)};
let state = { records: [], reviews: {} };

async function load() {
  const res = await fetch('/api/state');
  state = await res.json();
  render();
}

function passesFilters(r) {
  const tag = document.getElementById('filterTag').value.trim();
  const fmt = document.getElementById('filterFormat').value.trim();
  const det = document.getElementById('filterDet').value;
  const verdict = document.getElementById('filterVerdict').value;
  if (tag && !(r.tags || []).includes(tag)) return false;
  if (fmt && (r.metrics && r.metrics.selectedFormat) !== fmt) return false;
  if (det && (r.deterministicStatus || '') !== det) return false;
  const rev = state.reviews[r.executionId];
  if (verdict === '__none' && rev && rev.verdict) return false;
  if (verdict && verdict !== '__none' && (!rev || rev.verdict !== verdict)) return false;
  return true;
}

function render() {
  const list = document.getElementById('list');
  list.textContent = '';
  const visible = state.records.filter(passesFilters);
  let reviewed = 0;
  for (const r of state.records) { if (state.reviews[r.executionId] && state.reviews[r.executionId].verdict) reviewed++; }
  document.getElementById('completion').textContent = reviewed + ' / ' + state.records.length + ' reviewed';
  for (const r of visible) { list.appendChild(renderCard(r)); }
}

function renderCard(r) {
  const dir = 'executions/' + encodeURIComponent(r.executionId);
  const card = document.createElement('div');
  card.className = 'card';
  const existing = state.reviews[r.executionId] || { scores: {}, verdict: '', notes: '' };
  if (existing.verdict) card.classList.add('done');

  const h = document.createElement('h3');
  h.textContent = r.executionId + ' — ' + (r.title || '');
  card.appendChild(h);

  const meta = document.createElement('div');
  const detPill = document.createElement('span');
  detPill.className = 'pill status-' + (r.deterministicStatus || 'fail');
  detPill.textContent = 'deterministic: ' + (r.deterministicStatus || 'missing');
  meta.appendChild(detPill);
  const fmt = document.createElement('span');
  fmt.textContent = '  ' + ((r.metrics && r.metrics.requestedFormat) || '') + ' \u2192 ' + ((r.metrics && r.metrics.selectedFormat) || '');
  meta.appendChild(fmt);
  card.appendChild(meta);

  if (r.hasAudio) {
    const audio = document.createElement('audio');
    audio.controls = true; audio.preload = 'none'; audio.src = dir + '/audio.mp3';
    card.appendChild(audio);
  }
  for (const name of (r.sourceImages || [])) {
    const img = document.createElement('img');
    img.className = 'thumb'; img.alt = 'source image'; img.src = dir + '/source-images/' + name;
    card.appendChild(img);
  }

  const transcript = document.createElement('pre');
  transcript.textContent = r.scriptText || '(no transcript)';
  card.appendChild(transcript);

  if (r.aiReview) {
    const ai = document.createElement('pre');
    ai.textContent = 'AI review: ' + JSON.stringify(r.aiReview, null, 2);
    card.appendChild(ai);
  }

  const scores = document.createElement('div');
  scores.className = 'scores';
  const inputs = {};
  for (const dim of DIMS) {
    const label = document.createElement('label');
    label.textContent = dim;
    const select = document.createElement('select');
    const blank = document.createElement('option'); blank.value=''; blank.textContent='—'; select.appendChild(blank);
    for (let n = 1; n <= 5; n++) { const o = document.createElement('option'); o.value=String(n); o.textContent=String(n); select.appendChild(o); }
    if (existing.scores && existing.scores[dim]) select.value = String(existing.scores[dim]);
    label.appendChild(select); scores.appendChild(label); inputs[dim] = select;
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

  const status = document.createElement('span');
  const save = async () => {
    const payload = { scores: {}, verdict: verdict.value || null, notes: notes.value };
    for (const dim of DIMS) { if (inputs[dim].value) payload.scores[dim] = Number(inputs[dim].value); }
    status.textContent = ' saving…';
    const res = await fetch('/api/reviews/' + encodeURIComponent(r.executionId), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (data.status === 'ok') { state.reviews[r.executionId] = data.review; status.textContent = ' saved'; render(); }
    else { status.textContent = ' error'; }
  };
  for (const dim of DIMS) inputs[dim].addEventListener('change', save);
  verdict.addEventListener('change', save);
  notes.addEventListener('change', save);
  card.appendChild(status);
  return card;
}

function jumpUnresolved(dir) {
  const visible = state.records.filter(passesFilters);
  const idx = visible.findIndex((r) => !(state.reviews[r.executionId] && state.reviews[r.executionId].verdict));
  const target = idx >= 0 ? visible[idx] : null;
  if (target) {
    const cards = document.querySelectorAll('.card');
    const pos = visible.indexOf(target);
    if (cards[pos]) cards[pos].scrollIntoView({ behavior: 'smooth' });
  }
}

['filterTag','filterFormat','filterDet','filterVerdict'].forEach((id)=>document.getElementById(id).addEventListener('input', render));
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
    return {
      executionId: record.executionId,
      title: record.title,
      tags: record.tags,
      metrics: record.metrics,
      deterministicStatus: record.deterministic ? record.deterministic.status : "missing",
      hasAudio: record.hasAudio,
      sourceImages: record.sourceImages,
      scriptText,
      aiReview: record.aiReview && record.aiReview.review ? record.aiReview.review : null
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
  createReviewServer
};
