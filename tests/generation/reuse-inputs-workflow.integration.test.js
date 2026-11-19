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

// End-to-end workflows: the real page (index.html + scripts) in jsdom, talking to
// the real server over HTTP with mock planner, mock generation, and mock speech.
//
//   open a saved episode -> Reuse inputs -> edit the prefilled form
//     -> Generate as new            (a separate episode; the original is untouched)
//     -> Regenerate this episode    (same episode, new content, previous kept)
//     -> Restore previous version   (back again, nothing generated)

const PROTOTYPE_ROOT = path.join(__dirname, "..", "..", "prototype");

function imageOf(mimeType, bytes) {
  return { mimeType, dataUrl: `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}` };
}

const PNG = imageOf("image/png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = imageOf("image/jpeg", [0xff, 0xd8, 0xff, 0xe0, 5, 6, 7, 8]);
const WEBP = imageOf("image/webp", [0x52, 0x49, 0x46, 0x46, 9, 9, 9, 9, 0x57, 0x45, 0x42, 0x50]);
const ADDED_BYTES = [0x89, 0x50, 0x4e, 0x47, 42, 42, 42];
const ADDED_PNG = imageOf("image/png", ADDED_BYTES);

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
    // The attached images as the form shows them, in order.
    imageSources() {
      return Array.from(byId("universalImageList").querySelectorAll("img")).map((image) => image.getAttribute("src"));
    },
    imageButton(ariaLabel) {
      const button = byId("universalImageList").querySelector(`button[aria-label="${ariaLabel}"]`);
      assert.ok(button, `expected an image button labelled "${ariaLabel}"`);
      return button;
    },
    async chooseImageFiles(files) {
      const input = byId("universalImageInput");
      Object.defineProperty(input, "files", { configurable: true, value: files });
      input.dispatchEvent(new window.Event("change", { bubbles: true }));
    },
    async networkIdle() {
      await waitFor("page requests to settle", () => requests.every((request) => request.settled));
    },
    requestsMatching(method, pattern) {
      return requests.filter((request) => request.method === method && pattern.test(request.route));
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

async function reuseInputs(app) {
  app.byId("episodeReuseInputsBtn").click();
  await waitFor("the create form to open", () => !app.byId("generateView").hidden);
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
    assert.deepEqual(app.requestsMatching("GET", /\/source-inputs$/), []);
    assert.equal(app.byId("episodeReuseInputsBtn").classList.contains("is-unavailable"), false);
    assert.equal(app.byId("episodeRestorePreviousBtn").hidden, true, "nothing to restore before any regeneration");
    assert.equal(app.byId("playerWrap").hidden, false);

    const originalFiles = await snapshotDirectory(path.join(libraryRoot, originalId));
    const originalIndexEntry = await readIndexEntry(originalId);
    const requestCountBeforeReuse = app.requests.length;

    // --- Reuse inputs: the existing create form opens prefilled ---
    await reuseInputs(app);

    assert.equal(app.window.location.pathname, "/create");
    assert.equal(app.requestsMatching("GET", /\/source-inputs$/).length, 1);
    assert.equal(app.byId("universalTextInput").value, ORIGINAL_TEXT);
    assert.equal(app.byId("universalImageList").hidden, false);
    assert.deepEqual(app.imageSources(), [PNG.dataUrl]);
    // Auto is restored as Auto even though the planner resolved it to a format.
    assert.notEqual(context.originalSelectedFormat, "auto");
    assert.equal(app.byId("practiceFormatSelect").value, "auto");
    assert.equal(app.byId("practiceLengthSelect").value, "short");
    assert.equal(app.byId("reuseInputsNotice").hidden, false);
    assert.match(app.byId("reuseInputsSummary").textContent, /не изменяя исходное/);
    assert.equal(app.byId("reuseInputsLimitations").hidden, true);
    assert.equal(app.byId("generateBtn").textContent, "Создать как новое");
    assert.equal(app.byId("generateBtn").disabled, false);
    assert.equal(app.byId("regenerateBtn").hidden, false);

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
    assert.deepEqual(app.imageSources(), [PNG.dataUrl]);
    assert.equal(app.byId("practiceFormatSelect").value, "auto");
    assert.equal(app.byId("practiceLengthSelect").value, "normal");
    assert.equal(app.byId("reuseInputsNotice").hidden, false);
    assert.equal(app.byId("generateBtn").textContent, "Создать как новое");
    await app.networkIdle();
    assert.equal(fs.existsSync(path.join(libraryRoot, originalId)), true);
    assert.equal((await readIndexEntry(originalId)).lessonId, originalId);

    // --- Retry with the same edits succeeds and opens a NEW episode ---
    const lessonCountBefore = JSON.parse(await fsp.readFile(path.join(libraryRoot, "index.json"), "utf8")).lessons.length;
    app.byId("generateBtn").click();
    await waitFor("the new episode to open", () => /^\/episodes\/[^/]+$/.test(app.window.location.pathname)
      && !app.byId("playView").hidden);
    await app.networkIdle();

    const newId = decodeURIComponent(app.window.location.pathname.split("/").pop());
    assert.notEqual(newId, originalId);

    const generateRequests = app.requestsMatching("POST", /^\/api\/generate-episode/);
    assert.equal(generateRequests.length, 2);
    for (const request of generateRequests) {
      assert.deepEqual(request.body, {
        input: { text: EDITED_TEXT, images: [PNG] },
        practiceFormat: "auto",
        practiceLength: "normal"
      });
    }
    assert.deepEqual(app.requestsMatching("POST", /\/regenerate/), [], "Generate as new never regenerates in place");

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

    const index = JSON.parse(await fsp.readFile(path.join(libraryRoot, "index.json"), "utf8"));
    assert.equal(index.lessons.length, lessonCountBefore + 1);

    const originalSource = await context.server.libraryStore.readLessonSourceInputs(originalId);
    assert.equal(originalSource.input.text, ORIGINAL_TEXT);
    assert.equal(originalSource.practiceLength, "short");

    const newSource = await context.server.libraryStore.readLessonSourceInputs(newId);
    assert.deepEqual(newSource.input, { text: EDITED_TEXT, images: [PNG] });
    assert.equal(newSource.practiceFormat, "auto");
    assert.equal(newSource.practiceLength, "normal");

    // The new episode offers its own saved inputs, and has nothing to restore.
    assert.equal(app.byId("episodeReuseInputsBtn").classList.contains("is-unavailable"), false);
    assert.equal(app.byId("episodeRestorePreviousBtn").hidden, true);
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
    assert.match(app.byId("episodeActionStatus").textContent, /не сохранились исходные параметры/);
    assert.equal(app.window.location.pathname, `/episodes/${legacyId}`);
    assert.equal(app.byId("generateView").hidden, true);
    assert.deepEqual(app.requestsMatching("GET", /\/source-inputs$/), []);
    assert.deepEqual(app.pageErrors, []);
  } finally {
    app.close();
  }
});

