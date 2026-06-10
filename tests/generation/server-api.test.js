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
  const seen = { topic: null };
  const server = createAppServer({
    service: {
      generateLesson: async ({ topic }) => {
        seen.topic = topic;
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
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
