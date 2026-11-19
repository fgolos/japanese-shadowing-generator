const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  startMockEpisodeServer,
  requestJson,
  snapshotDirectory
} = require("./support/mockEpisodeServer");

// HTTP-level coverage for regenerating an episode in place and restoring its
// previous version. Everything runs through the real server with mock planner,
// mock generation, and mock speech; no paid call is made.

function imageOf(mimeType, bytes) {
  return { mimeType, dataUrl: `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}` };
}

const PNG = imageOf("image/png", [0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8]);
const JPEG = imageOf("image/jpeg", [0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6]);

const ORIGINAL_REQUEST = {
  input: { text: "買い物の練習 MARKER-ORIGINAL", images: [PNG] },
  practiceFormat: "auto",
  practiceLength: "short"
};
const REGENERATED_REQUEST = {
  input: { text: "買い物と値段の練習 MARKER-REGENERATED", images: [JPEG, PNG] },
  practiceFormat: "progressive_sentence_drill",
  practiceLength: "normal"
};

const context = {
  baseDir: null,
  server: null,
  failNextStaging: false,
  lessonId: null,
  original: { playback: null, entry: null }
};

function startServer() {
  return startMockEpisodeServer(context.baseDir, {
    libraryStoreOptions: {
      onVersionStaged: async () => {
        if (context.failNextStaging) {
          context.failNextStaging = false;
          throw new Error("simulated disk failure while saving the regenerated version");
        }
      }
    }
  });
}

async function restartServer() {
  await context.server.close();
  context.server = await startServer();
}

function lessonRoute(suffix) {
  return `/api/library/lessons/${context.lessonId}${suffix || ""}`;
}

async function readPlayback() {
  const response = await requestJson(context.server.baseUrl, "GET", lessonRoute());
  assert.equal(response.status, 200, response.text);
  return response.payload;
}

async function readListing() {
  const response = await requestJson(context.server.baseUrl, "GET", "/api/library/lessons");
  assert.equal(response.status, 200, response.text);
  return response.payload.lessons;
}

async function readSourceInputs() {
  const response = await requestJson(context.server.baseUrl, "GET", lessonRoute("/source-inputs"));
  assert.equal(response.status, 200, response.text);
  return response.payload.sourceInputs;
}

// What identifies one generated version of the episode's content.
function contentOf(playback) {
  return {
    requestId: playback.metadata.generationRequestId,
    episodeType: playback.generationResult.episode.episode_type,
    scriptText: playback.scriptText,
    audioBase64: playback.audio.base64,
    sync: playback.sync
  };
}

test.before(async () => {
  context.baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), "episode-regeneration-api-"));
  context.server = await startServer();

  const generated = await requestJson(context.server.baseUrl, "POST", "/api/generate-episode", ORIGINAL_REQUEST);
  assert.equal(generated.status, 200, generated.text);
  assert.equal(generated.payload.previousVersionAvailable, false);
  context.lessonId = generated.payload.lessonId;

  // Give the episode an identity worth preserving.
  const renamed = await requestJson(context.server.baseUrl, "PATCH", lessonRoute(), {
    displayName: "My shopping practice",
    isFavorite: true
  });
  assert.equal(renamed.status, 200, renamed.text);

  context.original.playback = await readPlayback();
  context.original.entry = (await readListing()).find((lesson) => lesson.lessonId === context.lessonId);
});

test.after(async () => {
  if (context.server) {
    await context.server.close();
  }
  if (context.baseDir) {
    await fsp.rm(context.baseDir, { recursive: true, force: true });
  }
});

test("a new episode has no previous version to restore", async () => {
  assert.equal(context.original.playback.previousVersionAvailable, false);
  assert.equal(context.original.playback.customDisplayName, "My shopping practice");

  const restore = await requestJson(context.server.baseUrl, "POST", lessonRoute("/restore-previous"));
  assert.equal(restore.status, 404);
  assert.deepEqual(restore.payload.errorCodes, ["LIBRARY_PREVIOUS_VERSION_NOT_FOUND"]);
});