test("several images are restored in order and can be reordered, removed, and added before generating", async () => {
  const multiImageId = await saveCopyOfOriginal({
    sourceInputs: {
      input: { text: ORIGINAL_TEXT, images: [JPEG, PNG, WEBP] },
      practiceFormat: "dialogue_practice",
      practiceLength: "long"
    }
  });
  const app = await openSavedEpisode(multiImageId);

  try {
    await reuseInputs(app);

    // Every saved image is loaded, in its saved order, with nothing left out.
    assert.deepEqual(app.imageSources(), [JPEG.dataUrl, PNG.dataUrl, WEBP.dataUrl]);
    assert.equal(app.byId("reuseInputsLimitations").hidden, true);
    assert.equal(app.byId("universalTextInput").value, ORIGINAL_TEXT);
    assert.equal(app.byId("practiceFormatSelect").value, "dialogue_practice");
    assert.equal(app.byId("practiceLengthSelect").value, "long");
    assert.match(app.byId("universalImageHelp").textContent, /До 6 изображений PNG, JPEG или WebP/);
    assert.equal(app.imageButton("Переместить изображение 1 раньше").disabled, true);
    assert.equal(app.imageButton("Переместить изображение 3 позже").disabled, true);

    // Every practice format takes the same images: choosing Transformation
    // Drill with three attached leaves both generate buttons available.
    app.setValue("practiceFormatSelect", "guided_grammar_lesson", "change");
    assert.equal(app.byId("generateBtn").disabled, false);
    assert.equal(app.byId("regenerateBtn").disabled, false);
    app.setValue("practiceFormatSelect", "dialogue_practice", "change");

    // Reorder: move the third image to the front.
    app.imageButton("Переместить изображение 3 раньше").click();
    app.imageButton("Переместить изображение 2 раньше").click();
    assert.deepEqual(app.imageSources(), [WEBP.dataUrl, JPEG.dataUrl, PNG.dataUrl]);

    // Remove the middle image.
    app.imageButton("Удалить изображение 2").click();
    assert.deepEqual(app.imageSources(), [WEBP.dataUrl, PNG.dataUrl]);

    // Add one valid image and one unsupported file together.
    await app.chooseImageFiles([
      new app.window.File([Buffer.from(ADDED_BYTES)], "added.png", { type: "image/png" }),
      new app.window.File(["not an image"], "notes.pdf", { type: "application/pdf" })
    ]);
    await waitFor("the added image to appear", () => app.imageSources().length === 3);
    assert.deepEqual(app.imageSources(), [WEBP.dataUrl, PNG.dataUrl, ADDED_PNG.dataUrl]);
    // The rejected file is named with the reason; the images already attached stay.
    assert.equal(app.byId("errorPanel").hidden, false);
    assert.match(app.byId("errorList").textContent, /Файл «notes\.pdf» не добавлен\. Поддерживаются только PNG, JPEG и WebP\./);

    // Generate as new sends the images exactly as shown.
    app.byId("generateBtn").click();
    await waitFor("the new episode to open", () => /^\/episodes\/[^/]+$/.test(app.window.location.pathname)
      && !app.byId("playView").hidden);
    await app.networkIdle();
    const [generateRequest] = app.requestsMatching("POST", /^\/api\/generate-episode/);
    assert.deepEqual(generateRequest.body.input.images, [WEBP, PNG, ADDED_PNG]);

    const newId = decodeURIComponent(app.window.location.pathname.split("/").pop());
    assert.deepEqual(
      (await context.server.libraryStore.readLessonSourceInputs(newId)).input.images,
      [WEBP, PNG, ADDED_PNG]
    );
    // The source episode still has its own three images in their own order.
    assert.deepEqual(
      (await context.server.libraryStore.readLessonSourceInputs(multiImageId)).input.images,
      [JPEG, PNG, WEBP]
    );

    // "New" leaves reuse mode and clears the reused values with their notice.
    app.byId("playNewBtn").click();
    assert.equal(app.byId("generateView").hidden, false);
    assert.equal(app.byId("reuseInputsNotice").hidden, true);
    assert.equal(app.byId("generateBtn").textContent, "Создать занятие");
    assert.equal(app.byId("regenerateBtn").hidden, true);
    assert.deepEqual(app.imageSources(), []);
    assert.equal(app.byId("universalImageList").hidden, true);
    assert.equal(app.byId("practiceFormatSelect").value, "auto");
    assert.equal(app.byId("practiceLengthSelect").value, "normal");
    assert.deepEqual(app.pageErrors, []);
  } finally {
    app.close();
  }
});

