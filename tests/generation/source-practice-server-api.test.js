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
        resolve({
          statusCode: res.statusCode,
          body: Buffer.concat(chunks).toString("utf8")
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

function buildOkResponse(input) {
  return {
    status: "ok",
    requestId: "source-practice-test",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: input.episodeGenerationMode || "real",
    generationResult: {
      kind: "episode_v1_podcast_drill_real",
      formatVersion: "episode_v1",
      episode: {
        formatVersion: "episode_v1",
        format: "podcast_drill",
          episode_type: input.canonicalEpisodeType || "dialogue_practice",
        title: "Test Episode",
        topic: input.topic || "topic",
        language: "ja",
        learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: null },
        speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
        sections: [],
        generationWarnings: []
      },
      playbackSteps: [],
      playbackInstances: [],
      synthesisPlan: { synthesisRequests: [], instanceToSynthesis: [] },
      diagnostics: {}
    },
    validationMeta: {
      requestedTopic: input.topic || "",
      settings: { targetDurationSec: 300 },
      errorCodes: []
    },
    userMessage: "ok"
  };
}

async function withServer(handler, fn) {
  const seen = [];
  const server = createAppServer({
    serviceEpisodePreviewReal: {
      generateLesson: async (input) => {
        seen.push(input);
        return handler(input);
      }
    },
    libraryStore: {
      saveLessonPackage: async () => ({ lessonId: "saved", savedAt: new Date().toISOString() })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  try {
    await fn({ port, seen });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("new route: textbook_screenshot + transformation_drill reaches textbook flow", async () => {
  await withServer((input) => buildOkResponse(input), async ({ port, seen }) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({
        contentSource: "textbook_screenshot",
        practiceFormat: "transformation_drill",
        image: { mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }
      }),
      { "Content-Type": "application/json" }
    );

    assert.equal(res.statusCode, 200, res.body);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].canonicalEpisodeType, "textbook_exercise_drill");
    assert.equal(seen[0].contentSource, "textbook_screenshot");
    assert.equal(seen[0].practiceFormat, "transformation_drill");
  });
});

test("new route: manual_grammar_point + progressive_sentence_drill reaches progressive flow", async () => {
  await withServer((input) => buildOkResponse(input), async ({ port, seen }) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({
        contentSource: "manual_grammar_point",
        practiceFormat: "progressive_sentence_drill",
        grammarTarget: "〜たい"
      }),
      { "Content-Type": "application/json" }
    );

    assert.equal(res.statusCode, 200, res.body);
    assert.equal(seen[0].canonicalEpisodeType, "progressive_grammar_drill");
    assert.equal(seen[0].grammarTarget, "〜たい");
  });
});

test("new route: free_topic + dialogue_practice reaches podcast flow", async () => {
  await withServer((input) => buildOkResponse(input), async ({ port, seen }) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({
        contentSource: "free_topic",
        practiceFormat: "dialogue_practice",
        topic: "travel"
      }),
      { "Content-Type": "application/json" }
    );

    assert.equal(res.statusCode, 200, res.body);
    assert.equal(seen[0].canonicalEpisodeType, "dialogue_practice");
    assert.equal(seen[0].topic, "travel");
  });
});

test("auto resolution is returned in response metadata", async () => {
  await withServer((input) => buildOkResponse(input), async ({ port }) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({
        contentSource: "textbook_screenshot",
        practiceFormat: "auto",
        image: { mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }
      }),
      { "Content-Type": "application/json" }
    );

    assert.equal(res.statusCode, 200, res.body);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.requestRouting.contentSource, "textbook_screenshot");
    assert.equal(parsed.requestRouting.practiceFormat, "transformation_drill");
    assert.equal(parsed.requestRouting.requestedPracticeFormat, "auto");
    assert.ok(String(parsed.requestRouting.recommendationReason || "").length > 0);
  });
});

test("incompatible source/practice combination returns 400", async () => {
  await withServer((input) => buildOkResponse(input), async ({ port }) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({
        contentSource: "manual_grammar_point",
        practiceFormat: "dialogue_practice",
        grammarTarget: "〜たい"
      }),
      { "Content-Type": "application/json" }
    );

    assert.equal(res.statusCode, 400);
    const parsed = JSON.parse(res.body);
    assert.deepEqual(parsed.errorCodes, ["UNSUPPORTED_SOURCE_PRACTICE_COMBINATION"]);
  });
});

test("required source fields are enforced", async () => {
  await withServer((input) => buildOkResponse(input), async ({ port }) => {
    const textbookRes = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ contentSource: "textbook_screenshot", practiceFormat: "transformation_drill" }),
      { "Content-Type": "application/json" }
    );
    assert.equal(textbookRes.statusCode, 400);
    assert.deepEqual(JSON.parse(textbookRes.body).errorCodes, ["TEXTBOOK_IMAGE_REQUIRED"]);

    const grammarRes = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ contentSource: "manual_grammar_point", practiceFormat: "progressive_sentence_drill" }),
      { "Content-Type": "application/json" }
    );
    assert.equal(grammarRes.statusCode, 400);
    assert.deepEqual(JSON.parse(grammarRes.body).errorCodes, ["INPUT_GRAMMAR_POINT_REQUIRED"]);

    const topicRes = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ contentSource: "free_topic", practiceFormat: "dialogue_practice", topic: "" }),
      { "Content-Type": "application/json" }
    );
    assert.equal(topicRes.statusCode, 400);
    assert.deepEqual(JSON.parse(topicRes.body).errorCodes, ["INPUT_TOPIC_REQUIRED"]);
  });
});

test("legacy generationFormat remains supported", async () => {
  await withServer((input) => buildOkResponse(input), async ({ port, seen }) => {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({
        generationFormat: "podcast_drill_real",
        topic: "daily life"
      }),
      { "Content-Type": "application/json" }
    );

    assert.equal(res.statusCode, 200, res.body);
    assert.equal(seen[0].contentSource, "free_topic");
    assert.equal(seen[0].practiceFormat, "dialogue_practice");
  });
});
