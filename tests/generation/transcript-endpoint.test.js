"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { createAppServer } = require("../../server/index");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createStudyContextStore } = require("../../server/studyContextStore");
const { buildTranscriptPayload } = require("../../server/generation/transcriptView");

// GET /api/library/lessons/:id/transcript (issue #57): the text of one episode and its timings for the Learning
// App's player. Real HTTP against a disposable library. The point of most of these tests is what the endpoint
// does NOT say: no audio, no saved request, no settings or diagnostics, nothing from a stranger's page.

const UNKNOWN_UUID = "99999999-9999-4999-8999-999999999999";
const SECRET = "SECRET-REQUEST-TEXT-do-not-leak";

const RUBY = "<ruby>雨<rt>あめ</rt></ruby>が<ruby>降<rt>ふ</rt></ruby>ったら";

function episode(title, extra) {
  return {
    format: "podcast_drill", episode_type: "progressive_grammar_drill", title, topic: title, language: "ja",
    internalPlannerNote: SECRET,
    sections: [
      { id: "intro", type: "brief_intro", plannerHint: SECRET, steps: [
        { id: "intro-1", role: "narrator_ru", interaction: "listen", text: "Слушайте.", repeatCount: 1, pauseAfterMs: 0, ssml: SECRET }
      ] },
      { id: "repeat", type: "progressive_sentences", steps: [
        { id: "repeat-1", role: "speaker_female_ja", interaction: "repeat", text: RUBY, repeatCount: 2, pauseAfterMs: 2500, requestedPauseAfterMs: 2500, actualPauseAfterMs: 2500 }
      ] }
    ],
    ...(extra || {})
  };
}

const SYNC = {
  sampleRate: 8000, durationMs: 12000, secretDiagnostics: SECRET,
  instances: [
    { instanceId: "i1", sourceStepId: "intro-1", startMs: 0, speechEndMs: 2000, endMs: 2000, startSample: 0, endSample: 16000, sectionType: "brief_intro" },
    { instanceId: "i2", sourceStepId: "repeat-1", startMs: 2000, speechEndMs: 4000, endMs: 6500, startSample: 16000 },
    { instanceId: "i3", sourceStepId: "repeat-1", startMs: 6500, speechEndMs: 8500, endMs: 12000 }
  ]
};

function realPackage(title, overrides) {
  return {
    storageKind: "episode_real_package", formatVersion: "episode_v1", episodeType: "podcast_drill",
    generationResult: { kind: "episode_v1_podcast_drill_real", formatVersion: "episode_v1", episode: episode(title) },
    settings: { secret: SECRET }, diagnostics: { generationMode: "real", speechMode: "azure", secret: SECRET },
    validationMeta: { requestedTopic: title, calculatedEstimatedDurationSec: 12, secret: SECRET }, requestId: `req-${title}`,
    sync: SYNC, scriptText: `script ${SECRET}`, audioBuffer: Buffer.from("fake-mp3-audio-bytes-" + SECRET),
    sourceInputs: { input: { text: SECRET, images: [] }, practiceFormat: "auto", practiceLength: "normal" },
    ...(overrides || {})
  };
}

function textOnlyPackage(title) {
  return {
    storageKind: "episode_scaffold_preview", formatVersion: "episode_v1", episodeType: "podcast_drill",
    generationResult: { kind: "episode_v1_scaffolding", formatVersion: "episode_v1", episode: episode(title) },
    settings: {}, diagnostics: { generationMode: "mock", speechMode: "mock" },
    validationMeta: { requestedTopic: title }, requestId: `req-${title}`
  };
}

async function withServer(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "transcript-endpoint-"));
  const store = createLibraryStore({ libraryRoot: path.join(base, "library") });
  const server = createAppServer({
    env: { ...process.env, EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" },
    artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    libraryStore: store,
    studyContextStore: createStudyContextStore({ filePath: path.join(base, "study-context.json") })
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    await fn({ origin: `http://127.0.0.1:${port}`, port, store, base });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
}

// fetch cannot forge a Host header; http.request can.
function rawGet(port, urlPath, headers) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path: urlPath, method: "GET", headers }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
    request.end();
  });
}

const url = (origin, id) => `${origin}/api/library/lessons/${id}/transcript`;

