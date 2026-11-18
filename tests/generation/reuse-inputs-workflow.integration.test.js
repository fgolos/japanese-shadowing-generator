const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");

const {
  startMockEpisodeServer,
  requestJson,
  snapshotDirectory
} = require("./support/mockEpisodeServer");

// End-to-end workflow: the real page (index.html + scripts) in jsdom, talking to
// the real server over HTTP with mock planner, mock generation, and mock speech.
//
//   open a saved episode -> Reuse inputs -> edit the prefilled form
//     -> Generate as new (first attempt fails, retry succeeds)

const PROTOTYPE_ROOT = path.join(__dirname, "..", "..", "prototype");

function imageOf(mimeType, bytes) {
  return { mimeType, dataUrl: `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}` };
}

const PNG = imageOf("image/png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = imageOf("image/jpeg", [0xff, 0xd8, 0xff, 0xe0, 5, 6, 7, 8]);
const WEBP = imageOf("image/webp", [0x52, 0x49, 0x46, 0x46, 9, 9, 9, 9, 0x57, 0x45, 0x42, 0x50]);

const ORIGINAL_TEXT = "Practice ～といい for expressing hopes.\n買い物";
const EDITED_TEXT = "Practice ～といい for expressing hopes.\n買い物\n値段 (added while editing)";

const context = { baseDir: null, server: null, originalId: null, originalSelectedFormat: null };

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(description, predicate, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 20000);
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await delay(20);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

// Load the real page and scripts into jsdom, routing its fetch calls to the server.
function openApp(baseUrl, pathname) {
  const requests = [];
  const pageErrors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => {
    // jsdom has no media playback; the page's audio element calls are expected.
    if (!/Not implemented/i.test(String(error && error.message))) {
      pageErrors.push(error);
    }
  });

  const dom = new JSDOM(fs.readFileSync(path.join(PROTOTYPE_ROOT, "index.html"), "utf8"), {
    url: `http://localhost${pathname}`,
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole
  });
  const { window } = dom;

  window.fetch = (resource, init) => {
    const record = {
      method: String((init && init.method) || "GET").toUpperCase(),
      route: String(resource),
      body: init && typeof init.body === "string" ? JSON.parse(init.body) : null,
      settled: false
    };
    requests.push(record);
    return fetch(baseUrl + record.route, init).finally(() => {
      record.settled = true;
    });
  };
  window.TextEncoder = TextEncoder;
  window.TextDecoder = TextDecoder;
  window.HTMLMediaElement.prototype.load = function () {};
  window.HTMLMediaElement.prototype.pause = function () {};
  window.HTMLMediaElement.prototype.play = function () {
    return Promise.resolve();
  };

  for (const script of ["sync.js", "lesson-view-model.js", "app.js"]) {
    window.eval(fs.readFileSync(path.join(PROTOTYPE_ROOT, "scripts", script), "utf8"));
  }

  const byId = (id) => {
    const element = window.document.getElementById(id);
    assert.ok(element, `expected #${id} in the page`);
    return element;
  };

  return {
    window,
    requests,
    pageErrors,
    byId,
    setValue(id, value, eventType) {
      const element = byId(id);
      element.value = value;
      element.dispatchEvent(new window.Event(eventType, { bubbles: true }));
    },
    async networkIdle() {
      await waitFor("page requests to settle", () => requests.every((request) => request.settled));
    },
    sourceInputRequests() {
      return requests.filter((request) => request.route.endsWith("/source-inputs"));
    },
    close() {
      window.close();
    }
  };
}

async function openSavedEpisode(lessonId) {
  const app = openApp(context.server.baseUrl, `/episodes/${lessonId}`);
  await waitFor("the saved episode to open", () => !app.byId("playView").hidden
    && app.byId("transcriptList").childElementCount > 0);
  await app.networkIdle();
  return app;
}

async function readIndexEntry(lessonId) {
  const index = JSON.parse(await fsp.readFile(path.join(context.server.libraryRoot, "index.json"), "utf8"));
  return index.lessons.find((entry) => entry.lessonId === lessonId);
}

// Save a copy of the original generated package directly through the store, with
// or without source inputs, so UI cases need no extra generation.
async function saveCopyOfOriginal(overrides) {
  const { libraryStore } = context.server;
  const record = await libraryStore.readLesson(context.originalId);
  const saved = await libraryStore.saveLessonPackage({
    storageKind: record.storageKind,
    formatVersion: record.formatVersion,
    episodeType: record.episodeType,
    generationResult: record.generationResult,
    sync: record.sync,
    scriptText: record.scriptText,
    audioBuffer: record.audioBuffer,
    settings: record.settings,
    diagnostics: record.diagnostics,
    validationMeta: record.validationMeta,
    requestId: "copy-of-original",
    ...overrides
  });
  return saved.lessonId;
}

