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

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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

test("server auto-saves successful generation to library", async () => {
  const savedPackages = [];

  const mockLibraryStore = {
    saveLessonPackage: async (pkg) => {
      savedPackages.push(pkg);
      return { lessonId: "test-lesson-id", savedAt: new Date().toISOString() };
    }
  };

  const server = createAppServer({
    libraryStore: mockLibraryStore,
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
      audio: { mp3Buffer: Buffer.from([1, 2, 3]), durationMs: 60000 },
      script: { txtBuffer: Buffer.from("script text", "utf8") },
      sync: { sampleRate: 24000, durationMs: 60000, instances: [] },
      diagnostics: {
        speechMode: "mock",
        playbackInstanceCount: 0,
        uniqueSynthesisRequestCount: 0,
        durationDeltaMs: 0
      }
    }),
    service: {
      generateLesson: async ({ topic }) => {
        return {
          status: "ok",
          requestId: "test-request-id",
          lesson: { title: "Test", topic: "test", language: "ja", sections: [], generationWarnings: [] },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `topic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            calculatedEstimatedDurationSec: 60,
            settings: { targetDurationSec: 60 }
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
      JSON.stringify({ topic: "test topic" }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    assert.equal(savedPackages.length, 1, "Library save should be called once");

    const saved = savedPackages[0];
    assert.ok(saved.lesson, "Package must include lesson");
    assert.ok(saved.sync, "Package must include sync");
    assert.equal(saved.scriptText, "script text", "Package must include script text");
    assert.ok(Buffer.isBuffer(saved.audioBuffer), "Package must include audio buffer");
    assert.equal(saved.audioBuffer.length, 3, "Audio buffer should be 3 bytes");
    assert.ok(saved.settings, "Package must include settings");
    assert.ok(saved.diagnostics, "Package must include diagnostics");
    assert.ok(saved.validationMeta, "Package must include validationMeta");
    assert.equal(saved.requestId, "test-request-id", "Package must include requestId");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server generates backwards-compatible response with auto-save", async () => {
  const server = createAppServer({
    libraryStore: {
      saveLessonPackage: async () => {
        return { lessonId: "test-lesson-id", savedAt: new Date().toISOString() };
      }
    },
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
      audio: { mp3Buffer: Buffer.from([1, 2, 3]), durationMs: 60000 },
      script: { txtBuffer: Buffer.from("script text", "utf8") },
      sync: { sampleRate: 24000, durationMs: 60000, instances: [] },
      diagnostics: {
        speechMode: "mock",
        playbackInstanceCount: 0,
        uniqueSynthesisRequestCount: 0,
        durationDeltaMs: 0
      }
    }),
    service: {
      generateLesson: async ({ topic }) => {
        return {
          status: "ok",
          requestId: "test-request-id",
          lesson: { title: "Test", topic: "test", language: "ja", sections: [], generationWarnings: [] },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `topic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            calculatedEstimatedDurationSec: 60,
            settings: { targetDurationSec: 60 }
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
      JSON.stringify({ topic: "test topic" }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);

    // Verify response structure is backwards-compatible
    assert.equal(parsed.status, "ok");
    assert.ok(parsed.requestId);
    assert.ok(parsed.lesson);
    assert.ok(parsed.audio);
    assert.ok(parsed.audio.src);
    assert.ok(parsed.audio.durationMs);
    assert.ok(parsed.script);
    assert.ok(parsed.script.src);
    assert.ok(parsed.sync);
    assert.ok(parsed.diagnostics);
    assert.ok(parsed.validationMeta);

    // Diagnostics should include the standard fields (sanitized)
    assert.equal(parsed.diagnostics.generationMode, "mock");
    assert.equal(parsed.diagnostics.speechMode, "mock");
    assert.ok(!parsed.diagnostics.apiKey, "API keys should not be in response");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server generation succeeds even if library save fails", async () => {
  const server = createAppServer({
    libraryStore: {
      saveLessonPackage: async () => {
        throw new Error("Intentional library save failure for testing");
      }
    },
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
      audio: { mp3Buffer: Buffer.from([1, 2, 3]), durationMs: 60000 },
      script: { txtBuffer: Buffer.from("script text", "utf8") },
      sync: { sampleRate: 24000, durationMs: 60000, instances: [] },
      diagnostics: {
        speechMode: "mock",
        playbackInstanceCount: 0,
        uniqueSynthesisRequestCount: 0,
        durationDeltaMs: 0
      }
    }),
    service: {
      generateLesson: async ({ topic }) => {
        return {
          status: "ok",
          requestId: "test-request-id",
          lesson: { title: "Test", topic: "test", language: "ja", sections: [], generationWarnings: [] },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `topic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            calculatedEstimatedDurationSec: 60,
            settings: { targetDurationSec: 60 }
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
      JSON.stringify({ topic: "test topic" }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    // Generation should still succeed even if library save fails
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.ok(parsed.lesson);
    assert.ok(parsed.audio);
    assert.ok(parsed.script);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("library save receives sanitized diagnostics from response", async () => {
  const savedPackages = [];

  const mockLibraryStore = {
    saveLessonPackage: async (pkg) => {
      savedPackages.push(pkg);
      return { lessonId: "test-lesson-id", savedAt: new Date().toISOString() };
    }
  };

  const server = createAppServer({
    libraryStore: mockLibraryStore,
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
      audio: { mp3Buffer: Buffer.from([1, 2, 3]), durationMs: 60000 },
      script: { txtBuffer: Buffer.from("script text", "utf8") },
      sync: { sampleRate: 24000, durationMs: 60000, instances: [] },
      diagnostics: {
        speechMode: "mock",
        playbackInstanceCount: 0,
        uniqueSynthesisRequestCount: 0,
        durationDeltaMs: 0
      }
    }),
    service: {
      generateLesson: async ({ topic }) => {
        return {
          status: "ok",
          requestId: "test-request-id",
          lesson: { title: "Test", topic: "test", language: "ja", sections: [], generationWarnings: [] },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `topic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            calculatedEstimatedDurationSec: 60,
            settings: { targetDurationSec: 60 }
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
      JSON.stringify({ topic: "test topic" }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    assert.equal(savedPackages.length, 1);

    const saved = savedPackages[0];
    // Verify only safe diagnostics fields are in the package
    assert.equal(saved.diagnostics.generationMode, "mock");
    assert.equal(saved.diagnostics.speechMode, "mock");
    assert.equal(saved.diagnostics.provider, "mock");
    assert.ok(Number.isFinite(saved.diagnostics.playbackInstanceCount));
    assert.ok(Number.isFinite(saved.diagnostics.uniqueSynthesisRequestCount));
    assert.ok(Number.isFinite(saved.diagnostics.mp3DurationMs));
    assert.ok(Number.isFinite(saved.diagnostics.syncDurationMs));
    assert.ok(Number.isFinite(saved.diagnostics.durationDeltaMs));

    // Response diagnostics should NOT include secret-like fields
    assert.ok(!saved.diagnostics.apiKey);
    assert.ok(!saved.diagnostics.azureSubscriptionKey);
    assert.ok(!saved.diagnostics.endpoint);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server waits for library save resolution before sending success response", async () => {
  const saveStarted = createDeferred();
  const saveDeferred = createDeferred();

  const server = createAppServer({
    libraryStore: {
      saveLessonPackage: async () => {
        saveStarted.resolve();
        return saveDeferred.promise;
      }
    },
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
      audio: { mp3Buffer: Buffer.from([1, 2, 3]), durationMs: 60000 },
      script: { txtBuffer: Buffer.from("script text", "utf8") },
      sync: { sampleRate: 24000, durationMs: 60000, instances: [] },
      diagnostics: {
        speechMode: "mock",
        playbackInstanceCount: 0,
        uniqueSynthesisRequestCount: 0,
        durationDeltaMs: 0
      }
    }),
    service: {
      generateLesson: async ({ topic }) => {
        return {
          status: "ok",
          requestId: "test-request-id",
          lesson: { title: "Test", topic: "test", language: "ja", sections: [], generationWarnings: [] },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `topic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            calculatedEstimatedDurationSec: 60,
            settings: { targetDurationSec: 60 }
          },
          userMessage: "ok"
        };
      }
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    let completed = false;
    const pendingResponse = httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ topic: "test topic" }),
      { "Content-Type": "application/json; charset=utf-8" }
    ).then((res) => {
      completed = true;
      return res;
    });

    await saveStarted.promise;
    await Promise.resolve();
    assert.equal(completed, false, "response should wait for awaited library save");

    saveDeferred.resolve({ lessonId: "test-lesson-id", savedAt: new Date().toISOString() });
    const res = await pendingResponse;
    assert.equal(res.statusCode, 200);

    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.ok(parsed.lesson);
    assert.ok(parsed.audio);
    assert.ok(parsed.script);
    assert.ok(parsed.sync);
    assert.ok(parsed.diagnostics);
    assert.ok(parsed.validationMeta);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server waits for library save rejection and still returns success", async () => {
  const saveStarted = createDeferred();
  const saveDeferred = createDeferred();

  const server = createAppServer({
    libraryStore: {
      saveLessonPackage: async () => {
        saveStarted.resolve();
        return saveDeferred.promise;
      }
    },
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
      audio: { mp3Buffer: Buffer.from([1, 2, 3]), durationMs: 60000 },
      script: { txtBuffer: Buffer.from("script text", "utf8") },
      sync: { sampleRate: 24000, durationMs: 60000, instances: [] },
      diagnostics: {
        speechMode: "mock",
        playbackInstanceCount: 0,
        uniqueSynthesisRequestCount: 0,
        durationDeltaMs: 0
      }
    }),
    service: {
      generateLesson: async ({ topic }) => {
        return {
          status: "ok",
          requestId: "test-request-id",
          lesson: { title: "Test", topic: "test", language: "ja", sections: [], generationWarnings: [] },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `topic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            calculatedEstimatedDurationSec: 60,
            settings: { targetDurationSec: 60 }
          },
          userMessage: "ok"
        };
      }
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    let completed = false;
    const pendingResponse = httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ topic: "test topic" }),
      { "Content-Type": "application/json; charset=utf-8" }
    ).then((res) => {
      completed = true;
      return res;
    });

    await saveStarted.promise;
    await Promise.resolve();
    assert.equal(completed, false, "response should wait until save reject is observed");

    const error = new Error("Intentional deferred save failure");
    error.code = "LIBRARY_LESSON_SAVE_FAILED";
    saveDeferred.reject(error);

    const res = await pendingResponse;
    assert.equal(res.statusCode, 200);

    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.ok(parsed.lesson);
    assert.ok(parsed.audio);
    assert.ok(parsed.script);
    assert.ok(parsed.sync);
    assert.ok(parsed.diagnostics);
    assert.ok(parsed.validationMeta);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server lists saved lessons from library store", async () => {
  const mockLessons = [
    {
      lessonId: "11111111-1111-1111-1111-111111111111",
      title: "Weekend plans",
      topic: "週末",
      savedAt: "2026-06-11T12:00:00.000Z"
    }
  ];

  const server = createAppServer({
    libraryStore: {
      listLessons: async () => mockLessons,
      readLesson: async () => {
        throw new Error("not used");
      },
      deleteLesson: async () => {
        throw new Error("not used");
      },
      saveLessonPackage: async () => ({ lessonId: "x", savedAt: new Date().toISOString() })
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(port, "GET", "/api/library/lessons");
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.deepEqual(parsed.lessons, mockLessons);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server returns library lesson detail by lessonId", async () => {
  let seenLessonId = null;
  const server = createAppServer({
    libraryStore: {
      listLessons: async () => [],
      readLesson: async (lessonId) => {
        seenLessonId = lessonId;
        return {
          lessonId,
          lesson: { title: "Saved", topic: "旅行", language: "ja", sections: [], generationWarnings: [] },
          sync: { sampleRate: 24000, durationMs: 1000, instances: [] },
          scriptText: "script text",
          audioBuffer: Buffer.from([1, 2, 3]),
          audioByteLength: 3,
          metadata: { lessonId, generationRequestId: "req-1", savedAt: "2026-06-11T12:00:00.000Z" },
          settings: { targetDurationSec: 300 },
          diagnostics: { generationMode: "mock", speechMode: "mock" },
          validationMeta: { repairApplied: false, errorCodes: [] }
        };
      },
      deleteLesson: async () => ({ lessonId: "x" }),
      saveLessonPackage: async () => ({ lessonId: "x", savedAt: new Date().toISOString() })
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const lessonId = "11111111-1111-1111-1111-111111111111";

  try {
    const res = await httpRequest(port, "GET", `/api/library/lessons/${lessonId}`);
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(seenLessonId, lessonId);
    assert.equal(parsed.lessonId, lessonId);
    assert.equal(parsed.scriptText, "script text");
    assert.equal(parsed.audio.byteLength, 3);
    assert.equal(parsed.audio.contentType, "audio/mpeg");
    assert.equal(parsed.audio.base64, "AQID");
    assert.ok(parsed.lesson);
    assert.ok(parsed.sync);
    assert.ok(parsed.metadata);
    assert.ok(parsed.settings);
    assert.ok(parsed.diagnostics);
    assert.ok(parsed.validationMeta);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server deletes library lesson by lessonId", async () => {
  let seenLessonId = null;
  const server = createAppServer({
    libraryStore: {
      listLessons: async () => [],
      readLesson: async () => {
        throw new Error("not used");
      },
      deleteLesson: async (lessonId) => {
        seenLessonId = lessonId;
        return { lessonId };
      },
      saveLessonPackage: async () => ({ lessonId: "x", savedAt: new Date().toISOString() })
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const lessonId = "11111111-1111-1111-1111-111111111111";

  try {
    const res = await httpRequest(port, "DELETE", `/api/library/lessons/${lessonId}`);
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.lessonId, lessonId);
    assert.equal(seenLessonId, lessonId);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server returns 404 for missing library lesson detail", async () => {
  const server = createAppServer({
    libraryStore: {
      listLessons: async () => [],
      readLesson: async () => {
        const error = new Error("missing");
        error.code = "LIBRARY_LESSON_NOT_FOUND";
        throw error;
      },
      deleteLesson: async () => ({ lessonId: "x" }),
      saveLessonPackage: async () => ({ lessonId: "x", savedAt: new Date().toISOString() })
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(port, "GET", "/api/library/lessons/11111111-1111-1111-1111-111111111111");
    assert.equal(res.statusCode, 404);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "error");
    assert.equal(parsed.retryable, false);
    assert.ok(parsed.errorCodes.includes("LIBRARY_LESSON_NOT_FOUND"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server returns 400 for invalid library lessonId", async () => {
  const server = createAppServer({
    libraryStore: {
      listLessons: async () => [],
      readLesson: async () => {
        const error = new Error("invalid");
        error.code = "LIBRARY_INVALID_LESSON_ID";
        throw error;
      },
      deleteLesson: async () => ({ lessonId: "x" }),
      saveLessonPackage: async () => ({ lessonId: "x", savedAt: new Date().toISOString() })
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(port, "GET", "/api/library/lessons/not-a-uuid");
    assert.equal(res.statusCode, 400);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "error");
    assert.equal(parsed.retryable, false);
    assert.ok(parsed.errorCodes.includes("LIBRARY_INVALID_LESSON_ID"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