test("an episode's transcript is its text and timings only: no audio, no saved request, no settings, no diagnostics", async () => {
  await withServer(async ({ origin, store }) => {
    const { lessonId } = await store.saveLessonPackage(realPackage("Слушаю и повторяю"));
    const response = await fetch(url(origin, lessonId));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const raw = await response.text();
    assert.ok(!raw.includes(SECRET), "nothing from the settings, diagnostics, planner notes or saved request leaves");
    assert.ok(!/base64|audioBuffer|fake-mp3|scriptText|sourceInputs|settings|diagnostics|validationMeta|study/i.test(raw), "no audio or private data fields");
    assert.ok(raw.length < 3000, `a lean answer, not a package (${raw.length} bytes)`);

    const body = JSON.parse(raw);
    assert.deepEqual(Object.keys(body).sort(), ["episode", "hasSync", "kind", "lessonId", "status", "sync", "title"]);
    assert.deepEqual([body.status, body.lessonId, body.kind, body.hasSync, body.title], ["ok", lessonId, "real", true, "Слушаю и повторяю"]);
    assert.deepEqual(body.episode.sections.map((section) => [section.id, section.type, section.steps.map((step) => step.id)]),
      [["intro", "brief_intro", ["intro-1"]], ["repeat", "progressive_sentences", ["repeat-1"]]]);
    assert.deepEqual(Object.keys(body.episode.sections[1].steps[0]).sort(),
      ["actualPauseAfterMs", "id", "interaction", "pauseAfterMs", "repeatCount", "requestedPauseAfterMs", "role", "text"]);
    assert.equal(body.episode.sections[1].steps[0].text, RUBY, "the furigana markup is kept for the page to draw safely");
    assert.deepEqual(body.sync.instances, [
      { instanceId: "i1", sourceStepId: "intro-1", startMs: 0, speechEndMs: 2000, endMs: 2000 },
      { instanceId: "i2", sourceStepId: "repeat-1", startMs: 2000, speechEndMs: 4000, endMs: 6500 },
      { instanceId: "i3", sourceStepId: "repeat-1", startMs: 6500, speechEndMs: 8500, endMs: 12000 }
    ]);
    assert.equal(body.sync.durationMs, 12000);
  });
});

test("the name the owner gave an episode is the title; a text-only episode has text and no timings", async () => {
  await withServer(async ({ origin, store }) => {
    const real = await store.saveLessonPackage(realPackage("Generated title"));
    await store.updateLesson(real.lessonId, { displayName: "Моё имя" });
    assert.equal((await (await fetch(url(origin, real.lessonId))).json()).title, "Моё имя");

    const scaffold = await store.saveLessonPackage(textOnlyPackage("Только текст"));
    const body = await (await fetch(url(origin, scaffold.lessonId))).json();
    assert.deepEqual([body.kind, body.hasSync, body.sync], ["text_only", false, null]);
    assert.equal(body.episode.sections.length, 2);
    assert.ok(!JSON.stringify(body).includes(SECRET));
  });
});

test("damaged timings are left out instead of sent: bad numbers, wrong order, unnamed lines; unusable roles are dropped", () => {
  const payload = buildTranscriptPayload({
    lessonId: "x", storageKind: "episode_real_package",
    episode: { title: "T", sections: [{ id: "s", type: "brief_intro", steps: [
      { id: "a", role: "speaker_female_ja", interaction: "repeat", text: "t", repeatCount: 2 },
      { id: "b", role: "bad role\"><script>", interaction: "listen/repeat", text: "u", repeatCount: 1 },
      { id: "", text: "no id" }, { id: "c", text: 42 }
    ] }] },
    sync: { durationMs: 9000, instances: [
      { sourceStepId: "a", startMs: 0, speechEndMs: 500, endMs: 1000 },
      { sourceStepId: "a", startMs: "soon", speechEndMs: 1500, endMs: 2000 },
      { sourceStepId: "a", startMs: 3000, speechEndMs: 2500, endMs: 3500 },
      { sourceStepId: "a", startMs: 4000, speechEndMs: 4500, endMs: 3900 },
      { sourceStepId: "a", startMs: Infinity, speechEndMs: 1, endMs: 2 },
      { sourceStepId: "a", startMs: -5, speechEndMs: 1, endMs: 2 },
      { sourceStepId: "", startMs: 5000, speechEndMs: 5100, endMs: 5200 },
      { sourceStepId: "b", startMs: 5000, speechEndMs: 5100, endMs: 5200 },
      { sourceStepId: "b", startMs: 4000, speechEndMs: 4100, endMs: 4200 },
      null, 7
    ] }
  });
  assert.deepEqual(payload.sync.instances.map((entry) => [entry.sourceStepId, entry.startMs]), [["a", 0], ["b", 5000]]);
  assert.deepEqual(payload.episode.sections[0].steps.map((step) => step.id), ["a", "b"], "steps without an id or text are dropped");
  assert.equal(payload.episode.sections[0].steps[1].role, null, "a role that is not a plain identifier is dropped");
  assert.equal(payload.episode.sections[0].steps[1].interaction, "listen/repeat");

  // Nothing usable at all: honest "no timings", still the text.
  const none = buildTranscriptPayload({ lessonId: "x", storageKind: "episode_real_package", episode: { sections: [{ id: "s", type: "t", steps: [{ id: "a", text: "t" }] }] }, sync: { instances: [{ startMs: "x" }] } });
  assert.deepEqual([none.hasSync, none.sync, none.episode.sections.length], [false, null, 1]);
  assert.deepEqual(buildTranscriptPayload(null).episode.sections, []);
});

