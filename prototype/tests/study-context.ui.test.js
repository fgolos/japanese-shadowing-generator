"use strict";

// Study Context v1 in the real page: the real server (mock providers, temp stores)
// serves the real index.html and scripts into jsdom, and the learner's clicks are
// simulated. fetch is wrapped only to RECORD calls, so the tests can prove that
// preparing a request never starts a generation.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");

const { createAppServer } = require("../../server/index");
const { createStudyContextStore } = require("../../server/studyContextStore");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const StudyContext = require("../scripts/study-context.js");

const TARA = "\uFF5E\u305F\u3089";
const TEMO = "\uFF5E\u3066\u3082";
const GENERATE_ROUTE = "/api/generate-episode";

async function waitFor(check, description, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) {
      return value;
    }
    if (Date.now() > deadline) {
      assert.fail(`timed out waiting for ${description}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function withPage(fn, options) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "study-context-ui-"));
  const studyContextFile = path.join(base, "study-context.json");
  if (options && options.savedContext) {
    fs.writeFileSync(studyContextFile, JSON.stringify(options.savedContext));
  }
  const server = createAppServer({
    env: { ...process.env, EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" },
    artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    libraryStore: createLibraryStore({ libraryRoot: path.join(base, "library") }),
    studyContextStore: createStudyContextStore({ filePath: studyContextFile })
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const calls = [];
  const virtualConsole = new VirtualConsole(); // jsdom cannot play audio; that noise is irrelevant here.
  const dom = await JSDOM.fromURL(`${origin}/`, {
    runScripts: "dangerously",
    resources: "usable",
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.fetch = (url, init) => {
        calls.push({ method: (init && init.method) || "GET", url: String(url), body: init && init.body ? String(init.body) : null });
        return fetch(new URL(url, origin), init);
      };
    }
  });
  const document = dom.window.document;
  const byId = (id) => document.getElementById(id);
  const page = {
    origin,
    calls,
    byId,
    studyContextFile,
    generateCalls: () => calls.filter((call) => call.url.split("?")[0] === GENERATE_ROUTE),
    type(id, value) {
      const element = byId(id);
      element.value = value;
      element.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    },
    choose(id, value) {
      const element = byId(id);
      element.value = value;
      element.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    },
    click: (id) => byId(id).click(),
    status: () => byId("studyContextStatus").textContent,
    error: () => byId("studyContextError").textContent,
    summary: () => byId("studyContextSummary").textContent,
    savedContext: async () => (await (await fetch(`${origin}/api/study-context`)).json())
  };
  try {
    await waitFor(() => !/^Loading/.test(page.summary()), "the study context to load");
    // Let the app finish its own startup (runtime badge, library list) before the test acts.
    await waitFor(() => calls.some((call) => call.url === "/api/library/lessons"), "the app to finish starting");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await fn(page);
  } finally {
    dom.window.close();
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
}

test("the card shows the seed, labelled as unsaved, and the generate form starts untouched", async () => {
  await withPage(async (page) => {
    assert.equal(page.summary(), `Minna no Nihongo \u00B7 Lesson 25 (studying) \u00B7 ${TARA} / ${TEMO}`);
    assert.equal(page.byId("studyContextSeedNote").hidden, false);
    assert.equal(page.byId("studyContextPracticeBtn").disabled, false);
    // Normal generation is unchanged: nothing is injected into the form.
    assert.equal(page.byId("universalTextInput").value, "");
    assert.equal(page.byId("practiceFormatSelect").value, "auto");
    assert.equal(page.byId("generateBtn").disabled, true);
    assert.deepEqual(page.generateCalls(), []);
  });
});

test("Practice current lesson prepares a visible, editable request with Active Production Drill at Normal and starts nothing", async () => {
  await withPage(async (page) => {
    page.click("studyContextPracticeBtn");
    const text = page.byId("universalTextInput").value;
    assert.equal(text, StudyContext.buildPracticeRequest((await page.savedContext()).studyContext).text);
    assert.ok(text.includes(`Grammar focus: ${TARA}, ${TEMO}.`));
    assert.match(text, /lessons 1\u201324 encountered, not necessarily mastered; currently studying lesson 25/);
    assert.equal(page.byId("practiceFormatSelect").value, "active_production_drill");
    assert.equal(page.byId("practiceLengthSelect").value, "normal");
    assert.equal(page.byId("generateBtn").disabled, false, "ready, but waiting for the learner");
    assert.match(page.status(), /Nothing has been generated yet/);

    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(page.generateCalls(), [], "preparing never calls the generation API");
  });
});

test("clicking again does not stack the text, edits are kept, and switching format keeps the text and the chosen format", async () => {
  await withPage(async (page) => {
    page.click("studyContextPracticeBtn");
    const prepared = page.byId("universalTextInput").value;

    page.click("studyContextPracticeBtn");
    assert.equal(page.byId("universalTextInput").value, prepared);
    assert.equal(prepared.split("Practice my current").length - 1, 1);
    assert.match(page.status(), /already prepared/);

    // Switching to another existing format leaves the request alone, and clicking again keeps that choice.
    for (const format of ["dialogue_practice", "progressive_sentence_drill", "guided_grammar_lesson", "vocabulary_drill", "auto"]) {
      page.choose("practiceFormatSelect", format);
      assert.equal(page.byId("universalTextInput").value, prepared, format);
      page.click("studyContextPracticeBtn");
      assert.equal(page.byId("practiceFormatSelect").value, format, "the learner's format choice is preserved");
      assert.equal(page.byId("universalTextInput").value, prepared);
    }
    assert.equal(page.byId("generateBtn").disabled, false);

    // An edit is never overwritten.
    const edited = `${prepared}\nPlease keep the situations at a station.`;
    page.type("universalTextInput", edited);
    page.click("studyContextPracticeBtn");
    assert.equal(page.byId("universalTextInput").value, edited);
    assert.match(page.status(), /left as you wrote it/);
    assert.deepEqual(page.generateCalls(), []);
  });
});

test("changing the lesson clears the old focus, keeps 'encountered' as typed, and saving without a focus asks for one", async () => {
  await withPage(async (page) => {
    page.click("studyContextEditBtn");
    assert.equal(page.byId("studyContextEditor").hidden, false);
    assert.equal(page.byId("studyContextLessonInput").value, "25");
    assert.equal(page.byId("studyContextEncounteredInput").value, "24");
    assert.equal(page.byId("studyContextFocusInput").value, `${TARA} / ${TEMO}`);

    // Typing the new lesson digit by digit passes through other numbers ("2", then "26").
    page.type("studyContextLessonInput", "");
    page.type("studyContextLessonInput", "2");
    page.type("studyContextLessonInput", "26");
    assert.equal(page.byId("studyContextFocusInput").value, "", "the previous focus is not carried to the new lesson");
    assert.match(page.byId("studyContextFocusInput").placeholder, /lesson 26/);
    assert.match(page.status(), /Earlier lessons are not marked as completed or mastered/);
    assert.equal(page.byId("studyContextEncounteredInput").value, "24", "nothing is marked encountered on its own");

    page.click("studyContextSaveBtn");
    await waitFor(() => /Saved/.test(page.status()), "the save");
    const saved = (await page.savedContext()).studyContext;
    assert.equal(saved.currentLesson, 26);
    assert.equal(saved.encounteredThrough, 24);
    assert.deepEqual(saved.currentGrammarFocus, []);
    assert.equal(page.summary(), "Minna no Nihongo \u00B7 Lesson 26 (studying) \u00B7 no grammar focus set");
    assert.equal(page.byId("studyContextPracticeBtn").disabled, true, "no focus, no shortcut");
    assert.match(page.status(), /Add a grammar focus/);
    assert.equal(page.byId("studyContextEditor").hidden, true);
    assert.equal(page.byId("studyContextSeedNote").hidden, true, "a saved context is no longer a seed");

    const onDisk = JSON.parse(fs.readFileSync(page.studyContextFile, "utf8"));
    assert.equal(onDisk.currentLesson, 26);
    assert.equal(JSON.stringify(onDisk).toLowerCase().includes("master"), false);
  });
});

test("after entering a focus the shortcut refreshes unedited prepared text for the new lesson and never touches an edited one", async () => {
  await withPage(async (page) => {
    page.click("studyContextPracticeBtn");
    const old = page.byId("universalTextInput").value;
    page.choose("practiceFormatSelect", "dialogue_practice");

    page.click("studyContextEditBtn");
    page.type("studyContextLessonInput", "26");
    page.type("studyContextFocusInput", "my focus for 26");
    page.click("studyContextSaveBtn");
    await waitFor(() => /Saved/.test(page.status()), "the save");

    // The form still holds the OLD prepared request: it is not silently updated...
    assert.equal(page.byId("universalTextInput").value, old);
    // ...but the shortcut refreshes it because the learner has not edited it, and keeps their format.
    page.click("studyContextPracticeBtn");
    const refreshed = page.byId("universalTextInput").value;
    assert.match(refreshed, /lesson 26/);
    assert.ok(refreshed.includes("Grammar focus: my focus for 26."));
    assert.equal(refreshed.includes(TARA), false, "the previous lesson's focus is gone");
    assert.equal(page.byId("practiceFormatSelect").value, "dialogue_practice");

    // Once edited, a later change of context leaves the learner's text alone.
    const edited = `${refreshed}\nMy own note.`;
    page.type("universalTextInput", edited);
    page.click("studyContextEditBtn");
    page.type("studyContextFocusInput", "another focus");
    page.click("studyContextSaveBtn");
    await waitFor(() => (page.savedContext().then((saved) => saved.studyContext.currentGrammarFocus[0] === "another focus")), "the second save");
    page.click("studyContextPracticeBtn");
    assert.equal(page.byId("universalTextInput").value, edited);
  });
});

test("invalid input is explained in the card and saves nothing", async () => {
  await withPage(async (page) => {
    page.click("studyContextEditBtn");

    page.type("studyContextLessonInput", "51");
    page.click("studyContextSaveBtn");
    assert.match(page.error(), /from 1 to 50/);

    page.type("studyContextLessonInput", "25");
    page.type("studyContextEncounteredInput", "25");
    page.click("studyContextSaveBtn");
    assert.match(page.error(), /from 0 to 24/);

    // Re-typing the previous lesson's focus for a new lesson is refused by the server.
    page.type("studyContextEncounteredInput", "24");
    page.type("studyContextLessonInput", "26");
    page.type("studyContextFocusInput", `${TARA}, ${TEMO}`);
    page.click("studyContextSaveBtn");
    await waitFor(() => /previous lesson's/.test(page.error()), "the server refusal");

    const saved = await page.savedContext();
    assert.equal(saved.isSeed, true, "nothing was saved");
    assert.equal(saved.studyContext.currentLesson, 25);

    page.click("studyContextCancelBtn");
    assert.equal(page.byId("studyContextEditor").hidden, true);
    assert.equal(page.summary().includes("Lesson 25"), true);
  });
});

test("moving to an earlier lesson never rewrites 'encountered': Save asks for a correction instead", async () => {
  await withPage(async (page) => {
    page.click("studyContextEditBtn");
    page.type("studyContextLessonInput", "10");
    assert.equal(page.byId("studyContextEncounteredInput").value, "24");
    page.click("studyContextSaveBtn");
    assert.match(page.error(), /from 0 to 9/);
    assert.equal((await page.savedContext()).studyContext.currentLesson, 25, "nothing was saved");
    assert.equal(page.byId("studyContextSaveBtn").disabled, false);

    page.type("studyContextEncounteredInput", "9");
    page.type("studyContextFocusInput", "focus for 10");
    page.click("studyContextSaveBtn");
    await waitFor(() => /Saved/.test(page.status()), "the save");
    assert.equal((await page.savedContext()).studyContext.encounteredThrough, 9);
    assert.equal(page.error(), "");
  });
});

test("only an explicit Generate click sends a request, with the existing contract and the visible text", async () => {
  await withPage(async (page) => {
    page.click("studyContextPracticeBtn");
    const text = page.byId("universalTextInput").value;
    assert.deepEqual(page.generateCalls(), []);

    page.click("generateBtn");
    const call = await waitFor(() => page.generateCalls()[0], "the explicit generate request");
    assert.equal(call.method, "POST");
    const body = JSON.parse(call.body);
    assert.equal(body.input.text, text);
    assert.deepEqual(body.input.images, []);
    assert.equal(body.practiceFormat, "active_production_drill");
    assert.equal(body.practiceLength, "normal");
    const allowed = new Set(["input", "practiceFormat", "practiceLength", "targetDurationSec"]);
    assert.deepEqual(Object.keys(body).filter((key) => !allowed.has(key)), [], "no new request fields");
    assert.equal(page.generateCalls().length, 1);

    // The saved episode keeps this exact snapshot.
    const lesson = await waitFor(async () => {
      const lessons = (await (await fetch(`${page.origin}/api/library/lessons`)).json()).lessons;
      return lessons[0];
    }, "the saved episode", 20000);
    const source = await (await fetch(`${page.origin}/api/library/lessons/${encodeURIComponent(lesson.lessonId)}/source-inputs`)).json();
    assert.equal(source.sourceInputs.input.text, text);
    assert.equal(source.sourceInputs.practiceFormat, "active_production_drill");
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
});

test("a normal free-text request without the shortcut sends exactly what was typed", async () => {
  await withPage(async (page) => {
    page.type("universalTextInput", "Ordering coffee politely.");
    page.click("generateBtn");
    const call = await waitFor(() => page.generateCalls()[0], "the generate request");
    const body = JSON.parse(call.body);
    assert.equal(body.input.text, "Ordering coffee politely.");
    assert.equal(body.practiceFormat, "auto");
    assert.equal(call.body.includes("Minna"), false, "the study context is not injected");

    // Let the generation finish before the page is closed.
    await waitFor(async () => (await (await fetch(`${page.origin}/api/library/lessons`)).json()).lessons.length === 1, "the saved episode", 20000);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }, { savedContext: { schemaVersion: 1, course: "minna_no_nihongo_2nd", currentLesson: 25, currentLessonStatus: "studying", encounteredThrough: 24, currentGrammarFocus: [TARA], languageForCues: "ru" } });
});

test("a saved context is loaded as saved, and a corrupt one is reported instead of replaced by the seed", async () => {
  await withPage(async (page) => {
    assert.equal(page.summary(), "Minna no Nihongo \u00B7 Lesson 30 (studying) \u00B7 focus I typed");
    assert.equal(page.byId("studyContextSeedNote").hidden, true);
  }, { savedContext: { schemaVersion: 1, course: "minna_no_nihongo_2nd", currentLesson: 30, currentLessonStatus: "studying", encounteredThrough: 12, currentGrammarFocus: ["focus I typed"], languageForCues: "ru" } });

  await withPage(async (page) => {
    assert.equal(page.summary(), "Study context is unavailable.");
    assert.match(page.error(), /invalid/);
    assert.equal(page.byId("studyContextPracticeBtn").disabled, true);
    // The learner can still recover from the card: Save replaces the file and keeps a copy of it.
    assert.equal(page.byId("studyContextEditBtn").disabled, false);
    assert.match(page.error(), /a copy of the unreadable file is kept/);

    page.click("studyContextEditBtn");
    assert.equal(page.byId("studyContextLessonInput").value, "");
    page.type("studyContextLessonInput", "25");
    page.type("studyContextEncounteredInput", "24");
    page.type("studyContextFocusInput", `${TARA}, ${TEMO}`);
    page.click("studyContextSaveBtn");
    await waitFor(() => /Saved/.test(page.status()), "the recovery save");
    assert.equal(page.error(), "");
    assert.equal(page.summary(), `Minna no Nihongo \u00B7 Lesson 25 (studying) \u00B7 ${TARA} / ${TEMO}`);
    assert.equal(page.byId("studyContextPracticeBtn").disabled, false);
    const copy = path.join(path.dirname(page.studyContextFile), "study-context.corrupt.json");
    assert.equal(JSON.parse(fs.readFileSync(copy, "utf8")).currentLesson, 99);
  }, { savedContext: { currentLesson: 99 } });
});

test("the controller refuses to prepare while a saved episode's inputs are being reused or a generation is running", async () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const dom = new JSDOM(html);
  const { document } = dom.window;
  const context = { currentLesson: 25, currentLessonStatus: "studying", encounteredThrough: 24, currentGrammarFocus: [TARA], languageForCues: "ru" };
  const fetchImpl = async () => ({ ok: true, json: async () => ({ status: "ok", studyContext: context, isSeed: false }) });
  const writes = [];
  let reusing = true;
  let busy = false;
  const controller = StudyContext.createStudyContextController({
    document,
    fetchImpl,
    form: {
      getText: () => "",
      setText: (text) => writes.push(text),
      getFormat: () => "auto",
      setFormat: (format) => writes.push(format),
      setLength: (length) => writes.push(length),
      isBusy: () => busy,
      isReusing: () => reusing
    }
  });
  await controller.load();

  document.getElementById("studyContextPracticeBtn").click();
  assert.deepEqual(writes, []);
  assert.match(document.getElementById("studyContextStatus").textContent, /Press New/);

  reusing = false;
  busy = true;
  document.getElementById("studyContextPracticeBtn").click();
  assert.deepEqual(writes, []);

  busy = false;
  document.getElementById("studyContextPracticeBtn").click();
  assert.equal(writes.length, 3);
  assert.equal(writes[1], "active_production_drill");
  assert.equal(writes[2], "normal");
});

test("the page and script are wired: the card, its controls and the script tag exist, and app.js only prepares the form", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  for (const id of [
    "studyContextCard", "studyContextSummary", "studyContextSeedNote", "studyContextEditBtn", "studyContextPracticeBtn",
    "studyContextEditor", "studyContextLessonInput", "studyContextEncounteredInput", "studyContextFocusInput",
    "studyContextSaveBtn", "studyContextCancelBtn", "studyContextStatus", "studyContextError"
  ]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.ok(html.indexOf("scripts/study-context.js") < html.indexOf("scripts/app.js"));
  assert.ok(html.includes("Practice current lesson"));

  // The controller never reaches the generation route.
  const source = fs.readFileSync(path.join(__dirname, "..", "scripts", "study-context.js"), "utf8");
  assert.equal(source.includes("generate-episode"), false);
  assert.equal(/\/api\/(?!study-context)/.test(source), false);
});