test.before(async () => {
  context.baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), "reuse-inputs-workflow-"));

  const firstRun = await startMockEpisodeServer(context.baseDir);
  try {
    const generation = await requestJson(firstRun.baseUrl, "POST", "/api/generate-episode", {
      input: { text: ORIGINAL_TEXT, images: [PNG] },
      practiceFormat: "auto",
      practiceLength: "short"
    });
    assert.equal(generation.status, 200, generation.text);
    context.originalId = generation.payload.lessonId;
    context.originalSelectedFormat = generation.payload.validationMeta.selectedPracticeFormat;
  } finally {
    await firstRun.close();
  }

  // The saved episode is opened by a restarted server.
  context.server = await startMockEpisodeServer(context.baseDir);
});

test.after(async () => {
  if (context.server) {
    await context.server.close();
  }
  if (context.baseDir) {
    await fsp.rm(context.baseDir, { recursive: true, force: true });
  }
});

test("reuse inputs, edit, fail, retry, and generate as new without changing the original", async () => {
  const { libraryRoot, planner } = context.server;
  const originalId = context.originalId;
  const app = await openSavedEpisode(originalId);

  try {
    // Opening and playing the episode never fetched its source inputs.
    assert.deepEqual(app.sourceInputRequests(), []);
    assert.equal(app.byId("episodeReuseInputsBtn").classList.contains("is-unavailable"), false);
    assert.equal(app.byId("playerWrap").hidden, false);

    const originalFiles = await snapshotDirectory(path.join(libraryRoot, originalId));
    const originalIndexEntry = await readIndexEntry(originalId);
    const requestCountBeforeReuse = app.requests.length;

    // --- Reuse inputs: the existing create form opens prefilled ---
    app.byId("episodeReuseInputsBtn").click();
    await waitFor("the create form to open", () => !app.byId("generateView").hidden);

    assert.equal(app.window.location.pathname, "/create");
    assert.equal(app.sourceInputRequests().length, 1);
    assert.equal(app.byId("universalTextInput").value, ORIGINAL_TEXT);
    assert.equal(app.byId("universalImagePreview").hidden, false);
    assert.equal(app.byId("universalImagePreview").getAttribute("src"), PNG.dataUrl);
    // Auto is restored as Auto even though the planner resolved it to a format.
    assert.notEqual(context.originalSelectedFormat, "auto");
    assert.equal(app.byId("practiceFormatSelect").value, "auto");
    assert.equal(app.byId("practiceLengthSelect").value, "short");
    assert.equal(app.byId("reuseInputsNotice").hidden, false);
    assert.match(app.byId("reuseInputsSummary").textContent, /leaves the original unchanged/);
    assert.equal(app.byId("reuseInputsLimitations").hidden, true);
    assert.equal(app.byId("generateBtn").textContent, "Generate as new");
    assert.equal(app.byId("generateBtn").disabled, false);

    // --- Edit the prefilled form ---
    app.setValue("universalTextInput", EDITED_TEXT, "input");
    app.setValue("practiceLengthSelect", "normal", "change");

    // --- Generate as new: first attempt fails and the edits stay put ---
    planner.failNextCall = true;
    app.byId("generateBtn").click();
    await waitFor("the generation failure to be shown", () => !app.byId("errorPanel").hidden);
    await waitFor("the form to become usable again", () => !app.byId("generateBtn").disabled);

    assert.equal(app.window.location.pathname, "/create");
    assert.equal(app.byId("generateView").hidden, false);
    assert.equal(app.byId("universalTextInput").value, EDITED_TEXT);
    assert.equal(app.byId("universalImagePreview").getAttribute("src"), PNG.dataUrl);
    assert.equal(app.byId("practiceFormatSelect").value, "auto");
    assert.equal(app.byId("practiceLengthSelect").value, "normal");
    assert.equal(app.byId("reuseInputsNotice").hidden, false);
    assert.equal(app.byId("generateBtn").textContent, "Generate as new");
    await app.networkIdle();
    assert.deepEqual(
      (await fsp.readdir(libraryRoot)).filter((name) => name !== "index.json"),
      [originalId],
      "a failed generation must not add an episode"
    );

    // --- Retry with the same edits succeeds and opens a NEW episode ---
    app.byId("generateBtn").click();
    await waitFor("the new episode to open", () => /^\/episodes\/[^/]+$/.test(app.window.location.pathname)
      && !app.byId("playView").hidden);
    await app.networkIdle();

    const newId = decodeURIComponent(app.window.location.pathname.split("/").pop());
    assert.notEqual(newId, originalId);

    const generateRequests = app.requests.filter((request) => request.route.startsWith("/api/generate-episode"));
    assert.equal(generateRequests.length, 2);
    for (const request of generateRequests) {
      assert.deepEqual(request.body, {
        input: { text: EDITED_TEXT, images: [PNG] },
        practiceFormat: "auto",
        practiceLength: "normal"
      });
    }

    // --- The original episode is unchanged; the page only ever read it ---
    assert.deepEqual(await snapshotDirectory(path.join(libraryRoot, originalId)), originalFiles);
    assert.deepEqual(await readIndexEntry(originalId), originalIndexEntry);
    const requestsTouchingOriginal = app.requests
      .slice(requestCountBeforeReuse)
      .filter((request) => request.route.includes(originalId));
    assert.deepEqual(
      requestsTouchingOriginal.map((request) => `${request.method} ${request.route}`),
      [`GET /api/library/lessons/${originalId}/source-inputs`]
    );

    const listing = await requestJson(context.server.baseUrl, "GET", "/api/library/lessons");
    assert.deepEqual(listing.payload.lessons.map((lesson) => lesson.lessonId).sort(), [originalId, newId].sort());

    const originalSource = await context.server.libraryStore.readLessonSourceInputs(originalId);
    assert.equal(originalSource.input.text, ORIGINAL_TEXT);
    assert.equal(originalSource.practiceLength, "short");

    const newSource = await context.server.libraryStore.readLessonSourceInputs(newId);
    assert.deepEqual(newSource.input, { text: EDITED_TEXT, images: [PNG] });
    assert.equal(newSource.practiceFormat, "auto");
    assert.equal(newSource.practiceLength, "normal");

    // The new episode offers its own saved inputs for reuse.
    assert.equal(app.byId("episodeReuseInputsBtn").classList.contains("is-unavailable"), false);
    assert.deepEqual(app.pageErrors, []);
  } finally {
    app.close();
  }
});

