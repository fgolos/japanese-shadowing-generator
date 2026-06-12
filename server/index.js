"use strict";

const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { URL } = require("node:url");
const { loadEnvironment } = require("./config/environment");
const { createGenerateLessonService } = require("./generation/generateLessonService");
const { generateMockAudioLessonPackage } = require("./generation/generateMockAudioLessonPackage");
const { buildDurationReview } = require("./generation/durationReview");
const {
  createArtifactStore,
  DEFAULT_SCRIPT_FALLBACK_NAME
} = require("./generation/artifactStore");
const { createLibraryStore } = require("./generation/libraryStore");
const { ERROR_CODES } = require("./generation/constants");

const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".mp3": "audio/mpeg"
};

const MAX_REQUEST_BODY_BYTES = 64 * 1024;
const EPISODE_PREVIEW_FORMAT_VERSION = "episode_v1";
const EPISODE_PREVIEW_TYPE = "podcast_drill";
const EPISODE_GENERATION_MODE_DETERMINISTIC = "deterministic";
const EPISODE_GENERATION_MODE_REAL = "real";
const EPISODE_GENERATION_MODE_NOT_IMPLEMENTED_CODE = "EPISODE_GENERATION_MODE_NOT_IMPLEMENTED";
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
    level: "info",
    time: new Date().toISOString(),
    ...entry
  };
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

