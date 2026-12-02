"use strict";

const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { URL } = require("node:url");
const { pipeline } = require("node:stream");
const { loadEnvironment } = require("./config/environment");
const { canonicalRuntime } = require("./config/canonicalRuntime");
const { resolveRuntimeMode, buildEffectiveEnv, RuntimeModeError } = require("./config/runtimeMode");
const { createGenerateLessonService } = require("./generation/generateLessonService");
const {
  createArtifactStore,
  DEFAULT_SCRIPT_FALLBACK_NAME
} = require("./generation/artifactStore");
const { createLibraryStore, resolveLibraryRoot } = require("./generation/libraryStore");
const { createStudyContextStore, STUDY_CONTEXT_ERROR_CODES } = require("./studyContextStore");
const { getMinnaCatalog } = require("./minnaCatalog");
const { normalizeEpisodeInputRequest } = require("./generation/episodeInputContract");
const { buildStudyMetadata } = require("./generation/studySelection");
const { searchLibrary, parseLibrarySearchQuery } = require("./generation/libraryEpisodeView");
const { buildTranscriptPayload, buildTranscriptText } = require("./generation/transcriptView");
const { checkLocalRequest, newToken } = require("./cloudPublish/uiGuard");
const { createApprovalStore } = require("./publication/approvalStore");
const { createPublishService } = require("./cloudPublish/uiService");
const { createPublishRoutes } = require("./cloudPublish/uiRoutes");
const { createCloudLibraryService } = require("./cloudLibrary/cloudLibraryService");
const { createCloudLibraryRoutes } = require("./cloudLibrary/cloudLibraryRoutes");
const { createCanonicalDesktop, HASH: CLOUD_HASH, UUID: CLOUD_UUID } = require("./cloudLibrary/canonicalDesktop");
const { randomUUID } = require("node:crypto");
const { ERROR_CODES } = require("./generation/constants");
const {
  resolveEpisodePlannerMode,
  createConfiguredPlannedEpisodeRuntime
} = require("./generation/plannedEpisodeRuntime");
const { sanitizePlannedFailureDiagnostics } = require("./generation/plannedFailureDiagnostics");

const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

const MAX_REQUEST_BODY_BYTES = 64 * 1024;
const DEFAULT_UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES = 33554432;

// Resolve the universal route's body-size limit from the supplied environment.
// Only a positive finite integer overrides the default; invalid, zero, negative,
// NaN, and infinite values fall back to the default. Resolved per server creation
// (inside createAppServer) so .env loading order cannot freeze a stale value.
function resolveUniversalEpisodeRequestBodyMaxBytes(env) {
  const source = env && typeof env === "object" ? env : {};
  const numeric = Number(source.UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES);
  if (Number.isInteger(numeric) && numeric > 0) {
    return numeric;
  }
  return DEFAULT_UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES;
}
// Fixed orchestration stage names. The universal route maps ONLY these names to
// HTTP statuses; arbitrary free-form strings are never used to derive status.
const ORCHESTRATION_STAGE_NAMES = Object.freeze({
  INPUT_VALIDATION: "input_validation",
  PLANNING: "planning",
  PLAN_VALIDATION: "plan_validation",
  ADAPTATION: "adaptation",
  PLANNED_INPUT_VALIDATION: "planned_input_validation",
  EXECUTION: "execution"
});
// The provider timeout code surfaced by the planner provider adapter. A planning
// failure carrying this code is the only thing that maps to HTTP 504.
const EPISODE_PLANNER_PROVIDER_TIMEOUT_CODE = "EPISODE_PLANNER_PROVIDER_TIMEOUT";
const EPISODE_PREVIEW_FORMAT_VERSION = "episode_v1";
const EPISODE_PREVIEW_TYPE = "podcast_drill";
const EPISODE_GENERATION_MODE_DETERMINISTIC = "deterministic";
const EPISODE_GENERATION_MODE_REAL = "real";
const EPISODE_PREVIEW_SYNTHESIS_OPTIONS = {
  defaults: {
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm",
    synthesisSettingsVersion: 1
  },
  roleVoiceMap: {
    narrator_en: {
      voice: "en-US-JennyNeural",
      locale: "en-US"
    },
    narrator_ru: {
      voice: "ru-RU-SvetlanaNeural",
      locale: "ru-RU"
    },
    speaker_male_ja: {
      voice: "ja-JP-KeitaNeural"
    },
    speaker_female_ja: {
      voice: "ja-JP-NanamiNeural"
    }
  }
};

