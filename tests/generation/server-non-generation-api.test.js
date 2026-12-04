const test = require("node:test");
const assert = require("node:assert/strict");

const { createAppServer } = require("../../server/index");

// Non-generation HTTP API coverage that survived the Phase 5 retirement of the
// legacy /api/generate-lesson content-source route. Generation behavior is
// covered by tests/generation/universal-episode-server-api.test.js. These tests
// exercise static routes and the cloud-only catalog boundary.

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

test("an unavailable cloud catalog never reads or mutates a staging library", async () => {
  const calls = [];
  const library = Object.fromEntries(["listLessons", "readLesson", "deleteLesson", "saveLessonPackage",
    "updateLesson", "incrementLessonPlayCount"].map(name => [name, async () => { calls.push(name); throw new Error("staging must not be accessed"); }]));
  const server = createNonGenerationServer(library);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const result = await httpRequest(port, "GET", "/api/library/episodes");
    assert.equal(result.statusCode, 200);
    assert.equal(JSON.parse(result.body).cloudCatalog, "unavailable");
    assert.deepEqual(JSON.parse(result.body).episodes, []);
    const id = "11111111-1111-4111-8111-111111111111";
    for (const [method, route, body] of [
      ["GET", "/api/library/lessons"], ["GET", `/api/library/lessons/${id}`],
      ["GET", "/api/library/lessons/not-an-id"], ["DELETE", `/api/library/lessons/${id}`],
      ["PATCH", `/api/library/lessons/${id}`, '{"isFavorite":true}'],
      ["PATCH", `/api/library/lessons/${id}`, '{'], ["POST", `/api/library/lessons/${id}/play`]
    ]) {
      assert.equal((await httpRequest(port, method, route, body)).statusCode, 404, `${method} ${route}`);
    }
    assert.deepEqual(calls, []);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