test("an episode whose timing file is missing or unreadable still gives its text", async () => {
  await withServer(async ({ origin, store, base }) => {
    const { lessonId } = await store.saveLessonPackage(realPackage("No timings"));
    await fsp.rm(path.join(base, "library", lessonId, "sync.json"), { force: true });
    const body = await (await fetch(url(origin, lessonId))).json();
    assert.deepEqual([body.status, body.kind, body.hasSync, body.sync], ["ok", "real", false, null]);
    assert.equal(body.episode.sections.length, 2);
  });
});

test("an unknown episode is 404, an invalid id is refused, and nothing can be written through this route", async () => {
  await withServer(async ({ origin, port, store }) => {
    const missing = await fetch(url(origin, UNKNOWN_UUID));
    assert.equal(missing.status, 404);
    assert.deepEqual((await missing.json()).errorCodes, ["LIBRARY_LESSON_NOT_FOUND"]);

    // Raw requests: fetch would normalize "%2e%2e" before sending it.
    for (const id of ["not-a-uuid", "..%2F..%2Fetc", "%2e%2e", "%E0%A4%A", "..%5C..%5Cwindows"]) {
      const bad = await rawGet(port, `/api/library/lessons/${id}/transcript`, { Host: `127.0.0.1:${port}` });
      // "%2e%2e" is a dot segment to the server's URL parser: the path no longer names this route and falls through to
      // the page shell. Either way no transcript and no file content comes back.
      assert.ok(bad.status === 400 || bad.status === 404 || (bad.status === 200 && /^\s*<!doctype html/i.test(bad.body)), `${id} -> ${bad.status}`);
      assert.ok(!bad.body.includes("root:") && !bad.body.includes("[fonts]") && !bad.body.includes("\"episode\""));
    }

    const { lessonId } = await store.saveLessonPackage(realPackage("Writes"));
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const refused = await fetch(url(origin, lessonId), { method, headers: { "Content-Type": "application/json" }, body: "{}" });
      assert.notEqual(refused.status, 200, method);
    }
    assert.equal((await fetch(url(origin, lessonId))).status, 200, "the episode is untouched");
  });
});

test("only this computer's own page may read it: a foreign Host, Origin, site or a proxy is refused", async () => {
  await withServer(async ({ origin, port, store }) => {
    const { lessonId } = await store.saveLessonPackage(realPackage("Local"));
    const pathOf = `/api/library/lessons/${lessonId}/transcript`;
    const ok = await rawGet(port, pathOf, { Host: `127.0.0.1:${port}` });
    assert.equal(ok.status, 200);

    const hostile = [
      { Host: "evil.example" },
      { Host: `127.0.0.1.evil.example:${port}` },
      { Host: `127.0.0.1:${port}`, Origin: "http://evil.example" },
      { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port + 1}` },
      { Host: `127.0.0.1:${port}`, "Sec-Fetch-Site": "cross-site" },
      { Host: `127.0.0.1:${port}`, "X-Forwarded-For": "203.0.113.9" }
    ];
    for (const headers of hostile) {
      const refused = await rawGet(port, pathOf, headers);
      assert.equal(refused.status, 403, JSON.stringify(headers));
      const body = JSON.parse(refused.body);
      assert.deepEqual(body.errorCodes, ["LOCAL_ONLY"]);
      assert.ok(!refused.body.includes("Local"), "no text in a refusal");
    }
    // The page itself (same origin) is fine.
    const same = await rawGet(port, pathOf, { Host: `127.0.0.1:${port}`, Origin: origin, "Sec-Fetch-Site": "same-origin" });
    assert.equal(same.status, 200);
  });
});

test("the route sends nothing to any other service and is not a way to the audio or the package", async () => {
  await withServer(async ({ origin, store }) => {
    const { lessonId } = await store.saveLessonPackage(realPackage("Isolated"));
    const original = globalThis.fetch;
    const seen = [];
    // The server's own outgoing calls would go through the global fetch: there must be none.
    globalThis.fetch = (...args) => { seen.push(String(args[0])); return original(...args); };
    try {
      const response = await original(url(origin, lessonId));
      assert.equal(response.status, 200);
    } finally {
      globalThis.fetch = original;
    }
    assert.deepEqual(seen, []);
    const source = fs.readFileSync(path.join(__dirname, "..", "..", "server", "generation", "transcriptView.js"), "utf8");
    assert.ok(!/supabase|azure|fetch\(|https?:\/\//i.test(source.replace(/\/\/.*$/gm, "")));
  });
});