function logInfo(entry) {
  const out = {
    level: "info",
    time: new Date().toISOString(),
    ...entry
  };
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

function createAppServer(options) {
  const root = path.resolve((options && options.root) || path.join(__dirname, "..", "learning-app"));
  const env = (options && options.env && typeof options.env === "object") ? options.env : process.env;
  // ONE resolved runtime mode (APP_MODE, or the old three variables when they are unambiguous).
  // Every service below is built from this same environment, and the mode endpoint reports it,
  // so the badge can never disagree with what actually runs. A contradictory configuration
  // refuses to start instead of risking a paid call.
  const runtime = resolveRuntimeMode(env);
  if (!runtime.ok) {
    throw new RuntimeModeError(runtime.errors);
  }
  const effectiveEnv = canonicalRuntime(buildEffectiveEnv(env, runtime), path.join(__dirname, ".."));
  const canonicalOnly = effectiveEnv.CLOUD_LIBRARY_CUTOVER_APPROVED === "1";
  const contextToken = canonicalOnly ? newToken() : null;
  const universalEpisodeRequestBodyMaxBytes = resolveUniversalEpisodeRequestBodyMaxBytes(env);
  const artifactStore = (options && options.artifactStore) || createArtifactStore({
    env: effectiveEnv,
    repoRoot: path.join(__dirname, "..")
  });
  const episodeGenerationService = (options && options.episodeGenerationService) || createGenerateLessonService(
    effectiveEnv,
    {
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS,
      artifactStore,
      podcastDrillAudioGenerator: async (scaffoldingResult, audioOptions) => {
        const { generatePodcastDrillAudioPackage } = require("./generation/generatePodcastDrillAudioPackage");
        return generatePodcastDrillAudioPackage(scaffoldingResult, audioOptions);
      }
    }
  );
  // LIBRARY_ROOT (from the same environment as ARTIFACT_ROOT) points the library somewhere else,
  // for isolated runs; without it the library is runtime/library, as always.
  const libraryStore = (options && options.libraryStore) || createLibraryStore({
    env: effectiveEnv,
    repoRoot: path.join(__dirname, "..")
  });
  // Read-only Minna grammar catalog (server/data/minna-catalog.json). The Study
  // Context references its topic ids; the UI reads it from /api/minna-catalog.
  const minnaCatalog = (options && options.minnaCatalog) || getMinnaCatalog();
  // Local Study Context (runtime/study-context.json). Independent of the library:
  // saved episodes keep their own input snapshot and never read this.
  const studyContextStore = (options && options.studyContextStore) || createStudyContextStore({
    repoRoot: path.join(__dirname, ".."),
    ...(canonicalOnly ? { env: effectiveEnv } : {}),
    catalog: minnaCatalog
  });

  // Desktop "publish to iPhone" (issue #46): approvals, plan and publication through the reviewed
  // cloud-publish code, behind a local-only guard. Nothing here runs unless the owner clicks in the app.
  // Built on the first /api/publish request, so no other route (or server start) touches the library for it.
  let publishRoutes = null;
  let publishService = null;
  function getPublishRoutes() {
    if (!publishRoutes) {
      publishService = (options && options.publishService) || createPublishService({
        libraryStore: Object.assign(Object.create(libraryStore), {
          listLessons: () => libraryStore.listLessons({ localOnly: true })
        }),
        approvalStore: (options && options.approvalStore) || createApprovalStore({ env: effectiveEnv, libraryRoot: libraryStore.libraryRoot }),
        env: effectiveEnv, preparedIdentity:canonicalOnly ? effectiveEnv.preparedIdentity : undefined
      });
      publishRoutes = createPublishRoutes({ service: publishService, canonicalOnly });
    }
    return publishRoutes;
  }

  // CloudLibrary private cloud library. Off by default. It uses an explicitly configured
  // spool/cache outside the checkout and never changes the existing A publish path.
  let cloudLibraryRoutes = null;
  let cloudLibraryService = null;
  let canonical = null;
  function getCloudLibraryRoutes() {
    if (!cloudLibraryRoutes) {
      const publishRoutesForToken = getPublishRoutes();
      if (effectiveEnv.CLOUD_LIBRARY_ENABLED === "1") canonical = createCanonicalDesktop(publishService, { listenerVisibleOnly: canonicalOnly });
      cloudLibraryService = (options && options.cloudLibraryService) || createCloudLibraryService({
        env: effectiveEnv,
        libraryStore,
        remote: publishService,
        protectedRoots: [libraryStore.libraryRoot, artifactStore.artifactRoot, effectiveEnv.PUBLICATION_ROOT].filter(Boolean),
        spoolRoot: effectiveEnv.CLOUD_LIBRARY_SPOOL_ROOT,
        cacheRoot: effectiveEnv.CLOUD_LIBRARY_CACHE_ROOT,
        consentPath: effectiveEnv.CLOUD_LIBRARY_CONSENT_PATH
      });
      cloudLibraryRoutes = createCloudLibraryRoutes({ service: cloudLibraryService, canonical, parseByteRange, token: publishRoutesForToken.token });
    }
    return cloudLibraryRoutes;
  }
  function getCloudLibraryServiceInstance() {
    getCloudLibraryRoutes();
    return cloudLibraryService;
  }

  // --- Phase 4: planned (universal) episode runtime composition ---
  //
  // The universal route reuses the SAME real episode service, artifact store,
  // and media pipeline as the legacy route. No second generation service and no
  // second artifact store is created here.
  //
  // Test injection priority:
  //   1. an explicit plannedEpisodeOrchestrator
  //   2. an injected plannedEpisodeRuntime.orchestrator
  //   3. the default configured runtime (built from EPISODE_PLANNER_MODE)
  let plannedEpisodeRuntime = (options && options.plannedEpisodeRuntime) || null;
  if (!plannedEpisodeRuntime && !(options && options.plannedEpisodeOrchestrator)) {
    try {
      plannedEpisodeRuntime = createConfiguredPlannedEpisodeRuntime({
        env: effectiveEnv,
        generationService: episodeGenerationService
      });
    } catch (_error) {
      // An invalid EPISODE_PLANNER_MODE (or missing generation service) leaves the
      // universal route unavailable rather than crashing the whole server. The
      // route then returns a generic failure and the diagnostic endpoint reports
      // a safe "invalid" planner mode.
      plannedEpisodeRuntime = null;
    }
  }
  const plannedEpisodeOrchestrator = (options && options.plannedEpisodeOrchestrator)
    || (plannedEpisodeRuntime && plannedEpisodeRuntime.orchestrator)
    || null;
  const plannerModeResolution = resolveEpisodePlannerMode(effectiveEnv);
  const resolvedPlannerMode = plannedEpisodeRuntime && plannedEpisodeRuntime.plannerMode
    ? plannedEpisodeRuntime.plannerMode
    : (plannerModeResolution.ok ? plannerModeResolution.plannerMode : "invalid");

  // Single focused library-persistence helper shared by the legacy and universal
  // routes. It preserves the existing legacy save behavior exactly.
  const persistEpisodeToLibrary = async (saveArgs) => {
    const args = saveArgs && typeof saveArgs === "object" ? saveArgs : {};
    const payload = args.payload || {};
    const episodeResult = args.episodeResult || null;
    const episodeGenerationMode = args.episodeGenerationMode || EPISODE_GENERATION_MODE_DETERMINISTIC;
    if (payload.status !== "ok") {
      return null;
    }
    try {
      const baseLibraryInput = {
        formatVersion: payload.formatVersion,
        episodeType: payload.episodeType,
        generationResult: payload.generationResult,
        settings: args.settings && typeof args.settings === "object" ? args.settings : {},
        diagnostics: payload.diagnostics
          || (episodeResult && episodeResult.generationResult && episodeResult.generationResult.diagnostics)
          || {},
        validationMeta: payload.validationMeta && typeof payload.validationMeta === "object"
          ? payload.validationMeta
          : {},
        requestId: payload.requestId || (episodeResult && episodeResult.requestId) || ""
      };

      // Optional: the validated request this episode was generated from. Absent
      // for callers that have no universal request to save.
      if (args.sourceInputs) {
        baseLibraryInput.sourceInputs = args.sourceInputs;
      }

      // Optional: the explicit study selection (lesson and catalog topic ids) the
      // learner requested. Stored as metadata only; absent means unclassified.
      if (args.study) {
        baseLibraryInput.study = args.study;
      }

      // With replaceLessonId the package becomes the new active version of that
      // existing episode instead of a new library entry.
      const persistPackage = (libraryInput, ownership) => (args.replaceLessonId && !args.cloudTarget
        ? libraryStore.replaceLessonPackage(args.replaceLessonId, libraryInput)
        : libraryStore.saveLessonPackage(libraryInput, ownership));

      const canPersistEpisodeRealMedia = episodeGenerationMode === EPISODE_GENERATION_MODE_REAL
        && payload.audio
        && payload.script
        && payload.sync
        && typeof artifactStore.getArtifactPaths === "function"
        && typeof payload.requestId === "string"
        && payload.requestId.trim();

      if (canPersistEpisodeRealMedia) {
        const artifactPaths = artifactStore.getArtifactPaths(payload.requestId);
        const [audioBuffer, scriptText] = await Promise.all([
          fsp.readFile(artifactPaths.mp3Path),
          fsp.readFile(artifactPaths.scriptPath, "utf8")
        ]);
        const cloudLibrary = (!args.replaceLessonId || args.cloudTarget) && effectiveEnv.CLOUD_LIBRARY_ENABLED === "1"
          ? getCloudLibraryServiceInstance() : null;
        const reservedId = cloudLibrary && randomUUID();
        const save = binding => {
          if ((canonicalOnly || args.cloudTarget || args.creationBinding) && !binding) throw new Error("Cloud consent required");
          return persistPackage({ ...baseLibraryInput, storageKind: "episode_real_package", sync: payload.sync, scriptText, audioBuffer },
            { lessonId: reservedId, cloudLibraryOwned: Boolean(binding), cloudLibraryBinding: binding });
        };
        const { binding, result: saveResult } = cloudLibrary
          ? await cloudLibrary.saveWithEpisodeIntent(reservedId, args.cloudTarget || { binding: args.creationBinding }, save)
          : { binding: null, result: await save(null) };
        const lessonId = saveResult && saveResult.lessonId;
        if (lessonId && binding) {
          saveResult.lessonId = "cloud-" + (args.cloudTarget?.episodeId || lessonId);
          try {
            await cloudLibrary.stageEpisode({ lessonId });
            saveResult.cloudLibraryStatus = "pending";
          } catch (error) {
            saveResult.cloudLibraryStatus = "failed";
            saveResult.cloudLibraryErrorCode = (error && error.code) || "CLOUD_LIBRARY_STAGE_FAILED";
            logInfo({
              event: "cloud_library_stage_failed",
              lessonId,
              errorCode: saveResult.cloudLibraryErrorCode
            });
          }
        }
        return saveResult;
      }

      if (canonicalOnly || args.cloudTarget || args.creationBinding) throw new Error("Cloud save requires a complete package");
      return await persistPackage({
        ...baseLibraryInput,
        storageKind: "episode_scaffold_preview"
      });
    } catch (error) {
      logInfo({
        event: args.replaceLessonId ? "library_replace_failed" : "library_save_failed",
        requestId: payload.requestId,
        errorCode: (error && error.code) || "UNKNOWN_ERROR"
      });
      return null;
    }
  };

  // Convert an orchestrator result into the universal route's playable response.
  // Success is presented through the SAME episode-preview presentation the legacy
  // route uses, then persisted to the library together with the validated request
  // it was generated from. Failures are mapped to safe HTTP responses and save
  // nothing. Returns { httpStatus, payload }.
  //
  // With options.replaceLessonId the result replaces that episode's content in
  // place. There a failed save is a failed request: the episode keeps its
  // existing version and the caller is told, so the edited inputs can be retried.
  const finalizeUniversalEpisodeResult = async (orchestratorResult, requestBody, options) => {
    const replaceLessonId = options && options.replaceLessonId ? options.replaceLessonId : null;
    if (orchestratorResult && orchestratorResult.ok) {
      const payload = buildEpisodePreviewPayload(orchestratorResult.generationResult, {
        episodeGenerationMode: EPISODE_GENERATION_MODE_REAL,
        orchestrationMeta: orchestratorResult.orchestrationMeta,
        plannerMode: resolvedPlannerMode
      });

      const settings = payload.validationMeta
        && payload.validationMeta.settings
        && typeof payload.validationMeta.settings === "object"
        ? payload.validationMeta.settings
        : {};

      const saveResult = await persistEpisodeToLibrary({
        payload,
        episodeResult: orchestratorResult.generationResult,
        settings,
        episodeGenerationMode: EPISODE_GENERATION_MODE_REAL,
        sourceInputs: buildSourceInputsForLibrary(orchestratorResult.ownTextConfirmation
          ? { ...requestBody, ownTextConfirmation: orchestratorResult.ownTextConfirmation }
          : requestBody),
        study: buildStudyForLibrary(requestBody, minnaCatalog),
        replaceLessonId, cloudTarget: options?.cloudTarget, creationBinding: options?.creationBinding
      });

      // Expose only the safe saved lesson identifier so the browser can route to
      // the canonical /episodes/{lessonId} URL. No other persistence detail leaks.
      const savedLessonId = saveResult && typeof saveResult.lessonId === "string"
        ? saveResult.lessonId.trim()
        : "";

      if ((replaceLessonId || options?.creationBinding) && payload.status === "ok" && !savedLessonId) {
        return {
          httpStatus: 500,
          payload: {
            status: "error",
            retryable: !options?.creationBinding && !options?.cloudTarget,
            errorCodes: ["LIBRARY_LESSON_REPLACE_FAILED"],
            userMessage: "The new version was generated but could not be saved. The episode is unchanged."
          }
        };
      }

      if (savedLessonId) {
        payload.lessonId = savedLessonId;
        if (saveResult.cloudLibraryStatus) payload.cloudLibraryStatus = saveResult.cloudLibraryStatus;
        // Availability flag only; the inputs themselves are fetched on demand.
        payload.sourceInputsAvailable = saveResult.hasSourceInputs === true;
        payload.previousVersionAvailable = saveResult.hasPreviousVersion === true;
        if (saveResult.customDisplayName) {
          payload.customDisplayName = saveResult.customDisplayName;
        }
      }

      return { httpStatus: 200, payload };
    }

    return mapUniversalOrchestrationFailure(orchestratorResult);
  };

  artifactStore.cleanupExpiredArtifacts().catch((error) => {
    logInfo({
      event: "artifact_cleanup_failed",
      errorCode: (error && error.code) || ERROR_CODES.ARTIFACT_CLEANUP_FAILED
    });
  });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

      if (url.pathname.startsWith("/api/publish/") && await getPublishRoutes().handle(req, res, url)) {
        if (url.pathname === "/api/publish/logout" || url.pathname === "/api/publish/login") canonical?.clear();
        return;
      }
      if ((url.pathname.startsWith("/api/cloud-library/") || url.pathname.startsWith("/api/library/lessons/cloud-")) &&
          await getCloudLibraryRoutes().handle(req, res, url)) {
        return;
      }
      // Staging IDs never become local playback or mutation aliases, even with the feature switched off.
      const localLesson = /^\/api\/library\/lessons\/([^/]+)/.exec(url.pathname);
      if (localLesson && !localLesson[1].startsWith("cloud-")) {
        if (canonicalOnly) {
          sendJson(res, 410, { status: "error", userMessage: "Локальные занятия недоступны после перехода. Откройте облачную библиотеку." });
          return;
        }
        let id;
        try { id = decodeURIComponent(localLesson[1]).trim(); }
        catch {
          sendJson(res, 400, { status: "error", errorCodes: ["LIBRARY_INVALID_LESSON_ID"], userMessage: "Недопустимый идентификатор занятия." });
          return;
        }
        if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) && await libraryStore.isCloudLibraryOwned?.(id)) {
          sendJson(res, 409, { status: "error", errorCodes: ["LIBRARY_CLOUD_OWNED"], userMessage: "Занятие доступно только через облачную библиотеку." });
          return;
        }
      }

      if ((req.method === "GET" || req.method === "HEAD") && url.pathname.startsWith("/artifacts/")) {
        if (canonicalOnly) {
          sendJson(res, 410, { status: "error", userMessage: "Аудио доступно только из облачной библиотеки." });
          return;
        }
        await serveArtifact(req, res, url.pathname, artifactStore);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/health") {
        sendJson(res, 200, { status: "ok" });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/runtime-modes") {
        // Everything below comes from the one resolved runtime, the same one the services use.
        const { plannerMode, generationMode, speechMode, speechProvider } = runtime;

        sendJson(res, 200, {
          status: "ok",
          appMode: runtime.appMode,
          cloudLibraryEnabled: effectiveEnv.CLOUD_LIBRARY_ENABLED === "1",
          appModeLabel: runtime.label,
          modeWarning: runtime.warning,
          modeSource: runtime.source,
          modeOverrides: runtime.overrides,
          missingLiveConfig: runtime.missingLiveConfig.map((entry) => `${entry.label}: ${entry.variables.join(", ")}`),
          plannerMode,
          generationMode,
          speechMode,
          speechProvider,
          isPlannerMock: plannerMode === "mock",
          isGenerationMock: generationMode === "mock",
          isSpeechMock: speechMode === "mock"
        });
        return;
      }

      if (url.pathname === "/api/study-context" && (req.method === "GET" || req.method === "PUT")) {
        await handleStudyContextRequest(req, res, studyContextStore, contextToken);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/minna-catalog") {
        sendJson(res, 200, { status: "ok", catalog: minnaCatalog.catalog });
        return;
      }

      // Lean library view for listener screens: lightweight records (no audio, no
      // script) plus exact/partial topic matching over what was REQUESTED at creation.
      if (req.method === "GET" && url.pathname === "/api/library/episodes") {
        const parsed = parseLibrarySearchQuery(url.searchParams, minnaCatalog);
        if (!parsed.ok) {
          sendJson(res, 400, {
            status: "error",
            retryable: false,
            errorCodes: ["LIBRARY_SEARCH_INVALID"],
            userMessage: parsed.message
          });
          return;
        }
        try {
          const entries = canonicalOnly ? [] : await libraryStore.listLessons({ localOnly: true });
          const versionStates = canonicalOnly ? {} : await libraryStore.listLessonVersionStates({ localOnly: true });
          let canonicalRecords = [], cloudCatalog = canonicalOnly ? "unavailable" : undefined, cloudExpiresAt;
          if (canonical && checkLocalRequest(req, { isWrite: false }).ok) {
            try {
              const result = await canonical.list();
              canonicalRecords = result.records;
              cloudExpiresAt = result.expiresAt;
              cloudCatalog = "ready";
            } catch { cloudCatalog = "unavailable"; }
          }
          sendJson(res, 200, { status: "ok", canonicalOnly, cloudCatalog, cloudExpiresAt,
            ...searchLibrary(entries, { ...parsed.params, versionStates, canonicalRecords }, minnaCatalog) });
        } catch (error) {
          if (!sendLibraryApiError(res, error)) {
            throw error;
          }
        }
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/library/lessons") {
        if (canonicalOnly) {
          sendJson(res, 410, { status: "error", userMessage: "Откройте облачную библиотеку занятий." });
          return;
        }
        try {
          const lessons = await libraryStore.listLessons({ localOnly: true });
          sendJson(res, 200, {
            status: "ok",
            lessons
          });
        } catch (error) {
          if (!sendLibraryApiError(res, error)) {
            throw error;
          }
        }
        return;
      }

      // The MP3 itself, as a byte stream with Range support, for the browser audio element.
      // Only the UUID of an episode is accepted; no file path is ever taken from the request.
      const lessonAudioMatch = /^\/api\/library\/lessons\/([^/]+)\/audio$/.exec(url.pathname);
      if (lessonAudioMatch && (req.method === "GET" || req.method === "HEAD")) {
        let lessonId;
        try {
          lessonId = decodeURIComponent(lessonAudioMatch[1]);
        } catch (_error) {
          lessonId = "";
        }
        try {
          // `?rev=` pins the revision the page was told about: that exact audio, or 410, never another version.
          const audio = await libraryStore.getLessonAudioFile(lessonId, url.searchParams.has("rev") ? url.searchParams.get("rev") : null);
          serveAudioFile(req, res, audio.filePath, audio.byteLength, audio.revision);
        } catch (error) {
          if (!sendLibraryApiError(res, error)) {
            throw error;
          }
        }
        return;
      }

      // The text of one episode and its timings for the Learning App's player: the narrow, local-only twin of the
      // audio route. No audio, no saved inputs, no settings or diagnostics (see generation/transcriptView.js).
      // It needs the same proof of being local as the publish routes (loopback peer, own Host and Origin).
      const lessonTranscriptMatch = /^\/api\/library\/lessons\/([^/]+)\/transcript$/.exec(url.pathname);
      if (lessonTranscriptMatch && req.method === "GET") {
        if (!checkLocalRequest(req, { needsToken: false, isWrite: false }).ok) {
          sendJson(res, 403, {
            status: "error",
            retryable: false,
            errorCodes: ["LOCAL_ONLY"],
            userMessage: "Текст занятия доступен только на этом компьютере."
          });
          return;
        }
        let lessonId;
        try {
          lessonId = decodeURIComponent(lessonTranscriptMatch[1]);
        } catch (_error) {
          lessonId = "";
        }
        try {
          // `?rev=` asks for the text of the exact revision of the audio the player has loaded.
          const rev = url.searchParams.has("rev") ? url.searchParams.get("rev") : null;
          const record = await libraryStore.readLessonTranscript(lessonId, rev);
          if (url.searchParams.get("download") === "txt") {
            const text = buildTranscriptText(record);
            if (!text) {
              sendJson(res, 404, {
                status: "error",
                retryable: false,
                errorCodes: ["LIBRARY_TRANSCRIPT_NOT_FOUND"],
                userMessage: "Текст этого занятия недоступен."
              });
              return;
            }
            res.writeHead(200, {
              "Content-Type": "text/plain; charset=utf-8",
              "Content-Disposition": `attachment; filename="episode-${encodeURIComponent(lessonId)}.txt"`,
              "Cache-Control": "no-store"
            });
            res.end(text);
          } else {
            sendJson(res, 200, buildTranscriptPayload(record));
          }
        } catch (error) {
          if (!sendLibraryApiError(res, error)) {
            throw error;
          }
        }
        return;
      }

      const lessonPathMatch = /^\/api\/library\/lessons\/([^/]+)$/.exec(url.pathname);
      if (lessonPathMatch && req.method === "GET") {
        let lessonId;
        try {
          lessonId = decodeURIComponent(lessonPathMatch[1]);
        } catch (_error) {
          sendJson(res, 400, {
            status: "error",
            retryable: false,
            errorCodes: ["LIBRARY_INVALID_LESSON_ID"],
            userMessage: "Lesson ID is invalid."
          });
          return;
        }

        try {
          const record = await libraryStore.readLesson(lessonId);

          if (record && record.storageKind === "episode_scaffold_preview") {
            sendJson(res, 200, {
              status: "ok",
              lessonId: record.lessonId,
              formatVersion: record.formatVersion,
              episodeType: record.episodeType,
              generationResult: record.generationResult,
              metadata: record.metadata,
              settings: record.settings,
              diagnostics: record.diagnostics,
              validationMeta: record.validationMeta,
              ...buildEpisodeLibraryFlags(record)
            });
            return;
          }

          if (record && record.storageKind === "episode_real_package") {
            sendJson(res, 200, {
              status: "ok",
              lessonId: record.lessonId,
              formatVersion: record.formatVersion,
              episodeType: record.episodeType,
              generationResult: record.generationResult,
              sync: record.sync,
              scriptText: record.scriptText,
              audio: {
                contentType: "audio/mpeg",
                byteLength: record.audioByteLength,
                base64: record.audioBuffer.toString("base64")
              },
              metadata: record.metadata,
              settings: record.settings,
              diagnostics: record.diagnostics,
              validationMeta: record.validationMeta,
              ...buildEpisodeLibraryFlags(record)
            });
            return;
          }

          sendJson(res, 200, {
            status: "ok",
            lessonId: record.lessonId,
            lesson: record.lesson,
            sync: record.sync,
            scriptText: record.scriptText,
            audio: {
              contentType: "audio/mpeg",
              byteLength: record.audioByteLength,
              base64: record.audioBuffer.toString("base64")
            },
            metadata: record.metadata,
            settings: record.settings,
            diagnostics: record.diagnostics,
            validationMeta: record.validationMeta
          });
        } catch (error) {
          if (!sendLibraryApiError(res, error)) {
            throw error;
          }
        }
        return;
      }

      if (lessonPathMatch && req.method === "DELETE") {
        let lessonId;
        try {
          lessonId = decodeURIComponent(lessonPathMatch[1]);
        } catch (_error) {
          sendJson(res, 400, {
            status: "error",
            retryable: false,
            errorCodes: ["LIBRARY_INVALID_LESSON_ID"],
            userMessage: "Lesson ID is invalid."
          });
          return;
        }
        try {
          const result = await libraryStore.deleteLesson(lessonId);
          sendJson(res, 200, {
            status: "ok",
            lessonId: result.lessonId
          });
        } catch (error) {
          if (!sendLibraryApiError(res, error)) {
            throw error;
          }
        }
        return;
      }

      if (lessonPathMatch && req.method === "PATCH") {
        let lessonId;
        try {
          lessonId = decodeURIComponent(lessonPathMatch[1]);
        } catch (_error) {
          sendJson(res, 400, {
            status: "error",
            retryable: false,
            errorCodes: ["LIBRARY_INVALID_LESSON_ID"],
            userMessage: "Lesson ID is invalid."
          });
          return;
        }
        let body;
        try {
          body = await readJsonBody(req, MAX_REQUEST_BODY_BYTES);
        } catch (error) {
          if (error && error.code === "REQUEST_BODY_TOO_LARGE") {
            sendJson(res, 413, {
              status: "error",
              retryable: false,
              errorCodes: ["REQUEST_BODY_TOO_LARGE"],
              userMessage: "Request body is too large."
            });
            return;
          }

          if (error && error.code === "INVALID_JSON_REQUEST_BODY") {
            sendJson(res, 400, {
              status: "error",
              retryable: false,
              errorCodes: ["INVALID_JSON_REQUEST_BODY"],
              userMessage: "Request body must be valid JSON."
            });
            return;
          }

          throw error;
        }

        try {
          const updates = body || {};
          const result = await libraryStore.updateLesson(lessonId, updates);
          sendJson(res, 200, {
            status: "ok",
            lessonId: result.lessonId,
            displayName: result.displayName,
            isFavorite: result.isFavorite
          });
        } catch (error) {
          if (!sendLibraryApiError(res, error)) {
            throw error;
          }
        }
        return;
      }

      const lessonSourceInputsPathMatch = /^\/api\/library\/lessons\/([^/]+)\/source-inputs$/.exec(url.pathname);
      if (lessonSourceInputsPathMatch && req.method === "GET") {
        let lessonId;
        try {
          lessonId = decodeURIComponent(lessonSourceInputsPathMatch[1]);
        } catch (_error) {
          sendJson(res, 400, {
            status: "error",
            retryable: false,
            errorCodes: ["LIBRARY_INVALID_LESSON_ID"],
            userMessage: "Lesson ID is invalid."
          });
          return;
        }

        // The only route that returns saved source inputs. Listing and playback
        // responses never include them, and nothing here is logged.
        try {
          const sourceInputs = await libraryStore.readLessonSourceInputs(lessonId);
          sendJson(res, 200, {
            status: "ok",
            lessonId: sourceInputs.lessonId,
            sourceInputs: {
              schemaVersion: sourceInputs.schemaVersion,
              input: sourceInputs.input,
              practiceFormat: sourceInputs.practiceFormat,
              practiceLength: sourceInputs.practiceLength,
              ...(sourceInputs.mixedReview ? { mixedReview: sourceInputs.mixedReview } : {}),
              ...(sourceInputs.studySelection ? { studySelection: sourceInputs.studySelection } : {}),
              ...(sourceInputs.ownTextConfirmation ? { ownTextConfirmation: sourceInputs.ownTextConfirmation } : {})
            }
          });
        } catch (error) {
          if (!sendLibraryApiError(res, error)) {
            throw error;
          }
        }
        return;
      }

      const lessonRestorePathMatch = /^\/api\/library\/lessons\/([^/]+)\/restore-previous$/.exec(url.pathname);
      if (lessonRestorePathMatch && req.method === "POST") {
        let lessonId;
        try {
          lessonId = decodeURIComponent(lessonRestorePathMatch[1]);
        } catch (_error) {
          sendJson(res, 400, {
            status: "error",
            retryable: false,
            errorCodes: ["LIBRARY_INVALID_LESSON_ID"],
            userMessage: "Lesson ID is invalid."
          });
          return;
        }
        // Switches the episode back to its retained previous version from disk.
        // Nothing is generated, so no planner, model, or speech call is made.
        try {
          const result = await libraryStore.restorePreviousLessonVersion(lessonId);
          sendJson(res, 200, {
            status: "ok",
            lessonId: result.lessonId,
            sourceInputsAvailable: result.hasSourceInputs === true,
            previousVersionAvailable: result.hasPreviousVersion === true
          });
        } catch (error) {
          if (!sendLibraryApiError(res, error)) {
            throw error;
          }
        }
        return;
      }

      const lessonPlayPathMatch = /^\/api\/library\/lessons\/([^/]+)\/play$/.exec(url.pathname);
      if (lessonPlayPathMatch && req.method === "POST") {
        let lessonId;
        try {
          lessonId = decodeURIComponent(lessonPlayPathMatch[1]);
        } catch (_error) {
          sendJson(res, 400, {
            status: "error",
            retryable: false,
            errorCodes: ["LIBRARY_INVALID_LESSON_ID"],
            userMessage: "Lesson ID is invalid."
          });
          return;
        }

        try {
          const result = await libraryStore.incrementLessonPlayCount(lessonId);
          sendJson(res, 200, {
            status: "ok",
            lessonId: result.lessonId,
            playCount: result.playCount
          });
        } catch (error) {
          if (!sendLibraryApiError(res, error)) {
            throw error;
          }
        }
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/generate-lesson") {
        // Phase 5: the legacy content-source generation endpoint has been retired.
        // It no longer parses the request body or invokes the planner, generation
        // service, library, or artifact store. Clients must use /api/generate-episode.
        sendJson(res, 410, {
          status: "error",
          retryable: false,
          errorCodes: ["LEGACY_GENERATION_ENDPOINT_REMOVED"],
          userMessage: "This generation endpoint has been retired. Use /api/generate-episode."
        });
        return;
      }

      // --- Universal episode endpoint ---
      //
      // This is the only working generation endpoint. It accepts ONLY the
      // universal request shape; request validation is delegated entirely to the
      // orchestrator's normalizeEpisodeInputRequest.
      //
      // POST /api/library/lessons/:lessonId/regenerate takes the same request and
      // runs the same pipeline, but the result replaces that episode's content in
      // place instead of creating a new library entry.
      const lessonRegeneratePathMatch = /^\/api\/library\/lessons\/([^/]+)\/regenerate$/.exec(url.pathname);
      if (req.method === "POST" && (url.pathname === "/api/generate-episode" || lessonRegeneratePathMatch)) {
        let replaceLessonId = null;
        if (lessonRegeneratePathMatch) {
          try {
            replaceLessonId = decodeURIComponent(lessonRegeneratePathMatch[1]);
          } catch (_error) {
            sendJson(res, 400, {
              status: "error",
              retryable: false,
              errorCodes: ["LIBRARY_INVALID_LESSON_ID"],
              userMessage: "Lesson ID is invalid."
            });
            return;
          }
        }

        if ((replaceLessonId?.startsWith("cloud-") || (!replaceLessonId && canonical))
            && !checkLocalRequest(req, { isWrite: true, needsToken: true, token: getCloudLibraryRoutes().token }).ok) {
          sendJson(res, 403, { status: "error", userMessage: "Создание облачного занятия доступно только этой локальной странице." });
          return;
        }
        let body;
        try {
          // Read with the universal route's own (large) body-size constant.
          body = await readJsonBody(req, universalEpisodeRequestBodyMaxBytes);
        } catch (error) {
          if (error && error.code === "REQUEST_BODY_TOO_LARGE") {
            sendJson(res, 413, {
              status: "error",
              retryable: false,
              errorCodes: ["REQUEST_BODY_TOO_LARGE"],
              userMessage: "Request body is too large."
            });
            return;
          }

          if (error && error.code === "INVALID_JSON_REQUEST_BODY") {
            sendJson(res, 400, {
              status: "error",
              retryable: false,
              errorCodes: ["INVALID_JSON_REQUEST_BODY"],
              userMessage: "Request body must be valid JSON."
            });
            return;
          }

          throw error;
        }

        if (!plannedEpisodeOrchestrator || typeof plannedEpisodeOrchestrator.generate !== "function") {
          sendJson(res, 500, {
            status: "error",
            retryable: false,
            errorCodes: [ERROR_CODES.PROVIDER_ERROR],
            userMessage: "Internal server error"
          });
          return;
        }

        let cloudTarget;
        if (replaceLessonId?.startsWith("cloud-")) {
          const episodeId = replaceLessonId.slice(6);
          const revision = url.searchParams.get("rev");
          const expectedSwitchId = url.searchParams.get("switchId");
          try {
            if (!canonical || !CLOUD_HASH.test(revision) || !CLOUD_UUID.test(expectedSwitchId)) throw Object.assign(new Error("Catalog pointer required"), { status: 409 });
            const { id } = await canonical.current(episodeId, revision, expectedSwitchId);
            const binding = await cloudLibraryService.requireLiveBinding();
            if (id.ownerId !== binding.ownerId || id.projectId !== binding.projectId) throw new Error("Identity mismatch");
            cloudTarget = { episodeId, expectedCatalogRevision: revision, expectedSwitchId, binding };
          } catch (error) {
            sendJson(res, error.status === 409 ? 409 : 503, { status: "error", retryable: false, userMessage: "Облачная версия недоступна или изменилась. Создание не запущено." });
            return;
          }
        } else if (replaceLessonId) {
          // Fail before generating anything if the episode cannot receive it.
          try {
            replaceLessonId = (await libraryStore.getLessonVersionState(replaceLessonId)).lessonId;
          } catch (error) {
            if (!sendLibraryApiError(res, error)) {
              throw error;
            }
            return;
          }
        }
        let creationBinding;
        if (!replaceLessonId && canonical) {
          try {
            creationBinding = canonicalOnly ? await cloudLibraryService.requireLiveBinding() : await cloudLibraryService.getCreationBinding();
            if (canonicalOnly && !creationBinding) throw new Error("Cloud consent required");
          } catch {
            sendJson(res, 409, { status: "error", retryable: false, userMessage: "Проверьте вход и согласие в облачной библиотеке. Создание не запущено." });
            return;
          }
        }
        const finalizeOptions = { replaceLessonId, cloudTarget, creationBinding };

        const streamProgress = url.searchParams.get("streamProgress") === "1";

        if (streamProgress) {
          res.writeHead(200, {
            "Content-Type": "application/x-ndjson; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no"
          });

          const writeNdjsonEvent = (event) => {
            res.write(`${JSON.stringify(event)}\n`);
          };

          try {
            const orchestratorResult = await plannedEpisodeOrchestrator.generate(body, {
              // Forward orchestration- and generation-scope milestones. Stage and
              // scope are preserved verbatim; no input text, prompts, plans, or
              // images are ever placed into progress events.
              onProgress: (entry) => {
                if (!entry || typeof entry !== "object") {
                  return;
                }
                writeNdjsonEvent({
                  type: "milestone",
                  scope: entry.scope,
                  stage: entry.stage,
                  elapsedMs: entry.elapsedMs
                });
              }
            });

            const finalized = await finalizeUniversalEpisodeResult(orchestratorResult, body, finalizeOptions);
            writeNdjsonEvent({ type: "result", payload: finalized.payload });
          } catch (_error) {
            writeNdjsonEvent({
              type: "result",
              payload: {
                status: "error",
                retryable: false,
                errorCodes: [ERROR_CODES.PROVIDER_ERROR],
                userMessage: "Internal server error"
              }
            });
          }

          res.end();
          return;
        }

        let orchestratorResult;
        try {
          orchestratorResult = await plannedEpisodeOrchestrator.generate(body, {});
        } catch (_error) {
          sendJson(res, 500, {
            status: "error",
            retryable: false,
            errorCodes: [ERROR_CODES.PROVIDER_ERROR],
            userMessage: "Internal server error"
          });
          return;
        }

        const finalized = await finalizeUniversalEpisodeResult(orchestratorResult, body, finalizeOptions);
        sendJson(res, finalized.httpStatus, finalized.payload);
        return;
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(res, 405, { status: "error", message: "Method not allowed" });
        return;
      }

      await serveStatic(req, res, url.pathname, root);
    } catch (_error) {
      logInfo({
        event: "http_request_failed",
        method: req.method,
        path: String(req.url || "").split("?")[0].slice(0, 200),
        errorCode: (_error && _error.code) || "INTERNAL_ERROR"
      });
      sendJson(res, 500, { status: "error", message: "Internal server error" });
    }
  });
  if (effectiveEnv.CLOUD_LIBRARY_ENABLED === "1") getCloudLibraryRoutes();
  // A signed-in cloud session lives only in memory: end it when the server stops.
  server.on("close", () => {
    if (cloudLibraryRoutes) cloudLibraryRoutes.close();
    if (publishService?.closeAll) publishService.closeAll().catch(() => null);
  });
  return server;
}

