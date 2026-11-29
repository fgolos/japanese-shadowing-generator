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

function createC1Routes({ service, token = newToken() }) {
  async function handle(req, res, url) {
    if (!url.pathname.startsWith("/api/c1/")) return false;
    const isWrite = req.method !== "GET";
    const guard = checkLocalRequest(req, { needsToken: isWrite, token, isWrite });
    if (!guard.ok) {
      send(res, 403, { status: "error", code: "C1_FORBIDDEN", userMessage: "Запрос к облачной библиотеке разрешён только этой локальной странице." });
      return true;
    }
    try {
      if (req.method === "GET" && url.pathname === "/api/c1/status") {
        send(res, 200, await service.status());
        return true;
      }
      if (req.method === "POST" && url.pathname === "/api/c1/consent") {
        const body = await readJson(req);
        send(res, 200, await service.acceptConsent(body.categories));
        return true;
      }
      if (req.method === "POST" && url.pathname === "/api/c1/consent/revoke") {
        await readJson(req);
        send(res, 200, await service.revokeConsent());
        return true;
      }
      if (req.method === "POST" && url.pathname === "/api/c1/episodes/stage") {
        const body = await readJson(req);
        send(res, 200, await service.stageEpisode({ lessonId: body.lessonId }));
        return true;
      }
      if (req.method === "POST" && url.pathname === "/api/c1/operations/retry") {
        const body = await readJson(req);
        send(res, 200, await service.retryOperation(body.operationId));
        return true;
      }
      if (req.method === "POST" && url.pathname === "/api/c1/operations/reconcile") {
        const body = await readJson(req);
        send(res, 200, await service.reconcileOperation(body.operationId));
        return true;
      }
      send(res, 404, { status: "error", code: "C1_NOT_FOUND", userMessage: "Действие облачной библиотеки не найдено." });
    } catch (error) {
      send(res, 422, {
        status: "error",
        code: "C1_ERROR",
        userMessage: "Облачная операция не выполнена. Ничего не было потеряно; проверьте ожидаемую ревизию и повторите.",
        detail: String(error && error.message ? error.message : error).slice(0, 300)
      });
    }
    return true;
  }
  return { handle, token, TOKEN_HEADER };
}

module.exports = { createC1Routes, TOKEN_HEADER };
