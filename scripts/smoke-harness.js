"use strict";

// Local smoke-test harness for the desktop app and the publishing UI. Starts, on random ports:
//   - a MOCK Supabase (tests/generation/support/mockSupabase.js), seeded with the synthetic fixture,
//   - the real app server on ALL interfaces (like `npm run dev`), configured for that mock,
//   - a tiny control endpoint on 127.0.0.1 (state and fault injection) for scripted checks.
// The library, artifacts, approvals and plans live in a temp folder that is deleted on Ctrl+C. Nothing here reads
// `.env`, touches runtime/library, talks to a real Supabase or calls a model. Mock owner login:
//   owner@example.test / owner-password-1
//
//   node scripts/smoke-harness.js          # then open the printed app URL in a browser (use a window > 900 px wide)
//
// Control endpoint (GET, 127.0.0.1 only):
//   /state          mock cloud: catalog ids, writes, sign-ins, refresh-token states, leftover package copies
//   /fault          the next audio upload is dropped (tests the error state and the retry)
//   /fault-catalog  the next catalog read is dropped (tests historical status labels)

const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const root = path.join(__dirname, "..");
const load = (p) => require(path.join(root, p));
const { createAppServer } = load("server/index");
const { createLibraryStore } = load("server/generation/libraryStore");
const { createArtifactStore } = load("server/generation/artifactStore");
const { createStudyContextStore } = load("server/studyContextStore");
const { getMinnaCatalog } = load("server/minnaCatalog");
const { buildStudyMetadata } = load("server/generation/studySelection");
const { seedSynthetic } = load("tests/generation/support/syntheticFixture");
const { startMockSupabase } = load("tests/generation/support/mockSupabase");

const study = buildStudyMetadata({ studySelection: { lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-temo"] } }, getMinnaCatalog());
const mp3 = (seed, length = 3000) => Buffer.concat([Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00", "latin1"), Buffer.from(Array.from({ length }, (_, i) => (i * seed) % 251))]);

function episodePackage(title, { audio, scaffold = false }) {
  const base = {
    storageKind: scaffold ? "episode_scaffold_preview" : "episode_real_package", formatVersion: "episode_v1", episodeType: "podcast_drill",
    generationResult: { kind: scaffold ? "episode_v1_scaffolding" : "episode_v1_podcast_drill_real", formatVersion: "episode_v1", episode: { format: "podcast_drill", episode_type: "active_production_drill", title, topic: title, language: "ja", sections: [{ id: "s", type: "setup", steps: [{ id: "a", role: "narrator_ru", interaction: "listen", text: "TRANSCRIPT-MARKER", repeatCount: 1, pauseAfterMs: 0 }] }] } },
    settings: {}, diagnostics: { generationMode: audio === "real" ? "real" : "mock", speechMode: audio === "real" ? "azure" : "mock" },
    validationMeta: { requestedTopic: title, calculatedEstimatedDurationSec: 60 }, requestId: `req-${title}`, study
  };
  if (scaffold) return base;
  return {
    ...base,
    sync: { sampleRate: 8000, durationMs: 60000, instances: [{ instanceId: "a#1", sourceStepId: "a", playbackIndex: 0, startMs: 0, speechEndMs: 900, endMs: 60000 }] },
    scriptText: "TRANSCRIPT-MARKER", audioBuffer: mp3(audio === "real" ? title.length : 4),
    sourceInputs: { input: { text: "PRIVATE-SOURCE-MARKER", images: [] }, practiceFormat: "active_production_drill", practiceLength: "normal" }
  };
}

async function main() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-harness-"));
  const libraryStore = createLibraryStore({ libraryRoot: path.join(base, "library") });
  const mock = await startMockSupabase();
  await seedSynthetic({ config: mock.config, audio: mp3(5, 800), durationSec: 20 });
  mock.writes.length = 0;

  const ids = {
    real: (await libraryStore.saveLessonPackage(episodePackage("Говорю сам: ～たら", { audio: "real" }))).lessonId,
    second: (await libraryStore.saveLessonPackage(episodePackage("Второе занятие: ～ても", { audio: "real" }))).lessonId,
    tone: (await libraryStore.saveLessonPackage(episodePackage("Тестовый тон", { audio: "mock" }))).lessonId,
    text: (await libraryStore.saveLessonPackage(episodePackage("Только текст", { audio: "mock", scaffold: true }))).lessonId
  };

  const env = {
    ...process.env, APP_MODE: "mock", EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock",
    SUPABASE_URL: mock.url, SUPABASE_PUBLISHABLE_KEY: mock.publishableKey, CLOUD_PUBLISH_EMAIL: "owner@example.test",
    CLOUD_LISTENER_URL: "https://listener.example.test", PUBLICATION_ROOT: path.join(base, "publication")
  };
  const server = createAppServer({
    env, libraryStore, artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    studyContextStore: createStudyContextStore({ filePath: path.join(base, "study.json") })
  });
  await new Promise((resolve) => process.argv.includes("--loopback")
    ? server.listen(0, "127.0.0.1", resolve) : server.listen(0, resolve));

  const uiDir = path.join(base, "publication", "ui");
  const dropNext = (match) => mock.faults.push({ match, times: 1, drop: true });
  const control = http.createServer((req, res) => {
    const pathname = new URL(req.url, "http://x").pathname;
    const answer = (value) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(value)); };
    if (pathname === "/state") {
      return answer({
        cloud: [...mock.episodes.keys()], writes: mock.writes, objects: [...mock.objects.keys()],
        passwordSignIns: mock.rawUrls.filter((url) => url.includes("grant_type=password")).length,
        catalogReads: mock.log.filter((line) => line === "GET /rest/v1/episodes").length,
        refreshTokensRevoked: [...mock.refreshTokens.values()].map((token) => token.revoked),
        packageCopies: fs.existsSync(uiDir) ? fs.readdirSync(uiDir) : []
      });
    }
    if (pathname === "/fault") { dropNext((method, p) => method === "POST" && p.startsWith("/storage/v1/object/listening-audio/episodes/")); return answer({ ok: true }); }
    if (pathname === "/fault-catalog") { dropNext((method, p) => method === "GET" && p === "/rest/v1/episodes"); return answer({ ok: true }); }
    res.statusCode = 404;
    return answer({ error: "unknown" });
  });
  await new Promise((resolve) => control.listen(0, "127.0.0.1", resolve));

  const appPort = server.address().port;
  console.log(JSON.stringify({
    appUrl: `http://localhost:${appPort}/app/#/lessons`,
    appPort, controlUrl: `http://127.0.0.1:${control.address().port}`,
    mockOwner: { email: "owner@example.test", password: "owner-password-1" },
    episodes: ids, tempFolder: base, listeningOn: server.address()
  }, null, 2));
  console.log("Ctrl+C stops everything and deletes the temp folder.");

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    control.close();
    server.closeAllConnections && server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await mock.close();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((error) => {
  console.error(error && error.message ? error.message : error);
  process.exit(1);
});
