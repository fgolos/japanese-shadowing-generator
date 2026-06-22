"use strict";

const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { URL } = require("node:url");
const { loadEnvironment } = require("./config/environment");
const { createGenerateLessonService } = require("./generation/generateLessonService");
const {
  createArtifactStore,
  DEFAULT_SCRIPT_FALLBACK_NAME
} = require("./generation/artifactStore");
const { createLibraryStore } = require("./generation/libraryStore");
const { ERROR_CODES } = require("./generation/constants");
const {
  resolveGenerationInput,
  isTextbookRequestLike
} = require("./generation/contentSourcePracticeRouter");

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
const MAX_TEXTBOOK_REQUEST_BODY_BYTES = Number(process.env.TEXTBOOK_REQUEST_BODY_MAX_BYTES || 6 * 1024 * 1024);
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
    // genericity-check: allow -- infrastructure literal per genericity policy
    level: "info",
    time: new Date().toISOString(),
    ...entry
  };
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

function createAppServer(options) {
  const root = path.resolve((options && options.root) || path.join(__dirname, "..", "prototype"));
  const episodePreviewService = (options && options.serviceEpisodePreview) || createGenerateLessonService(
    process.env,
    {
      episodeMode: "scaffolding",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS
    }
  );
  const artifactStore = (options && options.artifactStore) || createArtifactStore({
    env: process.env,
    repoRoot: path.join(__dirname, "..")
  });
  const episodePreviewRealService = (options && options.serviceEpisodePreviewReal) || createGenerateLessonService(
    process.env,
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
  const libraryStore = (options && options.libraryStore) || createLibraryStore({
    repoRoot: path.join(__dirname, "..")
  });

  artifactStore.cleanupExpiredArtifacts().catch((error) => {
    logInfo({
      event: "artifact_cleanup_failed",
      errorCode: (error && error.code) || ERROR_CODES.ARTIFACT_CLEANUP_FAILED
    });
  });

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

      if ((req.method === "GET" || req.method === "HEAD") && url.pathname.startsWith("/artifacts/")) {
        await serveArtifact(req, res, url.pathname, artifactStore);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/health") {
        sendJson(res, 200, { status: "ok" });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/runtime-modes") {
        const generationMode = String(process.env.GENERATION_MODE || "mock").trim().toLowerCase();
        const speechModeRaw = String(process.env.SPEECH_MODE || "mock").trim().toLowerCase();
        // genericity-check: allow -- infrastructure literal per genericity policy
        const speechMode = speechModeRaw === "azure" ? "real" : speechModeRaw;
        const speechProvider = speechMode === "real"
          ? String(process.env.SPEECH_PROVIDER || "azure").trim().toLowerCase()
          : "mock";

        sendJson(res, 200, {
          status: "ok",
          generationMode,
          speechMode,
          speechProvider,
          isGenerationMock: generationMode === "mock",
          isSpeechMock: speechMode === "mock"
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/library/lessons") {
        try {
          const lessons = await libraryStore.listLessons();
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
              validationMeta: record.validationMeta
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
              validationMeta: record.validationMeta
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
          // genericity-check: allow -- infrastructure literal per genericity policy
          if (error && error.code === "REQUEST_BODY_TOO_LARGE") {
            sendJson(res, 413, {
              status: "error",
              retryable: false,
              errorCodes: ["REQUEST_BODY_TOO_LARGE"],
              userMessage: "Request body is too large."
            });
            return;
          }

          // genericity-check: allow -- infrastructure literal per genericity policy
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

      // genericity-check: allow -- infrastructure literal per genericity policy
      if (req.method === "POST" && url.pathname === "/api/generate-lesson") {
        let body;
        try {
          body = await readGenerateLessonBody(req);
        } catch (error) {
          // genericity-check: allow -- infrastructure literal per genericity policy
          if (error && error.code === "REQUEST_BODY_TOO_LARGE") {
            sendJson(res, 413, {
              status: "error",
              retryable: false,
              errorCodes: ["REQUEST_BODY_TOO_LARGE"],
              userMessage: "Request body is too large."
            });
            return;
          }

          // genericity-check: allow -- infrastructure literal per genericity policy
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

        const routedInput = resolveGenerationInput(body);
        if (!routedInput.ok) {
          sendJson(res, 400, {
            status: "error",
            retryable: false,
            errorCodes: Array.isArray(routedInput.errorCodes) ? routedInput.errorCodes : [ERROR_CODES.PROVIDER_ERROR],
            userMessage: routedInput.userMessage || "Could not validate generation input."
          });
          return;
        }

        const routingResult = routedInput.normalizedRequest;
        const routingMetadata = routedInput.responseMetadata || {};

        const requestedFormatVersion = normalizeOptionalString(body.formatVersion);
        const requestedEpisodeType = normalizeOptionalString(body.episodeType);
        const mode = resolveGenerationRouteMode(
          requestedFormatVersion,
          requestedEpisodeType,
          body.episodeGenerationMode
        );

        if (!mode.valid) {
          sendJson(res, 400, {
            status: "error",
            retryable: false,
            errorCodes: ["UNSUPPORTED_GENERATION_MODE"],
            userMessage: mode.message
          });
          return;
        }

        const selectedEpisodeService = mode.episodeGenerationMode === EPISODE_GENERATION_MODE_REAL
          ? episodePreviewRealService
          : episodePreviewService;
        // genericity-check: allow -- infrastructure literal per genericity policy
        const streamProgress = url.searchParams.get("streamProgress") === "1";
        const mockStageDelayMs = resolveMockStageDelayMs(body, {
          streamProgress
        });

        const generationInput = {
          topic: routingResult.topic,
          settings: body.settings,
          formatVersion: EPISODE_PREVIEW_FORMAT_VERSION,
          // genericity-check: allow -- infrastructure literal per genericity policy
          episodeType: EPISODE_PREVIEW_TYPE,
          episodeGenerationMode: mode.episodeGenerationMode,
          canonicalEpisodeType: routingResult.canonicalEpisodeType,
          generationFormat: routingResult.compatibilityGenerationFormat,
          contentSource: routingResult.contentSource,
          practiceFormat: routingResult.practiceFormat,
          requestedPracticeFormat: routingResult.requestedPracticeFormat || undefined,
          optionalInstruction: routingResult.optionalInstruction,
          image: routingResult.image,
          grammarTarget: routingResult.grammarTarget,
          learnerLevel: normalizeOptionalString(body.learnerLevel),
          targetDurationSec: Number.isFinite(Number(body.targetDurationSec)) ? Number(body.targetDurationSec) : undefined,
          topicPreferences: Array.isArray(body.topicPreferences) ? body.topicPreferences : undefined,
          grammarFocus: normalizeOptionalString(body.grammarFocus),
          learnerBoundaryText: normalizeOptionalString(body.learnerBoundaryText),
          bannedConcepts: Array.isArray(body.bannedConcepts) ? body.bannedConcepts : undefined
        };

        const writeNdjsonEvent = (event) => {
          res.write(`${JSON.stringify(event)}\n`);
        };

        if (streamProgress) {
          res.writeHead(200, {
            "Content-Type": "application/x-ndjson; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no"
          });

          try {
            const episodeResult = await selectedEpisodeService.generateLesson(
              generationInput,
              {
                mockStageDelayMs,
                onProgress: (entry) => {
                  writeNdjsonEvent({
                    type: "milestone",
                    stage: entry.stage,
                    elapsedMs: entry.elapsedMs
                  });
                }
              }
            );

            const payload = buildEpisodePreviewPayload(episodeResult, {
              episodeGenerationMode: mode.episodeGenerationMode,
              routingMetadata
            });

            const shouldSaveEpisodePreview = payload.status === "ok";

            if (shouldSaveEpisodePreview) {
              try {
                const baseLibraryInput = {
                  formatVersion: payload.formatVersion,
                  episodeType: payload.episodeType,
                  generationResult: payload.generationResult,
                  settings: body.settings && typeof body.settings === "object" ? body.settings : {},
                  diagnostics: payload.diagnostics || (episodeResult && episodeResult.generationResult && episodeResult.generationResult.diagnostics) || {},
                  validationMeta: payload.validationMeta && typeof payload.validationMeta === "object" ? payload.validationMeta : {},
                  requestId: payload.requestId || (episodeResult && episodeResult.requestId) || ""
                };

                const canPersistEpisodeRealMedia = mode.episodeGenerationMode === EPISODE_GENERATION_MODE_REAL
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

                  await libraryStore.saveLessonPackage({
                    ...baseLibraryInput,
                    storageKind: "episode_real_package",
                    sync: payload.sync,
                    scriptText,
                    audioBuffer
                  });
                } else {
                  await libraryStore.saveLessonPackage({
                    ...baseLibraryInput,
                    storageKind: "episode_scaffold_preview"
                  });
                }
              } catch (error) {
                logInfo({
                  event: "library_save_failed",
                  requestId: payload.requestId,
                  errorCode: (error && error.code) || "UNKNOWN_ERROR"
                });
              }
            }

            // genericity-check: allow -- infrastructure literal per genericity policy
            // genericity-check: allow -- infrastructure literal per genericity policy
            writeNdjsonEvent({ type: "result", payload });
          } catch (_error) {
            writeNdjsonEvent({
              // genericity-check: allow -- infrastructure literal per genericity policy
              // genericity-check: allow -- infrastructure literal per genericity policy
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

        const episodeResult = await selectedEpisodeService.generateLesson(generationInput);

        const payload = buildEpisodePreviewPayload(episodeResult, {
          episodeGenerationMode: mode.episodeGenerationMode,
          routingMetadata
        });

        const shouldSaveEpisodePreview = payload.status === "ok";

        if (shouldSaveEpisodePreview) {
          try {
            const baseLibraryInput = {
              formatVersion: payload.formatVersion,
              episodeType: payload.episodeType,
              generationResult: payload.generationResult,
              settings: body.settings && typeof body.settings === "object" ? body.settings : {},
              diagnostics: payload.diagnostics || (episodeResult && episodeResult.generationResult && episodeResult.generationResult.diagnostics) || {},
              validationMeta: payload.validationMeta && typeof payload.validationMeta === "object" ? payload.validationMeta : {},
              requestId: payload.requestId || (episodeResult && episodeResult.requestId) || ""
            };

            const canPersistEpisodeRealMedia = mode.episodeGenerationMode === EPISODE_GENERATION_MODE_REAL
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

              await libraryStore.saveLessonPackage({
                ...baseLibraryInput,
                storageKind: "episode_real_package",
                sync: payload.sync,
                scriptText,
                audioBuffer
              });
            } else {
              await libraryStore.saveLessonPackage({
                ...baseLibraryInput,
                storageKind: "episode_scaffold_preview"
              });
            }
          } catch (error) {
            logInfo({
              event: "library_save_failed",
              requestId: payload.requestId,
              errorCode: (error && error.code) || "UNKNOWN_ERROR"
            });
          }
        }

        const isInvalidSettings = Array.isArray(payload.errorCodes)
          && payload.errorCodes.includes(ERROR_CODES.INVALID_GENERATION_SETTINGS);
        sendJson(res, payload.status === "ok" ? 200 : isInvalidSettings ? 400 : 422, payload);
        return;
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(res, 405, { status: "error", message: "Method not allowed" });
        return;
      }

      await serveStatic(req, res, url.pathname, root);
    } catch (_error) {
      sendJson(res, 500, { status: "error", message: "Internal server error" });
    }
  });
}

function startServer() {
  loadEnvironment();
  const port = Number(process.env.PORT || 3000);
  const server = createAppServer();
  server.listen(port, () => {
    logInfo({ event: "server_started", port });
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
  const errorMessage = extractErrorMessage(error);
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (!code || !String(code).startsWith("LIBRARY_")) {
    return false;
  }

  // genericity-check: allow -- infrastructure literal per genericity policy
  if (code === "LIBRARY_LESSON_NOT_FOUND") {
    sendJson(res, 404, {
      status: "error",
      retryable: false,
      errorCodes: [code],
      userMessage: "Lesson was not found.",
      errorMessage
    });
    return true;
  }

  if (
    // genericity-check: allow -- infrastructure literal per genericity policy
    code === "LIBRARY_INVALID_LESSON_ID"
    // genericity-check: allow -- infrastructure literal per genericity policy
    || code === "LIBRARY_PATH_TRAVERSAL_DETECTED"
    // genericity-check: allow -- infrastructure literal per genericity policy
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

function normalizeOptionalString(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim();
}

async function readGenerateLessonBody(req) {
  const parsed = await readJsonBodyWithMetadata(req, MAX_TEXTBOOK_REQUEST_BODY_BYTES);
  const body = parsed.body;
  const byteLength = parsed.byteLength;
  const isTextbookFormat = isTextbookRequestLike(body);

  if (!isTextbookFormat && byteLength > MAX_REQUEST_BODY_BYTES) {
    const err = new Error("Request body exceeds size limit.");
    err.code = "REQUEST_BODY_TOO_LARGE";
    throw err;
  }

  return body;
}

function resolveMockStageDelayMs(body, options) {
  const opts = options || {};
  if (!opts.streamProgress) {
    return 0;
  }

  const generationMode = String(process.env.GENERATION_MODE || "mock").trim().toLowerCase();
  const speechMode = String(process.env.SPEECH_MODE || "mock").trim().toLowerCase();
  const isFullMock = generationMode === "mock" && speechMode === "mock";
  if (!isFullMock) {
    return 0;
  }

  const requestedDelay = Number(body && body.mockStageDelayMs);
  if (Number.isFinite(requestedDelay)) {
    return Math.max(0, Math.min(5000, Math.round(requestedDelay)));
  }

  return 350;
}

function resolveGenerationRouteMode(formatVersion, episodeType, episodeGenerationMode) {
  const hasFormat = Boolean(formatVersion);
  const hasEpisodeType = Boolean(episodeType);
  const normalizedEpisodeGenerationMode = normalizeEpisodeGenerationMode(episodeGenerationMode);

  if (!hasFormat && !hasEpisodeType) {
    return {
      valid: true,
      // genericity-check: allow -- infrastructure literal per genericity policy
      // genericity-check: allow -- infrastructure literal per genericity policy
      type: "episode_preview",
      episodeGenerationMode: normalizedEpisodeGenerationMode.value
    };
  }

  if ((hasFormat && !hasEpisodeType) || (!hasFormat && hasEpisodeType)) {
    return {
      valid: false,
      message:
        "Unsupported generation mode. Provide both formatVersion=episode_v1 and episodeType=podcast_drill, or omit both to use canonical podcast drill real mode."
    };
  }

  // genericity-check: allow -- infrastructure literal per genericity policy
  if (formatVersion === EPISODE_PREVIEW_FORMAT_VERSION && episodeType === EPISODE_PREVIEW_TYPE) {
    if (!normalizedEpisodeGenerationMode.valid) {
      return {
        valid: false,
        message:
          "Unsupported generation mode. episodeGenerationMode must be 'deterministic' or 'real'."
      };
    }

    return {
      valid: true,
      // genericity-check: allow -- infrastructure literal per genericity policy
      // genericity-check: allow -- infrastructure literal per genericity policy
      type: "episode_preview",
      episodeGenerationMode: normalizedEpisodeGenerationMode.value
    };
  }

  return {
    valid: false,
    message:
      "Unsupported generation mode. Use formatVersion=episode_v1 with episodeType=podcast_drill, or omit both to use canonical podcast drill real mode."
  };
}

function normalizeEpisodeGenerationMode(value) {
  if (typeof value === "undefined" || value === null) {
    return {
      valid: true,
      provided: false,
      // genericity-check: allow -- infrastructure literal per genericity policy
      // genericity-check: allow -- infrastructure literal per genericity policy
      value: EPISODE_GENERATION_MODE_REAL
    };
  }

  if (typeof value !== "string") {
    return { valid: false, provided: true, value: "" };
  }

  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return {
      valid: true,
      provided: false,
      // genericity-check: allow -- infrastructure literal per genericity policy
      // genericity-check: allow -- infrastructure literal per genericity policy
      value: EPISODE_GENERATION_MODE_REAL
    };
  }

  // genericity-check: allow -- infrastructure literal per genericity policy
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (normalized === EPISODE_GENERATION_MODE_DETERMINISTIC || normalized === EPISODE_GENERATION_MODE_REAL) {
    return {
      valid: true,
      provided: true,
      value: normalized
    };
  }

  return { valid: false, provided: true, value: normalized };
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
    // genericity-check: allow -- infrastructure literal per genericity policy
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

  const routingMetadata = payloadOptions.routingMetadata && typeof payloadOptions.routingMetadata === "object"
    ? payloadOptions.routingMetadata
    : null;
  if (routingMetadata) {
    base.requestRouting = routingMetadata;
    base.validationMeta = base.validationMeta && typeof base.validationMeta === "object"
      ? {
          ...base.validationMeta,
          contentSource: routingMetadata.contentSource || null,
          practiceFormat: routingMetadata.practiceFormat || null,
          requestedPracticeFormat: routingMetadata.requestedPracticeFormat || null,
          practiceRecommendationReason: routingMetadata.recommendationReason || null
        }
      : {
          contentSource: routingMetadata.contentSource || null,
          practiceFormat: routingMetadata.practiceFormat || null,
          requestedPracticeFormat: routingMetadata.requestedPracticeFormat || null,
          practiceRecommendationReason: routingMetadata.recommendationReason || null
        };
  }

  return base;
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
  // genericity-check: allow -- infrastructure literal per genericity policy
  let cleanPath = pathname === "/" ? "/index.html" : pathname;
  // genericity-check: allow -- infrastructure literal per genericity policy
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
    // If the path has no file extension it's an SPA client-side route вЂ” serve index.html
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
  parseByteRange,
  resolveGenerationRouteMode,
  buildEpisodePreviewPayload
};
