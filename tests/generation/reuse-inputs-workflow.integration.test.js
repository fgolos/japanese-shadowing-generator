const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");

const {
  startMockEpisodeServer,
  requestJson
} = require("./support/mockEpisodeServer");

const { seedCloudEpisode, commitPending } = require("./support/cloudFixture");
const { parseCloudLibraryPackage } = require("../../server/cloudLibrary/cloudLibraryPackage");

// End-to-end workflows: the create handoff opens saved inputs directly, while the
// Learning App owns episode playback and management.

const LEARNING_APP_ROOT = path.join(__dirname, "..", "..", "learning-app");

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

  const dom = new JSDOM(fs.readFileSync(path.join(LEARNING_APP_ROOT, "index.html"), "utf8"), {
    url: `${baseUrl}${pathname}`,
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
    const headers = new Headers(init?.headers || {});
    headers.set("Origin", baseUrl);
    headers.set("Sec-Fetch-Site", "same-origin");
    return fetch(baseUrl + record.route, { ...init, headers }).finally(() => {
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

  for (const script of ["ru-messages.js", "sync.js", "lesson-view-model.js", "transcript-core.js", "app.js"]) {
    window.eval(fs.readFileSync(path.join(LEARNING_APP_ROOT, "scripts", script), "utf8"));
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

async function openSavedInputs(lessonId) {
  const app = openApp(context.server.baseUrl, `/create?reuseFrom=${encodeURIComponent(lessonId)}`);
  await waitFor("the create form to open", () => !app.byId("generateView").hidden);
  await waitFor("the saved inputs to be requested", () => app.requestsMatching("GET", /\/source-inputs$/).length > 0);
  await app.networkIdle();
  return app;
}

async function readIndexEntry(id) {
  return context.server.remote.readCloudLibraryCatalogPointer(id.replace(/^cloud-/, ""));
}
async function readPackage(id) {
  const row = await readIndexEntry(id);
  return context.server.remote.readCloudLibraryPackage(id.replace(/^cloud-/, ""), row.active_revision);
}
async function readSource(id) {
  const row = await readIndexEntry(id);
  const response = await requestJson(context.server.baseUrl, "GET", `/api/library/lessons/${id}/source-inputs?rev=${row.active_revision}&switchId=${row.switch_id}`);
  assert.equal(response.status, 200, response.text);
  return response.payload.sourceInputs;
}
async function catalog() {
  const response = await requestJson(context.server.baseUrl, "GET", "/api/library/episodes");
  assert.equal(response.status, 200);
  return response.payload.episodes;
}
async function finishGeneration(app) {
  await waitFor("the generated package to be staged", () => /Занятие сохранено для передачи/.test(app.byId("errorList").textContent));
  await app.networkIdle();
  await commitPending(context.server.service);
}

// Save a copy of the original generated package directly through the store, with
// or without source inputs, so UI cases need no extra generation.
async function saveCopyOfOriginal(overrides) {
  const { libraryStore } = context.server;
  const { record } = parseCloudLibraryPackage(context.originalId.replace(/^cloud-/, ""), (await readPackage(context.originalId)).files);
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
  return (await seedCloudEpisode(context.server.remote, libraryStore, saved.lessonId)).id;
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
  const { planner } = context.server;
  const originalId = context.originalId;
  const app = await openSavedInputs(originalId);

  try {
    assert.equal(app.requestsMatching("GET", /\/source-inputs$/).length, 1);

    const originalFiles = [...(await readPackage(originalId)).files].map(([key, bytes]) => [key, Buffer.from(bytes)]);
    const originalIndexEntry = await readIndexEntry(originalId);

    assert.equal(app.window.location.pathname, "/create");
    assert.equal(app.requestsMatching("GET", /\/source-inputs$/).length, 1);
    assert.equal(app.byId("universalTextInput").value, ORIGINAL_TEXT);
    assert.equal(app.byId("universalImageList").hidden, false);
    assert.deepEqual(app.imageSources(), [PNG.dataUrl]);
    // Auto is restored as Auto even though the planner resolved it to a format.
    assert.notEqual(context.originalSelectedFormat, "auto");
    assert.equal(app.byId("practiceFormatSelect").value, "auto");
    assert.equal(app.byId("reuseInputsNotice").hidden, false);
    assert.match(app.byId("reuseInputsSummary").textContent, /не трогает исходное/);
    // Issue #82: the saved short volume is not restored; the notice explains that
    // every new episode is created long.
    assert.equal(app.byId("reuseInputsLimitations").hidden, false);
    assert.match(app.byId("reuseInputsLimitations").textContent, /«Короткое»/);
    assert.match(app.byId("reuseInputsLimitations").textContent, /каждое новое занятие создаётся длинным/);
    assert.equal(app.byId("generateBtn").textContent, "Создать как новое");
    assert.equal(app.byId("generateBtn").disabled, false);
    assert.equal(app.byId("regenerateBtn").hidden, false);

    // --- Edit the prefilled form ---
    app.setValue("universalTextInput", EDITED_TEXT, "input");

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
    assert.equal(app.byId("reuseInputsNotice").hidden, false);
    assert.equal(app.byId("generateBtn").textContent, "Создать как новое");
    await app.networkIdle();
    assert.deepEqual(await readIndexEntry(originalId), originalIndexEntry);

    // --- Retry with the same edits saves a NEW episode ---
    const before = new Set((await catalog()).map(row => row.id));
    app.byId("generateBtn").click();
    await finishGeneration(app);
    const after = await catalog();
    assert.equal(after.length, before.size + 1);
    const newId = after.find(row => !before.has(row.id)).id;
    assert.notEqual(newId, originalId);

    const generateRequests = app.requestsMatching("POST", /^\/api\/generate-episode/);
    assert.equal(generateRequests.length, 2);
    for (const request of generateRequests) {
      // The form sends no practiceLength (#82): the server creates a long episode.
      assert.deepEqual(request.body, {
        input: { text: EDITED_TEXT, images: [PNG] },
        practiceFormat: "auto"
      });
    }
    assert.deepEqual(app.requestsMatching("POST", /\/regenerate/), [], "Generate as new never regenerates in place");

    // --- The original episode is unchanged; the page only ever read it ---
    assert.deepEqual([...(await readPackage(originalId)).files], originalFiles);
    assert.deepEqual(await readIndexEntry(originalId), originalIndexEntry);
    const requestsTouchingOriginal = app.requests.filter((request) => request.route.includes(originalId));
    assert.deepEqual(
      requestsTouchingOriginal.map((request) => `${request.method} ${request.route}`),
      [`GET /api/library/lessons/${originalId}/source-inputs`]
    );

    const originalSource = await readSource(originalId);
    assert.equal(originalSource.input.text, ORIGINAL_TEXT);
    assert.equal(originalSource.practiceLength, "short");

    const newSource = await readSource(newId);
    assert.deepEqual(newSource.input, { text: EDITED_TEXT, images: [PNG] });
    assert.equal(newSource.practiceFormat, "auto");
    // The old saved volume never silently returns: the new episode is long (#82).
    assert.equal(newSource.practiceLength, "long");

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
  const app = await openSavedInputs(multiImageId);

  try {
    // Every saved image is loaded, in its saved order, with nothing left out.
    assert.deepEqual(app.imageSources(), [JPEG.dataUrl, PNG.dataUrl, WEBP.dataUrl]);
    assert.equal(app.byId("reuseInputsLimitations").hidden, true);
    assert.equal(app.byId("universalTextInput").value, ORIGINAL_TEXT);
    assert.equal(app.byId("practiceFormatSelect").value, "dialogue_practice");
    assert.match(app.byId("universalImageHelp").textContent, /до 6 картинок PNG, JPEG или WebP/);
    assert.equal(app.imageButton("Поставить картинку 1 раньше").disabled, true);
    assert.equal(app.imageButton("Поставить картинку 3 позже").disabled, true);

    // Every offered practice format takes the same images: choosing another one with three
    // attached leaves both generate buttons available.
    app.setValue("practiceFormatSelect", "dialogue_practice", "change");
    assert.equal(app.byId("generateBtn").disabled, false);
    assert.equal(app.byId("regenerateBtn").disabled, false);
    app.setValue("practiceFormatSelect", "dialogue_practice", "change");

    // Reorder: move the third image to the front.
    app.imageButton("Поставить картинку 3 раньше").click();
    app.imageButton("Поставить картинку 2 раньше").click();
    assert.deepEqual(app.imageSources(), [WEBP.dataUrl, JPEG.dataUrl, PNG.dataUrl]);

    // Remove the middle image.
    app.imageButton("Убрать картинку 2").click();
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
    assert.match(app.byId("errorList").textContent, /Файл \u00abnotes\.pdf\u00bb не добавлен\. Поддерживаются только картинки PNG, JPEG и WebP\./);

    // Generate as new sends the images exactly as shown.
    const lessonIdsBefore = new Set((await catalog()).map(row => row.id));
    app.byId("generateBtn").click();
    await finishGeneration(app);
    const [generateRequest] = app.requestsMatching("POST", /^\/api\/generate-episode/);
    assert.deepEqual(generateRequest.body.input.images, [WEBP, PNG, ADDED_PNG]);
    const after = await catalog();
    assert.equal(after.length, lessonIdsBefore.size + 1);
    const newId = after.find(row => !lessonIdsBefore.has(row.id)).id;
    assert.deepEqual(
      (await readSource(newId)).input.images,
      [WEBP, PNG, ADDED_PNG]
    );
    // The source episode still has its own three images in their own order.
    assert.deepEqual(
      (await readSource(multiImageId)).input.images,
      [JPEG, PNG, WEBP]
    );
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
      practiceLength: "long"
    }
  });
  const app = await openSavedInputs(manyImagesId);

  try {
    assert.deepEqual(app.imageSources(), savedImages.slice(0, 6).map((image) => image.dataUrl));
    const limitations = app.byId("reuseInputsLimitations");
    assert.equal(limitations.hidden, false);
    assert.equal(limitations.childElementCount, 1);
    assert.match(limitations.textContent, /сохранено картинок: 8/);
    assert.match(limitations.textContent, /Загружены только картинки 1\u20136/);
    assert.match(limitations.textContent, /Картинки 7\u20138 не включены/);

    // Nothing was dropped from the saved episode.
    const saved = await readSource(manyImagesId);
    assert.deepEqual(saved.input.images, savedImages);
    assert.deepEqual(app.pageErrors, []);
  } finally {
    app.close();
  }
});

test("several images are accepted by an accepted format and saved, in order, for reuse", async () => {
  const callsBefore = context.server.planner.callCount;
  const images = [PNG, JPEG, WEBP];

  const response = await requestJson(context.server.baseUrl, "POST", "/api/generate-episode", {
    input: { text: "Change each sentence to the plain form.", images },
    practiceFormat: "dialogue_practice",
    practiceLength: "short"
  });

  assert.equal(response.status, 200, response.text);
  assert.equal(response.payload.status, "ok");
  assert.equal(response.payload.generationResult.episode.episode_type, "dialogue_practice");
  assert.equal(context.server.planner.callCount, callsBefore + 1);
  // The saved request keeps all three images, in order, for reuse or regeneration.
  const saved = await readSource(response.payload.lessonId);
  assert.deepEqual(saved.input.images, images);
  assert.equal(saved.practiceFormat, "dialogue_practice");
});
