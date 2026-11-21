"use strict";

// Issue #49, phase B: one desktop shell for the Learning App (/app/) and the local pages (/create, /library,
// /episodes/:id), and the synchronized Japanese text of the episode page, which must keep working.
//
// The real server (temp library, mock mode) serves the real pages into jsdom. jsdom has no media engine and no
// layout, so the <audio> element is a small fake that fires the events a browser would, and scrolling is
// recorded instead of performed. Real playback and layout are checked separately in a real browser.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");

const { createAppServer } = require("../../server/index");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createStudyContextStore } = require("../../server/studyContextStore");
const shell = require("../scripts/app-shell.js");

const PROTOTYPE = path.join(__dirname, "..");
const read = (...parts) => fs.readFileSync(path.join(PROTOTYPE, ...parts), "utf8");
const FOLLOW_KEY = "jsg.playback.followTranscript";

async function waitFor(check, description, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) {
      return value;
    }
    if (Date.now() > deadline) {
      assert.fail(`timed out waiting for ${description}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// ---------------------------------------------------------------------------
// Fixture: an episode with sections, furigana, both voices, a narrator and repeated lines with learner pauses.
// Every repetition is its own sync instance: 2 s of speech, then the pause.
// ---------------------------------------------------------------------------

const RUBY_LINE = "<ruby>雨<rt>あめ</rt></ruby>が<ruby>降<rt>ふ</rt></ruby>ったら、<ruby>出<rt>で</rt></ruby>かけません。";
const UNSAFE_LINE = "<b onclick=\"steal()\">駅</b>に<ruby>着<rt>つ</rt></ruby>いたら、<script>steal()</script>電話します。";
// What the page may show of it: the words, with the furigana, and nothing that runs.
const UNSAFE_TEXT = "駅に着ついたら、steal()電話します。";

const SECTIONS = [
  { id: "intro", type: "brief_intro", steps: [
    { id: "intro-1", role: "narrator_ru", interaction: "listen", text: "Сегодня тренируем ～たら.", repeatCount: 1, pauseAfterMs: 0 }
  ] },
  { id: "listen", type: "recognition_drill", steps: [
    { id: "listen-ru", role: "narrator_ru", interaction: "listen", text: "Если пойдёт дождь, я не пойду гулять.", repeatCount: 1, pauseAfterMs: 0 },
    { id: "listen-ja", role: "speaker_female_ja", interaction: "listen", text: RUBY_LINE, repeatCount: 1, pauseAfterMs: 0 }
  ] },
  { id: "repeat", type: "progressive_sentences", steps: [
    { id: "repeat-0", role: "speaker_female_ja", interaction: "repeat", text: RUBY_LINE, repeatCount: 2, pauseAfterMs: 2500 },
    { id: "repeat-1", role: "speaker_male_ja", interaction: "repeat", text: UNSAFE_LINE, repeatCount: 2, pauseAfterMs: 2500 }
  ] },
  { id: "outro", type: "brief_outro", steps: [
    { id: "outro-1", role: "narrator_ja", interaction: "listen", text: "お<ruby>疲<rt>つか</rt></ruby>れ<ruby>様<rt>さま</rt></ruby>でした。", repeatCount: 1, pauseAfterMs: 0 }
  ] }
];

function buildSync() {
  const instances = [];
  let cursor = 0;
  for (const section of SECTIONS) {
    for (const step of section.steps) {
      for (let repeat = 0; repeat < step.repeatCount; repeat += 1) {
        const speechEndMs = cursor + 2000;
        instances.push({ instanceId: `${step.id}#${repeat + 1}`, sourceStepId: step.id, playbackIndex: instances.length, startMs: cursor, speechEndMs, endMs: speechEndMs + step.pauseAfterMs });
        cursor = speechEndMs + step.pauseAfterMs;
      }
    }
  }
  return { instances, durationMs: cursor };
}

const SYNC = buildSync();
const DURATION = SYNC.durationMs / 1000; // 26 s
// intro 0-2 | listen-ru 2-4 | listen-ja 4-6 | repeat-0 6-8 (pause to 10.5), 10.5-12.5 (to 15)
// | repeat-1 15-17 (to 19.5), 19.5-21.5 (to 24) | outro 24-26

function episodePackage({ title, textOnly = false }) {
  const base = {
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    settings: {},
    diagnostics: textOnly ? { generationMode: "mock", speechMode: "mock" } : { generationMode: "real", speechMode: "azure" },
    validationMeta: { requestedTopic: title, calculatedEstimatedDurationSec: DURATION },
    requestId: `req-${title}`
  };
  const episode = { format: "podcast_drill", episode_type: "progressive_grammar_drill", title, topic: title, language: "ja", sections: SECTIONS };
  if (textOnly) {
    return { ...base, storageKind: "episode_scaffold_preview", generationResult: { kind: "episode_v1_scaffolding", formatVersion: "episode_v1", episode } };
  }
  return {
    ...base,
    storageKind: "episode_real_package",
    generationResult: { kind: "episode_v1_podcast_drill_real", formatVersion: "episode_v1", episode },
    sync: { sampleRate: 8000, durationMs: SYNC.durationMs, instances: SYNC.instances },
    scriptText: "text",
    audioBuffer: Buffer.from("fake-mp3-" + title)
  };
}

async function seed(store) {
  return {
    drill: (await store.saveLessonPackage(episodePackage({ title: "Слушаю и повторяю: ～たら" }))).lessonId,
    textOnly: (await store.saveLessonPackage(episodePackage({ title: "Только текст", textOnly: true }))).lessonId
  };
}