test("regenerating an unknown or invalid episode fails before anything is generated", async () => {
  const callsBefore = context.server.planner.callCount;

  const missing = await requestJson(
    context.server.baseUrl,
    "POST",
    "/api/library/lessons/00000000-0000-4000-8000-000000000000/regenerate",
    REGENERATED_REQUEST
  );
  assert.equal(missing.status, 404);
  assert.deepEqual(missing.payload.errorCodes, ["LIBRARY_LESSON_NOT_FOUND"]);

  const invalid = await requestJson(
    context.server.baseUrl,
    "POST",
    "/api/library/lessons/not-a-uuid/regenerate",
    REGENERATED_REQUEST
  );
  assert.equal(invalid.status, 400);
  assert.deepEqual(invalid.payload.errorCodes, ["LIBRARY_INVALID_LESSON_ID"]);

  assert.equal(context.server.planner.callCount, callsBefore, "no generation may start for an episode that cannot receive it");
});

test("a failed generation leaves the episode unchanged and playable", async () => {
  const lessonDir = path.join(context.server.libraryRoot, context.lessonId);
  const filesBefore = await snapshotDirectory(lessonDir);

  context.server.planner.failNextCall = true;
  const failed = await requestJson(context.server.baseUrl, "POST", lessonRoute("/regenerate"), REGENERATED_REQUEST);

  assert.notEqual(failed.status, 200);
  assert.equal(failed.payload.status, "error");
  assert.equal(failed.text.includes("MARKER-REGENERATED"), false);
  assert.deepEqual(await snapshotDirectory(lessonDir), filesBefore);
  assert.deepEqual(contentOf(await readPlayback()), contentOf(context.original.playback));
  assert.deepEqual((await readSourceInputs()).input, ORIGINAL_REQUEST.input);
});

test("a failed save of the regenerated version is reported and leaves the episode unchanged and playable", async () => {
  const lessonDir = path.join(context.server.libraryRoot, context.lessonId);
  const filesBefore = await snapshotDirectory(lessonDir);
  const entryBefore = (await readListing()).find((lesson) => lesson.lessonId === context.lessonId);

  context.failNextStaging = true;
  const failed = await requestJson(context.server.baseUrl, "POST", lessonRoute("/regenerate"), REGENERATED_REQUEST);

  // Unlike a new episode, there is no playable result to fall back on: the
  // request fails so the caller keeps the edited inputs and can retry.
  assert.equal(failed.status, 500, failed.text);
  assert.equal(failed.payload.status, "error");
  assert.equal(failed.payload.retryable, true);
  assert.deepEqual(failed.payload.errorCodes, ["LIBRARY_LESSON_REPLACE_FAILED"]);
  assert.equal(Object.prototype.hasOwnProperty.call(failed.payload, "lessonId"), false);
  assert.equal(failed.text.includes("MARKER-REGENERATED"), false);

  assert.deepEqual(await snapshotDirectory(lessonDir), filesBefore);
  const playback = await readPlayback();
  assert.deepEqual(contentOf(playback), contentOf(context.original.playback));
  assert.equal(playback.previousVersionAvailable, false);
  assert.deepEqual(
    (await readListing()).find((lesson) => lesson.lessonId === context.lessonId),
    entryBefore
  );
});

test("regenerating replaces the content under the same ID and keeps name, favorite, and creation date", async () => {
  const listingBefore = await readListing();

  const regenerated = await requestJson(
    context.server.baseUrl,
    "POST",
    lessonRoute("/regenerate"),
    REGENERATED_REQUEST
  );
  assert.equal(regenerated.status, 200, regenerated.text);
  assert.equal(regenerated.payload.status, "ok");
  assert.equal(regenerated.payload.lessonId, context.lessonId, "the episode keeps its ID, and so its URL");
  assert.equal(regenerated.payload.previousVersionAvailable, true);
  assert.equal(regenerated.payload.sourceInputsAvailable, true);
  assert.equal(regenerated.payload.customDisplayName, "My shopping practice");
  assert.equal(regenerated.text.includes("MARKER-REGENERATED"), false, "the response must not echo the inputs");

  await restartServer();

  const listingAfter = await readListing();
  assert.equal(listingAfter.length, listingBefore.length, "no duplicate library entry");
  const entry = listingAfter.find((lesson) => lesson.lessonId === context.lessonId);
  assert.equal(entry.displayName, "My shopping practice");
  assert.equal(entry.isFavorite, true);
  assert.equal(entry.createdAt, context.original.entry.createdAt);
  assert.equal(entry.canonicalEpisodeType, "progressive_grammar_drill");
  assert.notEqual(entry.generationRequestId, context.original.entry.generationRequestId);

  const playback = await readPlayback();
  assert.equal(playback.lessonId, context.lessonId);
  assert.equal(playback.previousVersionAvailable, true);
  assert.equal(playback.customDisplayName, "My shopping practice");
  assert.notEqual(contentOf(playback).requestId, contentOf(context.original.playback).requestId);
  assert.equal(contentOf(playback).episodeType, "progressive_grammar_drill");
  assert.ok(playback.audio.base64, "the regenerated episode must be playable");
  assert.ok(playback.sync.instances.length > 0);

  // The saved inputs were replaced together with the content.
  const source = await readSourceInputs();
  assert.deepEqual(source.input, REGENERATED_REQUEST.input);
  assert.equal(source.practiceFormat, "progressive_sentence_drill");
  assert.equal(source.practiceLength, "normal");
});