function startServer() {
  loadEnvironment();
  const port = Number(process.env.PORT || 3000);
  const runtime = resolveRuntimeMode(process.env);
  if (!runtime.ok) {
    console.error("Сервер не запущен: настройки режима противоречивы.");
    runtime.errors.forEach((entry) => console.error(` - ${entry.message}`));
    console.error("Подробности: docs/RUSSIAN_CREATION_UX.md");
    process.exitCode = 1;
    return null;
  }
  // Services that still read process.env directly see the same resolved modes.
  Object.assign(process.env, runtime.effectiveEnv);
  const server = createAppServer();
  server.listen(port, () => {
    logInfo({ event: "server_started", port, appMode: runtime.appMode });
    console.log(`Сейчас: ${runtime.label}. Адрес: http://localhost:${port}/`);
    if (runtime.warning) {
      console.log(runtime.warning);
    }
    // Where episodes are saved, so an isolated run (LIBRARY_ROOT) is visibly not the everyday library.
    console.log(process.env.CLOUD_LIBRARY_CUTOVER_APPROVED === "1"
      ? `Облачная библиотека. Каталог подготовки: ${process.env.CLOUD_LIBRARY_CUTOVER_ROOT}`
      : `Библиотека занятий: ${resolveLibraryRoot({ env: process.env, repoRoot: path.join(__dirname, "..") })}`);
    runtime.notes.forEach((note) => console.log(note));
    for (const entry of runtime.missingLiveConfig) {
      console.log(`Для рабочего режима не хватает: ${entry.label} (${entry.variables.join(", ")}).`);
    }
  });
  return server;
}