// A stand-in for the browser's media element, installed before the page's scripts run.
function installFakeMedia(window, media) {
  const proto = window.HTMLMediaElement.prototype;
  const state = new WeakMap();
  const of = (element) => {
    if (!state.has(element)) {
      state.set(element, { currentTime: 0, duration: NaN, paused: true, playbackRate: 1, volume: 1 });
    }
    return state.get(element);
  };
  for (const key of ["currentTime", "duration", "paused", "playbackRate", "volume"]) {
    Object.defineProperty(proto, key, { configurable: true, get() { return of(this)[key]; }, set(value) { of(this)[key] = value; } });
  }
  proto.load = function load() {
    const st = of(this);
    st.currentTime = 0; st.duration = NaN; st.paused = true;
    if (!this.getAttribute("src")) {
      return;
    }
    window.setTimeout(() => {
      st.duration = media.duration;
      this.dispatchEvent(new window.Event("loadedmetadata"));
    }, 0);
  };
  proto.play = function play() {
    of(this).paused = false;
    media.plays += 1;
    this.dispatchEvent(new window.Event("play"));
    return Promise.resolve();
  };
  proto.pause = function pause() {
    if (!of(this).paused) {
      of(this).paused = true;
      this.dispatchEvent(new window.Event("pause"));
    }
  };
}

// Ports that fetch (and so jsdom) refuses to talk to. The system may hand one of them to a test server.
const BLOCKED_PORTS = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

async function listenOnUsablePort(server) {
  for (;;) {
    await new Promise((resolve) => server.listen(0, resolve));
    if (!BLOCKED_PORTS.has(server.address().port)) {
      return;
    }
    await new Promise((resolve) => server.close(resolve));
  }
}

async function withServer(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-shell-"));
  const store = createLibraryStore({ libraryRoot: path.join(base, "library") });
  const ids = await seed(store);
  const studyContextFile = path.join(base, "study-context.json");
  fs.writeFileSync(studyContextFile, JSON.stringify({
    schemaVersion: 2, course: "minna_no_nihongo_2nd", currentLesson: 25, currentLessonStatus: "studying",
    currentFocusTopicIds: ["mn-25-tara"], reviewTopicIds: [], legacyFocusText: [], languageForCues: "ru"
  }));
  const server = createAppServer({
    env: { ...process.env, EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" },
    artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    libraryStore: store,
    studyContextStore: createStudyContextStore({ filePath: studyContextFile })
  });
  await listenOnUsablePort(server);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const pages = [];

  // Opens a page of the real server in jsdom. options.storage: localStorage entries set before the scripts run.
  // options.intercept(url, init): return a promise to answer a request instead of the server.
  async function open(url, options = {}) {
    const media = { plays: 0, duration: DURATION };
    const scrolled = [];
    const pending = { count: 0 };
    const dom = await JSDOM.fromURL(`${origin}${url}`, {
      runScripts: "dangerously",
      resources: "usable",
      pretendToBeVisual: true,
      virtualConsole: new VirtualConsole(),
      beforeParse(window) {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: options.width || 1280 });
        installFakeMedia(window, media);
        // No layout in jsdom: remember which transcript line was scrolled to.
        window.Element.prototype.scrollIntoView = function scrollIntoView() { scrolled.push(this.dataset ? this.dataset.segmentId : ""); };
        for (const [key, value] of Object.entries(options.storage || {})) {
          window.localStorage.setItem(key, value);
        }
        // Requests in flight are counted, so a page is never closed in the middle of its own start-up.
        window.fetch = (resource, init) => {
          const held = options.intercept ? options.intercept(String(resource), init) : undefined;
          if (held) {
            return held;
          }
          pending.count += 1;
          const settle = () => { pending.count -= 1; };
          const request = fetch(new URL(resource, origin), init).then(async (response) => {
            // Read the body here, so "no request in flight" also means "no body still arriving".
            const body = Buffer.from(await response.arrayBuffer());
            return new Response(response.status === 204 || response.status === 304 ? null : body, { status: response.status, statusText: response.statusText, headers: response.headers });
          });
          request.then(settle, settle);
          return request;
        };
      }
    });
    pages.push({ dom, pending });
    const { document } = dom.window;
    const page = {
      dom, document, media, scrolled, ids,
      $: (selector) => document.querySelector(selector),
      all: (selector) => [...document.querySelectorAll(selector)],
      audio: () => document.getElementById("lessonAudio"),
      lines: () => [...document.querySelectorAll("#transcriptList .segment-button")],
      line: (id) => document.querySelector(`#transcriptList .segment-button[data-segment-id="${id}"]`),
      activeIds: () => [...document.querySelectorAll("#transcriptList .segment-button.active")].map((button) => button.dataset.segmentId),
      dots: (id) => [...document.querySelectorAll(`#transcriptList .segment-repeat-dots[data-segment-id="${id}"] .segment-repeat-dot`)]
        .map((dot) => ["is-pending", "is-active", "is-active-pause", "is-done"].find((name) => dot.classList.contains(name))),
      // The browser reports a new playback position.
      playhead(seconds) {
        page.audio().currentTime = seconds;
        page.audio().dispatchEvent(new dom.window.Event("timeupdate"));
      },
      key(code, target) {
        const event = new dom.window.KeyboardEvent("keydown", { code, key: code, bubbles: true, cancelable: true });
        (target || document.body).dispatchEvent(event);
        return event;
      },
      nav: () => [...document.querySelectorAll("#nav a")].map((link) => ({
        text: (link.querySelector(".brand-name") || link).textContent.trim(), href: link.getAttribute("href"), current: link.getAttribute("aria-current")
      })),
      async episodeReady() {
        await waitFor(() => page.lines().length > 0 && page.audio().duration > 0 && !page.lines()[0].disabled, "the episode with its text and audio");
      }
    };
    return page;
  }

  try {
    await fn({ origin, ids, open });
  } finally {
    // Let every page finish what it started (its start-up makes several requests in a row) before closing it:
    // a closed jsdom window has no document or history left for a late continuation to use.
    for (const { dom, pending } of pages) {
      for (let quiet = 0; quiet < 3;) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        quiet = pending.count === 0 ? quiet + 1 : 0;
      }
      dom.window.close();
    }
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// The shared shell
// ---------------------------------------------------------------------------

