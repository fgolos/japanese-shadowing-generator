"use strict";

// Study Context and the Minna topic picker in the real page: the real server (mock
// providers, temp stores) serves the real index.html and scripts into jsdom, and the
// learner's clicks are simulated. fetch is wrapped only to RECORD calls, so the tests
// can prove that preparing a request never starts a generation.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");
const { webcrypto } = require("node:crypto");
const { TextEncoder } = require("node:util");

const { createAppServer } = require("../../server/index");
const { createStudyContextStore } = require("../../server/studyContextStore");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const StudyContext = require("../scripts/study-context.js");
const { buildOwnTextMemorizationPreview } = require("../scripts/app.js");
const catalogData = require("../../server/data/minna-catalog.json");

const TARA = "\uFF5E\u305F\u3089";
const TEMO = "\uFF5E\u3066\u3082";
const MOSHI = "\u3082\u3057";
const GENERATE_ROUTE = "/api/generate-episode";
const catalog = StudyContext.indexCatalog(catalogData);

function v2(overrides) {
  return {
    schemaVersion: 2,
    course: "minna_no_nihongo_2nd",
    currentLesson: 25,
    currentLessonStatus: "studying",
    currentFocusTopicIds: ["mn-25-tara", "mn-25-temo"],
    reviewTopicIds: [],
    legacyFocusText: [],
    languageForCues: "ru",
    ...overrides
  };
}

