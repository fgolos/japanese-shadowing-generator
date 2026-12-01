"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { createAppServer } = require("../../server/index");
const { createLibraryStore, LIBRARY_ERROR_CODES } = require("../../server/generation/libraryStore");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createStudyContextStore } = require("../../server/studyContextStore");
const { getMinnaCatalog } = require("../../server/minnaCatalog");
const { buildStudyMetadata } = require("../../server/generation/studySelection");
const { toLibraryRecord, searchLibrary, parseLibrarySearchQuery } = require("../../server/generation/libraryEpisodeView");

// Real HTTP: the audio byte-stream endpoint (Range, HEAD, errors) and the study-ready
// distinction in the lean library records. Fake MP3 bytes are enough here: this checks the
// transport, not that any particular device can decode the audio.

const catalog = getMinnaCatalog();
const AUDIO = Buffer.from(Array.from({ length: 1000 }, (_, index) => index % 251));
const UNKNOWN_UUID = "99999999-9999-4999-8999-999999999999";

function pkg({ title, speech, generation, kind = "real", study }) {
  return {
    storageKind: kind === "real" ? "episode_real_package" : "episode_scaffold_preview",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: {
      kind: "episode_v1", formatVersion: "episode_v1",
      episode: { format: "podcast_drill", episode_type: "active_production_drill", title, topic: title, language: "ja", sections: [{ id: "s", type: "setup", steps: [{ id: "a", role: "narrator_en", text: "x", repeatCount: 1, pauseAfterMs: 0 }] }] }
    },
    settings: {},
    diagnostics: { generationMode: generation, speechMode: speech },
    validationMeta: { requestedTopic: title, calculatedEstimatedDurationSec: 60 },
    requestId: `req-${title}`,
    ...(kind === "real"
      ? { sync: { sampleRate: 8000, durationMs: 1000, instances: [{ sourceStepId: "a", startMs: 0, speechEndMs: 900, endMs: 60000 }] }, scriptText: "x", audioBuffer: AUDIO }
      : {}),
    ...(study ? { study } : {})
  };
}

