"use strict";

const { checkLocalRequest, newToken, TOKEN_HEADER } = require("../cloudPublish/uiGuard");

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

function createCloudLibraryRoutes({ service, token = newToken() }) {
  let workerStarted = false;
  let stopWorker = null;
  async function handle(req, res, url) {
    if (!url.pathname.startsWith("/api/cloud-library/")) return false;
    const isWrite = req.method !== "GET";
    const guard = checkLocalRequest(req, { needsToken: isWrite, token, isWrite });
    if (!guard.ok) {
      send(res, 403, { status: "error", code: "CloudLibrary_FORBIDDEN", userMessage: "Запрос к облачной библиотеке разрешён только этой локальной странице." });
      return true;
    }
    try {
      if (req.method === "GET" && url.pathname === "/api/cloud-library/status") {
        if (!workerStarted && typeof service.startWorker === "function") {
          workerStarted = true;
          stopWorker = service.startWorker();
        }
        send(res, 200, await service.status());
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
      send(res, 404, { status: "error", code: "CloudLibrary_NOT_FOUND", userMessage: "Действие облачной библиотеки не найдено." });
    } catch (error) {
      send(res, 422, {
        status: "error",
        code: "CloudLibrary_ERROR",
        userMessage: "Облачная операция не выполнена. Повторите безопасно после проверки состояния."
      });
    }
    return true;
  }
  function close() {
    if (typeof stopWorker === "function") stopWorker();
  }
  return { handle, close, token, TOKEN_HEADER };
}

module.exports = { createCloudLibraryRoutes, TOKEN_HEADER };
