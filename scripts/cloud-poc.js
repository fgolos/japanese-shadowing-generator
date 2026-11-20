"use strict";

// Owner-run helper for the private-listening proof of concept (issue #41, stage 2b). Every command
// that talks to Supabase needs YOUR project's values in environment variables; nothing is read from
// or written to .env, and no secret or service-role key is ever used or accepted.
//
//   npm run cloud-poc -- fixture            make a synthetic test MP3 (ffmpeg, a plain tone)
//   npm run cloud-poc -- seed               upload the fixture + its catalog row, as the OWNER
//   npm run cloud-poc -- verify             run the security and streaming checks, exit 1 on a failure
//   npm run cloud-poc -- cleanup            remove the synthetic object and row, as the OWNER
//   npm run cloud-poc -- serve [port]       serve the test page from cloud-poc/ on 127.0.0.1
//
// See supabase/README.md for the complete, ordered runbook.

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { runChecks, seedSynthetic, cleanupSynthetic, requireEnv, DEFAULT_EXPIRY_SECONDS } = require("../server/cloudPoc/checks");
const { createStaticServer } = require("../server/cloudPoc/staticServer");

const ROOT = path.resolve(__dirname, "..");
const FIXTURE_DIR = process.env.CLOUD_POC_FIXTURE_DIR || path.join(ROOT, "runtime", "cloud-poc");
const FIXTURE = path.join(FIXTURE_DIR, "synthetic-test.mp3");
const POC_DIR = path.join(ROOT, "cloud-poc");
const FIXTURE_SECONDS = 20;

const USAGE = [
  "Usage: npm run cloud-poc -- <command>",
  "  fixture   make a synthetic test MP3 (a plain tone, no personal audio)",
  "  seed      upload the fixture and its catalog row as the owner",
  "  verify    run the security and streaming checks against your project",
  "  cleanup   remove the synthetic object and row as the owner",
  "  serve     serve the test page on http://127.0.0.1:<port> (default 5174)",
  "Connection values come from SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, CLOUD_POC_OWNER_EMAIL,",
  "CLOUD_POC_OWNER_PASSWORD, CLOUD_POC_STRANGER_EMAIL and CLOUD_POC_STRANGER_PASSWORD."
];

function makeFixture() {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
  const result = spawnSync(ffmpeg, [
    "-y", "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=440:duration=${FIXTURE_SECONDS}`,
    "-ac", "1", "-codec:a", "libmp3lame", "-b:a", "64k", FIXTURE
  ], { encoding: "utf8" });
  if (result.error || result.status !== 0) {
    throw new Error(`ffmpeg could not create the fixture (${result.error ? result.error.message : result.stderr.trim()}). Install ffmpeg or set FFMPEG_PATH.`);
  }
  return fs.statSync(FIXTURE).size;
}

function loadConfig() {
  try {
    return requireEnv(process.env);
  } catch (error) {
    if (!error.missing) throw error;
    console.error(error.message);
    console.error("Set them in this PowerShell window only (see supabase/README.md). They are never written to a file.");
    process.exit(2);
  }
  return null;
}

function serve(port) {
  createStaticServer(POC_DIR).listen(port, "127.0.0.1", () => {
    console.log(`Test page: http://127.0.0.1:${port}/  (Ctrl+C to stop)`);
    console.log(`Password recovery callback to allow-list in Supabase: http://127.0.0.1:${port}/reset-password.html`);
    if (!fs.existsSync(path.join(POC_DIR, "config.js"))) console.log("cloud-poc/config.js is missing: copy config.example.js and fill in your project URL and publishable key.");
  });
}

async function main(argv) {
  const [command, arg] = argv;
  if (command === "fixture") {
    console.log(`Created ${path.relative(ROOT, FIXTURE)} (${makeFixture()} bytes, ${FIXTURE_SECONDS}s tone).`);
  } else if (command === "seed") {
    const config = loadConfig();
    if (!fs.existsSync(FIXTURE)) makeFixture();
    const done = await seedSynthetic({ config, audio: fs.readFileSync(FIXTURE), durationSec: FIXTURE_SECONDS });
    console.log(`Synthetic episode ${done.id}: object ${done.object}, catalog row ${done.row} (${done.bytes} bytes).`);
  } else if (command === "verify") {
    const config = loadConfig();
    const expirySeconds = Number(process.env.CLOUD_POC_EXPIRY_SECONDS) || DEFAULT_EXPIRY_SECONDS;
    console.log(`Running checks against ${config.url} (expiry test waits about ${expirySeconds + 3}s)...`);
    const icons = { pass: "PASS", fail: "FAIL", info: "INFO" };
    const results = await runChecks({ config, expirySeconds, onResult: (r) => console.log(`${icons[r.status]}  ${r.id}: ${r.detail}`) });
    const failed = results.filter((r) => r.status === "fail");
    console.log(failed.length === 0 ? `\nAll ${results.filter((r) => r.status === "pass").length} checks passed.` : `\n${failed.length} check(s) FAILED: ${failed.map((r) => r.id).join(", ")}`);
    process.exitCode = failed.length === 0 ? 0 : 1;
  } else if (command === "cleanup") {
    const config = loadConfig();
    const done = await cleanupSynthetic({ config });
    console.log(`Removed ${done.removed} synthetic episode(s).`);
  } else if (command === "serve") {
    serve(Number(arg) || 5174);
  } else {
    console.log(USAGE.join("\n"));
    process.exitCode = command ? 2 : 0;
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
});