test("the sidebar is one piece of markup: the same sections inside the Learning App and on the local pages", () => {
  const titles = (html) => [...html.matchAll(/<a class="nav-link"[^>]*href="([^"]+)"[^>]*>.*?<span>([^<]+)<\/span><\/a>/g)].map((match) => `${match[2]} -> ${match[1]}`);

  // Inside the app its screens are hash links (no reload); the two local pages are ordinary paths.
  const inApp = shell.navHtml({ current: "lessons", inApp: true, desktop: true, lesson: 25, runtime: { appMode: "mock", label: "Демо", warning: "" } });
  assert.deepEqual(titles(inApp), ["Главная -> #/home", "Практика -> #/practice", "Мои занятия -> #/lessons", "Создать занятие -> /create", "Таблица занятий -> /library"]);
  assert.equal((inApp.match(/aria-current="page"/g) || []).length, 1);
  assert.match(inApp, /data-nav="lessons" href="#\/lessons" aria-current="page"/);
  assert.match(inApp, /<a class="brand" href="#\/home"/);
  assert.match(inApp, /Урок 25 сейчас/);
  assert.match(inApp, /<span class="mode-badge" data-mode="mock">Сейчас: Демо<\/span>/);

  // From a local page the app's screens are reached through its address.
  const local = shell.navHtml({ current: "create", desktop: true });
  assert.deepEqual(titles(local), ["Главная -> /#/home", "Практика -> /#/practice", "Мои занятия -> /#/lessons", "Создать занятие -> /create", "Таблица занятий -> /library"]);
  assert.match(local, /data-nav="create" href="\/create" aria-current="page"/);
  assert.match(local, /<a class="brand" href="\/#\/home"/);
  assert.ok(!/mode-badge|Урок/.test(local), "nothing is invented before the lesson and the mode are known");

  // A phone gets the three listening sections only: creating and the table are desktop pages.
  assert.deepEqual(titles(shell.navHtml({ current: "home", inApp: true, desktop: false })), ["Главная -> #/home", "Практика -> #/practice", "Мои занятия -> #/lessons"]);

  // The episode page is a player and marks no section, like the app's own player screen.
  assert.deepEqual(["/library", "/", "/create", "/episodes/abc"].map(shell.sectionForPath), ["table", "table", "create", ""]);
  assert.equal((shell.navHtml({ current: "", desktop: true }).match(/aria-current/g) || []).length, 0);

  // Text from the server is escaped.
  const hostile = shell.navHtml({ current: "home", desktop: true, runtime: { appMode: "\"><i>", label: "<b>x</b>", warning: "\"q\"" } });
  assert.ok(!/<b>|<i>/.test(hostile));
  assert.match(hostile, /title="&quot;q&quot;"/);
});

