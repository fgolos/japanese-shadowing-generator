"use strict";

// Test support: the real HTTP server wired to the complete OFFLINE pipeline (mock
// planner, mock generation, mock speech) over caller-supplied temp folders. It
// makes no network or paid AI call and never touches the repository's runtime/
// folders. Starting a second server over the same base directory behaves like a
// process restart: every store and service is rebuilt and only the files remain.

const crypto = require("node:crypto");
const fsp = require("node:fs/promises");
const path = require("node:path");

const { createAppServer } = require("../../../server/index");
const { createGenerateLessonService } = require("../../../server/generation/generateLessonService");
const { createArtifactStore } = require("../../../server/generation/artifactStore");
const { createLibraryStore } = require("../../../server/generation/libraryStore");
const { createConfiguredPlannedEpisodeRuntime } = require("../../../server/generation/plannedEpisodeRuntime");
const { createMockEpisodePlanner } = require("../../../server/generation/mockEpisodePlanner");
const { generatePodcastDrillAudioPackage } = require("../../../server/generation/generatePodcastDrillAudioPackage");
const { createStudyContextStore } = require("../../../server/studyContextStore");
const { createMockCloudLibrary } = require("../../../evaluation/src/mockCloudLibrary");
const { createCloudFixture, ownerHeaders, commitPending } = require("./cloudFixture");
const remotes = new Map();
const services = new Map();

const EPISODE_SYNTHESIS_OPTIONS = {
  defaults: { locale: "ja-JP", outputFormat: "riff-24khz-16bit-mono-pcm", synthesisSettingsVersion: 1 },
  roleVoiceMap: {
    narrator_en: { voice: "en-US-JennyNeural", locale: "en-US" },
    narrator_ru: { voice: "ru-RU-SvetlanaNeural", locale: "ru-RU" },
    speaker_male_ja: { voice: "ja-JP-KeitaNeural" },
    speaker_female_ja: { voice: "ja-JP-NanamiNeural" }
  }
};

// The mock planner, with a switch that makes the next planning call fail so a
// test can simulate a failed generation deterministically, a call counter so
// a test can prove that an operation generated nothing, and `titleRu`, the short
// name a real planner proposes (the mock planner proposes none).
function createControllableMockPlanner() {
  const mockPlanner = createMockEpisodePlanner();
  const control = { failNextCall: false, callCount: 0, titleRu: undefined };
  return {
    control,
    planEpisode(normalizedRequest, planOptions) {
      control.callCount += 1;
      if (control.failNextCall) {
        control.failNextCall = false;
        return {
          ok: false,
          errorCodes: ["TEST_SIMULATED_PLANNER_FAILURE"],
          userMessage: "Simulated planning failure."
        };
      }
      const result = mockPlanner.planEpisode(normalizedRequest, planOptions);
      return control.titleRu !== undefined && result.ok
        ? { ...result, plan: { ...result.plan, titleRu: control.titleRu } }
        : result;
    }
  };
}

// options.libraryStoreOptions is passed to the library store, for its test hooks.
async function startMockEpisodeServer(baseDir, options) {
  const libraryRoot = path.join(baseDir, "library");
  const artifactStore = createArtifactStore({ artifactRoot: path.join(baseDir, "artifacts") });
  const libraryStore = createLibraryStore(Object.assign(
    {},
    options && options.libraryStoreOptions,
    { libraryRoot }
  ));
  const generationService = createGenerateLessonService(
    { GENERATION_MODE: "mock", SPEECH_MODE: "mock" },
    {
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_SYNTHESIS_OPTIONS,
      artifactStore,
      podcastDrillAudioGenerator: generatePodcastDrillAudioPackage
    }
  );
  const planner = createControllableMockPlanner();
  const runtime = createConfiguredPlannedEpisodeRuntime({
    env: { EPISODE_PLANNER_MODE: "mock" },
    generationService,
    planner
  });

  // A desktop restart retains the separate remote backend, not local catalog state.
  const remote = options?.remote || remotes.get(baseDir) || createMockCloudLibrary();
  remotes.set(baseDir, remote);
  const studyContextPath = path.join(baseDir, "study-context.json");
  const cloud = await createCloudFixture(baseDir, libraryStore, { remote, studyContextPath });
  const server = createAppServer({
    env: { APP_MODE: "mock" },
    ...cloud,
    studyContextStore: createStudyContextStore({ filePath: studyContextPath }),
    episodeGenerationService: generationService,
    artifactStore,
    libraryStore,
    plannedEpisodeRuntime: runtime
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  services.set(port, cloud.service);

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    libraryRoot,
    libraryStore,
    remote,
    service: cloud.service,
    planner: planner.control,
    close() {
      services.delete(port);
      return new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
    }
  };
}

async function requestJson(baseUrl, method, route, body) {
  const port = Number(new URL(baseUrl).port);
  const write = method !== "GET" && method !== "HEAD";
  const response = await fetch(baseUrl + route, {
    method,
    headers: write ? await ownerHeaders(port) : {},
    body: write ? JSON.stringify(body ?? {}) : undefined
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch (_error) {
    payload = null;
  }
  if (response.ok && payload?.lessonId && payload.cloudLibraryStatus === "pending" && services.has(port)) {
    await commitPending(services.get(port));
  }
  return { status: response.status, text, payload };
}

// Content hash of every file under a directory, keyed by relative path. Two equal
// snapshots mean no file was added, removed, or changed.
async function snapshotDirectory(directory) {
  const snapshot = {};
  const relativePaths = await fsp.readdir(directory, { recursive: true });
  for (const relativePath of relativePaths) {
    const filePath = path.join(directory, relativePath);
    if (!(await fsp.stat(filePath)).isFile()) {
      continue;
    }
    snapshot[relativePath.split(path.sep).join("/")] = crypto
      .createHash("sha256")
      .update(await fsp.readFile(filePath))
      .digest("hex");
  }
  return snapshot;
}

module.exports = {
  startMockEpisodeServer,
  requestJson,
  snapshotDirectory
};