test("an episode without saved inputs still plays and explains why reuse is unavailable", async () => {
  const legacyId = await saveCopyOfOriginal();
  const app = await openSavedEpisode(legacyId);

  try {
    assert.equal(app.byId("playerWrap").hidden, false, "the player must be shown");
    assert.match(app.byId("lessonAudio").getAttribute("src"), /^data:audio\/mpeg;base64,/);
    assert.ok(app.byId("transcriptList").childElementCount > 0, "the transcript must be shown");

    const reuseButton = app.byId("episodeReuseInputsBtn");
    assert.equal(reuseButton.classList.contains("is-unavailable"), true);
    assert.equal(reuseButton.getAttribute("aria-disabled"), "true");
    assert.equal(app.byId("episodeActionStatus").hidden, true);

    reuseButton.click();
    await delay(50);

    assert.equal(app.byId("episodeActionStatus").hidden, false);
    assert.match(app.byId("episodeActionStatus").textContent, /no saved inputs/);
    assert.equal(app.window.location.pathname, `/episodes/${legacyId}`);
    assert.equal(app.byId("generateView").hidden, true);
    assert.deepEqual(app.sourceInputRequests(), []);
    assert.deepEqual(app.pageErrors, []);
  } finally {
    app.close();
  }
});

test("a saved request with more images than the editor supports shows an explicit limitation", async () => {
  const multiImageId = await saveCopyOfOriginal({
    sourceInputs: {
      input: { text: ORIGINAL_TEXT, images: [JPEG, PNG, WEBP] },
      practiceFormat: "dialogue_practice",
      practiceLength: "long"
    }
  });
  const app = await openSavedEpisode(multiImageId);

  try {
    app.byId("episodeReuseInputsBtn").click();
    await waitFor("the create form to open", () => !app.byId("generateView").hidden);

    const limitations = app.byId("reuseInputsLimitations");
    assert.equal(limitations.hidden, false);
    assert.equal(limitations.childElementCount, 1);
    assert.match(limitations.textContent, /saved with 3 images/);
    assert.match(limitations.textContent, /Only image 1 is loaded/);
    assert.match(limitations.textContent, /Images 2\u20133 are not included/);

    // The one-image editor holds the first image; the rest of the request is intact.
    assert.equal(app.byId("universalImagePreview").getAttribute("src"), JPEG.dataUrl);
    assert.equal(app.byId("universalTextInput").value, ORIGINAL_TEXT);
    assert.equal(app.byId("practiceFormatSelect").value, "dialogue_practice");
    assert.equal(app.byId("practiceLengthSelect").value, "long");

    // Nothing was dropped from the saved episode.
    const saved = await context.server.libraryStore.readLessonSourceInputs(multiImageId);
    assert.deepEqual(saved.input.images, [JPEG, PNG, WEBP]);

    // "New" leaves reuse mode and clears the reused values with their notice, so a
    // partial image set can never remain in the form unexplained.
    app.byId("backToLibraryFromGenBtn").click();
    app.byId("generateNewBtn").click();
    assert.equal(app.byId("generateView").hidden, false);
    assert.equal(app.byId("reuseInputsNotice").hidden, true);
    assert.equal(app.byId("generateBtn").textContent, "Generate Episode");
    assert.equal(app.byId("universalTextInput").value, "");
    assert.equal(app.byId("universalImagePreview").hidden, true);
    assert.equal(app.byId("practiceFormatSelect").value, "auto");
    assert.equal(app.byId("practiceLengthSelect").value, "normal");
    assert.deepEqual(app.pageErrors, []);
  } finally {
    app.close();
  }
});