const study = buildStudyMetadata({ studySelection: { lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-temo"] } }, catalog);

async function withServer(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "library-audio-"));
  const store = createLibraryStore({ libraryRoot: path.join(base, "library") });
  const server = createAppServer({
    env: { ...process.env, EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" },
    artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    libraryStore: store,
    studyContextStore: createStudyContextStore({ filePath: path.join(base, "study-context.json") })
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ origin, store, base });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
}

test("restarted desktop refuses local mutations of a cloud-owned lesson even with cloud disabled", async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "cloud-owned-route-"));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const libraryRoot = path.join(root, "library");
  const first = createLibraryStore({ libraryRoot });
  const input = pkg({ title: "Synthetic owned lesson", speech: "mock", generation: "mock" });
  const { lessonId } = await first.saveLessonPackage(input, { cloudLibraryOwned: true });
  const local = await first.saveLessonPackage(input);
  const restarted = createLibraryStore({ libraryRoot });
  const server = createAppServer({
    env: { CLOUD_LIBRARY_ENABLED: "0", ARTIFACT_ROOT: path.join(root, "artifacts"),
      STUDY_CONTEXT_PATH: path.join(root, "study.json"), PUBLICATION_ROOT: path.join(root, "publication") },
    libraryStore: restarted
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}/api/library/lessons/`;
  for (const [method, suffix] of [["PATCH", ""], ["POST", "/restore-previous"], ["DELETE", ""]]) {
    const result = await fetch(endpoint + lessonId + suffix, {
      method, headers: { "Content-Type": "application/json" },
      ...(method === "PATCH" ? { body: JSON.stringify({ isFavorite: true }) } : {})
    });
    assert.equal(result.status, 409, method);
    assert.deepEqual((await result.json()).errorCodes, ["LIBRARY_CLOUD_OWNED"]);
  }
  await assert.rejects(restarted.replaceLessonPackage(lessonId, input), { code: "LIBRARY_CLOUD_OWNED" });
  assert.deepEqual((await restarted.readLesson(lessonId)).audioBuffer, AUDIO);
  assert.equal((await fetch(endpoint + local.lessonId, { method: "DELETE" })).status, 200);
});

test("the audio endpoint streams the saved MP3 with the right headers, and HEAD sends none of the body", async () => {
  await withServer(async ({ origin, store }) => {
    const { lessonId } = await store.saveLessonPackage(pkg({ title: "Real", speech: "azure", generation: "real", study }));

    const full = await fetch(`${origin}/api/library/lessons/${lessonId}/audio`);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("content-type"), "audio/mpeg");
    assert.equal(full.headers.get("accept-ranges"), "bytes");
    assert.equal(full.headers.get("content-length"), String(AUDIO.length));
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), AUDIO);

    const head = await fetch(`${origin}/api/library/lessons/${lessonId}/audio`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), String(AUDIO.length));
    assert.equal((await head.arrayBuffer()).byteLength, 0);
  });
});

test("byte ranges: 206 with Content-Range for a start-end, open-ended and suffix range; 416 when unsatisfiable or malformed", async () => {
  await withServer(async ({ origin, store }) => {
    const { lessonId } = await store.saveLessonPackage(pkg({ title: "Real", speech: "azure", generation: "real" }));
    const url = `${origin}/api/library/lessons/${lessonId}/audio`;
    const ranged = async (range, method) => fetch(url, { method: method || "GET", headers: { Range: range } });

    const first = await ranged("bytes=0-99");
    assert.equal(first.status, 206);
    assert.equal(first.headers.get("content-range"), `bytes 0-99/${AUDIO.length}`);
    assert.equal(first.headers.get("content-length"), "100");
    assert.deepEqual(Buffer.from(await first.arrayBuffer()), AUDIO.subarray(0, 100));

    const open = await ranged("bytes=900-");
    assert.equal(open.status, 206);
    assert.deepEqual(Buffer.from(await open.arrayBuffer()), AUDIO.subarray(900));

    const suffix = await ranged("bytes=-10");
    assert.equal(suffix.status, 206);
    assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), AUDIO.subarray(990));

    const head = await ranged("bytes=10-19", "HEAD");
    assert.equal(head.status, 206);
    assert.equal(head.headers.get("content-length"), "10");
    assert.equal((await head.arrayBuffer()).byteLength, 0);

    const clamped = await ranged("bytes=900-5000");
    assert.equal(clamped.status, 206, "an end past the file means: to the end");
    assert.equal(clamped.headers.get("content-range"), `bytes 900-999/${AUDIO.length}`);
    assert.deepEqual(Buffer.from(await clamped.arrayBuffer()), AUDIO.subarray(900));
    const chunked = await ranged("bytes=0-65535");
    assert.equal(chunked.status, 206);
    assert.equal(chunked.headers.get("content-length"), String(AUDIO.length));

    for (const bad of ["bytes=5000-", "bytes=5000-6000", "bytes=500-100", "bytes=abc", "items=0-1", "bytes=-0"]) {
      const response = await ranged(bad);
      assert.equal(response.status, 416, bad);
      assert.equal(response.headers.get("content-range"), `bytes */${AUDIO.length}`);
    }
  });
});

test("only a valid episode id is accepted: bad ids are 400, unknown ids and episodes without audio are 404, no path leaks", async () => {
  await withServer(async ({ origin, store, base }) => {
    const scaffold = await store.saveLessonPackage(pkg({ title: "Text", speech: "mock", generation: "mock", kind: "scaffold" }));

    for (const id of ["not-a-uuid", "..%2F..%2Findex.json", "11111111-1111-1111-1111-111111111111%2F..", "%E0%A4%A"]) {
      const response = await fetch(`${origin}/api/library/lessons/${id}/audio`);
      assert.equal(response.status, 400, id);
      assert.doesNotMatch(await response.text(), /[A-Za-z]:\\|[\\/]runtime|[\\/]library[\\/]|audio\.mp3/i, "no filesystem path in the error");
    }
    assert.equal((await fetch(`${origin}/api/library/lessons/${UNKNOWN_UUID}/audio`)).status, 404);
    const noAudio = await fetch(`${origin}/api/library/lessons/${scaffold.lessonId}/audio`);
    assert.equal(noAudio.status, 404);
    assert.deepEqual((await noAudio.json()).errorCodes, ["LIBRARY_AUDIO_NOT_FOUND"]);
    assert.equal((await fetch(`${origin}/api/library/lessons/${scaffold.lessonId}/audio`, { method: "POST" })).status === 200, false);
    assert.ok(fs.existsSync(path.join(base, "library")));
  });
});

test("after regeneration the endpoint serves the NEW version, and an empty library has nothing to stream", async () => {
  await withServer(async ({ origin, store }) => {
    assert.equal((await fetch(`${origin}/api/library/lessons/${UNKNOWN_UUID}/audio`)).status, 404);
    const { lessonId } = await store.saveLessonPackage(pkg({ title: "First", speech: "azure", generation: "real" }));
    const replacement = Buffer.from("second-version-bytes");
    await store.replaceLessonPackage(lessonId, { ...pkg({ title: "Second", speech: "azure", generation: "real" }), audioBuffer: replacement });
    const response = await fetch(`${origin}/api/library/lessons/${lessonId}/audio`);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), replacement);
  });
});

test("the store reports the audio file and size, and refuses ids that are not UUIDs", async () => {
  await withServer(async ({ store }) => {
    const { lessonId } = await store.saveLessonPackage(pkg({ title: "Real", speech: "azure", generation: "real" }));
    const info = await store.getLessonAudioFile(lessonId);
    assert.equal(info.byteLength, AUDIO.length);
    assert.ok(fs.existsSync(info.filePath));
    await assert.rejects(() => store.getLessonAudioFile("../x"), (error) => error.code === LIBRARY_ERROR_CODES.INVALID_LESSON_ID);
    await assert.rejects(() => store.getLessonAudioFile(UNKNOWN_UUID), (error) => error.code === LIBRARY_ERROR_CODES.LESSON_NOT_FOUND);
  });
});

test("playable only means an MP3 exists: study-ready needs real speech AND a non-mock generation", async () => {
  await withServer(async ({ store }) => {
    const save = (title, speech, generation, kind) => store.saveLessonPackage(pkg({ title, speech, generation, kind, study }));
    await save("RealAzure", "azure", "real");
    await save("RealSpeechMockContent", "azure", "mock");
    await save("MockSpeech", "mock", "real");
    await save("MockEverything", "mock", "mock");
    await save("TextOnly", "mock", "mock", "scaffold");
    const records = Object.fromEntries((await store.listLessons()).map(toLibraryRecord).map((record) => [record.title, record]));

    assert.deepEqual([records.RealAzure.playable, records.RealAzure.audioKind, records.RealAzure.studyReady], [true, "real_speech", true]);
    for (const title of ["RealSpeechMockContent", "MockSpeech", "MockEverything"]) {
      assert.deepEqual([records[title].playable, records[title].audioKind, records[title].studyReady], [true, "test_audio", false], title);
    }
    assert.deepEqual([records.TextOnly.playable, records.TextOnly.audioKind, records.TextOnly.studyReady], [false, "none", false]);
  });
});

test("the ready=true search keeps only study-ready episodes, for lists and for topic matches", async () => {
  await withServer(async ({ origin, store }) => {
    await store.saveLessonPackage(pkg({ title: "RealAzure", speech: "azure", generation: "real", study }));
    await store.saveLessonPackage(pkg({ title: "MockTone", speech: "mock", generation: "mock", study }));
    const get = async (query) => (await fetch(`${origin}/api/library/episodes?${query}`)).json();

    assert.deepEqual((await get("")).episodes.map((record) => record.title).sort(), ["MockTone", "RealAzure"]);
    assert.deepEqual((await get("ready=true")).episodes.map((record) => record.title), ["RealAzure"]);
    const topics = "topics=mn-25-tara,mn-25-temo";
    assert.deepEqual((await get(topics)).exact.map((match) => match.episode.title).sort(), ["MockTone", "RealAzure"]);
    assert.deepEqual((await get(`${topics}&ready=true`)).exact.map((match) => match.episode.title), ["RealAzure"]);
  });
});

test("a favourite can be set through the existing API and shows in the lean record", async () => {
  await withServer(async ({ origin, store }) => {
    const { lessonId } = await store.saveLessonPackage(pkg({ title: "Real", speech: "azure", generation: "real" }));
    const patched = await fetch(`${origin}/api/library/lessons/${lessonId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ isFavorite: true })
    });
    assert.equal(patched.status, 200);
    assert.equal((await (await fetch(`${origin}/api/library/episodes`)).json()).episodes[0].isFavorite, true);
  });
});

test("search params accept ready and reject nothing new", () => {
  const parsed = parseLibrarySearchQuery(new URLSearchParams("ready=true&topics=mn-25-tara"), catalog);
  assert.equal(parsed.params.studyReadyOnly, true);
  assert.equal(parseLibrarySearchQuery(new URLSearchParams(""), catalog).params.studyReadyOnly, false);
  assert.deepEqual(searchLibrary([], parsed.params, catalog).exact, []);
});