function sendJson(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function extractErrorMessage(error) {
  if (!error) return "";
  const message = error.message || error.toString();
  return typeof message === "string" ? message.slice(0, 500) : "";
}

function sendLibraryApiError(res, error) {
  const code = error && error.code;
  if (code === "LIBRARY_CLOUD_OWNED") {
    sendJson(res, 409, { status: "error", retryable: false, errorCodes: [code],
      userMessage: "Занятие облачной библиотеки нельзя изменить локально." });
    return true;
  }
  const errorMessage = extractErrorMessage(error);
  if (!code || !String(code).startsWith("LIBRARY_")) {
    return false;
  }

  if (code === "LIBRARY_LESSON_NOT_FOUND" || code === "LIBRARY_AUDIO_NOT_FOUND") {
    sendJson(res, 404, {
      status: "error",
      retryable: false,
      errorCodes: [code],
      userMessage: "Lesson was not found.",
      errorMessage
    });
    return true;
  }

  if (code === "LIBRARY_REVISION_NOT_FOUND") {
    sendJson(res, 410, {
      status: "error",
      retryable: false,
      errorCodes: [code],
      userMessage: "Эта версия занятия уже заменена другой.",
      errorMessage
    });
    return true;
  }

  if (code === "LIBRARY_SOURCE_INPUTS_NOT_FOUND") {
    sendJson(res, 404, {
      status: "error",
      retryable: false,
      errorCodes: [code],
      userMessage: "This episode has no saved inputs.",
      errorMessage
    });
    return true;
  }

  if (code === "LIBRARY_PREVIOUS_VERSION_NOT_FOUND") {
    sendJson(res, 404, {
      status: "error",
      retryable: false,
      errorCodes: [code],
      userMessage: "This episode has no previous version to restore.",
      errorMessage
    });
    return true;
  }

  if (code === "LIBRARY_SOURCE_INPUTS_UNSUPPORTED_VERSION") {
    sendJson(res, 500, {
      status: "error",
      retryable: false,
      errorCodes: [code],
      userMessage: "This episode's saved inputs use a format this version cannot read.",
      errorMessage
    });
    return true;
  }

  if (
    code === "LIBRARY_INVALID_LESSON_ID"
    || code === "LIBRARY_PATH_TRAVERSAL_DETECTED"
    || code === "LIBRARY_INVALID_INPUT"
  ) {
    sendJson(res, 400, {
      status: "error",
      retryable: false,
      errorCodes: [code],
      userMessage: "Library request is invalid.",
      errorMessage
    });
    return true;
  }

  sendJson(res, 500, {
    status: "error",
    retryable: true,
    errorCodes: [code],
    userMessage: "Library operation failed.",
    errorMessage
  });
  return true;
}

const STUDY_CONTEXT_REQUEST_MAX_BYTES = 16 * 1024;

// GET returns the saved context (or the editable seed). PUT validates and saves a
// whole context. It never starts a generation and never touches the library.
async function handleStudyContextRequest(req, res, studyContextStore, contextToken) {
  const sendError = (httpStatus, errorCode, message, field) => sendJson(res, httpStatus, {
    status: "error",
    errorCode,
    message,
    ...(field ? { field } : {})
  });

  if (contextToken) {
    const tokenHeader = "x-study-context-token", isWrite = req.method !== "GET";
    if (!checkLocalRequest(req, { isWrite, needsToken: isWrite, token: contextToken, tokenHeader }).ok) {
      sendError(403, "STUDY_CONTEXT_FORBIDDEN", "Учебный контекст доступен только на этом компьютере.");
      return;
    }
    if (!isWrite) res.setHeader(tokenHeader, contextToken);
  }
  try {
    if (req.method === "GET") {
      const result = await studyContextStore.read();
      sendJson(res, 200, { status: "ok", ...result });
      return;
    }

    let body;
    try {
      body = await readJsonBody(req, STUDY_CONTEXT_REQUEST_MAX_BYTES);
    } catch (error) {
      if (error && error.code === "REQUEST_BODY_TOO_LARGE") {
        sendError(413, STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_INVALID, "The study context request is too large.");
      } else {
        sendError(400, STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_INVALID, "The study context request is not valid JSON.");
      }
      return;
    }
    const result = await studyContextStore.save(body);
    sendJson(res, 200, { status: "ok", ...result });
  } catch (error) {
    const code = error && error.code;
    if (code === STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_INVALID
      || code === STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_FOCUS_UNCHANGED_FOR_NEW_LESSON) {
      sendError(400, code, error.message, error.field);
    } else if (code === STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_CORRUPT) {
      sendError(422, code, error.message);
    } else {
      sendError(500, STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_WRITE_FAILED, "The study context could not be saved.");
    }
  }
}

function normalizeOptionalString(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim();
}

// What a playback response says about an episode beyond its content: whether
// saved inputs and a previous version exist (never the inputs or the version
// themselves), and the name the user gave it, if any.
function buildEpisodeLibraryFlags(record) {
  const flags = {
    sourceInputsAvailable: record.hasSourceInputs === true,
    previousVersionAvailable: record.hasPreviousVersion === true
  };
  if (typeof record.customDisplayName === "string" && record.customDisplayName.trim()) {
    flags.customDisplayName = record.customDisplayName.trim();
  }
  return flags;
}

// Derive the source inputs to save with a generated episode from the request body
// the route already holds. The orchestrator deliberately never returns the request
// it validated, so the same contract is applied here instead. practiceFormat is the
// REQUESTED format ("auto" stays "auto"), never the format Auto resolved to.
// Returns null when the body does not satisfy the contract; the episode is then
// saved without source inputs.
function buildSourceInputsForLibrary(requestBody) {
  let normalization;
  try {
    normalization = normalizeEpisodeInputRequest(requestBody);
  } catch (_error) {
    return null;
  }
  if (!normalization || !normalization.ok) {
    return null;
  }

  const request = normalization.normalizedRequest;
  return {
    input: {
      text: request.input.text,
      images: request.input.images
    },
    practiceFormat: request.practiceFormat,
    practiceLength: request.practiceLength,
    ...(request.mixedReview ? { mixedReview: request.mixedReview } : {}),
    ...(request.studySelection ? { studySelection: request.studySelection } : {}),
    ...(request.ownTextConfirmation ? { ownTextConfirmation: request.ownTextConfirmation } : {})
  };
}

// The structured study metadata to save with an episode, from the request's explicit
// `mixedReview` or `studySelection` only. A request with neither (free text, Auto,
// Dialogue, a pasted exercise) yields null: the episode is saved unclassified rather
// than tagged by guessing from its text.
function buildStudyForLibrary(requestBody, catalogIndex) {
  let normalization;
  try {
    normalization = normalizeEpisodeInputRequest(requestBody);
  } catch (_error) {
    return null;
  }
  if (!normalization || !normalization.ok) {
    return null;
  }
  return buildStudyMetadata(normalization.normalizedRequest, catalogIndex);
}

function buildEpisodePreviewPayload(result, options) {
  const payloadOptions = options && typeof options === "object" ? options : {};
  const episodeGenerationMode = payloadOptions.episodeGenerationMode || EPISODE_GENERATION_MODE_DETERMINISTIC;
  const input = result && typeof result === "object" ? result : {};
  const base = {
    status: input.status === "error" ? "error" : "ok",
    requestId: input.requestId ? input.requestId : null,
    userMessage: input.userMessage ? input.userMessage : "Episode preview generated.",
    formatVersion: EPISODE_PREVIEW_FORMAT_VERSION,
    episodeType: EPISODE_PREVIEW_TYPE,
    episodeGenerationMode,
    generationResult: Object.prototype.hasOwnProperty.call(input, "generationResult")
      ? input.generationResult
      : null
  };

  if (input.validationMeta) {
    base.validationMeta = input.validationMeta;
  }

  if (Object.prototype.hasOwnProperty.call(input, "errorMessage")) {
    base.errorMessage = input.errorMessage;
  }

  // Preserve optional real-mode media metadata when present.
  if (Object.prototype.hasOwnProperty.call(input, "audio")) {
    base.audio = input.audio;
  }
  if (Object.prototype.hasOwnProperty.call(input, "script")) {
    base.script = input.script;
  }
  if (Object.prototype.hasOwnProperty.call(input, "sync")) {
    base.sync = input.sync;
  }
  if (Object.prototype.hasOwnProperty.call(input, "diagnostics")) {
    base.diagnostics = input.diagnostics;
  }
  if (Object.prototype.hasOwnProperty.call(input, "generationLog")) {
    base.generationLog = input.generationLog;
  }

  if (input.status === "error") {
    base.retryable = typeof input.retryable === "boolean" ? input.retryable : false;
    base.errorCodes = Array.isArray(input.errorCodes) ? input.errorCodes : [ERROR_CODES.PROVIDER_ERROR];
  }

  // Phase 4: the universal route attaches the orchestrator's safe scalar
  // metadata at top level and folds the safe planning fields into validationMeta.
  // Only safe scalars are exposed; the full episode plan is never present.
  const orchestrationMeta = payloadOptions.orchestrationMeta && typeof payloadOptions.orchestrationMeta === "object"
    ? payloadOptions.orchestrationMeta
    : null;
  if (orchestrationMeta) {
    base.orchestrationMeta = orchestrationMeta;
    const planningValidationMeta = {
      plannerMode: payloadOptions.plannerMode || null,
      requestedPracticeFormat: orchestrationMeta.requestedPracticeFormat || null,
      selectedPracticeFormat: orchestrationMeta.selectedPracticeFormat || null,
      canonicalEpisodeType: orchestrationMeta.canonicalEpisodeType || null,
      groundingMode: orchestrationMeta.groundingMode || null,
      plannerConfidence: typeof orchestrationMeta.plannerConfidence === "number"
        ? orchestrationMeta.plannerConfidence
        : null
    };
    base.validationMeta = base.validationMeta && typeof base.validationMeta === "object"
      ? { ...base.validationMeta, ...planningValidationMeta }
      : planningValidationMeta;
  }

  return base;
}

// Map a planned-orchestration failure onto the universal route's HTTP response.
// HTTP status is derived ONLY from the fixed orchestration stage names (plus the
// single provider-timeout code), never from arbitrary free-form strings. The
// response exposes only sanitized error codes, a generic userMessage, and the
// fixed orchestration stage. An unknown stage becomes a generic internal error.
function mapUniversalOrchestrationFailure(orchestratorResult) {
  const result = orchestratorResult && typeof orchestratorResult === "object" ? orchestratorResult : {};
  const stage = typeof result.stage === "string" ? result.stage : "";
  const errorCodes = Array.isArray(result.errorCodes) ? result.errorCodes.slice() : [];
  const userMessage = typeof result.userMessage === "string" && result.userMessage
    ? result.userMessage
    : "Episode generation failed.";

  let httpStatus;
  let retryable;
  switch (stage) {
    case ORCHESTRATION_STAGE_NAMES.INPUT_VALIDATION:
      httpStatus = 400;
      retryable = false;
      break;
    case ORCHESTRATION_STAGE_NAMES.PLANNING:
      if (errorCodes.includes(EPISODE_PLANNER_PROVIDER_TIMEOUT_CODE)) {
        httpStatus = 504;
        retryable = true;
      } else {
        httpStatus = 502;
        retryable = true;
      }
      break;
    case ORCHESTRATION_STAGE_NAMES.PLAN_VALIDATION:
    case ORCHESTRATION_STAGE_NAMES.ADAPTATION:
    case ORCHESTRATION_STAGE_NAMES.PLANNED_INPUT_VALIDATION:
    case ORCHESTRATION_STAGE_NAMES.EXECUTION:
      httpStatus = 422;
      retryable = false;
      break;
    default:
      httpStatus = 500;
      retryable = false;
      break;
  }

  if (httpStatus === 500) {
    return {
      httpStatus: 500,
      payload: {
        status: "error",
        retryable: false,
        errorCodes: [ERROR_CODES.PROVIDER_ERROR],
        userMessage: "Internal server error"
      }
    };
  }

  return {
    httpStatus,
    payload: {
      status: "error",
      retryable,
      errorCodes,
      userMessage,
      orchestrationStage: stage,
      // Re-sanitize at the HTTP boundary (defense in depth): only allowlisted
      // scalar triage fields survive, never provider bodies, prompts, or raw
      // output. Omitted entirely when nothing safe is present.
      ...(sanitizePlannedFailureDiagnostics(result.diagnostics)
        ? { diagnostics: sanitizePlannedFailureDiagnostics(result.diagnostics) }
        : {})
    }
  };
}

function parseByteRange(rangeHeader, size) {
  if (!rangeHeader || typeof rangeHeader !== "string") {
    return null;
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) {
    return { invalid: true };
  }

  const startText = match[1];
  const endText = match[2];

  if (!startText && !endText) {
    return { invalid: true };
  }

  let start;
  let end;

  if (!startText) {
    const suffixLength = Number(endText);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) {
      return { invalid: true };
    }
    start = Math.max(size - suffixLength, 0);
    end = size - 1;
  } else {
    start = Number(startText);
    end = endText ? Number(endText) : size - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end)) {
      return { invalid: true };
    }
  }

  if (start < 0 || end < 0 || start > end || start >= size || end >= size) {
    return { invalid: true };
  }

  return { start, end };
}