function createAppServer(options) {
  const root = path.resolve((options && options.root) || path.join(__dirname, "..", "prototype"));
  const service = (options && options.service) || createGenerateLessonService(process.env);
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
  const libraryStore = (options && options.libraryStore) || createLibraryStore({
    repoRoot: path.join(__dirname, "..")
  });
  const generateAudioPackage = (options && options.generateAudioPackage) || generateMockAudioLessonPackage;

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

      if (req.method === "POST" && url.pathname === "/api/generate-lesson") {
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

        const topic = String(body.topic || "").trim();
        if (!topic) {
          sendJson(res, 400, {
            status: "error",
            retryable: false,
            errorCodes: ["INPUT_TOPIC_REQUIRED"],
            userMessage: "Please enter a topic before generating a lesson."
          });
          return;
        }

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

        if (mode.type === "episode_preview_real_not_implemented") {
          sendJson(res, 501, {
            status: "error",
            retryable: false,
            errorCodes: [EPISODE_GENERATION_MODE_NOT_IMPLEMENTED_CODE],
            userMessage: "Episode generation mode 'real' is not implemented yet.",
            formatVersion: EPISODE_PREVIEW_FORMAT_VERSION,
            episodeType: EPISODE_PREVIEW_TYPE,
            episodeGenerationMode: EPISODE_GENERATION_MODE_REAL
          });
          return;
        }

        if (mode.type === "episode_preview") {
          const episodeResult = await episodePreviewService.generateLesson({
            topic,
            settings: body.settings,
            formatVersion: EPISODE_PREVIEW_FORMAT_VERSION,
            episodeType: EPISODE_PREVIEW_TYPE,
            episodeGenerationMode: mode.episodeGenerationMode,
            grammarFocus: normalizeOptionalString(body.grammarFocus),
            learnerBoundaryText: normalizeOptionalString(body.learnerBoundaryText),
            bannedConcepts: Array.isArray(body.bannedConcepts) ? body.bannedConcepts : undefined
          });

          const payload = buildEpisodePreviewPayload(episodeResult, {
            episodeGenerationMode: mode.episodeGenerationMode
          });

          if (payload.status === "ok") {
            try {
              await libraryStore.saveLessonPackage({
                storageKind: "episode_scaffold_preview",
                formatVersion: payload.formatVersion,
                episodeType: payload.episodeType,
                generationResult: payload.generationResult,
                settings: body.settings && typeof body.settings === "object" ? body.settings : {},
                diagnostics: payload.diagnostics || (episodeResult && episodeResult.generationResult && episodeResult.generationResult.diagnostics) || {},
                validationMeta: payload.validationMeta && typeof payload.validationMeta === "object" ? payload.validationMeta : {},
                requestId: payload.requestId || (episodeResult && episodeResult.requestId) || ""
              });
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

        const result = await service.generateLesson({ topic, settings: body.settings });

        if (result.status === "ok") {
          await artifactStore.cleanupExpiredArtifacts().catch((_error) => null);

          let packageResult;
          try {
            packageResult = await generateAudioPackage(result.lesson, {
              env: process.env,
              speechMode: process.env.SPEECH_MODE
            });
          } catch (error) {
            await artifactStore.removeRequestArtifacts(result.requestId).catch(() => null);
            const errorCode = normalizeAudioErrorCode(error);
            sendJson(res, 502, {
              status: "error",
              requestId: result.requestId,
              retryable: true,
              errorCodes: [errorCode],
              userMessage: "Lesson script was generated, but audio package generation failed. Please retry."
            });
            return;
          }

          let artifactRecord;
          try {
            artifactRecord = await artifactStore.writeArtifacts({
              requestId: result.requestId,
              mp3Buffer: packageResult.audio.mp3Buffer,
              scriptBuffer: packageResult.script.txtBuffer,
              lessonTitle: result.lesson && result.lesson.title
            });
          } catch (_error) {
            await artifactStore.removeRequestArtifacts(result.requestId).catch(() => null);
            sendJson(res, 500, {
              status: "error",
              requestId: result.requestId,
              retryable: true,
              errorCodes: [ERROR_CODES.ARTIFACT_WRITE_FAILED],
              userMessage: "Audio artifacts could not be stored. Please retry."
            });
            return;
          }

          const payload = {
            ...result,
            validationMeta: {
              ...result.validationMeta,
              durationReview: buildDurationReview({
                settings: result.validationMeta && result.validationMeta.settings,
                estimatedDurationSec: result.validationMeta && result.validationMeta.calculatedEstimatedDurationSec,
                actualAudioDurationSec: result && result.audio && Number.isFinite(result.audio.durationMs)
                  ? result.audio.durationMs / 1000
                  : packageResult && packageResult.audio && Number.isFinite(packageResult.audio.durationMs)
                    ? packageResult.audio.durationMs / 1000
                    : null,
                syncDurationSec: packageResult && packageResult.sync && Number.isFinite(packageResult.sync.durationMs)
                  ? packageResult.sync.durationMs / 1000
                  : null
              })
            },
            audio: {
              src: artifactRecord.audioUrl,
              downloadName: artifactRecord.audioDownloadName,
              durationMs: packageResult.audio.durationMs,
              byteLength: artifactRecord.audioByteLength,
              contentType: artifactRecord.audioContentType
            },
            script: {
              src: artifactRecord.scriptUrl,
              downloadName: artifactRecord.scriptDownloadName,
              byteLength: artifactRecord.scriptByteLength,
              contentType: artifactRecord.scriptContentType
            },
            sync: packageResult.sync,
            diagnostics: {
              generationMode: String(process.env.GENERATION_MODE || "mock").trim().toLowerCase(),
              speechMode: packageResult.diagnostics.speechMode,
              provider: packageResult.diagnostics.speechMode === "azure" ? "azure_speech_rest" : "mock",
              playbackInstanceCount: packageResult.diagnostics.playbackInstanceCount,
              uniqueSynthesisRequestCount: packageResult.diagnostics.uniqueSynthesisRequestCount,
              mp3DurationMs: packageResult.audio.durationMs,
              syncDurationMs: packageResult.sync.durationMs,
              durationDeltaMs: packageResult.diagnostics.durationDeltaMs
            }
          };

          // Attempt to save the lesson to the library (best-effort, awaited)
          try {
            await libraryStore.saveLessonPackage({
              lesson: result.lesson,
              sync: packageResult.sync,
              scriptText: String(packageResult.script.txtBuffer || ""),
              audioBuffer: packageResult.audio.mp3Buffer,
              settings: (result.validationMeta && result.validationMeta.settings) || {},
              diagnostics: payload.diagnostics,
              validationMeta: result.validationMeta,
              requestId: result.requestId
            });
          } catch (error) {
            // Log library save failure without exposing secrets
            logInfo({
              event: "library_save_failed",
              requestId: result.requestId,
              errorCode: (error && error.code) || "UNKNOWN_ERROR"
            });
          }

          logInfo({
            event: "generate_lesson",
            requestId: result.requestId,
            requestedTopic: (result.validationMeta && result.validationMeta.requestedTopic) || topic,
            promptTopicLine: (result.validationMeta && result.validationMeta.promptTopicLine) || null,
            topicMode: (result.validationMeta && result.validationMeta.topicValidationMode) || null,
            status: payload.status,
            errorCodes: payload.errorCodes || (payload.validationMeta && payload.validationMeta.errorCodes) || []
          });

          sendJson(res, 200, payload);
          return;
        }

        logInfo({
          event: "generate_lesson",
          requestId: result.requestId,
          requestedTopic: (result.validationMeta && result.validationMeta.requestedTopic) || topic,
          promptTopicLine: (result.validationMeta && result.validationMeta.promptTopicLine) || null,
          topicMode: (result.validationMeta && result.validationMeta.topicValidationMode) || null,
          status: result.status,
          errorCodes: result.errorCodes || (result.validationMeta && result.validationMeta.errorCodes) || []
        });

        const isInvalidSettings = Array.isArray(result.errorCodes)
          && result.errorCodes.includes(ERROR_CODES.INVALID_GENERATION_SETTINGS);
        sendJson(res, result.status === "ok" ? 200 : isInvalidSettings ? 400 : 422, result);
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

function sendLibraryApiError(res, error) {
  const code = error && error.code;
  if (!code || !String(code).startsWith("LIBRARY_")) {
    return false;
  }

  if (code === "LIBRARY_LESSON_NOT_FOUND") {
    sendJson(res, 404, {
      status: "error",
      retryable: false,
      errorCodes: [code],
      userMessage: "Lesson was not found."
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
      userMessage: "Library request is invalid."
    });
    return true;
  }

  sendJson(res, 500, {
    status: "error",
    retryable: true,
    errorCodes: [code],
    userMessage: "Library operation failed."
  });
  return true;
}

function normalizeAudioErrorCode(error) {
  const code = error && error.code;
  if (!code) {
    return ERROR_CODES.AUDIO_PACKAGE_GENERATION_FAILED;
  }

  const allowed = new Set([
    ERROR_CODES.SPEECH_CONFIG_MISSING,
    ERROR_CODES.SPEECH_SYNTHESIS_FAILED,
    ERROR_CODES.MP3_ENCODING_FAILED,
    ERROR_CODES.MP3_PROBE_FAILED,
    ERROR_CODES.FFMPEG_NOT_AVAILABLE,
    ERROR_CODES.FFPROBE_NOT_AVAILABLE,
    ERROR_CODES.PACKAGE_GENERATION_FAILED
  ]);

  if (allowed.has(code)) {
    return code;
  }

  return ERROR_CODES.AUDIO_PACKAGE_GENERATION_FAILED;
}

function normalizeOptionalString(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim();
}

function resolveGenerationRouteMode(formatVersion, episodeType, episodeGenerationMode) {
  const hasFormat = Boolean(formatVersion);
  const hasEpisodeType = Boolean(episodeType);
  const normalizedEpisodeGenerationMode = normalizeEpisodeGenerationMode(episodeGenerationMode);

  if (!hasFormat && !hasEpisodeType) {
    if (normalizedEpisodeGenerationMode.provided) {
      return {
        valid: false,
        message:
          "Unsupported generation mode. episodeGenerationMode is only supported with formatVersion=episode_v1 and episodeType=podcast_drill."
      };
    }
    return { valid: true, type: "legacy" };
  }

  if (formatVersion === EPISODE_PREVIEW_FORMAT_VERSION && episodeType === EPISODE_PREVIEW_TYPE) {
    if (!normalizedEpisodeGenerationMode.valid) {
      return {
        valid: false,
        message:
          "Unsupported generation mode. episodeGenerationMode must be 'deterministic' or 'real'."
      };
    }

    if (normalizedEpisodeGenerationMode.value === EPISODE_GENERATION_MODE_REAL) {
      return {
        valid: true,
        type: "episode_preview_real_not_implemented",
        episodeGenerationMode: EPISODE_GENERATION_MODE_REAL
      };
    }

    return {
      valid: true,
      type: "episode_preview",
      episodeGenerationMode: EPISODE_GENERATION_MODE_DETERMINISTIC
    };
  }

  return {
    valid: false,
    message:
      "Unsupported generation mode. Use no format fields for legacy mode, or formatVersion=episode_v1 with episodeType=podcast_drill for preview mode."
  };
}

function normalizeEpisodeGenerationMode(value) {
  if (typeof value === "undefined" || value === null) {
    return {
      valid: true,
      provided: false,
      value: EPISODE_GENERATION_MODE_DETERMINISTIC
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
      value: EPISODE_GENERATION_MODE_DETERMINISTIC
    };
  }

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
  const base = {
    status: result && result.status === "error" ? "error" : "ok",
    requestId: result && result.requestId ? result.requestId : null,
    userMessage: result && result.userMessage ? result.userMessage : "Episode preview generated.",
    formatVersion: EPISODE_PREVIEW_FORMAT_VERSION,
    episodeType: EPISODE_PREVIEW_TYPE,
    episodeGenerationMode,
    generationResult: result && Object.prototype.hasOwnProperty.call(result, "generationResult")
      ? result.generationResult
      : null
  };

  if (result && result.validationMeta) {
    base.validationMeta = result.validationMeta;
  }

  if (result && result.status === "error") {
    base.retryable = typeof result.retryable === "boolean" ? result.retryable : false;
    base.errorCodes = Array.isArray(result.errorCodes) ? result.errorCodes : [ERROR_CODES.PROVIDER_ERROR];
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
      userMessage: "Artifact not found."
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
      userMessage: "Artifact not found."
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
    return {};
  }

  try {
    return JSON.parse(raw);
  } catch (_error) {
    const err = new Error("Request body is not valid JSON.");
    err.code = "INVALID_JSON_REQUEST_BODY";
    throw err;
  }
}

async function serveStatic(req, res, pathname, root) {
  const cleanPath = pathname === "/" ? "/index.html" : pathname;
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
  normalizeAudioErrorCode,
  resolveGenerationRouteMode,
  buildEpisodePreviewPayload
};