test("both documents load the shared tokens and frame before their own styles, and every colour token exists", () => {
  const app = read("app", "index.html");
  const local = read("index.html");
  for (const [name, html, own] of [["app", app, "/app/app.css"], ["local", local, "styles/main.css"]]) {
    const order = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((match) => match[1].replace(/^\//, ""));
    assert.deepEqual(order, ["styles/tokens.css", "styles/shell.css", own.replace(/^\//, "")], name);
    assert.match(html, /<script src="\/?scripts\/app-shell\.js"><\/script>/, name);
    assert.match(html, /<nav class="nav"[^>]*id="nav"/, name);
  }

  const tokens = read("styles", "tokens.css");
  const defined = new Set([...tokens.matchAll(/^\s*(--[a-z-]+):/gm)].map((match) => match[1]));
  for (const file of [["styles", "shell.css"], ["styles", "main.css"], ["app", "app.css"]]) {
    const css = read(...file);
    // --icon-stroke is a per-component setting of the icons, not part of the palette.
    const own = [...css.matchAll(/(?:^|[;{\s])(--[a-z-]+)\s*:/g)].map((match) => match[1]).filter((name) => name !== "--icon-stroke");
    assert.deepEqual(own, [], `${file.join("/")} defines no tokens of its own`);
    for (const used of new Set([...css.matchAll(/var\((--[a-z-]+)/g)].map((match) => match[1]))) {
      assert.ok(defined.has(used) || used === "--icon-stroke", `${file.join("/")} uses ${used}, which tokens.css does not define`);
    }
  }
  // The old blue palette of the local pages is gone.
  assert.ok(!/#0b6bcb|#084a8c|#f5f7fb|Segoe UI", "Noto Sans JP"/i.test(read("styles", "main.css")));
});

test("the local pages wear the Learning App's sidebar: same links, the open section marked, in-place switching", async () => {
  await withServer(async ({ open, ids }) => {
    const app = await open("/app/");
    await waitFor(() => app.nav().length >= 6 && app.$("#nav .mode-badge"), "the app's sidebar");
    const strip = (links) => links.map((link) => link.text);
    const appLinks = app.nav();
    assert.deepEqual(strip(appLinks), ["Мой японский", "Главная", "Практика", "Мои занятия", "Создать занятие", "Таблица занятий"]);
    assert.deepEqual(appLinks.filter((link) => link.current).map((link) => link.text), ["Главная"]);

    const page = await open("/library");
    await waitFor(() => page.$("#nav .mode-badge") && /Урок 25 сейчас/.test(page.$("#nav .nav-note").textContent), "the sidebar with the lesson and the mode");
    assert.deepEqual(strip(page.nav()), strip(appLinks), "the same sections in the same order");
    assert.deepEqual(page.nav().map((link) => link.href), ["/#/home", "/#/home", "/#/practice", "/#/lessons", "/create", "/library"]);
    assert.deepEqual(page.nav().filter((link) => link.current).map((link) => [link.text, link.current]), [["Таблица занятий", "page"]]);
    assert.equal(page.$("#nav .nav-note").textContent, app.$("#nav .nav-note").textContent, "the same footer note");
    assert.equal(page.document.title, "Таблица занятий · Мой японский");
    assert.equal(page.$("#libraryHeaderTitle").textContent, "Таблица занятий");
    assert.equal(page.$("#app").getAttribute("data-device"), "desktop");
    assert.equal(page.$(".skip-link").getAttribute("href"), "#main");
    assert.equal(page.all("#runtimeModeBadge, #openLearningAppLink").length, 0, "the old floating badge and header link are replaced by the sidebar");

    // "Создать занятие" in the sidebar opens the form in place, like the header button.
    page.$('#nav a[data-nav="create"]').click();
    assert.equal(page.dom.window.location.pathname, "/create");
    assert.equal(page.$("#generateView").hidden, false);
    assert.equal(page.$("#libraryView").hidden, true);
    assert.deepEqual(page.nav().filter((link) => link.current).map((link) => link.text), ["Создать занятие"]);
    assert.equal(page.document.title, "Создать занятие · Мой японский");

    // Pressing the open section again changes nothing (the form is not reset).
    page.$("#universalTextInput").value = "мой запрос";
    page.$('#nav a[data-nav="create"]').click();
    assert.equal(page.$("#universalTextInput").value, "мой запрос");

    page.$('#nav a[data-nav="table"]').click();
    assert.equal(page.dom.window.location.pathname, "/library");
    assert.equal(page.$("#libraryView").hidden, false);
    assert.deepEqual(page.nav().filter((link) => link.current).map((link) => link.text), ["Таблица занятий"]);

    // The table still opens an episode; the player page marks no section and names the tab after the episode.
    await waitFor(() => page.$("#libraryList .library-table-topic-link"), "the table rows");
    const link = page.all("#libraryList .library-table-topic-link").find((entry) => entry.getAttribute("href") === `/episodes/${ids.drill}`);
    link.dispatchEvent(new page.dom.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await page.episodeReady();
    assert.equal(page.dom.window.location.pathname, `/episodes/${ids.drill}`);
    assert.deepEqual(page.nav().filter((entry) => entry.current), []);
    assert.equal(page.document.title, "Слушаю и повторяю: ～たら · Мой японский");

    // Back to the table by the link above the title.
    page.$("#backToLibraryFromPlayBtn").click();
    assert.equal(page.dom.window.location.pathname, "/library");
    assert.equal(page.$("#libraryList tr.library-row.is-active .library-table-topic-link").getAttribute("href"), `/episodes/${ids.drill}`);
  });
});

test("leaving the page while an episode is being created asks first; otherwise the sidebar links just work", async () => {
  await withServer(async ({ open }) => {
    // The generation request never answers, so the page stays in its "creating" state.
    const requests = [];
    const page = await open("/create", {
      intercept(url, init) {
        if (/\/api\/generate-episode/.test(url) && init && init.method === "POST") {
          requests.push(url);
          return new Promise(() => {});
        }
        return undefined;
      }
    });
    await waitFor(() => !page.$("#studyContextPracticeBtn").disabled, "the form");
    const leave = () => {
      const event = new page.dom.window.Event("beforeunload", { cancelable: true });
      page.dom.window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    assert.equal(leave(), false, "nothing to lose yet");

    page.$("#universalTextInput").value = "Потренировать ～たら";
    page.$("#universalTextInput").dispatchEvent(new page.dom.window.Event("input", { bubbles: true }));
    page.$("#generateBtn").click();
    await waitFor(() => requests.length === 1 && !page.$("#progressPanel").hidden, "the generation to start");
    assert.equal(leave(), true, "the browser asks before a link to the Learning App abandons the creation");
  });
});

// ---------------------------------------------------------------------------
// Moving around the page while an episode is being created
// ---------------------------------------------------------------------------

// A generation request that stays open until the test lets it go. "go" answers it with the real (mock-mode)
// server; "fail" answers it with an error. Every POST is recorded, so a duplicate request cannot go unnoticed.
function holdGeneration(origin) {
  const held = { requests: [] };
  let answer;
  const gate = new Promise((resolve) => { answer = resolve; });
  held.go = () => answer("go");
  held.fail = () => answer("fail");
  held.intercept = (url, init) => {
    if (/\/api\/generate-episode/.test(url) && init && init.method === "POST") {
      held.requests.push(init.body);
      return gate.then((mode) => (mode === "fail"
        ? new Response(JSON.stringify({ status: "error", retryable: true, errorCodes: ["GENERATION_FAILED"] }), { status: 500, headers: { "content-type": "application/json" } })
        : fetch(new URL(url, origin), init)));
    }
    return undefined;
  };
  return held;
}

async function startHeldGeneration(page, held, text) {
  await waitFor(() => !page.$("#studyContextPracticeBtn").disabled, "the form");
  page.$("#universalTextInput").value = text;
  page.$("#universalTextInput").dispatchEvent(new page.dom.window.Event("input", { bubbles: true }));
  page.$("#generateBtn").click();
  await waitFor(() => held.requests.length === 1 && !page.$("#progressPanel").hidden, "the generation to start");
}

// The page finishes its start-up (the table is filled, then its own address is recorded) a moment after the form
// is usable. A person cannot act that early; a test can, and would then be moving through history that is still
// being written.
async function pageStarted(page) {
  await waitFor(() => page.$("#libraryList .library-table-topic-link"), "the page to finish starting");
  await new Promise((resolve) => setTimeout(resolve, 100));
}

const NOTICE = "Занятие ещё создаётся, поэтому остаёмся на этой странице. Когда оно будет готово, оно откроется само. Создание не прервано и заново не запускается.";

// What the owner sees: the Create page with its form and progress, and nothing else.
function createPageIsStillShown(page, text) {
  const root = page.document.documentElement;
  assert.equal(page.dom.window.location.pathname, "/create");
  assert.equal(page.$("#generateView").hidden, false, "the form stays");
  // (A page opened straight at /create leaves the table's hidden flag alone and relies on the route class in CSS.)
  assert.equal(page.$("#libraryView").classList.contains("is-active"), false);
  assert.equal(page.$("#playView").hidden, true);
  assert.ok(root.classList.contains("route-create") && !root.classList.contains("route-library"));
  assert.equal(page.$("#progressPanel").hidden, false, "the progress stays");
  assert.equal(page.$("#universalTextInput").value, text, "the request stays");
  assert.equal(page.$("#generateBtn").disabled, true, "it cannot be started a second time");
  assert.deepEqual(page.nav().filter((link) => link.current).map((link) => link.text), ["Создать занятие"]);
  assert.equal(page.$("#generationNavigationNotice").hidden, false, "the owner is told why");
  assert.equal(page.$("#generationNavigationNotice").textContent, NOTICE);
}

test("while an episode is being created, the sidebar, the header button and Back keep the Create page on screen with a notice", async () => {
  await withServer(async ({ open, origin }) => {
    const held = holdGeneration(origin);
    // Start from the table, so there is an earlier page for Back to go to.
    const page = await open("/library", { intercept: held.intercept });
    await pageStarted(page);
    page.$('#nav a[data-nav="create"]').click();
    assert.equal(page.dom.window.location.pathname, "/create");
    assert.equal(page.$("#generationNavigationNotice").hidden, true, "no notice while nothing is being created");

    await startHeldGeneration(page, held, "Потренировать ～たら");
    const text = "Потренировать ～たら";
    const entries = page.dom.window.history.length;
    assert.equal(page.$("#generationNavigationNotice").hidden, true, "the notice is for a blocked move, not for every generation");

    // Sidebar: «Таблица занятий».
    page.$('#nav a[data-nav="table"]').click();
    createPageIsStillShown(page, text);
    assert.equal(page.dom.window.history.length, entries, "no history entry for a move that did not happen");

    // The header button on the Create page leads to the same place, and is stopped the same way.
    page.$("#generationNavigationNotice").hidden = true;
    page.$("#backToLibraryFromGenBtn").click();
    createPageIsStillShown(page, text);
    assert.equal(page.dom.window.history.length, entries);

    // Pressing the open section again is still a no-op, and the notice stays out of it.
    page.$("#generationNavigationNotice").hidden = true;
    page.$('#nav a[data-nav="create"]').click();
    assert.equal(page.$("#generationNavigationNotice").hidden, true);

    // Browser Back goes to the table's address; the Create page is put back in front of it.
    page.$("#generationNavigationNotice").hidden = true;
    page.dom.window.history.back();
    await waitFor(() => !page.$("#generationNavigationNotice").hidden, "the notice after Back");
    createPageIsStillShown(page, text);
    assert.equal(page.dom.window.history.length, entries, "the entries before it are as they were");

    // Back again gives the same answer instead of piling up entries.
    page.$("#generationNavigationNotice").hidden = true;
    page.dom.window.history.back();
    await waitFor(() => !page.$("#generationNavigationNotice").hidden, "the notice after a second Back");
    createPageIsStillShown(page, text);
    assert.equal(page.dom.window.history.length, entries);

    // Nothing was started again, and the one request is still the one that is waiting.
    assert.equal(held.requests.length, 1);
    const sent = JSON.parse(held.requests[0]);
    assert.equal(sent.input.text, text);
    assert.equal(sent.input.text === "" || held.requests.length > 1, false);

    // The result arrives: it opens by itself, the notice is gone, and the episode is the one that was asked for.
    held.go();
    await waitFor(() => /^\/episodes\//.test(page.dom.window.location.pathname) && page.lines().length > 0, "the result");
    assert.equal(held.requests.length, 1, "still one request");
    assert.equal(page.$("#playView").hidden, false);
    assert.equal(page.$("#generateView").hidden, true);
    assert.equal(page.$("#generationNavigationNotice").hidden, true);
    assert.equal(page.$("#progressPanel").hidden, true);
    assert.deepEqual(page.nav().filter((link) => link.current), []);
    assert.ok(page.$("#lessonTitle").textContent.trim().length > 0);
    const episodeId = decodeURIComponent(page.dom.window.location.pathname.split("/").pop());
    await waitFor(() => page.all("#libraryList .library-table-topic-link").some((link) => link.getAttribute("href").endsWith(episodeId)), "the new episode in the table");

    // After completion navigation is the ordinary one again: in place, with its history.
    page.$('#nav a[data-nav="table"]').click();
    assert.equal(page.dom.window.location.pathname, "/library");
    assert.equal(page.$("#libraryView").hidden, false);
    assert.equal(page.$("#generationNavigationNotice").hidden, true);
    page.dom.window.history.back();
    await waitFor(() => page.dom.window.location.pathname === `/episodes/${encodeURIComponent(episodeId)}` && page.$("#playView").hidden === false, "Back to the episode");
    page.$('#nav a[data-nav="create"]').click();
    assert.equal(page.dom.window.location.pathname, "/create");
    assert.equal(page.$("#generateView").hidden, false);
    assert.equal(held.requests.length, 1, "navigating never made another request");
  });
});

test("browser Forward away from the Create page is stopped the same way while an episode is being created", async () => {
  await withServer(async ({ open, origin }) => {
    const held = holdGeneration(origin);
    const page = await open("/create", { intercept: held.intercept });
    await pageStarted(page);

    // /create -> /library -> back to /create, so that Forward leads to the table.
    page.$('#nav a[data-nav="table"]').click();
    assert.equal(page.dom.window.location.pathname, "/library");
    page.dom.window.history.back();
    await waitFor(() => page.dom.window.location.pathname === "/create" && page.$("#generateView").hidden === false, "Back to the form");

    const text = "Вежливо заказать кофе";
    await startHeldGeneration(page, held, text);
    const entries = page.dom.window.history.length;
    page.dom.window.history.forward();
    await waitFor(() => !page.$("#generationNavigationNotice").hidden, "the notice after Forward");
    createPageIsStillShown(page, text);
    // Forward had already gone to the table's entry; the Create page is put in front of it, so Back is stopped too.
    assert.equal(page.dom.window.history.length, entries + 1);
    assert.equal(held.requests.length, 1);
    page.$("#generationNavigationNotice").hidden = true;
    page.dom.window.history.back();
    await waitFor(() => !page.$("#generationNavigationNotice").hidden, "the notice after Back from there");
    createPageIsStillShown(page, text);

    held.go();
    await waitFor(() => /^\/episodes\//.test(page.dom.window.location.pathname) && page.lines().length > 0, "the result");
    assert.equal(held.requests.length, 1);
  });
});

test("when a held generation fails, the form and the request are kept and the page can be left again", async () => {
  await withServer(async ({ open, origin }) => {
    const held = holdGeneration(origin);
    const page = await open("/create", { intercept: held.intercept });
    await pageStarted(page);
    const text = "Использовать упражнение из учебника";
    await startHeldGeneration(page, held, text);

    page.$('#nav a[data-nav="table"]').click();
    createPageIsStillShown(page, text);

    held.fail();
    await waitFor(() => !page.$("#errorPanel").hidden && page.$("#progressPanel").hidden, "the failure to show");
    assert.equal(page.dom.window.location.pathname, "/create");
    assert.equal(page.$("#universalTextInput").value, text, "the request is there to retry");
    assert.equal(page.$("#generationNavigationNotice").hidden, true, "the notice goes with the generation");
    assert.equal(page.$("#generateBtn").disabled, false);

    // Nothing is running now, so leaving is the ordinary thing again.
    page.$('#nav a[data-nav="table"]').click();
    assert.equal(page.dom.window.location.pathname, "/library");
    assert.equal(page.$("#libraryView").hidden, false);
    assert.equal(held.requests.length, 1);
  });
});

// ---------------------------------------------------------------------------
// The synchronized text of the episode page
// ---------------------------------------------------------------------------

test("the episode text is rendered by section with furigana, and unsafe markup stays text", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await open(`/episodes/${ids.drill}`);
    await page.episodeReady();

    assert.deepEqual(page.all("#transcriptList .section-heading").map((heading) => heading.textContent), ["Вступление", "Узнаём форму", "Предложения по нарастанию", "Завершение"]);
    assert.deepEqual(page.lines().map((button) => button.dataset.segmentId), ["intro-1", "listen-ru", "listen-ja", "repeat-0", "repeat-1", "outro-1"]);
    assert.deepEqual(page.all("#transcriptList .segment-role-icon").map((icon) => icon.textContent), ["RU", "RU", "F", "F", "M", "日"]);

    // Furigana: real <ruby>/<rt> elements, base text and reading in place.
    const rubyLine = page.line("listen-ja").querySelector(".segment-text");
    assert.deepEqual([...rubyLine.querySelectorAll("ruby")].map((ruby) => [ruby.childNodes[0].textContent, ruby.querySelector("rt").textContent]), [["雨", "あめ"], ["降", "ふ"], ["出", "で"]]);
    assert.equal(rubyLine.textContent, "雨あめが降ふったら、出でかけません。");

    // Anything but ruby/rt/rp never becomes an element: only its words are shown.
    const unsafe = page.line("repeat-1").querySelector(".segment-text");
    assert.equal(unsafe.querySelectorAll("b, script, [onclick]").length, 0);
    assert.equal(unsafe.querySelectorAll("ruby").length, 1);
    assert.equal(unsafe.textContent, UNSAFE_TEXT);

    // Lines the learner repeats show one dot per repetition; lines that are only heard show none.
    assert.deepEqual(page.dots("repeat-0"), ["is-pending", "is-pending"]);
    assert.deepEqual(page.dots("listen-ja"), []);
    assert.equal(page.line("repeat-0").getAttribute("aria-label"), "Фраза: " + RUBY_LINE + ". Женский голос. Повторов: 2");
  });
});

test("the line being spoken is highlighted as the audio plays, the learner's pause is a call to repeat, and the dots count repetitions", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await open(`/episodes/${ids.drill}`);
    await page.episodeReady();
    assert.deepEqual(page.activeIds(), ["intro-1"], "at 0:00 the first line is current");
    assert.equal(page.$("#totalTime").textContent, "0:26");

    page.playhead(4.5);
    assert.deepEqual(page.activeIds(), ["listen-ja"]);
    assert.equal(page.line("listen-ja").getAttribute("aria-current"), "true");
    assert.equal(page.line("intro-1").hasAttribute("aria-current"), false);
    assert.equal(page.$("#currentTime").textContent, "0:04");
    assert.ok(Math.abs(Number(page.$("#seekBar").value) - 4.5 / 26 * 100) < 0.2, "the seek bar follows");

    // First repetition, while it is spoken.
    page.playhead(7);
    assert.deepEqual(page.activeIds(), ["repeat-0"]);
    assert.equal(page.line("repeat-0").classList.contains("active-call"), false);
    assert.deepEqual(page.dots("repeat-0"), ["is-active", "is-pending"]);

    // The pause after it: the learner's turn.
    page.playhead(9);
    assert.deepEqual(page.activeIds(), ["repeat-0"]);
    assert.equal(page.line("repeat-0").classList.contains("active-call"), true);
    assert.deepEqual(page.dots("repeat-0"), ["is-active-pause", "is-pending"]);

    // Second repetition, then its pause.
    page.playhead(11);
    assert.equal(page.line("repeat-0").classList.contains("active-call"), false);
    assert.deepEqual(page.dots("repeat-0"), ["is-done", "is-active"]);
    page.playhead(14);
    assert.equal(page.line("repeat-0").classList.contains("active-call"), true);
    assert.deepEqual(page.dots("repeat-0"), ["is-done", "is-active-pause"]);

    // The next line: the finished one keeps its dots, the highlight moves on.
    page.playhead(16);
    assert.deepEqual(page.activeIds(), ["repeat-1"]);
    assert.deepEqual(page.dots("repeat-0"), ["is-done", "is-done"]);
    assert.deepEqual(page.dots("repeat-1"), ["is-active", "is-pending"]);

    // A line that is only heard is never a call to repeat, even at its very end.
    page.playhead(25.9);
    assert.deepEqual(page.activeIds(), ["outro-1"]);
    assert.equal(page.all("#transcriptList .active-call").length, 0);

    // Seeking back with the slider moves the highlight back.
    page.$("#seekBar").value = String(4.5 / 26 * 100);
    page.$("#seekBar").dispatchEvent(new page.dom.window.Event("input", { bubbles: true }));
    assert.ok(Math.abs(page.audio().currentTime - 4.5) < 0.01);
    assert.deepEqual(page.activeIds(), ["listen-ja"]);
    assert.deepEqual(page.dots("repeat-0"), ["is-pending", "is-pending"]);

    // The end of the audio clears the highlight.
    page.audio().dispatchEvent(new page.dom.window.Event("ended"));
    assert.deepEqual(page.activeIds(), []);
  });
});

test("clicking a line plays from that line, and the player controls and keys still work", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await open(`/episodes/${ids.drill}`);
    await page.episodeReady();
    const audio = page.audio();
    const play = page.$("#playPauseBtn");
    assert.equal(audio.paused, true);
    assert.deepEqual([play.getAttribute("aria-label"), play.classList.contains("is-paused"), play.querySelectorAll("svg.icon").length], ["Воспроизвести", true, 1]);

    // A click on a line seeks to its first repetition and starts playing.
    page.line("repeat-1").click();
    await waitFor(() => !audio.paused, "playback after the click");
    assert.ok(Math.abs(audio.currentTime - 15.001) < 0.0005, `position ${audio.currentTime}`);
    assert.deepEqual(page.activeIds(), ["repeat-1"]);
    assert.deepEqual([play.getAttribute("aria-label"), play.classList.contains("is-playing"), play.querySelectorAll("svg.icon").length], ["Поставить на паузу", true, 1]);

    // While playing, a click on another line only moves the position.
    const playsBefore = page.media.plays;
    page.line("listen-ja").click();
    assert.ok(Math.abs(audio.currentTime - 4.001) < 0.0005);
    assert.deepEqual(page.activeIds(), ["listen-ja"]);
    assert.equal(page.media.plays, playsBefore);

    // Play/pause button.
    play.click();
    assert.equal(audio.paused, true);
    assert.equal(play.getAttribute("aria-label"), "Воспроизвести");
    play.click();
    assert.equal(audio.paused, false);

    // Five seconds back and forward, with their icons and accessible names.
    page.$("#jumpForwardBtn").click();
    assert.ok(Math.abs(audio.currentTime - 9.001) < 0.0005);
    assert.deepEqual(page.activeIds(), ["repeat-0"]);
    page.$("#jumpBackBtn").click();
    page.$("#jumpBackBtn").click();
    assert.equal(audio.currentTime, 0, "never before the start");
    assert.deepEqual(["#jumpBackBtn", "#jumpForwardBtn"].map((id) => [page.$(id).getAttribute("aria-label"), page.$(id).querySelectorAll("svg.icon").length, page.$(id).textContent]),
      [["Назад на пять секунд", 1, "5"], ["Вперёд на пять секунд", 1, "5"]]);

    // Speed cycles through the same four values.
    const speed = page.$("#speedBtn");
    const seen = [];
    for (let i = 0; i < 4; i += 1) {
      speed.click();
      seen.push([audio.playbackRate, speed.textContent]);
    }
    assert.deepEqual(seen, [[1.2, "1.2x"], [1.5, "1.5x"], [0.8, "0.8x"], [1, "1.0x"]]);

    // Keyboard: Space plays and pauses, the arrows move by five seconds and change the volume.
    assert.equal(page.key("Space").defaultPrevented, true);
    assert.equal(audio.paused, true);
    page.key("Space");
    assert.equal(audio.paused, false);
    page.key("ArrowRight");
    page.key("ArrowRight");
    assert.equal(audio.currentTime, 10);
    page.key("ArrowLeft");
    assert.equal(audio.currentTime, 5);
    page.key("ArrowDown");
    assert.equal(audio.volume, 0.9);
    page.key("ArrowUp");
    assert.equal(audio.volume, 1);

    // The downloads and the episode actions are still there, next to the player.
    assert.equal(page.$("#audioDownload").hidden, false);
    assert.match(page.$("#audioDownload").getAttribute("href"), /^data:audio\/mpeg;base64,/);
    for (const id of ["scriptDownload", "episodeRenameBtn", "episodeReuseInputsBtn", "episodeFavoriteBtn", "episodeDeleteBtn", "autoplayToggle"]) {
      assert.ok(page.$(`#${id}`), id);
    }
  });
});

test("\"Следить за текстом\" is off unless turned on; on, the text follows the audio until the learner scrolls away", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await open(`/episodes/${ids.drill}`);
    await page.episodeReady();
    const toggle = page.$("#followTranscriptToggle");
    const back = page.$("#returnToCurrentBtn");

    // Off by default, as before: the highlight moves, the page does not.
    assert.equal(toggle.checked, false);
    page.playhead(4.5);
    page.playhead(7);
    assert.deepEqual(page.scrolled, []);
    assert.equal(back.hidden, true);

    // Turned on: the current line is brought into view at once, then every new line as it starts.
    toggle.click();
    assert.equal(toggle.checked, true);
    assert.deepEqual(page.scrolled, ["repeat-0"]);
    page.playhead(9);
    assert.deepEqual(page.scrolled, ["repeat-0", "repeat-0"], "the learner's pause is a change of state of the same line");
    page.playhead(16);
    assert.deepEqual(page.scrolled.slice(2), ["repeat-1"]);
    assert.equal(page.dom.window.localStorage.getItem(FOLLOW_KEY), "1");

    // The learner scrolls the page by hand: following stops and a way back appears.
    page.dom.window.dispatchEvent(new page.dom.window.Event("wheel"));
    assert.equal(back.hidden, false);
    assert.equal(back.textContent, "К текущей фразе");
    const before = page.scrolled.length;
    page.playhead(24.5);
    assert.deepEqual(page.activeIds(), ["outro-1"], "the highlight still follows");
    assert.equal(page.scrolled.length, before, "the page is left where the learner put it");

    // "К текущей фразе" returns to the line being spoken and resumes following.
    back.click();
    assert.equal(back.hidden, true);
    assert.deepEqual(page.scrolled.slice(before), ["outro-1"]);
    page.playhead(4.5);
    assert.deepEqual(page.scrolled.slice(before + 1), ["listen-ja"]);

    // The paging keys count as scrolling by hand; choosing a line resumes following without moving the page.
    page.key("PageDown");
    assert.equal(back.hidden, false);
    const beforeClick = page.scrolled.length;
    page.line("repeat-0").click();
    assert.equal(back.hidden, true);
    assert.equal(page.scrolled.length, beforeClick, "the clicked line is already in view");
    page.playhead(16);
    assert.deepEqual(page.scrolled.slice(beforeClick), ["repeat-1"]);

    // Turned off: nothing scrolls, nothing to return to.
    toggle.click();
    assert.equal(page.dom.window.localStorage.getItem(FOLLOW_KEY), "0");
    const beforeOff = page.scrolled.length;
    page.dom.window.dispatchEvent(new page.dom.window.Event("wheel"));
    page.playhead(24.5);
    assert.equal(page.scrolled.length, beforeOff);
    assert.equal(back.hidden, true);

    // The choice is remembered for the next visit.
    const again = await open(`/episodes/${ids.drill}`, { storage: { [FOLLOW_KEY]: "1" } });
    await again.episodeReady();
    assert.equal(again.$("#followTranscriptToggle").checked, true);
    again.playhead(4.5);
    assert.deepEqual(again.scrolled, ["intro-1", "listen-ja"], "from the first line on");
  });
});