test("a saved request with more images than the form holds shows an explicit limitation", async () => {
  const savedImages = Array.from({ length: 8 }, (_unused, index) => imageOf("image/png", [0x89, 0x50, index]));
  const manyImagesId = await saveCopyOfOriginal({
    sourceInputs: {
      input: { text: ORIGINAL_TEXT, images: savedImages },
      practiceFormat: "auto",
      practiceLength: "normal"
    }
  });
  const app = await openSavedEpisode(manyImagesId);

  try {
    await reuseInputs(app);

    assert.deepEqual(app.imageSources(), savedImages.slice(0, 6).map((image) => image.dataUrl));
    const limitations = app.byId("reuseInputsLimitations");
    assert.equal(limitations.hidden, false);
    assert.equal(limitations.childElementCount, 1);
    assert.match(limitations.textContent, /сохранено с 8 изображениями/);
    assert.match(limitations.textContent, /Загружены только изображения 1\u20136/);
    assert.match(limitations.textContent, /Изображения 7\u20138 не добавлены/);

    // Nothing was dropped from the saved episode.
    const saved = await context.server.libraryStore.readLessonSourceInputs(manyImagesId);
    assert.deepEqual(saved.input.images, savedImages);
    assert.deepEqual(app.pageErrors, []);
  } finally {
    app.close();
  }
});

test("Transformation Drill takes several images like every other format, and saves them for reuse", async () => {
  const callsBefore = context.server.planner.callCount;
  const images = [PNG, JPEG, WEBP];

  const response = await requestJson(context.server.baseUrl, "POST", "/api/generate-episode", {
    input: { text: "Change each sentence to the plain form.", images },
    practiceFormat: "transformation_drill",
    practiceLength: "short"
  });

  assert.equal(response.status, 200, response.text);
  assert.equal(response.payload.status, "ok");
  assert.equal(response.payload.generationResult.episode.episode_type, "transformation_drill");
  assert.equal(context.server.planner.callCount, callsBefore + 1);
  // The whole worksheet is practised: the offline analysis spreads its sixteen
  // items over the three images, and none is lost.
  const practice = response.payload.generationResult.episode.sections
    .find((section) => section.type === "transformation_practice");
  assert.equal(practice.steps.filter((step) => step.interaction === "answer").length, 16);

  // The saved request keeps all three images, in order, for reuse or regeneration.
  const saved = await context.server.libraryStore.readLessonSourceInputs(response.payload.lessonId);
  assert.deepEqual(saved.input.images, images);
  assert.equal(saved.practiceFormat, "transformation_drill");
});

