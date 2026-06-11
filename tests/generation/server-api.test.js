const test = require("node:test");
const assert = require("node:assert/strict");

const { createAppServer } = require("../../server/index");

function httpRequest(port, method, route, body, headers) {
  return new Promise((resolve, reject) => {
    const req = require("node:http").request({
      host: "127.0.0.1",
      port,
      path: route,
      method,
      headers: headers || {}
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ statusCode: res.statusCode, body: text });
      });
    });
    req.on("error", reject);
    if (typeof body !== "undefined") {
      req.write(body);
    }
    req.end();
  });
}

test("server rejects malformed JSON request body", async () => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      "{ bad",
      { "Content-Type": "application/json" }
    );

    assert.equal(res.statusCode, 400);
    const parsed = JSON.parse(res.body);
    assert.ok(parsed.errorCodes.includes("INVALID_JSON_REQUEST_BODY"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server rejects oversized request body", async () => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const hugeTopic = "a".repeat(70 * 1024);
    const body = JSON.stringify({ topic: hugeTopic });
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      body,
      { "Content-Type": "application/json" }
    );

    assert.equal(res.statusCode, 413);
    const parsed = JSON.parse(res.body);
    assert.ok(parsed.errorCodes.includes("REQUEST_BODY_TOO_LARGE"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Unicode ～ topic survives request parsing", async () => {
  const seen = { topic: null, settings: null };
  const server = createAppServer({
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 }),
      writeArtifacts: async () => ({
        audioUrl: "/artifacts/test-request-id/lesson.mp3",
        scriptUrl: "/artifacts/test-request-id/lesson.txt",
        audioByteLength: 3,
        scriptByteLength: 2,
        audioContentType: "audio/mpeg",
        scriptContentType: "text/plain; charset=utf-8",
        audioDownloadName: "lesson.mp3",
        scriptDownloadName: "lesson.txt"
      }),
      removeRequestArtifacts: async () => null,
      statArtifact: async () => {
        throw new Error("not needed");
      }
    },
    generateAudioPackage: async () => ({
      audio: { mp3Buffer: Buffer.from([1, 2, 3]), durationMs: 305000 },
      script: { txtBuffer: Buffer.from("ok", "utf8") },
      sync: { sampleRate: 24000, durationMs: 304000, instances: [] },
      diagnostics: {
        speechMode: "mock",
        playbackInstanceCount: 0,
        uniqueSynthesisRequestCount: 0,
        durationDeltaMs: 0
      }
    }),
    service: {
      generateLesson: async ({ topic, settings }) => {
        seen.topic = topic;
        seen.settings = settings;
        return {
          status: "ok",
          requestId: "test-request-id",
          lesson: { title: "t", topic: "t", language: "ja", topicSignals: ["た", "り"], sections: [], generationWarnings: [] },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `requestedTopic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            calculatedEstimatedDurationSec: 292,
            settings: { targetDurationSec: 300 }
          },
          userMessage: "ok"
        };
      }
    }
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const body = JSON.stringify({ topic: "～たり～たりする" });
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      body,
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    assert.equal(seen.topic, "～たり～たりする");
    assert.equal(seen.settings, undefined);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server response includes duration review metadata after audio generation", async () => {
  const server = createAppServer({
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 }),
      writeArtifacts: async () => ({
        audioUrl: "/artifacts/test-request-id/lesson.mp3",
        scriptUrl: "/artifacts/test-request-id/lesson.txt",
        audioByteLength: 3,
        scriptByteLength: 2,
        audioContentType: "audio/mpeg",
        scriptContentType: "text/plain; charset=utf-8",
        audioDownloadName: "lesson.mp3",
        scriptDownloadName: "lesson.txt"
      }),
      removeRequestArtifacts: async () => null,
      statArtifact: async () => {
        throw new Error("not needed");
      }
    },
    generateAudioPackage: async () => ({
      audio: { mp3Buffer: Buffer.from([1, 2, 3]), durationMs: 305000 },
      script: { txtBuffer: Buffer.from("ok", "utf8") },
      sync: { sampleRate: 24000, durationMs: 304000, instances: [] },
      diagnostics: {
        speechMode: "mock",
        playbackInstanceCount: 0,
        uniqueSynthesisRequestCount: 0,
        durationDeltaMs: 1000
      }
    }),
    service: {
      generateLesson: async ({ topic }) => {
        return {
          status: "ok",
          requestId: "test-request-id",
          lesson: { title: "t", topic: "t", language: "ja", topicSignals: ["た", "り"], sections: [], generationWarnings: [] },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `requestedTopic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            calculatedEstimatedDurationSec: 292,
            settings: { targetDurationSec: 300 }
          },
          userMessage: "ok"
        };
      }
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ topic: "週末" }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.deepEqual(parsed.validationMeta.durationReview, {
      targetDurationSec: 300,
      targetMinSec: 270,
      targetMaxSec: 330,
      estimatedDurationSec: 292,
      actualAudioDurationSec: 305,
      syncDurationSec: 304,
      actualDeltaSec: 5,
      actualBand: "valid"
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server accepts optional settings payload", async () => {
  const seen = { topic: null, settings: null };
  const server = createAppServer({
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 }),
      writeArtifacts: async () => ({
        audioUrl: "/artifacts/test-request-id/lesson.mp3",
        scriptUrl: "/artifacts/test-request-id/lesson.txt",
        audioByteLength: 3,
        scriptByteLength: 2,
        audioContentType: "audio/mpeg",
        scriptContentType: "text/plain; charset=utf-8",
        audioDownloadName: "lesson.mp3",
        scriptDownloadName: "lesson.txt"
      }),
      removeRequestArtifacts: async () => null,
      statArtifact: async () => {
        throw new Error("not needed");
      }
    },
    generateAudioPackage: async () => ({
      audio: { mp3Buffer: Buffer.from([1, 2, 3]), durationMs: 1000 },
      script: { txtBuffer: Buffer.from("ok", "utf8") },
      sync: { sampleRate: 24000, durationMs: 1000, instances: [] },
      diagnostics: {
        speechMode: "mock",
        playbackInstanceCount: 0,
        uniqueSynthesisRequestCount: 0,
        durationDeltaMs: 0
      }
    }),
    service: {
      generateLesson: async ({ topic, settings }) => {
        seen.topic = topic;
        seen.settings = settings;
        return {
          status: "ok",
          requestId: "test-request-id",
          lesson: { title: "t", topic: "t", language: "ja", topicSignals: ["た", "り"], sections: [], generationWarnings: [] },
          validationMeta: { requestedTopic: topic, promptTopicLine: `requestedTopic: ${topic}`, repairApplied: false, errorCodes: [] },
          userMessage: "ok"
        };
      }
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const body = JSON.stringify({
      topic: "週末",
      settings: {
        targetDurationSec: 420,
        learnerLevel: "lower_intermediate",
        lessonFocus: "conversation_flow",
        repetitionIntensity: "heavy",
        pauseStyle: "long"
      }
    });

    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      body,
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    assert.equal(seen.topic, "週末");
    assert.equal(seen.settings.targetDurationSec, 420);
    assert.equal(seen.settings.learnerLevel, "lower_intermediate");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server rejects invalid explicit generation settings", async () => {
  const server = createAppServer({
    generateAudioPackage: async () => {
      throw new Error("audio package must not run for invalid settings");
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const body = JSON.stringify({
      topic: "週末",
      settings: {
        targetDurationSec: 999,
        learnerLevel: "invalid"
      }
    });

    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      body,
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 400);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "error");
    assert.equal(parsed.retryable, false);
    assert.ok(parsed.errorCodes.includes("INVALID_GENERATION_SETTINGS"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