// Streams one MP3 with single-range support (what an audio element needs to seek).
// 200 full, 206 partial, 416 for an unsatisfiable or malformed range; HEAD sends headers only.
function serveAudioFile(req, res, filePath, size, revision) {
  const baseHeaders = { "Content-Type": "audio/mpeg", "Accept-Ranges": "bytes", "Cache-Control": "private, no-cache", ...(revision ? { "X-Episode-Revision": revision } : {}) };
  // RFC 9110: a last-byte-pos at or past the end means "to the end"; only a start past the
  // end is unsatisfiable. Players that ask for fixed-size chunks rely on this.
  let rangeHeader = req.headers.range;
  const open = typeof rangeHeader === "string" ? /^bytes=(\d+)-(\d+)$/.exec(rangeHeader.trim()) : null;
  if (open && Number(open[1]) < size && Number(open[2]) >= size) {
    rangeHeader = `bytes=${open[1]}-${size - 1}`;
  }
  const range = parseByteRange(rangeHeader, size);
  if (range && range.invalid) {
    res.writeHead(416, { ...baseHeaders, "Content-Range": `bytes */${size}` });
    res.end();
    return;
  }
  const start = range ? range.start : 0;
  const end = range ? range.end : size - 1;
  res.writeHead(range ? 206 : 200, {
    ...baseHeaders,
    "Content-Length": size === 0 ? 0 : end - start + 1,
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {})
  });
  if (req.method === "HEAD" || size === 0) {
    res.end();
    return;
  }
  // pipeline closes the file when the client aborts (an audio element does so on every seek).
  pipeline(fs.createReadStream(filePath, { start, end }), res, () => {});
}