test("a text-only episode shows its text without a player, and its lines do nothing when pressed", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await open(`/episodes/${ids.textOnly}`);
    await waitFor(() => page.lines().length > 0, "the text");
    assert.equal(page.$("#playerWrap").hidden, true);
    assert.equal(page.$("#audioNotice").hidden, false);
    assert.match(page.$("#audioNotice").textContent, /Только текст/);
    assert.equal(page.lines().length, 6);
    assert.ok(page.lines().every((button) => button.disabled));
    assert.equal(page.line("listen-ja").querySelectorAll("ruby").length, 3, "furigana is shown without audio too");
    page.line("listen-ja").click();
    page.key("Space");
    assert.equal(page.media.plays, 0);
    assert.deepEqual(page.activeIds(), []);

    // As before, the downloads and episode actions belong to the player: no player, none of them. The rule is CSS
    // on the element that follows the player, so the order of the two matters.
    assert.equal(page.$("#playerWrap").nextElementSibling, page.$(".episode-actions-group"));
    assert.match(read("styles", "main.css"), /#playerWrap\[hidden\] \+ \.episode-actions-group\s*\{\s*display:\s*none;/);
    assert.deepEqual(page.all("#playerWrap ~ .episode-actions-group > *").map((element) => element.id),
      ["audioDownload", "scriptDownload", "episodeRenameBtn", "episodeReuseInputsBtn", "episodeRestorePreviousBtn", "episodeFavoriteBtn", "episodeDeleteBtn"]);
  });
});

