const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const { createAppServer } = require("../../server/index");
const { createArtifactStore } = require("../../server/generation/artifactStore");

function httpRequest(port, method, route, body, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: route,
      method,
      headers: headers || {}
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const bodyBuffer = Buffer.concat(chunks);
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          bodyBuffer,
          bodyText: bodyBuffer.toString("utf8")
        });
      });
    });
    req.on("error", reject);
    if (typeof body !== "undefined") {
      req.write(body);
    }
    req.end();
  });
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function buildLesson(topic) {
  return {
    title: "週末の予定",
    topic,
    language: "ja",
    sections: [],
    topicSignals: ["週末"]
  };
}

test("generate endpoint returns milestone2 fields plus audio/script/sync/diagnostics and stores artifacts", async () => {
  const root = makeTempDir("phase6-api-");
  const artifactStore = createArtifactStore({ artifactRoot: root, artifactTtlMs: 86_400_000 });

  const service = {
    generateLesson: async ({ topic }) => ({
      status: "ok",
      requestId: "phase6req01",
      lesson: buildLesson(topic),
      validationMeta: {
        requestedTopic: topic,
        promptTopicLine: `requestedTopic: ${topic}`,
        calculatedEstimatedDurationSec: 300,
        durationBand: "valid",
        repairApplied: false,
        errorCodes: [],
        warningCodes: []
      },
      userMessage: "Lesson generated successfully."
    })
  };

  const generateAudioPackage = async () => ({
    audio: {
      mp3Buffer: Buffer.from([1, 2, 3, 4, 5]),
      durationMs: 5100,
      byteLength: 5,
      contentType: "audio/mpeg"
    },
    script: {
      text: "line1\nline2",
      txtBuffer: Buffer.from("line1\nline2", "utf8"),
      byteLength: Buffer.byteLength("line1\nline2", "utf8")
    },
    sync: {
      sampleRate: 24000,
      durationMs: 5000,
      instances: [{ instanceId: "a", startMs: 0, endMs: 1000 }]
    },
    diagnostics: {
      speechMode: "mock",
      playbackInstanceCount: 1,
      uniqueSynthesisRequestCount: 1,
      durationDeltaMs: 100
    }
  });

  const server = createAppServer({ service, generateAudioPackage, artifactStore });
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const payload = JSON.stringify({ topic: "～たり～たりする" });
    const res = await httpRequest(port, "POST", "/api/generate-lesson", payload, {
      "Content-Type": "application/json"
    });

    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.bodyText);

    assert.equal(parsed.status, "ok");
    assert.equal(parsed.requestId, "phase6req01");
    assert.equal(parsed.lesson.title, "週末の予定");
    assert.equal(parsed.validationMeta.repairApplied, false);

    assert.equal(parsed.audio.contentType, "audio/mpeg");
    assert.equal(parsed.audio.byteLength, 5);
    assert.equal(parsed.script.contentType, "text/plain; charset=utf-8");
    assert.ok(parsed.script.byteLength > 0);
    assert.equal(parsed.sync.sampleRate, 24000);
    assert.equal(Array.isArray(parsed.sync.instances), true);
    assert.equal(parsed.diagnostics.speechMode, "mock");
    assert.equal(parsed.diagnostics.provider, "mock");

    const mp3Res = await httpRequest(port, "GET", parsed.audio.src);
    assert.equal(mp3Res.statusCode, 200);
    assert.equal(mp3Res.headers["content-type"], "audio/mpeg");
    assert.ok(mp3Res.bodyBuffer.length > 0);

    const txtRes = await httpRequest(port, "GET", parsed.script.src);
    assert.equal(txtRes.statusCode, 200);
    assert.equal(txtRes.headers["content-type"], "text/plain; charset=utf-8");
    assert.equal(txtRes.bodyText.includes("line1"), true);

    const mp3Path = path.join(root, "phase6req01", "lesson.mp3");
    const txtPath = path.join(root, "phase6req01", "lesson.txt");
    assert.equal(fs.existsSync(mp3Path), true);
    assert.equal(fs.existsSync(txtPath), true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("lesson generation failure behavior is preserved", async () => {
  const root = makeTempDir("phase6-api-");
  const artifactStore = createArtifactStore({ artifactRoot: root });

  const server = createAppServer({
    artifactStore,
    service: {
      generateLesson: async () => ({
        status: "error",
        requestId: "phase6req02",
        retryable: true,
        errorCodes: ["INVALID_JSON"],
        userMessage: "failed",
        validationMeta: { errorCodes: ["INVALID_JSON"] }
      })
    },
    generateAudioPackage: async () => {
      throw new Error("should not run");
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(port, "POST", "/api/generate-lesson", JSON.stringify({ topic: "x" }), {
      "Content-Type": "application/json"
    });

    assert.equal(res.statusCode, 422);
    const parsed = JSON.parse(res.bodyText);
    assert.equal(parsed.status, "error");
    assert.ok(parsed.errorCodes.includes("INVALID_JSON"));
    assert.equal(parsed.audio, undefined);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("audio package failure returns clear error and current request directory is cleaned", async () => {
  const root = makeTempDir("phase6-api-");
  const artifactStore = createArtifactStore({ artifactRoot: root });

  const service = {
    generateLesson: async () => ({
      status: "ok",
      requestId: "phase6req03",
      lesson: buildLesson("topic"),
      validationMeta: { requestedTopic: "topic", promptTopicLine: "", repairApplied: false, errorCodes: [] },
      userMessage: "ok"
    })
  };

  const server = createAppServer({
    service,
    artifactStore,
    generateAudioPackage: async () => {
      const requestDir = path.join(root, "phase6req03");
      await fsp.mkdir(requestDir, { recursive: true });
      await fsp.writeFile(path.join(requestDir, "partial.tmp"), "partial", "utf8");
      const err = new Error("synthesis failed");
      err.code = "SPEECH_SYNTHESIS_FAILED";
      throw err;
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(port, "POST", "/api/generate-lesson", JSON.stringify({ topic: "x" }), {
      "Content-Type": "application/json"
    });

    assert.equal(res.statusCode, 502);
    const parsed = JSON.parse(res.bodyText);
    assert.equal(parsed.status, "error");
    assert.ok(parsed.errorCodes.includes("SPEECH_SYNTHESIS_FAILED"));
    assert.equal(fs.existsSync(path.join(root, "phase6req03")), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