async function serveArtifact(req, res, pathname, artifactStore) {
  const match = /^\/artifacts\/([^/]+)\/(lesson\.mp3|lesson\.txt)$/.exec(pathname);
  if (!match) {
    sendJson(res, 404, {
      status: "error",
      retryable: false,
      errorCodes: [ERROR_CODES.ARTIFACT_NOT_FOUND],
      userMessage: "Artifact not found.",
      errorMessage: "Artifact path format is invalid."
    });
    return;
  }

  const requestId = match[1];
  const fileName = match[2];

  let artifact;
  try {
    artifact = await artifactStore.statArtifact(requestId, fileName);
  } catch (_error) {
    sendJson(res, 404, {
      status: "error",
      retryable: false,
      errorCodes: [ERROR_CODES.ARTIFACT_NOT_FOUND],
      userMessage: "Artifact not found.",
      errorMessage: extractErrorMessage(_error)
    });
    return;
  }

  if (fileName === "lesson.txt") {
    res.writeHead(200, {
      "Content-Type": artifact.contentType,
      "Content-Length": artifact.stat.size,
      "Content-Disposition": `attachment; filename="${DEFAULT_SCRIPT_FALLBACK_NAME}"`
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(artifact.filePath).pipe(res);
    return;
  }

  const parsedRange = parseByteRange(req.headers.range, artifact.stat.size);
  if (parsedRange && parsedRange.invalid) {
    res.writeHead(416, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Range": `bytes */${artifact.stat.size}`,
      "Accept-Ranges": "bytes"
    });
    res.end(JSON.stringify({
      status: "error",
      retryable: false,
      errorCodes: [ERROR_CODES.ARTIFACT_INVALID_RANGE],
      userMessage: "Requested byte range is invalid."
    }));
    return;
  }

  if (parsedRange) {
    const start = parsedRange.start;
    const end = parsedRange.end;
    res.writeHead(206, {
      "Content-Type": artifact.contentType,
      "Content-Range": `bytes ${start}-${end}/${artifact.stat.size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(artifact.filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    "Content-Type": artifact.contentType,
    "Content-Length": artifact.stat.size,
    "Accept-Ranges": "bytes"
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(artifact.filePath).pipe(res);
}

async function readJsonBody(req, maxBytes) {
  const parsed = await readJsonBodyWithMetadata(req, maxBytes);
  return parsed.body;
}

async function readJsonBodyWithMetadata(req, maxBytes) {
  const chunks = [];
  let total = 0;

  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error("Request body exceeds size limit.");
      err.code = "REQUEST_BODY_TOO_LARGE";
      throw err;
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) {
    return {
      body: {},
      byteLength: 0
    };
  }

  try {
    return {
      body: JSON.parse(raw),
      byteLength: total
    };
  } catch (_error) {
    const err = new Error("Request body is not valid JSON.");
    err.code = "INVALID_JSON_REQUEST_BODY";
    throw err;
  }
}

async function serveStatic(req, res, pathname, root) {
  if (/^\/library(?:\/|$)/.test(pathname) || /^\/episodes(?:\/|$)/.test(pathname)) {
    sendJson(res, 404, { status: "error", message: "Not found" });
    return;
  }

  // The learning app is the front door. The generator page (/create) is the only separate local page.
  let cleanPath = pathname === "/" ? "/app/index.html" : pathname;
  if (cleanPath === "/favicon.ico") {
    cleanPath = "/favicon.svg";
  }
  const safePath = path.normalize(cleanPath).replace(/^([.]{2}[\\/])+/, "");
  const filePath = path.join(root, safePath);

  if (!filePath.startsWith(root)) {
    sendJson(res, 403, { status: "error", message: "Forbidden" });
    return;
  }

  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch (_error) {
    // If the path has no file extension it's an SPA client-side route — serve index.html
    // so the browser can reload or share the URL and land on the correct view.
    if (!path.extname(cleanPath)) {
      await serveStatic(req, res, "/index.html", root);
      return;
    }
    sendJson(res, 404, { status: "error", message: "Not found" });
    return;
  }

  if (stat.isDirectory()) {
    await serveStatic(req, res, path.posix.join(cleanPath, "index.html"), root);
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_BY_EXT[ext] || "application/octet-stream";

  if (req.headers.range) {
    const rangeMatch = /bytes=(\d+)-(\d+)?/.exec(req.headers.range);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = rangeMatch[2] ? Number(rangeMatch[2]) : stat.size - 1;
      if (start >= stat.size || end >= stat.size || start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
        res.end();
        return;
      }

      res.writeHead(206, {
        "Content-Type": contentType,
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
  }

  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": stat.size,
    "Accept-Ranges": "bytes"
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

if (require.main === module) {
  startServer();
}

module.exports = {
  createAppServer,
  startServer,
  readJsonBody,
  MAX_REQUEST_BODY_BYTES,
  DEFAULT_UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES,
  resolveUniversalEpisodeRequestBodyMaxBytes,
  parseByteRange,
  buildEpisodePreviewPayload,
  mapUniversalOrchestrationFailure,
  EPISODE_PREVIEW_SYNTHESIS_OPTIONS
};
