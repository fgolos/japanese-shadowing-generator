"use strict";

// Isolated browser smoke harness for the desktop Cloud Library flow. It uses a
// synthetic owner, consent service, lesson and FFmpeg audio; no provider or cloud
// account is contacted. All state lives in a temporary directory removed on exit.
//
//   node scripts/smoke-harness.js

const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const load = (p) => require(path.join(root, p));
const { createAppServer } = load("server/index");
const { createLibraryStore } = load("server/generation/libraryStore");
const { createArtifactStore } = load("server/generation/artifactStore");
const { createStudyContextStore } = load("server/studyContextStore");
const { exactCategories } = load("server/cloudLibrary/cloudLibraryStore");

function createSyntheticAudio(base) {
  const output = path.join(base, "synthetic.mp3");
  const result = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono",
    "-t", "2", "-c:a", "libmp3lame", "-b:a", "32k", "-write_xing", "0", "-y", output
  ], { encoding: "utf8", windowsHide: true });
  if (result.error || result.status !== 0 || !fs.existsSync(output)) {
    throw new Error(`Could not create synthetic smoke audio with FFmpeg: ${result.error?.message || result.stderr || "unknown error"}`);
  }
  return fs.readFileSync(output);
}

function createSyntheticCloudService() {
  const binding = {
    projectId: "https://synthetic.invalid",
    ownerId: "11111111-1111-4111-8111-111111111111",
    consentId: "22222222-2222-4222-8222-222222222222",
    acceptedAt: "2026-01-01T00:00:00.000Z"
  };
  let signedIn = true;
  let consentAccepted = false;
  const staged = [];
  return {
    staged,
    status: async () => ({ configured: true, session: { signedIn }, consentAccepted, localGrantActive: consentAccepted }),
    login: async () => { signedIn = true; return { signedIn }; },
    logout: async () => { signedIn = false; consentAccepted = false; return { signedIn }; },
    refreshStatus: async () => ({}),
    acceptConsent: async (categories) => {
      if (!signedIn || !exactCategories(categories)) throw new Error("A signed-in owner must accept all consent categories.");
      consentAccepted = true;
      return { accepted: true, acceptedAt: binding.acceptedAt };
    },
    revokeConsent: async () => { consentAccepted = false; return { revoked: true }; },
    shouldOwnNewEpisode: async () => consentAccepted,
    requireLiveBinding: async () => {
      if (!signedIn || !consentAccepted) throw new Error("Cloud consent required.");
      return binding;
    },
    saveWithEpisodeIntent: async (_lessonId, _options, save) => ({ binding, result: await save(binding) }),
    stageEpisode: async ({ lessonId }) => { staged.push(lessonId); return { status: "pending" }; },
    startWorker: () => () => {}
  };
}

async function main() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-library-smoke-"));
  const libraryRoot = path.join(base, "library");
  const artifactRoot = path.join(base, "artifacts");
  const studyContextPath = path.join(base, "study-context.json");
  const libraryStore = createLibraryStore({ libraryRoot });
  const artifactStore = createArtifactStore({ artifactRoot });
  const cloudLibraryService = createSyntheticCloudService();
  const audioBuffer = createSyntheticAudio(base);
  const scriptBuffer = Buffer.from("Synthetic Japanese shadowing lesson.", "utf8");
  const cloudLibraryRemote = {
    describeConfig: () => ({ configured: true }),
    session: () => ({ signedIn: true }),
    getCloudLibraryIdentity: async () => ({
      projectId: "https://synthetic.invalid",
      ownerId: "11111111-1111-4111-8111-111111111111",
      sessionEpoch: "synthetic-session",
      expiresAt: Date.now() + 60 * 60 * 1000
    }),
    listCloudLibraryCatalog: async () => []
  };
  const env = {
    APP_MODE: "mock",
    EPISODE_PLANNER_MODE: "mock",
    GENERATION_MODE: "mock",
    SPEECH_MODE: "mock",
    LIBRARY_ROOT: libraryRoot,
    ARTIFACT_ROOT: artifactRoot,
    STUDY_CONTEXT_PATH: studyContextPath,
    CLOUD_LIBRARY_SPOOL_ROOT: path.join(base, "cloud-library", "spool"),
    CLOUD_LIBRARY_CACHE_ROOT: path.join(base, "cloud-library", "cache"),
    CLOUD_LIBRARY_CONSENT_PATH: path.join(base, "cloud-library", "consent.json")
  };
  const server = createAppServer({
    env,
    libraryStore,
    artifactStore,
    studyContextStore: createStudyContextStore({ filePath: studyContextPath }),
    cloudLibraryRemote,
    cloudLibraryService,
    plannedEpisodeOrchestrator: {
      async generate() {
        const requestId = `smoke-${randomUUID()}`;
        await artifactStore.writeArtifacts({
          requestId,
          mp3Buffer: audioBuffer,
          scriptBuffer,
          lessonTitle: "Синтетическое занятие"
        });
        return {
          ok: true,
          generationResult: {
            status: "ok",
            requestId,
            generationResult: {
              kind: "episode_v1_podcast_drill_real",
              formatVersion: "episode_v1",
              episode: {
                format: "podcast_drill",
                episode_type: "active_production_drill",
                title: "Синтетическое занятие",
                topic: "shadowing smoke test",
                language: "ja",
                sections: [{
                  id: "practice",
                  type: "progressive_sentences",
                  steps: [{
                    id: "practice-1",
                    role: "speaker_female_ja",
                    interaction: "repeat",
                    text: "こんにちは。",
                    repeatCount: 1,
                    pauseAfterMs: 1000
                  }]
                }]
              }
            },
            sync: {
              sampleRate: 8000,
              durationMs: 2000,
              instances: [{
                instanceId: "practice-1#1",
                sourceStepId: "practice-1",
                playbackIndex: 0,
                startMs: 0,
                speechEndMs: 1000,
                endMs: 2000
              }]
            },
            diagnostics: { generationMode: "mock", speechMode: "mock" },
            validationMeta: { calculatedEstimatedDurationSec: 2 },
            audio: { src: `/artifacts/${requestId}/lesson.mp3` },
            script: { src: `/artifacts/${requestId}/lesson.txt` },
            settings: {}
          }
        };
      }
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  const control = http.createServer(async (req, res) => {
    if (new URL(req.url, "http://localhost").pathname !== "/state") {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      consentAccepted: (await cloudLibraryService.status()).consentAccepted,
      stagedLessonIds: cloudLibraryService.staged
    }));
  });
  await new Promise((resolve) => control.listen(0, "127.0.0.1", resolve));

  console.log(JSON.stringify({
    appUrl: `http://127.0.0.1:${server.address().port}/create`,
    controlUrl: `http://127.0.0.1:${control.address().port}/state`,
    appMode: "mock",
    ownerSession: "synthetic and already signed in",
    audio: "two seconds of locally generated silence",
    tempFolder: base
  }, null, 2));
  console.log("Accept the displayed consent categories, generate once, then Ctrl+C stops the harness and removes its temp folder.");

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    control.close();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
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
