const test = require("node:test");
const assert = require("node:assert/strict");

const { createAppServer } = require("../../server/index");

// Non-generation HTTP API coverage that survived the Phase 5 retirement of the
// legacy /api/generate-lesson content-source route. Generation behavior is
// covered by tests/generation/universal-episode-server-api.test.js. These tests
// exercise the library CRUD endpoints, which are shared by old saved records and
// new universal episodes alike.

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

test("server returns episode preview library detail without legacy audio/script/sync fields", async () => {
  let seenLessonId = null;
  const server = createAppServer({
    libraryStore: {
      listLessons: async () => [],
      readLesson: async (lessonId) => {
        seenLessonId = lessonId;
        return {
          lessonId,
          storageKind: "episode_scaffold_preview",
          formatVersion: "episode_v1",
          episodeType: "podcast_drill",
          generationResult: {
            kind: "episode_v1_scaffolding",
            formatVersion: "episode_v1",
            episode: {
              formatVersion: "episode_v1",
              episodeType: "podcast_drill",
              title: "Podcast Drill: Travel",
              topic: "travel",
              language: "ja",
              sections: []
            }
          },
          metadata: { lessonId, generationRequestId: "req-episode-1", storageKind: "episode_scaffold_preview" },
          settings: { targetDurationSec: 300 },
          diagnostics: { generationMode: "mock" },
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
    assert.equal(parsed.formatVersion, "episode_v1");
    assert.equal(parsed.episodeType, "podcast_drill");
    assert.ok(parsed.generationResult);
    assert.equal(parsed.audio, undefined);
    assert.equal(parsed.scriptText, undefined);
    assert.equal(parsed.sync, undefined);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server returns episode real library detail with media and sync fields", async () => {
  let seenLessonId = null;
  const server = createAppServer({
    libraryStore: {
      listLessons: async () => [],
      readLesson: async (lessonId) => {
        seenLessonId = lessonId;
        return {
          lessonId,
          storageKind: "episode_real_package",
          formatVersion: "episode_v1",
          episodeType: "podcast_drill",
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion: "episode_v1",
            episode: {
              formatVersion: "episode_v1",
              episodeType: "podcast_drill",
              title: "Podcast Drill: Travel",
              topic: "travel",
              language: "ja",
              sections: []
            }
          },
          sync: {
            sampleRate: 24000,
            durationMs: 1200,
            instances: [{
              sourceStepId: "step-1",
              startMs: 0,
              speechEndMs: 900,
              endMs: 1200,
              requestedPauseAfterMs: 300,
              actualPauseAfterMs: 300
            }]
          },
          scriptText: "speaker_female_ja: 旅行",
          audioBuffer: Buffer.from([1, 2, 3]),
          audioByteLength: 3,
          metadata: { lessonId, generationRequestId: "req-episode-real-1", storageKind: "episode_real_package" },
          settings: { targetDurationSec: 300 },
          diagnostics: { generationMode: "real", speechMode: "mock" },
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
  const lessonId = "22222222-2222-2222-2222-222222222222";

  try {
    const res = await httpRequest(port, "GET", `/api/library/lessons/${lessonId}`);
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(seenLessonId, lessonId);
    assert.equal(parsed.lessonId, lessonId);
    assert.equal(parsed.formatVersion, "episode_v1");
    assert.equal(parsed.episodeType, "podcast_drill");
    assert.ok(parsed.generationResult);
    assert.ok(parsed.sync);
    assert.equal(parsed.sync.instances[0].requestedPauseAfterMs, 300);
    assert.equal(parsed.sync.instances[0].actualPauseAfterMs, 300);
    assert.equal(parsed.scriptText, "speaker_female_ja: 旅行");
    assert.ok(parsed.audio);
    assert.equal(parsed.audio.byteLength, 3);
    assert.equal(parsed.audio.base64, "AQID");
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

// ---------------------------------------------------------------------------
// Other non-generation routes: health, static SPA, library mutation endpoints.
// ---------------------------------------------------------------------------

// Build a server with a minimal library/artifact store. Individual tests pass
// overrides for the library methods they exercise.
function createNonGenerationServer(libraryOverrides) {
  const baseLibrary = {
    listLessons: async () => [],
    readLesson: async () => {
      throw new Error("not used");
    },
    deleteLesson: async () => ({ lessonId: "x" }),
    saveLessonPackage: async () => ({ lessonId: "x", savedAt: new Date().toISOString() }),
    updateLesson: async () => {
      throw new Error("not used");
    },
    incrementLessonPlayCount: async () => {
      throw new Error("not used");
    }
  };
  return createAppServer({
    libraryStore: Object.assign(baseLibrary, libraryOverrides || {}),
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 })
    }
  });
}

test("GET /api/health returns ok", async () => {
  const server = createNonGenerationServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(port, "GET", "/api/health");
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("static /create route serves the SPA shell", async () => {
  const server = createNonGenerationServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(port, "GET", "/create");
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /<!DOCTYPE html>/i);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("retired /episodes/{id} route returns 404 instead of serving the SPA shell", async () => {
  const server = createNonGenerationServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "GET",
      "/episodes/11111111-1111-1111-1111-111111111111"
    );
    assert.equal(res.statusCode, 404);
    assert.doesNotMatch(res.body, /<!DOCTYPE html>/i);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("PATCH /api/library/lessons/{id} updates a saved lesson", async () => {
  let seenLessonId = null;
  let seenUpdates = null;
  const server = createNonGenerationServer({
    updateLesson: async (lessonId, updates) => {
      seenLessonId = lessonId;
      seenUpdates = updates;
      return { lessonId, displayName: updates.displayName, isFavorite: updates.isFavorite };
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const lessonId = "11111111-1111-1111-1111-111111111111";

  try {
    const res = await httpRequest(
      port,
      "PATCH",
      `/api/library/lessons/${lessonId}`,
      JSON.stringify({ displayName: "My weekend", isFavorite: true }),
      { "Content-Type": "application/json" }
    );
    assert.equal(res.statusCode, 200, res.body);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.lessonId, lessonId);
    assert.equal(parsed.displayName, "My weekend");
    assert.equal(parsed.isFavorite, true);
    assert.equal(seenLessonId, lessonId);
    assert.deepEqual(seenUpdates, { displayName: "My weekend", isFavorite: true });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("PATCH /api/library/lessons/{id} rejects malformed JSON with 400", async () => {
  let updateCalled = false;
  const server = createNonGenerationServer({
    updateLesson: async () => {
      updateCalled = true;
      return { lessonId: "x" };
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "PATCH",
      "/api/library/lessons/11111111-1111-1111-1111-111111111111",
      "{ not valid json",
      { "Content-Type": "application/json" }
    );
    assert.equal(res.statusCode, 400, res.body);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "error");
    assert.equal(parsed.retryable, false);
    assert.ok(parsed.errorCodes.includes("INVALID_JSON_REQUEST_BODY"));
    assert.equal(updateCalled, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("PATCH /api/library/lessons/{id} rejects an oversized body with 413", async () => {
  let updateCalled = false;
  const server = createNonGenerationServer({
    updateLesson: async () => {
      updateCalled = true;
      return { lessonId: "x" };
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    // The PATCH route caps the body at 64 KiB; send well past it.
    const huge = JSON.stringify({ displayName: "x".repeat(128 * 1024) });
    const res = await httpRequest(
      port,
      "PATCH",
      "/api/library/lessons/11111111-1111-1111-1111-111111111111",
      huge,
      { "Content-Type": "application/json" }
    );
    assert.equal(res.statusCode, 413, res.body);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "error");
    assert.equal(parsed.retryable, false);
    assert.ok(parsed.errorCodes.includes("REQUEST_BODY_TOO_LARGE"));
    assert.equal(updateCalled, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("POST /api/library/lessons/{id}/play increments the play count", async () => {
  let seenLessonId = null;
  const server = createNonGenerationServer({
    incrementLessonPlayCount: async (lessonId) => {
      seenLessonId = lessonId;
      return { lessonId, playCount: 4 };
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const lessonId = "11111111-1111-1111-1111-111111111111";

  try {
    const res = await httpRequest(port, "POST", `/api/library/lessons/${lessonId}/play`);
    assert.equal(res.statusCode, 200, res.body);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.lessonId, lessonId);
    assert.equal(parsed.playCount, 4);
    assert.equal(seenLessonId, lessonId);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
