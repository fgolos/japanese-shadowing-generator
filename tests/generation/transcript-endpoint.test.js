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
const { createCloudFixture, seedCloudEpisode, replaceCloudEpisode, restoreCloudEpisode, ownerHeaders } = require("./support/cloudFixture");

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
  const cloud = await createCloudFixture(base, store);
  const server = createAppServer({
    env: { APP_MODE: "mock" }, ...cloud,
    artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    libraryStore: store,
    studyContextStore: createStudyContextStore({ filePath: path.join(base, "study-context.json") })
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    await fn({ origin: `http://127.0.0.1:${port}`, port, store, base, cloud,
      save: async input => seedCloudEpisode(cloud.remote, store, (await store.saveLessonPackage(input)).lessonId) });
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

const url = (origin, id, revision) => `${origin}/api/library/lessons/${id}/transcript?rev=${revision}`;

test("an episode's transcript is its text and timings only: no audio, no saved request, no settings, no diagnostics", async () => {
  await withServer(async ({ origin, save }) => {
    const { id: lessonId, revision } = await save(realPackage("Слушаю и повторяю"));
    const response = await fetch(url(origin, lessonId, revision));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const raw = await response.text();
    assert.ok(!raw.includes(SECRET), "nothing from the settings, diagnostics, planner notes or saved request leaves");
    assert.ok(!/base64|audioBuffer|fake-mp3|scriptText|sourceInputs|settings|diagnostics|validationMeta|study/i.test(raw), "no audio or private data fields");
    assert.ok(raw.length < 3000, `a lean answer, not a package (${raw.length} bytes)`);

    const body = JSON.parse(raw);
    assert.deepEqual(Object.keys(body).sort(), ["episode", "hasSync", "kind", "lessonId", "revision", "status", "sync", "title"]);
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

test("the verified display title is returned; a local scaffold cannot masquerade as a cloud episode", async () => {
  await withServer(async ({ origin, store, save }) => {
    const { id, revision } = await save(realPackage("Generated title", { validationMeta: { displayTitle: "Моё имя" } }));
    assert.equal((await (await fetch(url(origin, id, revision))).json()).title, "Моё имя");
    const scaffold = await store.saveLessonPackage(textOnlyPackage("Только текст"));
    assert.equal((await fetch(url(origin, scaffold.lessonId, revision))).status, 404);
    assert.equal((await (await fetch(`${origin}/api/library/episodes`)).json()).episodes.length, 1);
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

test("missing or changed cloud timing bytes fail verification rather than returning a partial package", async () => {
  await withServer(async ({ origin, save, cloud }) => {
    const { id, revision } = await save(realPackage("No timings"));
    const pkg = await cloud.remote.readCloudLibraryPackage(id.slice(6), revision);
    pkg.files.delete("sync.json");
    const response = await fetch(url(origin, id, revision));
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /SECRET-REQUEST|\"episode\"/);
  });
});

test("unknown and malformed cloud IDs are refused, and no transcript request can write", async () => {
  await withServer(async ({ origin, port, save }) => {
    const { id, revision } = await save(realPackage("Writes"));
    const missing = await fetch(url(origin, `cloud-${UNKNOWN_UUID}`, revision));
    assert.ok(missing.status >= 400);
    for (const badId of ["cloud-not-a-uuid", "cloud-..%2F..%2Fetc", "cloud-%E0%A4%A", "cloud-..%5C..%5Cwindows"]) {
      const bad = await rawGet(port, `/api/library/lessons/${badId}/transcript?rev=${revision}`, { Host: `127.0.0.1:${port}` });
      assert.ok(bad.status >= 400);
      assert.doesNotMatch(bad.body, /SECRET-REQUEST|\"episode\"|root:/);
    }
    const headers = await ownerHeaders(port);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const refused = await fetch(url(origin, id, revision), { method, headers, body: "{}" });
      assert.equal(refused.status, 409);
    }
    assert.equal((await fetch(url(origin, id, revision))).status, 200);
  });
});

test("only this computer's own page may read it: a foreign Host, Origin, site or a proxy is refused", async () => {
  await withServer(async ({ origin, port, save }) => {
    const { id: lessonId, revision } = await save(realPackage("Local"));
    const pathOf = `/api/library/lessons/${lessonId}/transcript?rev=${revision}`;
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
      assert.equal(body.code, "CLOUD_LIBRARY_FORBIDDEN");
      assert.ok(!refused.body.includes("Local"), "no text in a refusal");
    }
    // The page itself (same origin) is fine.
    const same = await rawGet(port, pathOf, { Host: `127.0.0.1:${port}`, Origin: origin, "Sec-Fetch-Site": "same-origin" });
    assert.equal(same.status, 200);
  });
});

test("the transcript view over an injected synthetic cloud makes no provider calls", async () => {
  await withServer(async ({ origin, save }) => {
    const { id: lessonId, revision } = await save(realPackage("Isolated"));
    const original = globalThis.fetch;
    const seen = [];
    // The server's own outgoing calls would go through the global fetch: there must be none.
    globalThis.fetch = (...args) => { seen.push(String(args[0])); return original(...args); };
    try {
      const response = await original(url(origin, lessonId, revision));
      assert.equal(response.status, 200);
    } finally {
      globalThis.fetch = original;
    }
    assert.deepEqual(seen, []);
    const source = fs.readFileSync(path.join(__dirname, "..", "..", "server", "generation", "transcriptView.js"), "utf8");
    assert.ok(!/supabase|azure|fetch\(|https?:\/\//i.test(source.replace(/\/\/.*$/gm, "")));
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Revisions: the audio a page loaded and the timings it reads must be the same stored version.
// ---------------------------------------------------------------------------------------------------------------

// Two versions of one episode: other sentences and other timings, the very same length of audio.
function versionOf(label, sentence, sync) {
  return realPackage("Одно занятие", {
    generationResult: { kind: "episode_v1_podcast_drill_real", formatVersion: "episode_v1", episode: {
      format: "podcast_drill", episode_type: "progressive_grammar_drill", title: "Одно занятие", topic: "t", language: "ja",
      sections: [{ id: "main", type: "progressive_sentences", steps: [
        { id: "line-1", role: "speaker_female_ja", interaction: "repeat", text: sentence, repeatCount: 1, pauseAfterMs: 4000 }
      ] }]
    } },
    sync,
    audioBuffer: Buffer.from(`${label}-audio-bytes`.padEnd(40, "."))
  });
}
const SYNC_A = { durationMs: 12000, instances: [{ instanceId: "a1", sourceStepId: "line-1", startMs: 0, speechEndMs: 2000, endMs: 6000 }] };
const SYNC_B = { durationMs: 12000, instances: [{ instanceId: "b1", sourceStepId: "line-1", startMs: 3000, speechEndMs: 5000, endMs: 9000 }] };

const getJson = async (target) => { const response = await fetch(target); return { status: response.status, body: await response.json().catch(() => null), response }; };
const getAudio = async (origin, id, query) => {
  const response = await fetch(`${origin}/api/library/lessons/${id}/audio${query || ""}`);
  return { status: response.status, revision: response.headers.get("x-episode-revision"), text: response.status === 200 ? await response.text() : null };
};
const catalogRevision = async (origin, id) => (await getJson(`${origin}/api/library/episodes`)).body.episodes.find((entry) => entry.id === id).audioRevision;

test("audio and text must use the active immutable revision; an old pin never answers with new content", async () => {
  await withServer(async ({ origin, store, save, cloud }) => {
    const { id, revision: revA } = await save(versionOf("A", "あめがふる", SYNC_A));
    assert.equal(await catalogRevision(origin, id), revA);
    assert.match((await getAudio(origin, id, `?rev=${revA}`)).text, /^A-audio/);
    assert.deepEqual((await getJson(url(origin, id, revA))).body.sync.instances.map(e => e.startMs), [0]);
    const { revision: revB } = await replaceCloudEpisode(cloud.remote, store, id, versionOf("B", "みずをください", SYNC_B));
    assert.notEqual(revB, revA);
    assert.equal(await catalogRevision(origin, id), revB);
    assert.equal((await getAudio(origin, id, `?rev=${revA}`)).status, 409);
    assert.equal((await getJson(url(origin, id, revA))).status, 409);
    const audio = await getAudio(origin, id, `?rev=${revB}`);
    assert.deepEqual([audio.status, audio.revision, audio.text.startsWith("B-audio")], [200, revB, true]);
    const text = (await getJson(url(origin, id, revB))).body;
    assert.equal(text.revision, revB);
    assert.match(text.episode.sections[0].steps[0].text, /みず/);
    assert.deepEqual(text.sync.instances.map(e => e.startMs), [3000]);
    assert.ok((await getAudio(origin, id)).status >= 400);
    assert.ok((await getJson(`${origin}/api/library/lessons/${id}/transcript`)).status >= 400);
  });
});

test("revision-pinned plain-text download, with no retired episode route redirect", async () => {
  await withServer(async ({ origin, save }) => {
    const { id, revision } = await save(versionOf("A", "あめがふる", SYNC_A));
    const download = await fetch(url(origin, id, revision) + "&download=txt");
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-type"), /^text\/plain; charset=utf-8/);
    assert.equal(download.headers.get("content-disposition"), `attachment; filename="episode-${id.slice(6)}.txt"`);
    assert.match(await download.text(), /あめがふる/);
    const retired = await fetch(`${origin}/episodes/${id}`, { redirect: "manual" });
    assert.equal(retired.status, 404);
    assert.equal(retired.headers.get("location"), null);
  });
});

test("restoring changes the active pin without rewriting old bytes or leaking a third revision", async () => {
  await withServer(async ({ origin, store, save, cloud }) => {
    const { id, revision: revA } = await save(versionOf("A", "あめがふる", SYNC_A));
    const { revision: revB } = await replaceCloudEpisode(cloud.remote, store, id, versionOf("B", "みずをください", SYNC_B));
    const { revision: revC } = await replaceCloudEpisode(cloud.remote, store, id, versionOf("C", "おちゃをください", SYNC_A));
    for (const revision of [revA, revB]) {
      assert.equal((await getAudio(origin, id, `?rev=${revision}`)).status, 409);
      assert.equal((await getJson(url(origin, id, revision))).status, 409);
    }
    assert.equal(await restoreCloudEpisode(cloud.service, cloud.remote, id), revB);
    assert.equal(await catalogRevision(origin, id), revB);
    assert.equal((await getAudio(origin, id, `?rev=${revB}`)).text.slice(0, 7), "B-audio");
    assert.equal((await getAudio(origin, id, `?rev=${revC}`)).status, 409);
    assert.equal((await getJson(url(origin, id, revC))).status, 409);
    assert.equal(await restoreCloudEpisode(cloud.service, cloud.remote, id), revC);
    assert.equal(await catalogRevision(origin, id), revC);
  });
});

test("malformed or unknown pins cannot select a file path or reveal private content", async () => {
  await withServer(async ({ origin, port, save }) => {
    const { id } = await save(versionOf("A", "あめがふる", SYNC_A));
    for (const bad of ["", "abc", "..", "..%2F..%2Fetc", "initial%00", "a".repeat(500), "f".repeat(64)]) {
      for (const route of ["audio", "transcript"]) {
        const refused = await rawGet(port, `/api/library/lessons/${id}/${route}?rev=${bad}`, { Host: `127.0.0.1:${port}` });
        assert.ok(refused.status >= 400);
        assert.doesNotMatch(refused.body, /root:|あめ|SECRET-REQUEST/);
      }
    }
  });
});

test("catalog includes only committed audio packages with verified revision pins", async () => {
  await withServer(async ({ origin, store, save }) => {
    const { id, revision } = await save(versionOf("A", "あめがふる", SYNC_A));
    await store.saveLessonPackage(textOnlyPackage("Только текст"));
    const list = (await getJson(`${origin}/api/library/episodes`)).body.episodes;
    assert.deepEqual(list.map(r => [r.id, r.audioRevision]), [[id, revision]]);
  });
});
