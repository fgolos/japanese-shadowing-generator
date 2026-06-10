"use strict";

const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { URL } = require("node:url");
const { loadEnvironment } = require("./config/environment");
const { createGenerateLessonService } = require("./generation/generateLessonService");

const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".mp3": "audio/mpeg"
};

const MAX_REQUEST_BODY_BYTES = 64 * 1024;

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

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

      if (req.method === "GET" && url.pathname === "/api/health") {
        sendJson(res, 200, { status: "ok" });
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

        const result = await service.generateLesson({ topic });
        logInfo({
          event: "generate_lesson",
          requestId: result.requestId,
          requestedTopic: (result.validationMeta && result.validationMeta.requestedTopic) || topic,
          promptTopicLine: (result.validationMeta && result.validationMeta.promptTopicLine) || null,
          topicMode: (result.validationMeta && result.validationMeta.topicValidationMode) || null,
          status: result.status,
          errorCodes: result.errorCodes || (result.validationMeta && result.validationMeta.errorCodes) || []
        });

        sendJson(res, result.status === "ok" ? 200 : 422, result);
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
  MAX_REQUEST_BODY_BYTES
};