test("restoring after a restart returns the previous content and inputs without generating anything", async () => {
  const regeneratedPlayback = await readPlayback();
  const callsBefore = context.server.planner.callCount;
  const listingBefore = await readListing();

  const restored = await requestJson(context.server.baseUrl, "POST", lessonRoute("/restore-previous"));
  assert.equal(restored.status, 200, restored.text);
  assert.deepEqual(restored.payload, {
    status: "ok",
    lessonId: context.lessonId,
    sourceInputsAvailable: true,
    previousVersionAvailable: true
  });
  assert.equal(context.server.planner.callCount, callsBefore, "restore must not plan or generate");

  await restartServer();

  const playback = await readPlayback();
  assert.deepEqual(contentOf(playback), contentOf(context.original.playback), "the original content is back, byte for byte");
  assert.equal(playback.customDisplayName, "My shopping practice");
  assert.equal(playback.previousVersionAvailable, true);

  const source = await readSourceInputs();
  assert.deepEqual(source.input, ORIGINAL_REQUEST.input);
  assert.equal(source.practiceFormat, "auto");
  assert.equal(source.practiceLength, "short");

  const listingAfter = await readListing();
  assert.equal(listingAfter.length, listingBefore.length);
  const entry = listingAfter.find((lesson) => lesson.lessonId === context.lessonId);
  assert.equal(entry.generationRequestId, context.original.entry.generationRequestId);
  assert.equal(entry.canonicalEpisodeType, context.original.entry.canonicalEpisodeType);
  assert.equal(entry.displayName, "My shopping practice");
  assert.equal(entry.isFavorite, true);
  assert.equal(entry.createdAt, context.original.entry.createdAt);

  // The version that was left is retained, so restoring again switches back.
  const restoredAgain = await requestJson(context.server.baseUrl, "POST", lessonRoute("/restore-previous"));
  assert.equal(restoredAgain.status, 200, restoredAgain.text);
  assert.deepEqual(contentOf(await readPlayback()), contentOf(regeneratedPlayback));
  assert.deepEqual((await readSourceInputs()).input, REGENERATED_REQUEST.input);
  assert.equal(context.server.planner.callCount, 0, "the restarted server never generated anything");
});

test("the streaming route regenerates in place too", async () => {
  const response = await fetch(`${context.server.baseUrl}${lessonRoute("/regenerate")}?streamProgress=1`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(ORIGINAL_REQUEST)
  });
  assert.equal(response.status, 200);
  const events = (await response.text()).split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const result = events.find((event) => event.type === "result").payload;

  assert.ok(events.some((event) => event.type === "milestone"), "progress milestones are streamed");
  assert.equal(result.status, "ok");
  assert.equal(result.lessonId, context.lessonId);
  assert.equal(result.previousVersionAvailable, true);
  assert.equal((await readListing()).filter((lesson) => lesson.lessonId === context.lessonId).length, 1);
});

test("deleting a regenerated episode removes its retained version and all saved inputs", async () => {
  const lessonDir = path.join(context.server.libraryRoot, context.lessonId);
  assert.equal((await fsp.readdir(path.join(lessonDir, "versions"))).length, 2);

  const deleted = await requestJson(context.server.baseUrl, "DELETE", lessonRoute());
  assert.equal(deleted.status, 200, deleted.text);

  assert.equal(fs.existsSync(lessonDir), false);
  for (const relativePath of Object.keys(await snapshotDirectory(context.server.libraryRoot))) {
    const content = await fsp.readFile(path.join(context.server.libraryRoot, relativePath), "utf8");
    assert.equal(content.includes("MARKER-"), false, `${relativePath} still holds deleted source text`);
  }
  assert.equal((await requestJson(context.server.baseUrl, "GET", lessonRoute())).status, 404);
  assert.equal((await requestJson(context.server.baseUrl, "POST", lessonRoute("/restore-previous"))).status, 404);
});