function v1(overrides) {
  return {
    schemaVersion: 1,
    course: "minna_no_nihongo_2nd",
    currentLesson: 25,
    currentLessonStatus: "studying",
    encounteredThrough: 24,
    currentGrammarFocus: [TARA],
    languageForCues: "ru",
    updatedAt: "2026-11-18T09:30:00.000Z",
    ...overrides
  };
}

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
  const projectId = "https://synthetic.supabase.co";
  if (options?.cutover) require("../../server/config/canonicalRuntime")
    .initializeCanonicalRuntime(path.join(base,"canonical"),[studyContextFile],null,{projectId,ownerId:require("node:crypto").randomUUID()});
  const server = createAppServer({
    env: options?.cutover ? { APP_MODE: "mock", CLOUD_LIBRARY_ENABLED: "1", CLOUD_LIBRARY_CUTOVER_APPROVED: "1",
      CLOUD_LIBRARY_CUTOVER_ROOT: path.join(base, "canonical"), SUPABASE_URL:projectId }
      : { ...process.env, EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" },
    ...(options?.cutover ? { cloudLibraryService: {} } : {}),
    artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    libraryStore: createLibraryStore({ libraryRoot: path.join(base, "library") }),
    studyContextStore: createStudyContextStore({ filePath: studyContextFile })
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const calls = [];
  const virtualConsole = new VirtualConsole(); // jsdom cannot play audio; that noise is irrelevant here.
  const dom = await JSDOM.fromURL(`${origin}/create`, {
    runScripts: "dangerously",
    resources: "usable",
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      Object.defineProperty(window, "crypto", { value: webcrypto, configurable: true });
      window.TextEncoder = TextEncoder;
      window.fetch = (url, init) => {
        calls.push({ method: (init && init.method) || "GET", url: String(url), body: init && init.body ? String(init.body) : null });
        // Node fetch does not supply the Origin that a browser attaches to same-origin writes.
        return fetch(new URL(url, origin), init?.method === "PUT" ? { ...init, headers: { ...init.headers, Origin: origin } } : init);
      };
    }
  });
  const document = dom.window.document;
  const byId = (id) => document.getElementById(id);
  const page = {
    origin,
    calls,
    byId,
    document,
    window: dom.window,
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
    section: (lesson) => document.querySelector(`details[data-lesson="${lesson}"]`),
    box: (topicId) => document.querySelector(`.study-context-topic[data-topic-id="${topicId}"] input`),
    visibleLessons: () => [...document.querySelectorAll("details.study-context-lesson")]
      .filter((section) => !section.hidden).map((section) => Number(section.dataset.lesson)),
    visibleTopics: () => [...document.querySelectorAll(".study-context-topic")]
      .filter((row) => !row.hidden && !row.closest("details").hidden).map((row) => row.dataset.topicId),
    tick(topicId) { page.box(topicId).click(); },
    status: () => byId("studyContextStatus").textContent,
    error: () => byId("studyContextError").textContent,
    summary: () => byId("studyContextSummary").textContent,
    savedContext: async () => (await (await fetch(`${origin}/api/study-context`)).json())
  };
  try {
    await waitFor(() => !/^Загружаю/.test(page.summary()), "the study context to load");
    // Let the app finish its own startup. The generator no longer loads the lessons list on entry.
    await waitFor(() => byId("nav").querySelector('.mode-badge[data-mode="mock"]'), "the app to finish starting");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await fn(page);
  } finally {
    dom.window.close();
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
}

async function saveAndWait(page) {
  page.click("studyContextSaveBtn");
  // The status text of an earlier save lingers, so wait for the editor to close.
  await waitFor(() => page.byId("studyContextEditor").hidden && /Сохранено/.test(page.status()), "the save");
}

function prepareOwnTextPreview(page, source, titleMode) {
  page.choose("practiceFormatSelect", "own_text_memorization");
  page.type("universalTextInput", source);
  page.choose("memorizationTitleMode", titleMode);
  page.click("memorizationManualBtn");
}

test("the card shows the seed topics, labelled as unsaved, and the generate form starts untouched", async () => {
  await withPage(async (page) => {
    assert.equal(page.summary(), `Minna no Nihongo \u00B7 Урок 25 (изучаю) \u00B7 ${TARA}, ${TEMO}`);
    assert.equal(page.byId("studyContextSeedNote").hidden, false);
    assert.equal(page.byId("studyContextPracticeBtn").disabled, false);
    // Normal generation is unchanged: nothing is injected into the form.
    assert.equal(page.byId("universalTextInput").value, "");
    assert.equal(page.byId("practiceFormatSelect").value, "auto");
    assert.equal(page.byId("generateBtn").disabled, true);
    assert.deepEqual(page.generateCalls(), []);
    assert.ok(page.calls.some((call) => call.url === "/api/minna-catalog"), "the page reads the catalog from the server");
  });
});

test("canonical study context: local editor reads and saves with its per-run token", async () => {
  await withPage(async page => {
    page.click("studyContextEditBtn");
    page.tick("mn-25-moshi");
    await saveAndWait(page);
    assert.ok((await page.savedContext()).studyContext.currentFocusTopicIds.includes("mn-25-moshi"));
  }, { cutover: true });
});

test("own-text memorization shows the editable plan before confirmation and sends no early generation request", async () => {
  await withPage(async (page) => {
    const original = "私が一番欲しい物\n\n"
      + "私が今一番欲しい物はドラえもんの「どこでもドア」です。\n"
      + "日本が大好きですが、リトアニアからとても遠いです。\n"
      + "それに、飛行機のチケットは高いです。\n\n"
      + "このドアがあったら、毎日日本へ行くことができます。\n"
      + "仕事が終わったら、京都に行って、そこで晩ご飯を食べたいです。\n"
      + "暇な時間が一時間だけでも、日本人の友だちと会うことができます。\n\n"
      + "日本人とたくさん話したいです。\n"
      + "そうしたら、日本語も上手になると思います。";
    page.choose("practiceFormatSelect", "own_text_memorization");
    page.type("universalTextInput", original);
    page.choose("memorizationTitleMode", "first_block");
    assert.equal(page.byId("generateBtn").textContent, "Создать занятие");
    assert.equal(page.byId("universalImageField").hidden, true);
    page.click("memorizationManualBtn");

    assert.equal(page.byId("memorizationPreview").hidden, false);
    assert.equal(page.byId("generateBtn").hidden, true, "automatic creation cannot silently discard manual edits");
    assert.match(page.byId("memorizationPreviewNotice").textContent, /8 предложений, 3 абзаца/);
    assert.match(page.byId("memorizationSourceContent").textContent, /私が一番欲しい物/);
    assert.equal(page.byId("memorizationSourceContent").querySelectorAll(".memorization-paragraph").length, 3);
    assert.equal(page.byId("memorizationStages").querySelectorAll(".memorization-stage").length, 5);
    const expectedParagraphSteps = buildOwnTextMemorizationPreview(original, { titleMode: "first_block" })
      .stages.find((stage) => stage.id === "paragraph-recall").items[0].steps.slice(1).join(" → ");
    const paragraphStage = page.byId("memorizationStages").querySelectorAll(".memorization-stage")[3];
    assert.ok(paragraphStage.textContent.includes(expectedParagraphSteps));
    assert.doesNotMatch(paragraphStage.textContent, /Пауза 30 с → JA 1\.0: весь/u);
    assert.doesNotMatch(page.document.body.textContent, /Создание аудио по этому плану пока недоступно/);
    assert.deepEqual(page.generateCalls(), []);
    page.click("memorizationManualBtn");
    assert.equal(page.byId("memorizationPreview").hidden, true);
    assert.equal(page.byId("generateBtn").hidden, false);
  });
});

test("own-text creates from a single click without manually supplying meanings", async () => {
  await withPage(async (page) => {
    const source = "\n京都へ行きます。週末は本を読みます。\n";
    page.choose("practiceFormatSelect", "own_text_memorization");
    page.type("universalTextInput", source);
    assert.equal(page.byId("memorizationTitleFields").hidden, true);
    page.click("generateBtn");
    page.click("generateBtn");
    const call = await waitFor(() => page.generateCalls()[0], "the text-only request");
    const request = JSON.parse(call.body);
    assert.equal(request.input.text, source);
    assert.equal("ownTextConfirmation" in request, false);
    const lesson = await waitFor(async () => {
      const lessons = (await (await fetch(`${page.origin}/api/library/lessons`)).json()).lessons;
      return lessons[0];
    }, "the generated lesson", 30000);
    const saved = await (await fetch(`${page.origin}/api/library/lessons/${lesson.lessonId}`)).json();
    assert.equal(saved.generationResult.episode.ownTextMemorization.source, source);
    assert.equal(saved.generationResult.episode.ownTextMemorization.titleMode, "none");
    assert.equal(page.generateCalls().length, 1);
  });
});

test("the original titled essay also creates from text alone", async () => {
  await withPage(async (page) => {
    const source = "私が一番欲しい物\n\n"
      + "私が今一番欲しい物はドラえもんの「どこでもドア」です。\n"
      + "日本が大好きですが、リトアニアからとても遠いです。\n"
      + "それに、飛行機のチケットは高いです。\n\n"
      + "このドアがあったら、毎日日本へ行くことができます。\n"
      + "仕事が終わったら、京都に行って、そこで晩ご飯を食べたいです。\n"
      + "暇な時間が一時間だけでも、日本人の友だちと会うことができます。\n\n"
      + "日本人とたくさん話したいです。\n"
      + "そうしたら、日本語も上手になると思います。";
    page.choose("practiceFormatSelect", "own_text_memorization");
    page.type("universalTextInput", source);
    page.click("generateBtn");
    const call = await waitFor(() => page.generateCalls()[0], "the text-only request");
    assert.equal("ownTextConfirmation" in JSON.parse(call.body), false);
    const lesson = await waitFor(async () => {
      const lessons = (await (await fetch(`${page.origin}/api/library/lessons`)).json()).lessons;
      return lessons[0];
    }, "the generated titled essay", 30000);
    const saved = await (await fetch(`${page.origin}/api/library/lessons/${lesson.lessonId}`)).json();
    assert.equal(saved.generationResult.episode.ownTextMemorization.source, source);
    assert.equal(saved.generationResult.episode.ownTextMemorization.title, "私が一番欲しい物");
    assert.equal(saved.generationResult.episode.ownTextMemorization.sentences.length, 8);
  });
});

test("an unfinished own-text sentence gets an actionable error", async () => {
  await withPage(async (page) => {
    page.choose("practiceFormatSelect", "own_text_memorization");
    page.type("universalTextInput", "京都へ行きます");
    page.click("generateBtn");
    await waitFor(() => !page.byId("errorPanel").hidden, "the source-boundary error");
    assert.match(page.byId("errorList").textContent, /закончите каждое предложение знаком/);
    assert.equal(page.byId("universalTextInput").value, "京都へ行きます");
  });
});

test("default hints are included in the immutable confirmation and the exact source is submitted", async () => {
  await withPage(async (page) => {
    const source = "\n私の週末\n\n京都へ行きます。 \n\n週末は本を読みます。\n";
    page.choose("practiceFormatSelect", "own_text_memorization");
    page.type("universalTextInput", source);
    page.choose("memorizationTitleMode", "first_block");
    page.click("memorizationManualBtn");

    let meanings = page.document.querySelectorAll(".memorization-meaning-input");
    assert.equal(meanings.length, 2);
    meanings[0].value = "Я поеду в Киото.";
    meanings[0].dispatchEvent(new page.window.Event("input", { bubbles: true }));
    meanings = page.document.querySelectorAll(".memorization-meaning-input");
    meanings[1].value = "По выходным я читаю книги.";
    meanings[1].dispatchEvent(new page.window.Event("input", { bubbles: true }));

    assert.match(page.byId("memorizationStages").textContent, /Я поеду в Киото/);
    assert.doesNotMatch(page.byId("memorizationStages").textContent, /смысл не заполнен/);
    assert.equal(page.byId("memorizationConfirmBtn").disabled, false);
    assert.deepEqual(
      [...page.document.querySelectorAll(".memorization-hint-input")].map((input) => input.value),
      ["京都へ行", "週末は本を"]
    );
    page.click("memorizationConfirmBtn");
    await waitFor(() => page.generateCalls().length === 1, "the confirmed request");
    const request = JSON.parse(page.generateCalls()[0].body);
    assert.equal(request.input.text, source);
    assert.deepEqual(request.input.images, []);
    assert.deepEqual(Object.keys(request.ownTextConfirmation.meanings).sort(), ["S1", "S2"]);
    assert.deepEqual(request.ownTextConfirmation.hints, { P1: "京都へ行", P2: "週末は本を" });
    assert.equal(request.ownTextConfirmation.title, "私の週末");
    assert.match(request.ownTextConfirmation.sourceRevision, /^[a-f0-9]{64}$/u);
  });
});

test("current lesson topics stay out of an own-text request and survive switching back", async () => {
  await withPage(async (page) => {
    page.click("studyContextPracticeBtn");
    assert.equal(page.byId("studySelectionNotice").hidden, false);
    prepareOwnTextPreview(page, "京都へ行きます。", "none");
    assert.equal(page.byId("studySelectionNotice").hidden, true);
    page.choose("practiceFormatSelect", "active_production_drill");
    assert.equal(page.byId("studySelectionNotice").hidden, false);
    page.choose("practiceFormatSelect", "own_text_memorization");
    page.click("memorizationManualBtn");
    const meaning = page.document.querySelector(".memorization-meaning-input");
    meaning.value = "Я поеду в Киото.";
    meaning.dispatchEvent(new page.window.Event("input", { bubbles: true }));
    page.click("memorizationConfirmBtn");
    const call = await waitFor(() => page.generateCalls()[0], "the confirmed own-text request");
    const body = JSON.parse(call.body);
    assert.equal("studySelection" in body, false);
    assert.deepEqual(body.input.images, []);
    const saved = await waitFor(async () => {
      const lessons = (await (await fetch(`${page.origin}/api/library/lessons`)).json()).lessons;
      return lessons[0];
    }, "the generated episode", 20000);
    assert.ok(saved.lessonId);
  });
});

test("an explicitly emptied default hint blocks confirmation", async () => {
  await withPage(async (page) => {
    prepareOwnTextPreview(page, "京都へ行きます。", "none");
    const meaning = page.document.querySelector(".memorization-meaning-input");
    meaning.value = "Я поеду в Киото.";
    meaning.dispatchEvent(new page.window.Event("input", { bubbles: true }));
    const hint = page.document.querySelector(".memorization-hint-input");
    hint.value = "";
    hint.dispatchEvent(new page.window.Event("input", { bubbles: true }));

    assert.equal(page.byId("memorizationConfirmBtn").disabled, true);
    assert.deepEqual(page.generateCalls(), []);
  });
});

test("confirmation locks edits and rejects a source changed while its hash is pending", async () => {
  await withPage(async (page) => {
    prepareOwnTextPreview(page, "京都へ行きます。", "none");
    const meaning = page.document.querySelector(".memorization-meaning-input");
    meaning.value = "Я поеду в Киото.";
    meaning.dispatchEvent(new page.window.Event("input", { bubbles: true }));

    let resolveDigest;
    let digestCalls = 0;
    Object.defineProperty(page.window, "crypto", {
      configurable: true,
      value: {
        subtle: {
          digest() {
            digestCalls += 1;
            return new Promise((resolve) => { resolveDigest = resolve; });
          }
        }
      }
    });

    page.click("memorizationConfirmBtn");
    await waitFor(() => digestCalls === 1, "the SHA-256 request to start");
    assert.equal(page.byId("memorizationConfirmBtn").disabled, true);
    assert.equal(meaning.disabled, true);
    page.byId("memorizationConfirmBtn").dispatchEvent(new page.window.Event("click", { bubbles: true }));
    assert.equal(digestCalls, 1, "duplicate confirmation cannot start another digest");

    const sourceInput = page.byId("universalTextInput");
    sourceInput.value = "週末は本を読みます。";
    sourceInput.dispatchEvent(new page.window.Event("input", { bubbles: true }));
    resolveDigest(new Uint8Array(32).buffer);
    await waitFor(() => page.byId("errorPanel").hidden === false, "the stale confirmation warning");
    assert.deepEqual(page.generateCalls(), []);
  });
});

test("switching formats while confirmation is hashing cannot submit the stale own-text payload", async () => {
  await withPage(async (page) => {
    prepareOwnTextPreview(page, "京都へ行きます。", "none");
    const meaning = page.document.querySelector(".memorization-meaning-input");
    meaning.value = "Я поеду в Киото.";
    meaning.dispatchEvent(new page.window.Event("input", { bubbles: true }));

    let resolveDigest;
    Object.defineProperty(page.window, "crypto", {
      configurable: true,
      value: {
        subtle: {
          digest() {
            return new Promise((resolve) => { resolveDigest = resolve; });
          }
        }
      }
    });

    page.click("memorizationConfirmBtn");
    await waitFor(() => typeof resolveDigest === "function", "the SHA-256 request to start");
    const format = page.byId("practiceFormatSelect");
    format.value = "active_production_drill";
    format.dispatchEvent(new page.window.Event("change", { bubbles: true }));
    resolveDigest(new Uint8Array(32).buffer);
    await waitFor(() => page.byId("errorPanel").hidden === false, "the stale mode warning");
    assert.deepEqual(page.generateCalls(), []);
  });
});

test("retry refuses a previously confirmed own-text plan after the source changes", async () => {
  await withPage(async (page) => {
    prepareOwnTextPreview(page, "京都へ行きます。", "none");
    const meaning = page.document.querySelector(".memorization-meaning-input");
    meaning.value = "Я поеду в Киото.";
    meaning.dispatchEvent(new page.window.Event("input", { bubbles: true }));

    const originalFetch = page.window.fetch;
    page.window.fetch = (url, init) => {
      if (String(url) === "/api/generate-episode?streamProgress=1") {
        page.calls.push({
          method: (init && init.method) || "GET",
          url: String(url),
          body: init && init.body ? String(init.body) : null
        });
        return Promise.resolve({
          body: null,
          headers: { get: () => "application/json" },
          json: async () => ({
            status: "error",
            retryable: true,
            errorCodes: ["PROVIDER_ERROR"],
            userMessage: "Mock failure for stale-retry coverage."
          })
        });
      }
      return originalFetch(url, init);
    };

    page.click("memorizationConfirmBtn");
    await waitFor(() => page.byId("retryGenerateBtn").hidden === false, "the retry option");
    assert.equal(page.generateCalls().length, 1);

    const sourceInput = page.byId("universalTextInput");
    sourceInput.value = "京都で本を読みます。";
    sourceInput.dispatchEvent(new page.window.Event("input", { bubbles: true }));
    page.click("retryGenerateBtn");
    await waitFor(() => /план изменился после неудачной попытки/i.test(page.byId("errorList").textContent), "the stale-plan warning");
    assert.equal(page.generateCalls().length, 1, "stale retry sends no second generation request");
  });
});

test("confirmation fails closed when Web Crypto is unavailable", async () => {
  await withPage(async (page) => {
    prepareOwnTextPreview(page, "京都へ行きます。", "none");
    const meaning = page.document.querySelector(".memorization-meaning-input");
    meaning.value = "Я поеду в Киото.";
    meaning.dispatchEvent(new page.window.Event("input", { bubbles: true }));
    Object.defineProperty(page.window, "crypto", { configurable: true, value: {} });

    page.click("memorizationConfirmBtn");
    await waitFor(() => page.byId("errorPanel").hidden === false, "the crypto support warning");
    assert.deepEqual(page.generateCalls(), []);
    assert.match(page.byId("errorList").textContent, /SHA-256/);
  });
});

test("own-text title and hint edits remain generic, strict, and current after the preview is rebuilt", async () => {
  await withPage(async (page) => {
    const original = "日本へ行こう！\n\n京都へ行きます。週末は本を読みます。\n\n友達に会います。";
    page.choose("practiceFormatSelect", "own_text_memorization");
    page.type("universalTextInput", original);

    const titleMode = page.byId("memorizationTitleMode");
    assert.equal(titleMode.value, "pending");
    assert.match(page.byId("memorizationTitleCandidate").textContent, /日本へ行こう/);
    page.choose("memorizationTitleMode", "none");
    page.choose("memorizationTitleMode", "pending");
    page.click("memorizationManualBtn");
    assert.match(page.byId("memorizationPreviewWarning").textContent, /Название не выбрано/);
    page.choose("memorizationTitleMode", "none");

    const staleHint = "京都へ行きます。週";
    let hint = page.document.querySelector('.memorization-hint-input[data-hint-for="P2"]');
    hint.value = staleHint;
    hint.dispatchEvent(new page.document.defaultView.Event("input", { bubbles: true }));
    assert.match(page.document.querySelector('[data-hint-status-for="P2"]').textContent, /Не проверено/);
    assert.match(page.byId("memorizationPreviewWarning").textContent, /P2: подсказка/);

    page.choose("memorizationTitleMode", "first_block");
    assert.equal(page.byId("memorizationSourceContent").querySelector(".memorization-title").textContent.includes("日本へ行こう！"), true);
    hint = page.document.querySelector('.memorization-hint-input[data-hint-for="P1"]');
    assert.notEqual(hint.value, staleHint, "title changes clear paragraph-keyed hints before IDs shift");
    assert.match(page.document.querySelector('[data-hint-status-for="P1"]').textContent, /Проверено/);

    hint.value = "京都へ";
    hint.dispatchEvent(new page.document.defaultView.Event("input", { bubbles: true }));
    page.type("universalTextInput", "東京へ行きます。\n\n友達に会います。");
    assert.equal(titleMode.value, "pending", "source edits require a fresh title decision");
    assert.match(page.byId("memorizationTitleCandidate").textContent, /東京へ行きます/);
    page.click("memorizationManualBtn");
    hint = page.document.querySelector('.memorization-hint-input[data-hint-for="P1"]');
    assert.notEqual(hint.value, "京都へ", "source edits clear hints from the previous source");
    assert.deepEqual(page.generateCalls(), []);
  });
});

test("memorization source is rendered literally in the DOM, including leading newlines and markup-like text", async () => {
  await withPage(async (page) => {
    page.choose("practiceFormatSelect", "own_text_memorization");
    page.type("universalTextInput", "\n  京都へ行きます。 <img src=x onerror=alert(1)>\n\n  友達に会います。  ");
    const original = page.byId("universalTextInput").value;
    page.choose("memorizationTitleMode", "none");
    page.click("memorizationManualBtn");

    const source = page.byId("memorizationSourceContent");
    const originalBlock = source.querySelector(".memorization-original");
    assert.equal(originalBlock.textContent, original);
    assert.equal(originalBlock.getAttribute("data-source-start"), "0");
    assert.equal(originalBlock.getAttribute("data-source-end"), String(original.length));
    assert.equal(source.querySelector("img"), null, "source markup remains text instead of becoming DOM elements");
    const sentence = source.querySelector("li[data-source-start]");
    const start = Number(sentence.getAttribute("data-source-start"));
    const end = Number(sentence.getAttribute("data-source-end"));
    assert.equal(original.slice(start, end), "京都へ行きます。");
    assert.deepEqual(page.generateCalls(), []);
  });
});

test("Practice current lesson prepares a visible, editable request with Active Production Drill and starts nothing", async () => {
  await withPage(async (page) => {
    page.click("studyContextPracticeBtn");
    const text = page.byId("universalTextInput").value;
    assert.equal(text, StudyContext.buildPracticeRequest((await page.savedContext()).studyContext, catalog).text);
    assert.ok(text.includes(`Grammar targets to practise: ${TARA} (`));
    assert.match(text, /lessons 1\u201324 encountered, not necessarily mastered; currently studying lesson 25/);
    assert.equal(page.byId("practiceFormatSelect").value, "active_production_drill");
    assert.equal(page.byId("generateBtn").disabled, false, "ready, but waiting for the learner");
    assert.match(page.status(), /Пока ничего не создано/);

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
    assert.match(page.status(), /уже подготовлен/);

    // Switching to another existing format leaves the request alone, and clicking again keeps that choice.
    for (const format of ["dialogue_practice", "progressive_sentence_drill", "guided_grammar_lesson", "auto"]) {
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
    assert.match(page.status(), /оставлен как вы написали/);
    assert.deepEqual(page.generateCalls(), []);
  });
});

test("the picker opens on the current lesson, lists its catalog topics with their roles, and keeps later lessons out of the way", async () => {
  await withPage(async (page) => {
    page.click("studyContextEditBtn");
    assert.equal(page.byId("studyContextEditor").hidden, false);
    assert.equal(page.byId("studyContextLessonInput").value, "25");

    assert.equal(page.section(25).open, true, "the current lesson is expanded");
    assert.equal(page.section(24).open, false);
    assert.ok(page.visibleLessons().every((lesson) => lesson <= 25), "later lessons are hidden by default");
    assert.deepEqual(
      [...page.section(25).querySelectorAll(".study-context-topic")].map((row) => row.dataset.topicId),
      ["mn-25-tara", "mn-25-temo", "mn-25-moshi", "mn-25-subordinate-subject"]
    );
    assert.equal(page.box("mn-25-tara").checked, true);
    assert.equal(page.box("mn-25-temo").checked, true);
    assert.equal(page.box("mn-25-moshi").checked, false);
    // The role of each topic is visible, and comes from the catalog.
    const kinds = [...page.section(25).querySelectorAll(".study-context-topic-kind")].map((node) => node.textContent);
    assert.deepEqual(kinds, ["грамматика", "грамматика", "слово-помощник", "правило употребления"]);
    assert.match(page.byId("studyContextSelectionCount").textContent, /Выбрано для практики: 2\. Прошлых тем оставлено для повторения: 0\./);
  });
});

test("ticking several topics, including a supporting word, prepares one request that keeps their roles apart", async () => {
  await withPage(async (page) => {
    page.click("studyContextEditBtn");
    page.tick("mn-25-moshi");
    assert.match(page.byId("studyContextSelectionCount").textContent, /Выбрано для практики: 3\./);
    await saveAndWait(page);

    const saved = (await page.savedContext()).studyContext;
    assert.deepEqual(saved.currentFocusTopicIds, ["mn-25-tara", "mn-25-temo", "mn-25-moshi"]);
    assert.equal(page.summary(), `Minna no Nihongo \u00B7 Урок 25 (изучаю) \u00B7 ${TARA}, ${TEMO}, ${MOSHI}`);

    page.click("studyContextPracticeBtn");
    const text = page.byId("universalTextInput").value;
    const lines = text.split("\n");
    const targets = lines.find((line) => line.startsWith("Grammar targets"));
    const supporting = lines.find((line) => line.startsWith("Supporting words"));
    assert.ok(targets.includes(TARA) && targets.includes(TEMO) && !targets.includes(MOSHI));
    assert.ok(supporting.includes(MOSHI) && /never make them a stand-alone drill/.test(supporting));
    assert.match(text, /Catalog topic ids \(reference\): mn-25-tara, mn-25-temo, mn-25-moshi\./);
    assert.equal(page.byId("practiceFormatSelect").value, "active_production_drill");
    assert.deepEqual(page.generateCalls(), []);
  });
});

test("selecting only a supporting word is allowed and prepared as context, not as a forced exercise", async () => {
  await withPage(async (page) => {
    page.click("studyContextEditBtn");
    page.tick("mn-25-tara");
    page.tick("mn-25-temo");
    page.tick("mn-25-moshi");
    await saveAndWait(page);
    page.click("studyContextPracticeBtn");
    const text = page.byId("universalTextInput").value;
    assert.equal(text.includes("Grammar targets to practise"), false);
    assert.match(text, /No stand-alone grammar target is selected/);
    assert.ok(text.includes(MOSHI));
  });
});

test("an empty selection is explained, and the lesson shortcut stays unavailable", async () => {
  await withPage(async (page) => {
    page.click("studyContextEditBtn");
    page.tick("mn-25-tara");
    page.tick("mn-25-temo");
    await saveAndWait(page);

    assert.equal((await page.savedContext()).studyContext.currentFocusTopicIds.length, 0);
    assert.equal(page.summary(), "Minna no Nihongo \u00B7 Урок 25 (изучаю) \u00B7 темы не выбраны");
    assert.equal(page.byId("studyContextPracticeBtn").disabled, true);
    assert.match(page.status(), /отметьте хотя бы одну тему текущего урока/);
    assert.match(page.status(), /Один номер урока не говорит, что именно тренировать/);
    assert.equal(page.byId("universalTextInput").value, "");
  });
});

test("earlier lessons can be searched and ticked for review: stored, never added to the current request", async () => {
  await withPage(async (page) => {
    page.click("studyContextEditBtn");
    // A search finds a topic by its Japanese label and opens its lesson.
    page.type("studyContextSearchInput", "\u3053\u3068\u304C \u3042\u308A\u307E\u3059");
    assert.deepEqual(page.visibleTopics(), ["mn-19-koto-ga-arimasu"]);
    assert.equal(page.section(19).open, true);
    page.tick("mn-19-koto-ga-arimasu");
    assert.equal(page.box("mn-19-koto-ga-arimasu").closest(".study-context-topic").classList.contains("is-review"), true);

    page.type("studyContextSearchInput", "");
    assert.ok(page.visibleTopics().length > 100, "clearing the search shows the topics again");
    page.tick("mn-24-kuremasu");
    assert.match(page.byId("studyContextSelectionCount").textContent, /Выбрано для практики: 2\. Прошлых тем оставлено для повторения: 2\./);
    await saveAndWait(page);

    const saved = (await page.savedContext()).studyContext;
    assert.deepEqual(saved.reviewTopicIds, ["mn-19-koto-ga-arimasu", "mn-24-kuremasu"]);
    assert.deepEqual(saved.currentFocusTopicIds, ["mn-25-tara", "mn-25-temo"], "review ticks do not become the focus");
    assert.match(page.summary(), /Повторение: 2 темы$/);

    page.click("studyContextPracticeBtn");
    const text = page.byId("universalTextInput").value;
    assert.equal(text.includes("mn-19-koto-ga-arimasu") || text.includes("mn-24-kuremasu"), false);
    assert.deepEqual(page.generateCalls(), []);
  });
});

test("later lessons are preview-only: hidden by default, never selectable, and never used for the current lesson", async () => {
  await withPage(async (page) => {
    page.click("studyContextEditBtn");
    assert.equal(page.section(26).hidden, true);
    assert.equal(page.section(50).hidden, true);

    page.byId("studyContextPreviewToggle").click();
    assert.equal(page.section(26).hidden, false);
    assert.equal(page.section(26).classList.contains("is-preview"), true);
    assert.equal(page.box("mn-26-n-desu").disabled, true);
    page.section(26).open = true;
    page.tick("mn-26-n-desu");
    assert.equal(page.box("mn-26-n-desu").checked, false, "a disabled preview box cannot be ticked");
    assert.match(page.byId("studyContextSelectionCount").textContent, /Выбрано для практики: 2\./);

    page.byId("studyContextPreviewToggle").click();
    assert.equal(page.section(26).hidden, true);
    await saveAndWait(page);
    const saved = (await page.savedContext()).studyContext;
    assert.equal([...saved.currentFocusTopicIds, ...saved.reviewTopicIds].some((id) => id.startsWith("mn-26-")), false);
  });
});

test("changing the lesson drops the old lesson's topics from the selection and never moves them to review", async () => {
  await withPage(async (page) => {
    page.click("studyContextEditBtn");
    // Typing the new lesson digit by digit passes through other numbers ("2", then "26").
    page.type("studyContextLessonInput", "");
    page.type("studyContextLessonInput", "2");
    page.type("studyContextLessonInput", "26");
    assert.equal(page.section(26).open, true, "the new current lesson opens");
    assert.equal(page.box("mn-25-tara").checked, false, "lesson 25's topics are no longer ticked");
    assert.match(page.status(), /Прошлые уроки не считаются пройденными или освоенными/);
    assert.match(page.byId("studyContextSelectionCount").textContent, /Выбрано для практики: 0\. Прошлых тем оставлено для повторения: 0\./);

    await saveAndWait(page);
    const saved = (await page.savedContext()).studyContext;
    assert.equal(saved.currentLesson, 26);
    assert.deepEqual(saved.currentFocusTopicIds, []);
    assert.deepEqual(saved.reviewTopicIds, [], "moving on is not review");
    assert.equal("encounteredThrough" in saved, false);
    assert.equal(page.summary(), "Minna no Nihongo \u00B7 Урок 26 (изучаю) \u00B7 темы не выбраны");
    assert.equal(page.byId("studyContextPracticeBtn").disabled, true, "no topics, no shortcut");
    assert.equal(page.byId("studyContextSeedNote").hidden, true, "a saved context is no longer a seed");

    const onDisk = JSON.parse(fs.readFileSync(page.studyContextFile, "utf8"));
    assert.equal(onDisk.currentLesson, 26);
    assert.equal(JSON.stringify(onDisk).toLowerCase().includes("master"), false);

    // Returning to the lesson, a topic of lesson 26 can be picked and prepared.
    page.click("studyContextEditBtn");
    page.tick("mn-26-n-desu");
    await saveAndWait(page);
    page.click("studyContextPracticeBtn");
    const text = page.byId("universalTextInput").value;
    assert.match(text, /lesson 26/);
    assert.equal(text.includes(TARA), false, "the previous lesson's focus is gone");
    assert.match(text, /lessons 1\u201325 encountered, not necessarily mastered/);
  });
});

test("the shortcut refreshes unedited prepared text after the selection changes and never touches an edited one", async () => {
  await withPage(async (page) => {
    page.click("studyContextPracticeBtn");
    const old = page.byId("universalTextInput").value;
    page.choose("practiceFormatSelect", "dialogue_practice");

    page.click("studyContextEditBtn");
    page.tick("mn-25-temo");
    await saveAndWait(page);

    // The form still holds the OLD prepared request: it is not silently updated...
    assert.equal(page.byId("universalTextInput").value, old);
    // ...but the shortcut refreshes it because the learner has not edited it, and keeps their format.
    page.click("studyContextPracticeBtn");
    const refreshed = page.byId("universalTextInput").value;
    assert.equal(refreshed.includes(TEMO), false);
    assert.ok(refreshed.includes(TARA));
    assert.equal(page.byId("practiceFormatSelect").value, "dialogue_practice");

    // Once edited, a later change of context leaves the learner's text alone.
    const edited = `${refreshed}\nMy own note.`;
    page.type("universalTextInput", edited);
    page.click("studyContextEditBtn");
    page.tick("mn-25-temo");
    await saveAndWait(page);
    assert.equal((await page.savedContext()).studyContext.currentFocusTopicIds.length, 2);
    page.click("studyContextPracticeBtn");
    assert.equal(page.byId("universalTextInput").value, edited);
  });
});

test("typed free text stays available, belongs to its lesson, and a stale copy is refused by the server", async () => {
  await withPage(async (page) => {
    page.click("studyContextEditBtn");
    page.type("studyContextFocusInput", "my own note / another");
    await saveAndWait(page);
    assert.deepEqual((await page.savedContext()).studyContext.legacyFocusText, ["my own note", "another"]);
    page.click("studyContextPracticeBtn");
    assert.ok(page.byId("universalTextInput").value.includes("Other focus I typed myself: my own note, another."));

    // Changing the lesson clears the typed focus field when it still holds the old lesson's text.
    page.click("studyContextEditBtn");
    assert.equal(page.byId("studyContextFocusInput").value, "my own note / another");
    page.type("studyContextLessonInput", "26");
    assert.equal(page.byId("studyContextFocusInput").value, "");

    // Typing the same text again for the new lesson is refused.
    page.type("studyContextFocusInput", "my own note / another");
    page.click("studyContextSaveBtn");
    await waitFor(() => /прежний фокус/.test(page.error()), "the server refusal");
    assert.equal((await page.savedContext()).studyContext.currentLesson, 25, "nothing was saved");
  });
});

test("invalid input is explained in the card and saves nothing", async () => {
  await withPage(async (page) => {
    page.click("studyContextEditBtn");
    page.type("studyContextLessonInput", "51");
    page.click("studyContextSaveBtn");
    assert.match(page.error(), /от 1 до 50/);
    page.type("studyContextLessonInput", "");
    page.click("studyContextSaveBtn");
    assert.match(page.error(), /от 1 до 50/);

    const saved = await page.savedContext();
    assert.equal(saved.isSeed, true, "nothing was saved");
    assert.equal(saved.studyContext.currentLesson, 25);

    page.click("studyContextCancelBtn");
    assert.equal(page.byId("studyContextEditor").hidden, true);
    assert.equal(page.summary().includes("Урок 25"), true);
  });
});

test("only an explicit Generate click sends a request, with the existing contract and the visible text", async () => {
  await withPage(async (page) => {
    page.click("studyContextEditBtn");
    page.tick("mn-25-moshi");
    await saveAndWait(page);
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
    // Issue #82: the form sends no practiceLength; the server creates a long episode.
    assert.equal("practiceLength" in body, false);
    const allowed = new Set(["input", "practiceFormat", "studySelection"]);
    assert.deepEqual(Object.keys(body).filter((key) => !allowed.has(key)), [], "no new request fields");
    // The only new field is the explicit catalog selection the learner ticked, shown in a visible notice.
    assert.deepEqual(body.studySelection, { lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-temo", "mn-25-moshi"] });
    assert.equal(page.byId("studySelectionNotice").hidden, false);
    assert.equal(page.generateCalls().length, 1);

    // The saved episode keeps this exact snapshot.
    const lesson = await waitFor(async () => {
      const lessons = (await (await fetch(`${page.origin}/api/library/lessons`)).json()).lessons;
      return lessons[0];
    }, "the saved episode", 20000);
    const source = await (await fetch(`${page.origin}/api/library/lessons/${encodeURIComponent(lesson.lessonId)}/source-inputs`)).json();
    assert.equal(source.sourceInputs.input.text, text);
    assert.equal(source.sourceInputs.practiceFormat, "active_production_drill");
    assert.deepEqual(source.sourceInputs.studySelection, body.studySelection);
    assert.equal(lesson.study.intent, "current_lesson");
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
  }, { savedContext: v2() });
});

test("a saved v1 context is upgraded on load, with the learner told, and is only rewritten when they Save", async () => {
  await withPage(async (page) => {
    assert.equal(page.summary(), `Minna no Nihongo \u00B7 Урок 25 (изучаю) \u00B7 ${TARA}, my own note`);
    assert.equal(page.byId("studyContextSeedNote").hidden, true);
        assert.match(page.status(), /определяются по текущему уроку/);
    assert.equal(JSON.parse(fs.readFileSync(page.studyContextFile, "utf8")).schemaVersion, 1, "loading does not rewrite the file");

    page.click("studyContextEditBtn");
    assert.equal(page.box("mn-25-tara").checked, true);
    assert.equal(page.byId("studyContextFocusInput").value, "my own note");
    await saveAndWait(page);

    const stored = JSON.parse(fs.readFileSync(page.studyContextFile, "utf8"));
    assert.equal(stored.schemaVersion, 2);
    assert.deepEqual(stored.currentFocusTopicIds, ["mn-25-tara"]);
    assert.deepEqual(stored.legacyFocusText, ["my own note"]);
    assert.ok(fs.existsSync(path.join(path.dirname(page.studyContextFile), "study-context.v1.backup.json")));
    assert.match(page.status(), /^Сохранено/);
  }, { savedContext: v1({ currentGrammarFocus: [TARA, "my own note"] }) });
});

test("a saved context is loaded as saved, and a corrupt one is reported instead of replaced by the seed", async () => {
  await withPage(async (page) => {
    assert.equal(page.summary(), "Minna no Nihongo \u00B7 Урок 30 (изучаю) \u00B7 focus I typed");
    assert.equal(page.byId("studyContextSeedNote").hidden, true);
  }, { savedContext: v2({ currentLesson: 30, currentFocusTopicIds: [], legacyFocusText: ["focus I typed"] }) });

  await withPage(async (page) => {
    assert.equal(page.summary(), "Данные об обучении недоступны.");
    assert.match(page.error(), /повреждён/);
    assert.equal(page.byId("studyContextPracticeBtn").disabled, true);
    // The learner can still recover from the card: Save replaces the file and keeps a copy of it.
    assert.equal(page.byId("studyContextEditBtn").disabled, false);
    assert.match(page.error(), /копия нечитаемого файла сохраняется/);

    page.click("studyContextEditBtn");
    assert.equal(page.byId("studyContextLessonInput").value, "");
    page.type("studyContextLessonInput", "25");
    page.tick("mn-25-tara");
    await saveAndWait(page);
    assert.equal(page.error(), "");
    assert.equal(page.summary(), `Minna no Nihongo \u00B7 Урок 25 (изучаю) \u00B7 ${TARA}`);
    assert.equal(page.byId("studyContextPracticeBtn").disabled, false);
    const copy = path.join(path.dirname(page.studyContextFile), "study-context.corrupt.json");
    assert.equal(JSON.parse(fs.readFileSync(copy, "utf8")).currentLesson, 99);
  }, { savedContext: { currentLesson: 99 } });
});

function controllerHarness(options) {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const dom = new JSDOM(html);
  const { document } = dom.window;
  const context = v2({ currentFocusTopicIds: ["mn-25-tara"] });
  const fetchImpl = async (url) => {
    if (String(url) === "/api/minna-catalog") {
      if (options && options.catalogFails) {
        return { ok: false, json: async () => ({ status: "error", message: "boom" }) };
      }
      return { ok: true, json: async () => ({ status: "ok", catalog: catalogData }) };
    }
    return { ok: true, json: async () => ({ status: "ok", studyContext: context, isSeed: false }) };
  };
  const writes = [];
  const flags = { reusing: false, busy: false };
  const controller = StudyContext.createStudyContextController({
    document,
    fetchImpl,
    form: {
      getText: () => "",
      setText: (text) => writes.push(text),
      getFormat: () => "auto",
      setFormat: (format) => writes.push(format),
      isBusy: () => flags.busy,
      isReusing: () => flags.reusing
    }
  });
  return { controller, document, writes, flags };
}

test("the controller refuses to prepare while a saved episode's inputs are being reused or a generation is running", async () => {
  const { controller, document, writes, flags } = controllerHarness();
  await controller.load();

  flags.reusing = true;
  document.getElementById("studyContextPracticeBtn").click();
  assert.deepEqual(writes, []);
  assert.match(document.getElementById("studyContextStatus").textContent, /кнопкой «Создать»/);

  flags.reusing = false;
  flags.busy = true;
  document.getElementById("studyContextPracticeBtn").click();
  assert.deepEqual(writes, []);

  flags.busy = false;
  document.getElementById("studyContextPracticeBtn").click();
  assert.equal(writes.length, 2);
  assert.equal(writes[1], "active_production_drill");
});

test("without the catalog the card says so and offers neither the picker nor the shortcut", async () => {
  const { controller, document, writes } = controllerHarness({ catalogFails: true });
  await controller.load();
  assert.match(document.getElementById("studyContextError").textContent, /Не удалось загрузить каталог тем/);
  assert.equal(document.getElementById("studyContextPracticeBtn").disabled, true);
  assert.equal(document.getElementById("studyContextEditBtn").disabled, true);
  assert.deepEqual(writes, []);
});

test("the page and script are wired: the card, its controls and the script tag exist, and app.js only prepares the form", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  for (const id of [
    "studyContextCard", "studyContextSummary", "studyContextSeedNote", "studyContextEditBtn", "studyContextPracticeBtn",
    "studyContextEditor", "studyContextLessonInput", "studyContextSearchInput", "studyContextPicker",
    "studyContextPreviewToggle", "studyContextSelectionCount", "studyContextFocusInput",
    "studyContextSaveBtn", "studyContextCancelBtn", "studyContextStatus", "studyContextError"
  ]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.equal(html.includes("studyContextEncounteredInput"), false, "the redundant 'lessons encountered' field is gone");
  assert.ok(html.indexOf("scripts/study-context.js") < html.indexOf("scripts/app.js"));
  assert.ok(html.includes("Практика текущего урока"));

  // The controller never reaches the generation route.
  const source = fs.readFileSync(path.join(__dirname, "..", "scripts", "study-context.js"), "utf8");
  assert.equal(source.includes("generate-episode"), false);
  assert.equal(/\/api\/(?!study-context|minna-catalog)/.test(source), false);
});

// ---------------------------------------------------------------------------
// Mixed Review (issue #25) in the real page
// ---------------------------------------------------------------------------

const MIXED_TOPICS = {
  currentFocusTopicIds: ["mn-25-tara", "mn-25-temo"],
  reviewTopicIds: ["mn-23-toki-tense", "mn-23-to-conditional", "mn-24-te-form-give-receive"]
};
const MIXED_INTENT = { currentTopicIds: MIXED_TOPICS.currentFocusTopicIds, reviewTopicIds: MIXED_TOPICS.reviewTopicIds };

test("Mixed Review is disabled with an explanation until a current target and an earlier target are saved; Practice current lesson still works", async () => {
  await withPage(async (page) => {
    // The seed has current topics but nothing from earlier lessons.
    assert.equal(page.byId("studyContextMixedBtn").disabled, true);
    assert.equal(page.byId("studyContextMixedHint").hidden, false);
    assert.match(page.byId("studyContextMixedHint").textContent, /более раннего урока/);
    assert.match(page.byId("studyContextMixedHint").textContent, /слова-помощники и правила употребления не считаются/);
    assert.equal(page.byId("studyContextPracticeBtn").disabled, false, "the existing shortcut is independent");

    // Ticking an earlier TARGET makes it available.
    page.click("studyContextEditBtn");
    page.box("mn-23-toki-tense").closest("details").open = true;
    page.tick("mn-23-toki-tense");
    await saveAndWait(page);
    assert.equal(page.byId("studyContextMixedBtn").disabled, false);
    assert.match(page.byId("studyContextMixedHint").textContent, /4 заданий из 10 на текущий урок и 6 на прошлые темы/);

    // A supporting word alone from an earlier lesson is not enough.
    page.click("studyContextEditBtn");
    page.tick("mn-23-toki-tense");
    page.box("mn-18-nakanaka").closest("details").open = true;
    page.tick("mn-18-nakanaka");
    await saveAndWait(page);
    assert.equal(page.byId("studyContextMixedBtn").disabled, true);
    assert.match(page.byId("studyContextMixedHint").textContent, /слова-помощники и правила употребления не считаются/);
  });
});

test("Mixed Review prepares a visible, editable request with Active Production Drill, lists the topics, and starts nothing", async () => {
  await withPage(async (page) => {
    page.click("studyContextMixedBtn");
    const text = page.byId("universalTextInput").value;
    assert.match(text, /^Mixed review of my Minna no Nihongo grammar/);
    assert.ok(text.includes("Earlier grammar targets to review"));
    assert.equal(page.byId("practiceFormatSelect").value, "active_production_drill");
    assert.equal(page.byId("generateBtn").disabled, false);
    assert.match(page.status(), /Запрос смешанного повторения подготовлен/);
    assert.match(page.status(), /Пока ничего не создано/);

    // The topics that will be requested are visible before Generate.
    assert.equal(page.byId("mixedReviewNotice").hidden, false);
    const summary = page.byId("mixedReviewSummary").textContent;
    assert.ok(summary.includes(TARA) && summary.includes(TEMO));
    assert.match(summary, /\[урок 23\]/);
    assert.match(summary, /\[урок 24\]/);

    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(page.generateCalls(), [], "preparing never calls the generation API");
  }, { savedContext: v2(MIXED_TOPICS) });
});

test("only an explicit Generate sends the topic ids, and nothing else is added to the request", async () => {
  await withPage(async (page) => {
    page.click("studyContextMixedBtn");
    const text = page.byId("universalTextInput").value;
    assert.deepEqual(page.generateCalls(), []);

    page.click("generateBtn");
    const call = await waitFor(() => page.generateCalls()[0], "the explicit generate request");
    const body = JSON.parse(call.body);
    assert.equal(body.input.text, text);
    assert.equal(body.practiceFormat, "active_production_drill");
    // Issue #82: the form sends no practiceLength; the server creates a long episode.
    assert.equal("practiceLength" in body, false);
    assert.deepEqual(body.mixedReview, MIXED_INTENT);
    assert.deepEqual(Object.keys(body.mixedReview).sort(), ["currentTopicIds", "reviewTopicIds"]);
    const allowed = new Set(["input", "practiceFormat", "mixedReview"]);
    assert.deepEqual(Object.keys(body).filter((key) => !allowed.has(key)), []);
    assert.equal(page.generateCalls().length, 1);

    // The saved episode keeps the exact intent with its inputs.
    const lesson = await waitFor(async () => (await (await fetch(`${page.origin}/api/library/lessons`)).json()).lessons[0], "the saved episode", 20000);
    const source = await (await fetch(`${page.origin}/api/library/lessons/${encodeURIComponent(lesson.lessonId)}/source-inputs`)).json();
    assert.deepEqual(source.sourceInputs.mixedReview, MIXED_INTENT);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }, { savedContext: v2(MIXED_TOPICS) });
});

test("choosing another format or removing the notice drops the intent; a request without it is ordinary", async () => {
  await withPage(async (page) => {
    page.click("studyContextMixedBtn");
    assert.equal(page.byId("mixedReviewNotice").hidden, false);

    page.choose("practiceFormatSelect", "dialogue_practice");
    assert.equal(page.byId("mixedReviewNotice").hidden, true, "Mixed Review only exists as an Active Production Drill");
    page.click("generateBtn");
    const call = await waitFor(() => page.generateCalls()[0], "the generate request");
    const body = JSON.parse(call.body);
    assert.equal(body.practiceFormat, "dialogue_practice");
    assert.equal("mixedReview" in body, false);
    await waitFor(async () => (await (await fetch(`${page.origin}/api/library/lessons`)).json()).lessons.length === 1, "the saved episode", 20000);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }, { savedContext: v2(MIXED_TOPICS) });

  await withPage(async (page) => {
    page.click("studyContextMixedBtn");
    page.click("mixedReviewRemoveBtn");
    assert.equal(page.byId("mixedReviewNotice").hidden, true);
    page.click("generateBtn");
    const call = await waitFor(() => page.generateCalls()[0], "the generate request");
    const body = JSON.parse(call.body);
    assert.equal(body.practiceFormat, "active_production_drill");
    assert.equal("mixedReview" in body, false, "removed: an ordinary Active Production request");
    await waitFor(async () => (await (await fetch(`${page.origin}/api/library/lessons`)).json()).lessons.length === 1, "the saved episode", 20000);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }, { savedContext: v2(MIXED_TOPICS) });
});

test("shortcuts do not stack or overwrite: Practice after Mixed drops the intent, edits are kept, and no text is duplicated", async () => {
  await withPage(async (page) => {
    page.click("studyContextMixedBtn");
    const mixedText = page.byId("universalTextInput").value;
    page.click("studyContextMixedBtn");
    assert.equal(page.byId("universalTextInput").value, mixedText);
    assert.match(page.status(), /уже подготовлен/);
    assert.equal(mixedText.split("Mixed review of my").length - 1, 1);

    // The unedited Mixed Review text is replaced by the ordinary practice request, and the intent goes.
    page.click("studyContextPracticeBtn");
    assert.match(page.byId("universalTextInput").value, /^Practice my current Minna no Nihongo lesson/);
    assert.equal(page.byId("mixedReviewNotice").hidden, true);

    // And back again.
    page.click("studyContextMixedBtn");
    assert.equal(page.byId("universalTextInput").value, mixedText);
    assert.equal(page.byId("mixedReviewNotice").hidden, false);

    // An edit is never overwritten, and no new intent is attached by a refused click.
    page.click("mixedReviewRemoveBtn");
    const edited = `${mixedText}\nPlease use shop situations.`;
    page.type("universalTextInput", edited);
    page.click("studyContextMixedBtn");
    assert.equal(page.byId("universalTextInput").value, edited);
    assert.match(page.status(), /оставлен как вы написали/);
    assert.equal(page.byId("mixedReviewNotice").hidden, true);
    assert.deepEqual(page.generateCalls(), []);
  }, { savedContext: v2(MIXED_TOPICS) });
});

test("the Mixed Review page controls exist, and the controller never reaches the generation route", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  for (const id of ["studyContextMixedBtn", "studyContextMixedHint", "mixedReviewNotice", "mixedReviewSummary", "mixedReviewRemoveBtn"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  const source = fs.readFileSync(path.join(__dirname, "..", "scripts", "study-context.js"), "utf8");
  assert.equal(source.includes("generate-episode"), false);
});

test("the request builder sends mixedReview only with an Active Production Drill, and the reuse model carries saved topics only for it", () => {
  const app = require("../scripts/app.js");
  const base = { text: "x", images: [], mixedReview: { ...MIXED_INTENT, summary: "ignored" } };
  const ap = app.buildUniversalEpisodeRequestPayload({ ...base, practiceFormat: "active_production_drill" });
  assert.deepEqual(ap.mixedReview, MIXED_INTENT, "ids only; the summary text is never sent");
  for (const practiceFormat of ["auto", "dialogue_practice", "progressive_sentence_drill", "guided_grammar_lesson", "vocabulary_drill"]) {
    assert.equal("mixedReview" in app.buildUniversalEpisodeRequestPayload({ ...base, practiceFormat }), false, practiceFormat);
  }
  assert.equal("mixedReview" in app.buildUniversalEpisodeRequestPayload({ text: "x", practiceFormat: "active_production_drill" }), false);

  const model = (practiceFormat, mixedReview) => app.buildReusedInputsFormModel(
    { input: { text: "t", images: [] }, practiceFormat, practiceLength: "long", ...(mixedReview ? { mixedReview } : {}) },
    {}
  );
  assert.deepEqual(model("active_production_drill", MIXED_INTENT).mixedReview, MIXED_INTENT);
  assert.equal("mixedReview" in model("active_production_drill"), false, "ordinary episodes keep the model unchanged");
  assert.equal("mixedReview" in model("dialogue_practice", MIXED_INTENT), false);
});
// ---------------------------------------------------------------------------
// Real library metadata (issue #32): picker -> request -> saved library record -> search
// ---------------------------------------------------------------------------

async function waitForSavedCount(page, count) {
  return waitFor(async () => {
    const lessons = (await (await fetch(`${page.origin}/api/library/lessons`)).json()).lessons;
    return lessons.length === count ? lessons : null;
  }, `${count} saved episode(s)`, 20000);
}

const searchLibrary = async (page, query) => (await fetch(`${page.origin}/api/library/episodes?${query}`)).json();

test("an ordinary lesson-25 request saves its explicit tags, and the lean library finds it by exact and partial topic match", async () => {
  await withPage(async (page) => {
    page.click("studyContextPracticeBtn");
    assert.equal(page.byId("studySelectionNotice").hidden, false);
    assert.match(page.byId("studySelectionSummary").textContent, /Занятие будет сохранено с выбранными темами: урок 25/);
    assert.match(page.byId("studySelectionSummary").textContent, /Правка текста запроса ниже эти темы не меняет/);
    assert.equal(page.byId("studySelectionRemoveBtn").textContent.trim(), "Не сохранять темы");
    page.click("generateBtn");
    const call = await waitFor(() => page.generateCalls()[0], "the generate request");
    assert.deepEqual(JSON.parse(call.body).studySelection, { lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-temo"] });
    await waitForSavedCount(page, 1);

    const both = await searchLibrary(page, "topics=mn-25-tara,mn-25-temo");
    assert.equal(both.exact.length, 1, "the two requested topics match exactly");
    const record = both.exact[0].episode;
    assert.equal(record.lessonNumber, 25);
    assert.equal(record.intent, "current_lesson");
    assert.equal(record.goal, "speak");
    assert.deepEqual(record.requestedTopicIds, ["mn-25-tara", "mn-25-temo"]);
    assert.deepEqual(record.coverage, { basis: "requested", verified: false });
    assert.equal(record.audio, undefined, "no audio payload in a lean record");
    assert.equal(record.script, undefined);

    // One topic chosen: the episode covers it (plus an extra). A third, unrelated topic: partial.
    assert.equal((await searchLibrary(page, "topics=mn-25-tara")).exact.length, 1);
    const wider = await searchLibrary(page, "topics=mn-25-tara,mn-24-kuremasu");
    assert.equal(wider.exact.length, 0);
    assert.deepEqual(wider.partial[0].missingTopicIds, ["mn-24-kuremasu"]);
    // An unrelated topic does not match at all.
    const other = await searchLibrary(page, "topics=mn-24-kuremasu");
    assert.deepEqual([other.exact.length, other.partial.length], [0, 0]);
  });
});

test("only tara requested: searching tara and temo together is a partial match, never exact", async () => {
  await withPage(async (page) => {
    page.click("studyContextPracticeBtn");
    page.click("generateBtn");
    await waitForSavedCount(page, 1);
    const result = await searchLibrary(page, "topics=mn-25-tara,mn-25-temo");
    assert.equal(result.exact.length, 0);
    assert.deepEqual(result.partial[0].coveredTopicIds, ["mn-25-tara"]);
    assert.deepEqual(result.partial[0].missingTopicIds, ["mn-25-temo"]);
  }, { savedContext: v2({ currentFocusTopicIds: ["mn-25-tara"] }) });
});

test("removing the library tags saves an untagged episode that is never found by grammar", async () => {
  await withPage(async (page) => {
    page.click("studyContextPracticeBtn");
    page.click("studySelectionRemoveBtn");
    assert.equal(page.byId("studySelectionNotice").hidden, true);
    page.click("generateBtn");
    const call = await waitFor(() => page.generateCalls()[0], "the generate request");
    assert.equal("studySelection" in JSON.parse(call.body), false);
    await waitForSavedCount(page, 1);

    const result = await searchLibrary(page, "topics=mn-25-tara");
    assert.deepEqual([result.exact.length, result.partial.length], [0, 0], "the request text mentions tara, but no tag was chosen");
    const all = await searchLibrary(page, "");
    assert.equal(all.episodes.length, 1);
    assert.equal(all.episodes[0].intent, "custom");
    assert.deepEqual(all.episodes[0].requestedTopicIds, []);
  });
});

test("a Mixed Review saves its explicit ids and is found by a Mixed Review search without claiming coverage", async () => {
  await withPage(async (page) => {
    page.click("studyContextMixedBtn");
    page.click("generateBtn");
    const call = await waitFor(() => page.generateCalls()[0], "the generate request");
    assert.equal("studySelection" in JSON.parse(call.body), false, "mixedReview is the only source");
    await waitForSavedCount(page, 1);

    const query = `current=${MIXED_INTENT.currentTopicIds.join(",")}&review=${MIXED_INTENT.reviewTopicIds.join(",")}`;
    const result = await searchLibrary(page, query);
    assert.equal(result.exact.length, 1);
    const record = result.exact[0].episode;
    assert.equal(record.intent, "mixed_review");
    assert.equal(record.lessonNumber, 25);
    assert.deepEqual(record.currentTopicIds, MIXED_INTENT.currentTopicIds);
    assert.deepEqual(record.reviewTopicIds, MIXED_INTENT.reviewTopicIds);
    assert.equal(record.coverage.verified, false);
    assert.equal(record.coverage.note, "mixed_review_samples_review_topics");
  }, { savedContext: v2(MIXED_TOPICS) });
});

test("the server refuses contradictory or invalid selections before any generation starts", async () => {
  await withPage(async (page) => {
    const post = async (extra) => {
      const response = await fetch(`${page.origin}/api/generate-episode`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: { text: "x", images: [] }, practiceFormat: "active_production_drill", ...extra })
      });
      return { status: response.status, body: await response.json() };
    };
    const contradictory = await post({
      studySelection: { lessonNumber: 25, topicIds: ["mn-25-tara"] },
      mixedReview: MIXED_INTENT
    });
    assert.equal(contradictory.status, 400);
    assert.ok(contradictory.body.errorCodes.includes("EPISODE_INPUT_STUDY_SELECTION_INVALID"));

    for (const studySelection of [
      { lessonNumber: 25, topicIds: ["mn-24-kuremasu"] },
      { lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-tara"] },
      { lessonNumber: 25, topicIds: ["mn-25-moshi"] },
      { lessonNumber: 99, topicIds: ["mn-25-tara"] },
      { lessonNumber: 25, topicIds: ["mn-25-nope"] }
    ]) {
      const result = await post({ studySelection });
      assert.equal(result.status, 400, JSON.stringify(studySelection));
      assert.ok(result.body.errorCodes.includes("EPISODE_INPUT_STUDY_SELECTION_INVALID"), JSON.stringify(studySelection));
    }
    assert.equal((await (await fetch(`${page.origin}/api/library/lessons`)).json()).lessons.length, 0, "nothing was saved");
  });
});

test("a malformed library search is rejected, never guessed", async () => {
  await withPage(async (page) => {
    for (const query of ["topics=mn-99-nope", "topics=mn-25-tara,mn-25-tara", "goal=poetry", "topics=mn-25-tara&current=mn-25-tara", "current=mn-25-tara&review=mn-26-x"]) {
      const response = await fetch(`${page.origin}/api/library/episodes?${query}`);
      assert.equal(response.status, 400, query);
    }
  });
});
test("the new library-tag UI is in Russian, and the supporting-only case is explained in Russian", async () => {
  await withPage(async (page) => {
    page.click("studyContextEditBtn");
    page.tick("mn-25-moshi");
    await saveAndWait(page);
    page.click("studyContextPracticeBtn");
    const summary = page.byId("studySelectionSummary").textContent;
    assert.match(summary, /～たら/);
    assert.match(summary, /もし \(слово-помощник, только контекст\)/);
    assert.doesNotMatch(summary, /[A-Za-z]{4,}/, "no English words in the visible description");
    assert.doesNotMatch(page.byId("studySelectionRemoveBtn").textContent, /[A-Za-z]/);
  });

  // Only a supporting word is ticked: nothing is tagged, and the learner is told why in Russian.
  await withPage(async (page) => {
    page.click("studyContextPracticeBtn");
    assert.equal(page.byId("studySelectionNotice").hidden, true);
    assert.match(page.byId("studyContextStatus").textContent, /Темы в библиотеку сохранены не будут/);
  }, { savedContext: v2({ currentFocusTopicIds: ["mn-25-moshi"] }) });
});
test("the creation page is Russian: labels, accessibility names, formats and the study card use no English UI text", async () => {
  await withPage(async (page) => {
    const allowed = /Minna no Nihongo|PNG|JPEG|WebP|MP3|TXT|\b1\.0x\b|\b[NV]\d?\b/g;
    const japanese = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/g;
    const notLatin = /[\p{Script=Cyrillic}\p{N}\p{P}\p{S}\p{Z}\s]/gu;
    const catalogStrings = catalogData.lessons.flatMap((lesson) => lesson.topics.flatMap((topic) => [topic.ja, topic.ru, topic.hint].filter(Boolean)))
      .sort((a, b) => b.length - a.length);
    const leftovers = new Set();
    const scan = (raw, where) => {
      const text = catalogStrings.reduce((rest, label) => rest.split(label).join(" "), raw);
      for (const word of text.replace(allowed, " ").replace(japanese, " ").split(/\s+/)) {
        if (word.replace(notLatin, "")) {
          leftovers.add(`${word} @${where}`);
        }
      }
    };
    // Open the editor and the preview so the picker's own copy is scanned too.
    page.click("studyContextEditBtn");
    page.byId("studyContextPreviewToggle").click();
    const clone = page.document.body.cloneNode(true);
    clone.querySelectorAll("script, style, noscript").forEach((element) => element.remove());
    scan(clone.textContent, "text");
    for (const element of page.document.querySelectorAll("[aria-label],[title],[placeholder]")) {
      for (const attribute of ["aria-label", "title", "placeholder"]) {
        const value = element.getAttribute(attribute);
        if (value) {
          scan(value, `${attribute}:${element.id || element.className}`);
        }
      }
    }
    assert.deepEqual([...leftovers], [], "no English UI text");
    assert.equal(page.document.documentElement.getAttribute("lang"), "ru");

    // Exactly Auto, the four accepted formats and the experimental preview; the retired two are not offered.
    const formats = [...page.byId("practiceFormatSelect").options].map((option) => [option.value, option.textContent]);
    assert.deepEqual(formats, [
      ["auto", "Авто"],
      ["active_production_drill", "Говорю сам"],
      ["guided_grammar_lesson", "Разбираю грамматику"],
      ["progressive_sentence_drill", "Слушаю и повторяю"],
      ["dialogue_practice", "Диалоги"],
      ["own_text_memorization", "Выучить свой текст"]
    ]);
  });
});

test("a generation that fails is explained in Russian with its technical codes, never as raw English", async () => {
  await withPage(async (page) => {
    // An explicit retired format cannot be chosen in the UI, so ask the server for one directly: the page code path
    // under test is the failure display, fed by the real refusal payload.
    const refusal = await (await fetch(`${page.origin}/api/generate-episode`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: { text: "x", images: [] }, practiceFormat: "vocabulary_drill" })
    })).json();
    assert.equal(refusal.status, "error");
    const RuMessages = require("../scripts/ru-messages.js");
    const failure = RuMessages.describeGenerationFailure(refusal);
    assert.match(failure.headline, /формат занятия недоступен/);
    assert.equal(/[A-Za-z]{4,}/.test(failure.headline + failure.hints.join(" ")), false, "no English words in the explanation");
    assert.ok(refusal.errorCodes.includes("EPISODE_INPUT_PRACTICE_FORMAT_DISABLED"));
  });
});