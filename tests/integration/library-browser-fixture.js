"use strict";

// Local browser smoke only. Generate once through HTTP; both UI fixtures
// subsequently read the worker's committed bytes, not a seeded title or ID3 stub.
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { desktop, generateThroughDesktop } = require("./library-desktop-scenario");
const { syntheticOwner } = require("../generation/helpers/cloudLibraryOwner");
const { sha256Hex } = require("../../server/cloudLibrary/cloudLibraryStore");
const { parseByteRange } = require("../../server/index");

function sendAudio(req, res, audio) {
  const headers = { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", "Accept-Ranges": "bytes" };
  let header = req.method === "GET" ? req.headers.range : undefined;
  const bounded = /^bytes=(\d+)-(\d+)$/.exec(header || "");
  if (bounded && Number(bounded[2]) >= audio.length) header = `bytes=${bounded[1]}-${audio.length - 1}`;
  const range = parseByteRange(header, audio.length);
  if (range?.invalid) {
    res.writeHead(416, { ...headers, "Content-Range": `bytes */${audio.length}` });
    return res.end();
  }
  const bytes = range ? audio.subarray(range.start, range.end + 1) : audio;
  if (range) headers["Content-Range"] = `bytes ${range.start}-${range.end}/${audio.length}`;
  res.writeHead(range ? 206 : 200, { ...headers, "Content-Length": bytes.length });
  res.end(req.method === "HEAD" ? undefined : bytes);
}

async function withBrowserFixture(run) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "cloud-library-browser-"));
  const remote = syntheticOwner();
  const id = { ...await remote.getCloudLibraryIdentity(), sessionEpoch: 1, expiresAt: Date.now() + 600000 };
  remote.getCloudLibraryIdentity = async () => id;
  let row, pkg;
  remote.listCloudLibraryCatalog = async () => row ? [row] : [];
  remote.commitCloudLibraryOperation = async (op, read) => {
    const files = new Map();
    for (const f of op.files) files.set(f.relativePath, await read(f.relativePath));
    const manifestBytes = files.get("manifest.json"), manifestSha256 = sha256Hex(manifestBytes);
    pkg = { ...id, manifestBytes, manifestSha256, manifest: op.manifest, files };
    row = { owner_id: id.ownerId, episode_id: op.episodeId, active_revision: op.revisionId, previous_revision: null, switch_id: op.operationId,
      manifest_sha256: manifestSha256, audio_path: `${id.ownerId}/${op.episodeId}/${op.revisionId}/audio.mp3`,
      title: op.manifest.title, audio_bytes: op.manifest.audioSize, audio_sha256: op.manifest.audioSha256,
      listener_visible: true, created_at: op.createdAt, updated_at: op.createdAt, duration_sec: op.manifest.durationSec };
    return { committed: true };
  };
  remote.readCloudLibraryRevision = remote.readCloudLibraryPackage = async () => pkg;
  let reader, listener;
  async function close() {
    if (listener?.listening) await new Promise(resolve => listener.close(resolve));
    if (reader) await reader.close();
    await fs.rm(root, { force: true, recursive: true });
  }
  try {
    await generateThroughDesktop(path.join(root, "first"), remote);
    const canonicalOnly = process.argv.includes("--cutover");
    reader = await desktop(path.join(root, "second"), remote, { canonicalOnly });
    const ui = path.join(__dirname, "../../listener");
    const scripts = new Set(["app", "player", "supabase-lite", "sync", "episode-cover", "transcript", "transcript-core"]);
    listener = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, "http://localhost");
        const route = url.pathname;
        const send = (type, bytes, status = 200) => { res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(bytes); };
        const json = x => send("application/json", JSON.stringify(x));
        if (route === "/") {
          const html = await fs.readFile(path.join(ui, "index.html"), "utf8");
          return send("text/html; charset=utf-8", html.replaceAll("https://*.supabase.co", "'self'"));
        }
        if (route === "/css/app.css") return send("text/css", await fs.readFile(path.join(ui, "css/app.css")));
        if (route === "/config.js") return send("application/javascript",
          `window.LISTENER_CONFIG={supabaseUrl:location.origin,publishableKey:"sb_publishable_synthetic",cloudLibraryEnabled:true,cloudLibraryCutoverApproved:${canonicalOnly}};`);
        const script = /^\/js\/([a-z-]+)\.js$/.exec(route);
        if (script && scripts.has(script[1])) return send("application/javascript", await fs.readFile(path.join(ui, `js/${script[1]}.js`)));
        if (route === "/auth/v1/token") return json({ user: { id: id.ownerId }, access_token: "mock", refresh_token: "mock", expires_in: 3600 });
        if (route === "/rest/v1/episodes") return json([]);
        if (route === "/rest/v1/library_catalog") return json(
          url.searchParams.get("episode_id") === `gt.${row.episode_id}` ? [] : [row]);
        if (route === "/rest/v1/library_transcripts") {
          const bytes = pkg.files.get("transcript.json");
          return json([{ episode_id: row.episode_id, revision: row.active_revision, body: bytes.toString("utf8"), has_sync: true,
            body_bytes: bytes.length, body_sha256: sha256Hex(bytes) }]);
        }
        if (route === `/storage/v1/object/sign/private-library/${row.audio_path}` && req.method === "POST") return json({ signedURL: `/object/sign/private-library/${row.audio_path}?token=synthetic` });
        if (route === `/storage/v1/object/sign/private-library/${row.audio_path}` && (req.method === "GET" || req.method === "HEAD")) return sendAudio(req, res, pkg.files.get("audio.mp3"));
        return send("text/plain", "not found", 404);
      } catch { res.writeHead(500).end(); }
    });
    await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
    await run({ desktop: `${reader.origin}/app/#/lessons`, listener: `http://127.0.0.1:${listener.address().port}/` });
  } finally { await close(); }
}
if (require.main === module) withBrowserFixture(async urls => {
  console.log(JSON.stringify(urls));
  await new Promise(resolve => { const timer = setTimeout(resolve, 300000); process.once("SIGINT", () => { clearTimeout(timer); resolve(); }); });
}).catch(error => { console.error(error.message); process.exitCode = 1; });

module.exports = { withBrowserFixture };
