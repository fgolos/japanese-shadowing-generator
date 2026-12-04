"use strict";

const { checkLocalRequest, newToken, CLOUD_LIBRARY_TOKEN_HEADER } = require("../localRequestGuard");
const { UUID, HASH } = require("./canonicalDesktop");
const { buildTranscriptText } = require("../generation/transcriptView");

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > 32 * 1024) {
        reject(new Error("body too large"));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function publicError(error) {
  const code = error && typeof error.code === "string" ? error.code : "";
  const publicCode = /^CLOUD_LIBRARY_[A-Z_]+$/.test(code) ? code : "CLOUD_LIBRARY_ERROR";
  const userMessage = code === "CLOUD_LIBRARY_REMOTE_SIGNOUT"
    ? "Локальный вход завершён, но Supabase не подтвердил выход."
    : code === "CLOUD_LIBRARY_LOGOUT_INCOMPLETE"
      ? "Локальный вход завершён не полностью: не удалось подтвердить очистку сохранённого входа и выход из Supabase."
      : code === "CLOUD_LIBRARY_AUTH" ? "Вход не подтверждён. Проверьте адрес владельца и пароль Supabase."
      : code === "CLOUD_LIBRARY_LOCKED" ? "Слишком много попыток входа. Повторите через 10 минут."
      : code === "CLOUD_LIBRARY_NETWORK" ? "Не удалось связаться с облаком или обновить вход. Откройте приложение и повторите."
      : code === "CLOUD_LIBRARY_NOT_OWNER" ? "Этот аккаунт не является владельцем облачной библиотеки."
      : "Облачная операция не выполнена. Повторите безопасно после проверки состояния.";
  const accountStatus = {
    CLOUD_LIBRARY_AUTH: 401, CLOUD_LIBRARY_SESSION: 401, CLOUD_LIBRARY_NOT_OWNER: 403,
    CLOUD_LIBRARY_DENIED: 403, CLOUD_LIBRARY_BUSY: 409, CLOUD_LIBRARY_LOCKED: 429,
    CLOUD_LIBRARY_CONFIG: 412, CLOUD_LIBRARY_STORAGE: 500, CLOUD_LIBRARY_REMOTE_SIGNOUT: 502,
    CLOUD_LIBRARY_LOGOUT_INCOMPLETE: 502, CLOUD_LIBRARY_NETWORK: 503
  };
  return { publicCode, userMessage, status: accountStatus[publicCode] };
}

function createCloudLibraryRoutes({ service, canonical, parseByteRange, token = newToken() }) {
  const stopWorker = service.startWorker?.();
  async function handle(req, res, url) {
    const episode = /^\/api\/library\/lessons\/cloud-([^/]+)(?:\/([^/]+))?$/.exec(url.pathname);
    if (!episode && !url.pathname.startsWith("/api/cloud-library/")) return false;
    const isWrite = req.method !== "GET" && req.method !== "HEAD";
    const guard = checkLocalRequest(req, { needsToken: isWrite, token, isWrite });
    if (!guard.ok) {
      send(res, 403, { status: "error", code: "CLOUD_LIBRARY_FORBIDDEN", userMessage: "Запрос к облачной библиотеке разрешён только этой локальной странице." });
      return true;
    }
    const work = () => handleLocal(req, res, url, episode, isWrite);
    return !episode && service.withBrowserSession ? service.withBrowserSession(req, res, work) : work();
  }
  async function handleLocal(req, res, url, episode, isWrite) {
    try {
      if (episode) {
        const [, id, action] = episode;
        if (!UUID.test(id) || !canonical) throw new Error("Unavailable");
        const rev = url.searchParams.get("rev");
        if (action === "regenerate" && req.method === "POST") return false; // Preflight in generation handler.
        if (action === "restore-previous" && req.method === "POST") {
          const body = await readJson(req);
          await canonical.rollback(id, body.revision, body.previousRevision, await service.requireLiveBinding(), service.executeRollback, body.operationId, body.switchId);
          send(res, 200, { status: "ok", lessonId: "cloud-" + id });
          return true;
        }
        if (isWrite) {
          send(res, 409, { status: "error", userMessage: "Локальные изменения облачного занятия отключены." });
          return true;
        }
        if ((action === "audio" || action === "transcript") && !HASH.test(rev)) throw new Error("Revision required");
        let canReplace = false;
        if (action === "source-inputs") {
          try { canReplace = Boolean(await service.requireLiveBinding()); } catch { /* reads do not imply write consent */ }
        }
        const { files, revision, switchId, expiresAt } = await canonical.read(id, rev,
          action === "source-inputs" && url.searchParams.has("switchId") ? url.searchParams.get("switchId") : undefined);
        const lessonId = "cloud-" + id;
        if (action === "audio") {
          const audio = files.get("audio.mp3");
          const size = audio.length;
          const headers = { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", "Accept-Ranges": "bytes", "X-Episode-Revision": revision };
          let header = req.headers.range;
          const match = /^bytes=(\d+)-(\d+)$/.exec(header || "");
          if (match && Number(match[1]) < size && Number(match[2]) >= size) header = `bytes=${match[1]}-${size - 1}`;
          const range = parseByteRange(header, size);
          if (range?.invalid) {
            res.writeHead(416, { ...headers, "Content-Range": `bytes */${size}` });
            res.end();
          } else {
            const bytes = range ? audio.subarray(range.start, range.end + 1) : audio;
            res.writeHead(range ? 206 : 200, { ...headers, "Content-Length": bytes.length,
              ...(range ? { "Content-Range": `bytes ${range.start}-${range.end}/${size}` } : {}) });
            res.end(req.method === "HEAD" ? undefined : bytes);
          }
        } else if (action === "transcript") {
          const transcript = JSON.parse(files.get("transcript.json"));
          if (transcript.lessonId !== id || transcript.revision !== revision) throw new Error("Transcript mismatch");
          if (url.searchParams.get("download") === "txt") {
            res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store",
              "Content-Disposition": `attachment; filename="episode-${id}.txt"` });
            res.end(buildTranscriptText({ ...transcript, storageKind: "episode_real_package", customDisplayName: transcript.title }));
          } else send(res, 200, { ...transcript, lessonId });
        } else if (!action || action === "source-inputs") {
          const { parseCloudLibraryPackage } = require("./cloudLibraryPackage");
          const { record, sourceInputs } = parseCloudLibraryPackage(id, files);
          if (action && !sourceInputs) {
            send(res, 404, { status: "error", errorCodes: ["LIBRARY_SOURCE_INPUTS_NOT_FOUND"], retryable: false,
              userMessage: "Исходные данные не сохранены." });
            return true;
          }
          if (action) send(res, 200, { status: "ok", lessonId, revision, switchId, expiresAt, canReplace, sourceInputs });
          else send(res, 200, { status: "ok", lessonId, revision, formatVersion: record.formatVersion,
            episodeType: record.episodeType, generationResult: record.generationResult, metadata: record.metadata,
            sourceInputsAvailable: Boolean(sourceInputs),
            scriptText: record.scriptText, sync: record.sync, audio: { contentType: "audio/mpeg",
              byteLength: record.audioBuffer.length, base64: record.audioBuffer.toString("base64") } });
        } else send(res, 404, { status: "error", userMessage: "Действие не найдено." });
        return true;
      }
      if (req.method === "GET" && url.pathname === "/api/cloud-library/status") {
        const status = await service.status();
        send(res, 200, { ...status, token });
        return true;
      }
      if (req.method === "POST" && url.pathname === "/api/cloud-library/login") {
        const body = await readJson(req);
        send(res, 200, { status: "ok", session: await service.login(body.password, body.remember) });
        return true;
      }
      if (req.method === "POST" && url.pathname === "/api/cloud-library/logout") {
        await readJson(req);
        send(res, 200, { status: "ok", session: await service.logout() });
        return true;
      }
      if (req.method === "POST" && url.pathname === "/api/cloud-library/refresh-status") {
        await readJson(req);
        const snapshot = await service.refreshStatus();
        send(res, 200, { ...(await service.status()), ...snapshot });
        return true;
      }
      if (req.method === "POST" && url.pathname === "/api/cloud-library/consent") {
        const body = await readJson(req);
        if (body?.accepted !== true) throw new Error("Explicit consent required.");
        send(res, 200, await service.acceptConsent(body.categories));
        return true;
      }
      if (req.method === "POST" && url.pathname === "/api/cloud-library/consent/revoke") {
        await readJson(req);
        send(res, 200, await service.revokeConsent());
        return true;
      }
      if (req.method === "POST" && url.pathname === "/api/cloud-library/episodes/stage") {
        const body = await readJson(req);
        send(res, 200, await service.stageEpisode({ lessonId: body.lessonId }));
        return true;
      }
      if (req.method === "POST" && url.pathname === "/api/cloud-library/operations/retry") {
        const body = await readJson(req);
        send(res, 200, await service.retryOperation(body.operationId));
        return true;
      }
      if (req.method === "POST" && url.pathname === "/api/cloud-library/operations/reconcile") {
        const body = await readJson(req);
        send(res, 200, await service.reconcileOperation(body.operationId));
        return true;
      }
      send(res, 404, { status: "error", code: "CLOUD_LIBRARY_NOT_FOUND", userMessage: "Действие облачной библиотеки не найдено." });
    } catch (error) {
      const failure = publicError(error);
      send(res, error.status === 409 ? 409 : (episode ? 503 : failure.status || 422), {
        status: "error",
        code: failure.publicCode,
        userMessage: failure.userMessage
      });
    }
    return true;
  }
  function close() {
    if (typeof stopWorker === "function") stopWorker();
    canonical?.clear();
  }
  return { handle, close, token, CLOUD_LIBRARY_TOKEN_HEADER };
}

module.exports = { createCloudLibraryRoutes, CLOUD_LIBRARY_TOKEN_HEADER };