test("regenerate this episode in place, then restore the previous version", async () => {
  const { baseUrl, libraryRoot, libraryStore, planner } = context.server;
  const episodeId = await saveCopyOfOriginal({
    sourceInputs: {
      input: { text: ORIGINAL_TEXT, images: [PNG] },
      practiceFormat: "auto",
      practiceLength: "short"
    }
  });
  await requestJson(baseUrl, "PATCH", `/api/library/lessons/${episodeId}`, {
    displayName: "My renamed episode",
    isFavorite: true
  });
  const lessonDir = path.join(libraryRoot, episodeId);
  const app = await openSavedEpisode(episodeId);
  // Read after opening: opening the episode counts as a play.
  const entryBefore = await readIndexEntry(episodeId);

  try {
    // The custom name is the heading, and nothing can be restored yet.
    assert.equal(app.byId("lessonTitle").textContent, "My renamed episode");
    assert.equal(app.byId("episodeFavoriteBtn").textContent, "★");
    assert.equal(app.byId("episodeRestorePreviousBtn").hidden, true);
    const originalTranscript = app.byId("transcriptList").textContent;

    await reuseInputs(app);
    app.setValue("universalTextInput", EDITED_TEXT, "input");
    app.setValue("practiceFormatSelect", "dialogue_practice", "change");
    app.imageButton("Удалить изображение 1").click();
    await app.chooseImageFiles([new app.window.File([Buffer.from(ADDED_BYTES)], "added.png", { type: "image/png" })]);
    await waitFor("the added image to appear", () => app.imageSources().length === 1);
    const expectedRequest = {
      input: { text: EDITED_TEXT, images: [ADDED_PNG] },
      practiceFormat: "dialogue_practice",
      practiceLength: "short"
    };

    // --- Regenerate is explicit: it asks first, and cancelling does nothing ---
    assert.equal(app.byId("regenerateConfirmModal").hidden, true);
    app.byId("regenerateBtn").click();
    assert.equal(app.byId("regenerateConfirmModal").hidden, false);
    assert.match(app.byId("regenerateConfirmMessage").textContent, /Будет заменено содержимое «My renamed episode»/);
    assert.match(app.byId("regenerateConfirmMessage").textContent, /для одного восстановления/);
    assert.doesNotMatch(app.byId("regenerateConfirmMessage").textContent, /удалена без возможности восстановления/);
    app.byId("regenerateConfirmCancel").click();
    assert.equal(app.byId("regenerateConfirmModal").hidden, true);
    await delay(30);
    assert.deepEqual(app.requestsMatching("POST", /\/regenerate/), []);

    // --- A failed regeneration keeps the old version and the edits ---
    const filesBeforeFailure = await snapshotDirectory(lessonDir);
    planner.failNextCall = true;
    app.byId("regenerateBtn").click();
    app.byId("regenerateConfirmOk").click();
    await waitFor("the regeneration failure to be shown", () => !app.byId("errorPanel").hidden);
    await waitFor("the form to become usable again", () => !app.byId("regenerateBtn").disabled);
    await app.networkIdle();

    assert.match(app.byId("errorList").textContent, /Исходное занятие не изменено/);
    assert.equal(app.window.location.pathname, "/create");
    assert.equal(app.byId("universalTextInput").value, EDITED_TEXT);
    assert.deepEqual(app.imageSources(), [ADDED_PNG.dataUrl]);
    assert.equal(app.byId("practiceFormatSelect").value, "dialogue_practice");
    assert.deepEqual(await snapshotDirectory(lessonDir), filesBeforeFailure, "the old version must be untouched");
    assert.deepEqual(await readIndexEntry(episodeId), entryBefore);

    // --- Retry: the same episode gets the new content ---
    const lessonCountBefore = (await libraryStore.listLessons()).length;
    app.byId("regenerateBtn").click();
    app.byId("regenerateConfirmOk").click();
    await waitFor("the regenerated episode to open", () => app.window.location.pathname === `/episodes/${episodeId}`
      && !app.byId("playView").hidden);
    await app.networkIdle();

    const regenerateRequests = app.requestsMatching("POST", /\/regenerate/);
    assert.equal(regenerateRequests.length, 2);
    for (const request of regenerateRequests) {
      assert.equal(request.route, `/api/library/lessons/${episodeId}/regenerate?streamProgress=1`);
      assert.deepEqual(request.body, expectedRequest);
    }
    assert.deepEqual(app.requestsMatching("POST", /^\/api\/generate-episode/), [], "no new episode was requested");

    // Same URL, same name, same favorite status, same creation date, one entry.
    assert.equal(app.byId("lessonTitle").textContent, "My renamed episode");
    assert.equal(app.byId("episodeFavoriteBtn").textContent, "★");
    assert.equal(app.byId("episodeRestorePreviousBtn").hidden, false);
    assert.match(app.byId("episodeActionStatus").textContent, /Новая версия создана/);
    const regeneratedTranscript = app.byId("transcriptList").textContent;
    assert.notEqual(regeneratedTranscript, originalTranscript, "the page must show the new content");

    assert.equal((await libraryStore.listLessons()).length, lessonCountBefore, "no duplicate library entry");
    const entryAfter = await readIndexEntry(episodeId);
    assert.equal(entryAfter.displayName, "My renamed episode");
    assert.equal(entryAfter.isFavorite, true);
    assert.equal(entryAfter.createdAt, entryBefore.createdAt);
    assert.equal(entryAfter.canonicalEpisodeType, "vocabulary_drill");
    assert.deepEqual((await libraryStore.readLessonSourceInputs(episodeId)).input, expectedRequest.input);

    // --- Restore previous version: back again, with nothing generated ---
    const plannerCallsBefore = planner.callCount;
    const requestsBeforeRestore = app.requests.length;
    app.byId("episodeRestorePreviousBtn").click();
    await waitFor("the restore to be confirmed", () => /Предыдущая версия восстановлена/.test(
      app.byId("episodeActionStatus").textContent
    ));
    await app.networkIdle();

    assert.equal(app.window.location.pathname, `/episodes/${episodeId}`);
    assert.equal(app.byId("transcriptList").textContent, originalTranscript, "the original content is shown again");
    assert.equal(app.byId("lessonTitle").textContent, "My renamed episode");
    assert.equal(app.byId("episodeFavoriteBtn").textContent, "★");
    assert.equal(app.byId("episodeRestorePreviousBtn").hidden, false);
    assert.equal(planner.callCount, plannerCallsBefore, "restore must not plan or generate");
    const restoreRequests = app.requests.slice(requestsBeforeRestore);
    assert.deepEqual(
      restoreRequests.filter((request) => request.method === "POST").map((request) => request.route),
      [`/api/library/lessons/${episodeId}/restore-previous`],
      "restore posts once and does not count as a play"
    );
    const restoredSource = await libraryStore.readLessonSourceInputs(episodeId);
    assert.deepEqual(restoredSource.input, { text: ORIGINAL_TEXT, images: [PNG] });
    assert.equal(restoredSource.practiceFormat, "auto");

    // The saved inputs offered for reuse are the restored ones.
    await reuseInputs(app);
    assert.equal(app.byId("universalTextInput").value, ORIGINAL_TEXT);
    assert.deepEqual(app.imageSources(), [PNG.dataUrl]);
    assert.equal(app.byId("practiceFormatSelect").value, "auto");
    // Regenerating now would discard the retained version, and the dialog says so.
    app.byId("regenerateBtn").click();
    assert.match(app.byId("regenerateConfirmMessage").textContent, /will be permanently removed/);
    app.byId("regenerateConfirmCancel").click();

    // Restoring again switches back to the regenerated version.
    app.byId("backToLibraryFromGenBtn").click();
    const reopened = await openSavedEpisode(episodeId);
    try {
      reopened.byId("episodeRestorePreviousBtn").click();
      await waitFor("the second restore to be confirmed", () => /Предыдущая версия восстановлена/.test(
        reopened.byId("episodeActionStatus").textContent
      ));
      assert.equal(reopened.byId("transcriptList").textContent, regeneratedTranscript);
      assert.deepEqual(reopened.pageErrors, []);
    } finally {
      reopened.close();
    }

    assert.equal(planner.callCount, plannerCallsBefore);
    assert.deepEqual(app.pageErrors, []);
  } finally {
    app.close();
  }
});
