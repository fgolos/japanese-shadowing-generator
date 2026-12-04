const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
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
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          bodyBuffer: Buffer.concat(chunks),
          bodyText: Buffer.concat(chunks).toString("utf8")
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

test("even existing generated artifacts are not exposed through staging HTTP paths", async () => {
  const root = makeTempDir("artifact-routes-");
  const artifactStore = createArtifactStore({ artifactRoot: root });

  await artifactStore.writeArtifacts({
    requestId: "route123456",
    mp3Buffer: Buffer.from([10, 20, 30, 40, 50, 60]),
    scriptBuffer: Buffer.from("script line", "utf8"),
    lessonTitle: "lesson"
  });

  const server = createAppServer({ artifactStore });
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    for (const [file, headers] of [["lesson.mp3", {}], ["lesson.mp3", { Range: "bytes=1-3" }], ["lesson.txt", {}]]) {
      const result = await httpRequest(port, "GET", `/artifacts/route123456/${file}`, undefined, headers);
      assert.equal(result.statusCode, 404);
      assert.doesNotMatch(result.bodyText, /script line/);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("artifact routes reject unknown requestId, unknown file, and traversal-like ids", async () => {
  const root = makeTempDir("artifact-routes-");
  const artifactStore = createArtifactStore({ artifactRoot: root });

  const server = createAppServer({ artifactStore });
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const missing = await httpRequest(port, "GET", "/artifacts/missing1234/lesson.mp3");
    assert.equal(missing.statusCode, 404);

    const unknownFile = await httpRequest(port, "GET", "/artifacts/missing1234/other.mp3");
    assert.equal(unknownFile.statusCode, 404);

    const traversal = await httpRequest(port, "GET", "/artifacts/..%2Fsecret/lesson.mp3");
    assert.equal(traversal.statusCode, 404);

    assert.equal(missing.bodyText.includes("\\"), false);
    assert.equal(missing.bodyText.includes(":\\"), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