// ---------------------------------------------------------------------------
// From the Learning App's player to the text
// ---------------------------------------------------------------------------

test("the Learning App's player links to the episode's synchronized text and hands over the position", async () => {
  await withServer(async ({ open, ids }) => {
    const stored = JSON.stringify({ version: 1, positions: { [ids.drill]: 9 }, completed: {}, queue: [], resumeId: ids.drill, speed: 1 });
    const app = await open("/app/#/player", { storage: { "learningApp.v1": stored } });
    const link = await waitFor(() => app.$("a[data-text-player]"), "the link on the player screen");
    assert.equal(link.textContent, "Слушать с текстом");
    assert.equal(link.getAttribute("href"), `/episodes/${ids.drill}?t=9`);

    // The player screen is not redrawn on every tick: the position is taken again at the click.
    await waitFor(() => app.$("#audio").duration > 0, "the app's audio to be ready");
    await new Promise((resolve) => setTimeout(resolve, 30));
    app.$("#audio").currentTime = 16.4;
    app.$("#audio").dispatchEvent(new app.dom.window.Event("timeupdate"));
    link.dispatchEvent(new app.dom.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    assert.equal(link.getAttribute("href"), `/episodes/${ids.drill}?t=16`);

    // A phone-sized window is offered no desktop pages.
    const phone = await open("/app/#/player", { storage: { "learningApp.v1": stored }, width: 400 });
    await waitFor(() => phone.$("#playBtn"), "the player on a phone");
    assert.equal(phone.$("a[data-text-player]"), null);

    // The episode page continues from that position, once: the address is cleaned, so a reload starts from 0:00.
    const page = await open(`/episodes/${ids.drill}?t=16`);
    await page.episodeReady();
    assert.equal(page.audio().currentTime, 16);
    assert.deepEqual(page.activeIds(), ["repeat-1"]);
    assert.equal(page.$("#currentTime").textContent, "0:16");
    assert.equal(page.dom.window.location.search, "");
    assert.equal(page.audio().paused, true, "it does not start playing by itself");

    // A position past the end is clamped; nonsense is ignored.
    const late = await open(`/episodes/${ids.drill}?t=999`);
    await late.episodeReady();
    assert.equal(late.audio().currentTime, 25);
    const bad = await open(`/episodes/${ids.drill}?t=abc`);
    await bad.episodeReady();
    assert.equal(bad.audio().currentTime, 0);
    assert.deepEqual(bad.activeIds(), ["intro-1"]);
  });
});
