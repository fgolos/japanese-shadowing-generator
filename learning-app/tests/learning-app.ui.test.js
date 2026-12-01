"use strict";

// The learning app (/app/) in a real page: the real server (temp library seeded with fake
// MP3 bytes) serves it into jsdom. jsdom has no media engine, so the <audio> element is
// replaced by a small fake that fires the same events a browser would. This proves the wiring
// (real URLs, genuine ended/error events, resume, queue); it does not prove that any browser
// or phone decodes the audio.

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
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createStudyContextStore } = require("../../server/studyContextStore");
const { getMinnaCatalog } = require("../../server/minnaCatalog");
const { buildStudyMetadata } = require("../../server/generation/studySelection");

const catalog = getMinnaCatalog();
const STORE_KEY = "learningApp.v1";
const GENERATE_ROUTE = "/api/generate-episode";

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

const lesson = (ids) => buildStudyMetadata({ studySelection: { lessonNumber: 25, topicIds: ids } }, catalog);
const MIXED_INTENT = {
  currentTopicIds: ["mn-25-tara", "mn-25-temo"],
  reviewTopicIds: ["mn-23-toki-tense", "mn-23-to-conditional"]
};
const mixed = buildStudyMetadata({ mixedReview: MIXED_INTENT }, catalog);

function pkg({ title, type = "active_production_drill", speech = "azure", generation = "real", kind = "real", study, seconds = 60, sourceInputs }) {
  return {
    storageKind: kind === "real" ? "episode_real_package" : "episode_scaffold_preview",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: {
      kind: kind === "real" ? "episode_v1_podcast_drill_real" : "episode_v1_scaffolding",
      formatVersion: "episode_v1",
      episode: { format: "podcast_drill", episode_type: type, title, topic: title, language: "ja", sections: [{ id: "s", type: "setup", steps: [{ id: "a", role: "narrator_en", interaction: "listen", text: "x", repeatCount: 1, pauseAfterMs: 0 }] }] }
    },
    settings: {},
    diagnostics: { generationMode: generation, speechMode: speech },
    validationMeta: { requestedTopic: title, calculatedEstimatedDurationSec: seconds },
    requestId: `req-${title}`,
    ...(kind === "real"
      ? { sync: { sampleRate: 8000, durationMs: seconds * 1000, instances: [{ instanceId: "a#1", sourceStepId: "a", playbackIndex: 0, startMs: 0, speechEndMs: 900, endMs: seconds * 1000 }] }, scriptText: "x", audioBuffer: Buffer.from("fake-mp3-" + title) }
      : {}),
    ...(sourceInputs ? { sourceInputs } : {}),
    ...(study ? { study } : {})
  };
}

// The standard fixture: three study-ready episodes, one mock tone, one text-only scaffold.
async function seedStandardLibrary(store) {
  const ids = {};
  const save = async (key, options) => { ids[key] = (await store.saveLessonPackage(pkg(options))).lessonId; };
  await save("both", { title: "Говорю сам: ～たら и ～ても", study: lesson(["mn-25-tara", "mn-25-temo"]), seconds: 120 });
  await save("tara", { title: "Разбираю: ～たら", type: "guided_grammar_lesson", study: lesson(["mn-25-tara"]), seconds: 90 });
  await save("review", { title: "Повторение: уроки 23–25", study: mixed, seconds: 150 });
  await save("tone", { title: "Тестовый тон", speech: "mock", generation: "mock", study: lesson(["mn-25-tara", "mn-25-temo"]) });
  await save("text", { title: "Только текст", speech: "mock", generation: "mock", kind: "scaffold" });
  return ids;
}

async function seedManagedLesson(store) {
  const sourceInputs = {
    input: { text: "Synthetic source input for the UI test.", images: [] },
    practiceFormat: "active_production_drill",
    practiceLength: "normal",
    studySelection: { lessonNumber: 25, topicIds: ["mn-25-tara"] }
  };
  const saved = await store.saveLessonPackage(pkg({
    title: "Занятие с историей",
    study: lesson(["mn-25-tara"]),
    sourceInputs
  }));
  await store.replaceLessonPackage(saved.lessonId, pkg({
    title: "Занятие с историей, новая версия",
    study: lesson(["mn-25-tara"]),
    sourceInputs
  }));
  return { managed: saved.lessonId };
}

async function seedMixedReviewReusableLesson(store) {
  const saved = await store.saveLessonPackage(pkg({
    title: "Занятие для повтора",
    study: mixed,
    sourceInputs: {
      input: { text: "Synthetic Mixed Review source input for the UI test.", images: [] },
      practiceFormat: "active_production_drill",
      practiceLength: "long",
      mixedReview: MIXED_INTENT
    }
  }));
  return { mixedReusable: saved.lessonId };
}

async function seedOwnTextReusableLesson(store) {
  const saved = await store.saveLessonPackage(pkg({
    title: "Свой текст",
    type: "own_text_memorization",
    sourceInputs: {
      input: { text: "京都へ行きます。", images: [] },
      practiceFormat: "own_text_memorization",
      practiceLength: "long",
      ownTextConfirmation: {
        confirmed: true, titleMode: "none", title: "", meanings: { S1: "Я поеду в Киото." },
        hints: { P1: "京都へ" }, sourceRevision: "a".repeat(64)
      }
    }
  }));
  return { own: saved.lessonId };
}

// A stand-in for the browser's media element, installed before the app's scripts run.
function installFakeMedia(window, media) {
  const proto = window.HTMLMediaElement.prototype;
  const state = new WeakMap();
  const of = (element) => {
    if (!state.has(element)) {
      state.set(element, { currentTime: 0, duration: NaN, paused: true, ended: false, readyState: 0, playbackRate: 1 });
    }
    return state.get(element);
  };
  for (const key of ["currentTime", "duration", "paused", "ended", "readyState", "playbackRate"]) {
    Object.defineProperty(proto, key, {
      configurable: true,
      get() { return of(this)[key]; },
      set(value) { of(this)[key] = value; }
    });
  }
  proto.load = function load() {
    const st = of(this);
    st.currentTime = 0; st.duration = NaN; st.readyState = 0; st.ended = false;
    media.loads.push(this.src);
    const url = this.src;
    window.setTimeout(() => {
      if (media.failing.some((part) => url.includes(part))) {
        this.dispatchEvent(new window.Event("error"));
      } else {
        st.duration = media.duration; st.readyState = 1;
        this.dispatchEvent(new window.Event("loadedmetadata"));
      }
    }, 0);
  };
  proto.play = function play() {
    of(this).paused = false;
    media.plays += 1;
    this.dispatchEvent(new window.Event("play"));
    return Promise.resolve();
  };
  proto.pause = function pause() {
    of(this).paused = true;
    this.dispatchEvent(new window.Event("pause"));
  };
}

async function withApp(options, fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "learning-app-"));
  const store = createLibraryStore({ libraryRoot: path.join(base, "library") });
  const ids = options.seed ? await options.seed(store) : {};
  const studyContextFile = path.join(base, "study-context.json");
  if (options.studyContext) {
    fs.writeFileSync(studyContextFile, JSON.stringify(options.studyContext));
  }
  const server = createAppServer({
    env: { ...process.env, EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" },
    artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    libraryStore: store,
    studyContextStore: createStudyContextStore({ filePath: studyContextFile })
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const calls = [];
  let cloudStatusReads = 0;
  const media = { loads: [], plays: 0, duration: 100, failing: [] };
  const pageUrl = typeof options.url === "function" ? options.url(ids) : (options.url || "/app/");
  const dom = await JSDOM.fromURL(`${origin}${pageUrl}`, {
    runScripts: "dangerously",
    resources: "usable",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: options.width || 1280 });
      installFakeMedia(window, media);
      if (options.localStorage) {
        window.localStorage.setItem(STORE_KEY, JSON.stringify(options.localStorage(ids)));
      }
      window.fetch = (url, init) => {
        calls.push({ method: (init && init.method) || "GET", url: String(url), body: init && init.body ? String(init.body) : null });
        if (options.verifiedCloud && String(url).startsWith("/api/publish/")) {
          const pathname = new URL(url, origin).pathname;
          if (pathname === "/api/publish/refresh-status" && options.cloudUnavailable) {
            return Promise.resolve({ ok: false, json: async () => ({ status: "error" }) });
          }
          const currentRead = cloudStatusReads;
          if (pathname === "/api/publish/refresh-status") cloudStatusReads += 1;
          const states = options.cloudStates || [];
          const cloudState = states.length
            ? states[Math.min(currentRead, states.length - 1)]
            : (options.cloudState || "not_published");
          const payload = pathname === "/api/publish/config"
            ? { status: "ok", configured: options.cloudConfigured !== false, email: "owner@example.test", token: "test-token" }
            : {
              status: "ok",
              session: { signedIn: options.cloudSignedIn !== false, email: "owner@example.test", busy: false, idleExpiresAt: null, maxExpiresAt: null },
              check: { fresh: options.cloudFresh !== false, at: new Date().toISOString(), error: null },
              episodes: Object.fromEntries(Object.entries(ids).map(([key, id]) => [id, { state: (options.cloudStatesById && options.cloudStatesById[key]) || cloudState, differs: [] }]))
            };
          return Promise.resolve({ ok: true, json: async () => payload });
        }
        return fetch(new URL(url, origin), init);
      };
      if (options.beforeParse) {
        options.beforeParse(window);
      }
    }
  });
  const { document } = dom.window;
  const app = options.legacy ? null : await waitFor(() => dom.window.LearningApp, "the app to start");
  const page = {
    origin, ids, calls, media, dom, document, app, base,
    audio: () => document.getElementById("audio"),
    main: () => document.getElementById("main"),
    text: () => document.getElementById("main").textContent.replace(/\s+/g, " "),
    saved: () => JSON.parse(dom.window.localStorage.getItem(STORE_KEY) || "null"),
    generateCalls: () => calls.filter((call) => call.url.split("?")[0] === GENERATE_ROUTE),
    async go(hash) {
      dom.window.location.hash = hash;
      await waitFor(() => dom.window.location.hash === hash, `hash ${hash}`);
      await new Promise((resolve) => setTimeout(resolve, 30));
    },
    async loaded() {
      await waitFor(() => app.data.loaded || app.data.loadError, "the library to load");
      await new Promise((resolve) => setTimeout(resolve, 60));
    },
    fire(element, type) { element.dispatchEvent(new dom.window.Event(type, { bubbles: true })); },
    click(selector) {
      const element = document.querySelector(selector);
      assert.ok(element, `missing ${selector}`);
      element.click();
    },
    tick(topicId) {
      const box = document.querySelector(`input[data-topic="${topicId}"]`);
      assert.ok(box, `missing topic ${topicId}`);
      box.checked = !box.checked;
      page.fire(box, "change");
    },
    // The browser finishes the current file: position at the end, then the real "ended" event.
    finishAudio() {
      const audio = page.audio();
      audio.currentTime = audio.duration;
      audio.ended = true;
      audio.paused = true;
      audio.dispatchEvent(new dom.window.Event("pause"));
      audio.dispatchEvent(new dom.window.Event("ended"));
    },
    titles: (selector) => [...document.querySelectorAll(selector)].map((element) => element.textContent.trim())
  };
  try {
    await fn(page);
  } finally {
    dom.window.close();
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
}

const seeded = { seed: seedStandardLibrary };

test("CloudLibrary canonical rows use verified media and reuse links, block local mutations, and expire visibly", async () => {
  const id = "cloud-11111111-1111-4111-8111-111111111111", rev = "a".repeat(64);
  const switchId = "22222222-2222-4222-8222-222222222222";
  await withApp({ url: "/app/#/lessons", verifiedCloud: true, beforeParse(win) {
    const fetch = win.fetch;
    win.fetch = (url, init) => {
      if (url === "/api/library/episodes") return Promise.resolve({ ok: true, json: async () => ({
        canonicalOnly: true, cloudCatalog: "ready", cloudExpiresAt: Date.now() + 1200, episodes: [{
          id, title: "Облачный тест", playable: true, studyReady: true, cloudOwned: true, audioRevision: rev, switchId,
          requestedTopicIds: [], previousRevision: "b".repeat(64), sourceInputsAvailable: true, previousVersionAvailable: true
        }]
      }) });
      if (url === "/api/cloud-library/status") return Promise.resolve({ ok: true, json: async () => ({
        enabled: true, consentAccepted: false, pendingIntentCount: 1, corruptQueueCount: 2
      }) });
      return fetch(url, init);
    };
  } }, async page => {
    await page.loaded();
    const card = page.document.querySelector(`[data-episode="${id}"]`);
    assert.ok(card);
    assert.ok(card.querySelector('[data-action="fav"]').disabled);
    assert.ok(card.querySelector('[data-action="lesson-restore"]').disabled);
    assert.equal(card.querySelector('[data-action="lesson-rename"],[data-action="lesson-delete"],[data-action="cloud-toggle"]'), null);
    const reuse = new URL(card.querySelector('[data-action="lesson-reuse"]').href);
    assert.equal(reuse.searchParams.get("rev"), rev);
    assert.equal(reuse.searchParams.get("switchId"), switchId);
    assert.ok(card.querySelector(`a[href*="/audio?rev=${rev}"]`));
    assert.match(page.text(), /Ожидают подготовки: 1/);
    assert.match(page.text(), /Повреждённые записи очереди: 2\. Не удаляйте их/);
    await waitFor(() => !page.app.data.records.has(id), "session expiry");
    assert.match(page.text(), /Облачный каталог недоступен/);
    assert.doesNotMatch(page.text(), /Показаны только локальные занятия|Пока нет готовых занятий|Ничего не найдено/);
  });
});

test("a clean library shows a truthful empty state with a way to the generator, and no fictional episodes", async () => {
  await withApp({}, async (page) => {
    await page.loaded();
    assert.match(page.text(), /Пока нет готовых занятий/);
    assert.equal(page.document.querySelectorAll("article").length, 0, "no cards at all");
    const link = page.document.querySelector("a[data-create]");
    assert.equal(link.getAttribute("href"), "/create");
    assert.equal(page.audio().src, "", "nothing is loaded into the player");
    assert.equal(page.media.plays, 0);

    await page.go("#/lessons");
    assert.match(page.text(), /Пока нет готовых занятий/);
    await page.go("#/player");
    assert.match(page.text(), /Ничего не выбрано/);
  });
});

test("Home shows the current lesson from the Study Context and only real, study-ready episodes", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    assert.equal(page.document.getElementById("lesson-h").textContent, "Урок 25", "a short heading");
    assert.deepEqual(page.titles(".lesson-card .chip"), ["～たら", "～ても"], "the lesson's topics are listed under it");
    assert.match(page.text(), /Все мои занятия \(3\)/);
    const titles = page.titles("article h3");
    assert.ok(titles.includes("Говорю сам: ～たら и ～ても"));
    assert.ok(!titles.includes("Тестовый тон") && !titles.includes("Только текст"), "mock tone and text-only never appear");
    const cover = page.document.querySelector("#main .episode-cover");
    assert.ok(cover && cover.src.startsWith("data:image/svg+xml;charset=utf-8,"), "saved episodes have a locally rendered square cover");
    assert.equal(cover.alt, "", "the illustration is decorative; the episode title remains the accessible name");
    cover.dispatchEvent(new page.dom.window.Event("error"));
    assert.equal(cover.getAttribute("src"), null, "a failed cover uses the placeholder instead of affecting the episode");
    assert.ok(cover.classList.contains("is-unavailable"));
    assert.equal(page.media.plays, 0, "opening the page never starts playback");
    assert.deepEqual(page.generateCalls(), [], "and never starts a generation");
  });
});

test("My lessons defaults to cards and switches to the sortable expanded table", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    assert.equal(page.document.querySelector('[data-action="lib-view"][data-value="list"]').getAttribute("aria-pressed"), "true");
    assert.equal(page.document.querySelectorAll("#libList article").length, 3);
    assert.equal(page.document.querySelector(".lessons-table"), null);

    page.click('[data-action="lib-view"][data-value="table"]');
    const table = page.document.querySelector(".lessons-table");
    assert.ok(table);
    assert.equal(page.document.querySelector('[data-action="lib-view"][data-value="table"]').getAttribute("aria-pressed"), "true");
    assert.equal(table.querySelectorAll("tbody tr").length, 3);
    assert.deepEqual(
      [...table.querySelectorAll("thead th")].map((cell) => cell.textContent.trim().replace(/\s*[▲▼]$/, "")),
      ["", "Тип", "Тема", "Создано", "Текст", "Аудио", "Прослушано", "★", "В облаке"]
    );
    assert.ok([...table.querySelectorAll("tbody td")].some((cell) => cell.textContent.trim() === "1 Б"), "text size comes from the existing episode stats");

    const createdHeader = table.querySelector('[data-action="lib-table-sort"][data-value="created"]');
    assert.equal(createdHeader.closest("th").getAttribute("aria-sort"), "descending");
    page.click('[data-action="lib-table-sort"][data-value="type"]');
    assert.equal(page.document.querySelector('[data-action="lib-table-sort"][data-value="type"]').closest("th").getAttribute("aria-sort"), "ascending");

    page.click('[data-action="lib-view"][data-value="list"]');
    assert.equal(page.document.querySelector(".lessons-table"), null);
    assert.equal(page.document.querySelectorAll("#libList article").length, 3);
  });
});

test("the table link hands off the live playback position, not the last saved checkpoint", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    const id = page.ids.both;
    assert.equal(page.app.player.openAt(id, 10), true);
    await page.go("#/lessons");
    page.click('[data-action="lib-view"][data-value="table"]');

    const link = page.document.querySelector(`[data-player-link-id="${id}"]`);
    assert.ok(link);
    assert.equal(page.app.player.progressOf(id).position, 10);

    page.audio().currentTime = 11.5;
    page.audio().dispatchEvent(new page.dom.window.Event("timeupdate"));

    assert.equal(page.app.player.getState().position, 11.5);
    assert.equal(page.app.player.progressOf(id).position, 10, "the periodic save has not reached its threshold");
    assert.equal(link.getAttribute("href"), `/?play=${id}&t=11&mode=text#/player`);
  });
});

test("My lessons keeps frequent actions visible and groups available local actions in a keyboard-accessible menu", async () => {
  await withApp({
    seed: async (store) => Object.assign(await seedStandardLibrary(store), await seedManagedLesson(store)),
    verifiedCloud: true
  }, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    const id = page.ids.managed;
    const switchButton = await waitFor(() => page.document.querySelector(`[data-episode="${id}"] [data-action="cloud-toggle"]`), "the visible cloud switch");
    const card = switchButton.closest("article");

    assert.ok(card.querySelector('[data-action="play"]'), "listening stays on the card");
    assert.ok(card.querySelector('[data-action="fav"]'), "favorite stays on the card");
    const menu = card.querySelector(".episode-actions-menu");
    const summary = menu.querySelector("summary");
    assert.equal(summary.tagName, "SUMMARY", "the native disclosure can be opened by mouse and keyboard");
    assert.equal(summary.tabIndex, 0, "the disclosure is reachable by keyboard");
    summary.click();
    assert.equal(menu.open, true);

    assert.ok(menu.querySelector('[data-action="lesson-rename"]'));
    assert.equal(menu.querySelector('a[href="/create?reuseFrom=' + id + '"]').textContent, "Исходные данные и повторное создание");
    assert.equal(menu.querySelector('a[download$=".mp3"]').textContent, "Скачать аудио");
    const textLink = menu.querySelector('a[href^="/api/library/lessons/' + id + '/transcript?download=txt"]');
    assert.equal(textLink.textContent, "Скачать текст");
    assert.equal(textLink.hasAttribute("download"), true);
    assert.ok(menu.querySelector('[data-action="lesson-restore"]'));
    assert.equal(menu.querySelector('[data-action="lesson-delete"]').textContent, "Удалить только локально");
    const freshRecordMenu = page.document.querySelector(`[data-episode="${page.ids.both}"] .episode-actions-menu`);
    assert.equal(freshRecordMenu.querySelector('[data-action="lesson-restore"]'), null, "restore is absent when there is no previous version");
    assert.equal(freshRecordMenu.querySelector('[data-action="lesson-reuse"]'), null, "reuse is absent when inputs were not saved");

    page.click('[data-action="lib-view"][data-value="table"]');
    assert.ok(page.document.querySelector(".lessons-table"));
    assert.ok(page.document.querySelector('[data-action="lib-download"]'), "the expanded table retains bulk MP3 download");
    assert.ok(page.document.querySelector('[data-action="lib-delete"]'), "the expanded table retains bulk deletion");
  });
});

test("lesson menu renames through the local library API and restores only an available previous version", async () => {
  await withApp({ seed: seedManagedLesson }, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    const id = page.ids.managed;
    page.dom.window.prompt = () => "Новое название занятия";
    page.click(`[data-episode="${id}"] [data-action="lesson-rename"]`);
    await waitFor(() => page.calls.some((call) => call.method === "PATCH" && call.url.endsWith(`/lessons/${id}`)), "the local rename");
    await waitFor(() => /Новое название занятия/.test(page.document.querySelector(`[data-episode="${id}"] .ep-title`).textContent), "the renamed lesson");
    assert.match(page.document.querySelector(`[data-episode="${id}"] .ep-title`).textContent, /Новое название занятия/);

    const confirmations = [];
    page.dom.window.confirm = (message) => { confirmations.push(message); return true; };
    const listCallsBeforeRestore = page.calls.filter((call) => call.method === "GET" && call.url.startsWith("/api/library/episodes")).length;
    page.click(`[data-episode="${id}"] [data-action="lesson-restore"]`);
    await waitFor(() => page.calls.some((call) => call.method === "POST" && call.url.endsWith(`/lessons/${id}/restore-previous`)), "the previous-version restore");
    await waitFor(() => page.calls.filter((call) => call.method === "GET" && call.url.startsWith("/api/library/episodes")).length > listCallsBeforeRestore, "the refreshed lesson list");
    const restored = await (await fetch(`${page.origin}/api/library/lessons/${id}`)).json();
    assert.equal(restored.generationResult.episode.title, "Занятие с историей");
    assert.equal(page.document.querySelector(`[data-episode="${id}"] .ep-title`).textContent, "Новое название занятия", "the custom display name survives a version restore");
    assert.ok(page.document.querySelector(`[data-episode="${id}"] [data-action="lesson-restore"]`), "the swapped-out version remains available to restore again");
    assert.match(confirmations[0], /только на этом компьютере/);
    assert.match(confirmations[0], /Облачная копия не изменится/);
  });
});

test("the canonical player keeps management actions and persists the autoplay preference", async () => {
  await withApp({ seed: seedManagedLesson }, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    const id = page.ids.managed;
    assert.equal(page.app.player.openAt(id, 4), true);
    await page.go("#/player");
    await waitFor(() => page.document.querySelector(".page-player .now-title"), "the unified player");

    const menu = page.document.querySelector(".page-player .episode-actions-menu");
    assert.ok(menu.querySelector('[data-action="lesson-rename"]'));
    assert.ok(menu.querySelector('a[href="/create?reuseFrom=' + id + '"]'));
    assert.ok(menu.querySelector('a[download$=".mp3"]'));
    assert.ok(menu.querySelector('a[download$=".txt"]'));
    assert.ok(menu.querySelector('[data-action="lesson-restore"]'));
    assert.ok(menu.querySelector('[data-action="lesson-delete"]'));

    const autoplay = page.document.getElementById("autoplayOnOpen");
    autoplay.checked = true;
    autoplay.dispatchEvent(new page.dom.window.Event("change", { bubbles: true }));
    assert.equal(page.dom.window.localStorage.getItem("jsg.playback.autoplayOnOpen"), "1");

    const reuseLink = menu.querySelector('[data-action="lesson-reuse"]');
    await page.app.player.play();
    await waitFor(() => !page.audio().paused, "the current lesson to play");
    page.audio().currentTime = 6;
    page.audio().dispatchEvent(new page.dom.window.Event("timeupdate"));
    reuseLink.addEventListener("click", (event) => event.preventDefault(), { once: true });
    reuseLink.dispatchEvent(new page.dom.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    assert.equal(page.audio().paused, true, "leaving to the generator saves and pauses the one player");
    assert.equal(JSON.parse(page.dom.window.localStorage.getItem("learningApp.v1")).positions[id], 6);
  });
});

test("single local deletion has an explicit local-only confirmation and never calls cloud removal", async () => {
  await withApp({ seed: seedManagedLesson, verifiedCloud: true }, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    const id = page.ids.managed;
    await waitFor(() => page.document.querySelector(`[data-episode="${id}"] .cloud-badge[data-cloud="not_published"]`), "a verified unpublished cloud status");
    const confirmations = [];
    page.dom.window.confirm = (message) => { confirmations.push(message); return true; };
    page.click(`[data-episode="${id}"] [data-action="lesson-delete"]`);
    await waitFor(() => page.calls.some((call) => call.method === "DELETE" && call.url.endsWith(`/lessons/${id}`)), "the local deletion");
    await waitFor(() => !page.document.querySelector(`[data-episode="${id}"]`), "the deleted local card");
    assert.match(confirmations[0], /локальную запись/);
    assert.match(confirmations[0], /Копия в облаке не удаляется/);
    assert.equal(page.calls.some((call) => /^\/api\/publish\//.test(new URL(call.url, page.origin).pathname) && call.method !== "GET"), false);
  });
});

test("the saved-input menu link opens the creation form with the stored request", async () => {
  await withApp({
    legacy: true,
    seed: seedManagedLesson,
    url: (ids) => `/create?reuseFrom=${ids.managed}`
  }, async (page) => {
    await waitFor(() => {
      const input = page.document.getElementById("universalTextInput");
      return input && !page.document.getElementById("generateView").hidden && input.value.includes("Synthetic source input");
    }, "the prefilled create form");
    assert.equal(page.document.getElementById("studySelectionNotice").hidden, false);
    assert.match(page.document.getElementById("studySelectionSummary").textContent, /урок 25/);
    assert.equal(page.media.plays, 0, "opening saved inputs never starts playback or generation");
    assert.deepEqual(page.generateCalls(), []);
    assert.equal(page.calls.some((call) => call.method === "POST" && /\/api\/library\/lessons\/[^/]+\/play$/.test(new URL(call.url, page.origin).pathname)), false);
  });
});

test("reused saved inputs can open the optional own-text preview without generating", async () => {
  await withApp({
    legacy: true,
    seed: seedManagedLesson,
    url: (ids) => `/create?reuseFrom=${ids.managed}`
  }, async (page) => {
    await waitFor(() => {
      const input = page.document.getElementById("universalTextInput");
      return input && !page.document.getElementById("generateView").hidden && input.value.includes("Synthetic source input");
    }, "the prefilled reused create form");

    const format = page.document.getElementById("practiceFormatSelect");
    const regenerateModal = page.document.getElementById("regenerateConfirmModal");
    page.click("#regenerateBtn");
    assert.equal(regenerateModal.hidden, false, "the real replace confirmation opens while the source format is active");
    assert.match(page.document.getElementById("regenerateConfirmMessage").textContent, /Занятие с историей/);

    format.value = "own_text_memorization";
    page.fire(format, "change");

    const input = page.document.getElementById("universalTextInput");
    input.value = "私が一番欲しい物\n\n私は学生です。\n\n明日も来ます。";
    page.fire(input, "input");

    assert.equal(page.document.getElementById("regenerateBtn").hidden, false);
    assert.equal(page.document.getElementById("regenerateBtn").disabled, false);
    assert.equal(regenerateModal.hidden, true, "switching to preview closes the stale confirmation");
    assert.equal(page.document.getElementById("universalImageField").hidden, true);

    page.click("#memorizationManualBtn");
    assert.equal(page.document.getElementById("memorizationPreview").hidden, false);

    page.click("#retryGenerateBtn");
    page.click("#regenerateConfirmOk");
    assert.deepEqual(page.generateCalls(), []);
    assert.equal(page.calls.some((call) => call.method === "POST"), false, "preview dispatch cannot replace or save an episode");

    format.value = "active_production_drill";
    page.fire(format, "change");
    assert.equal(page.document.getElementById("universalImageField").hidden, false);
    assert.match(page.document.getElementById("universalTextHelp").textContent, /Можно приложить только картинку/);
    assert.equal(page.document.getElementById("regenerateBtn").hidden, false);
    page.click("#regenerateBtn");
    assert.equal(regenerateModal.hidden, false, "regenerate confirmation works again in a normal format");
    page.click("#regenerateConfirmCancel");
    assert.equal(regenerateModal.hidden, true);
  });
});

test("reused own text explicitly confirms replacement and retries the same episode after failure", async () => {
  await withApp({
    legacy: true,
    seed: seedOwnTextReusableLesson,
    url: (ids) => `/create?reuseFrom=${ids.own}`,
    beforeParse(window) {
      Object.defineProperty(window, "crypto", { value: webcrypto, configurable: true });
      window.TextEncoder = TextEncoder;
    }
  }, async (page) => {
    await waitFor(() => page.document.getElementById("universalTextInput").value === "京都へ行きます。", "saved own-text inputs");
    const original = await (await fetch(`${page.origin}/api/library/lessons/${page.ids.own}`)).json();
    const originalFetch = page.dom.window.fetch;
    let attempts = 0;
    page.dom.window.fetch = (url, init) => {
      if (String(url).includes(`/lessons/${page.ids.own}/regenerate?`) && attempts++ === 0) {
        page.calls.push({ method: "POST", url: String(url), body: String(init.body) });
        return Promise.resolve({
          body: null, headers: { get: () => "application/json" },
          json: async () => ({ status: "error", retryable: true, errorCodes: ["PROVIDER_ERROR"] })
        });
      }
      return originalFetch(url, init);
    };

    page.click("#regenerateBtn");
    assert.equal(page.document.getElementById("regenerateConfirmModal").hidden, false);
    const source = page.document.getElementById("universalTextInput");
    source.value = "京都へ行きます！";
    page.fire(source, "input");
    page.click("#regenerateConfirmOk");
    page.click("#regenerateConfirmOk");
    await waitFor(() => !page.document.getElementById("retryGenerateBtn").hidden, "the failed replacement");
    const unchanged = await (await fetch(`${page.origin}/api/library/lessons/${page.ids.own}`)).json();
    assert.deepEqual(unchanged.generationResult, original.generationResult);
    page.click("#retryGenerateBtn");
    await waitFor(() => page.calls.filter((call) => call.url.includes(`/lessons/${page.ids.own}/regenerate?`)).length === 2, "the replacement retry");
    const retry = page.calls.filter((call) => call.url.includes(`/lessons/${page.ids.own}/regenerate?`))[1];
    assert.equal(JSON.parse(retry.body).input.text, "京都へ行きます！");
    await waitFor(async () => {
      const lesson = await (await fetch(`${page.origin}/api/library/lessons/${page.ids.own}`)).json();
      return lesson.generationResult.episode.sections.length === 5;
    }, "the replacement to be saved", 20000);
    const lessons = (await (await fetch(`${page.origin}/api/library/lessons`)).json()).lessons;
    assert.equal(lessons.length, 1);
    assert.equal(lessons[0].lessonId, page.ids.own);
    const restored = await (await fetch(`${page.origin}/api/library/lessons/${page.ids.own}/restore-previous`, { method: "POST" })).json();
    assert.equal(restored.status, "ok");
    const previous = await (await fetch(`${page.origin}/api/library/lessons/${page.ids.own}`)).json();
    assert.deepEqual(previous.generationResult, original.generationResult);
  });
});

test("manual own-text edits are confirmed and used for replacement", async () => {
  await withApp({
    legacy: true,
    seed: seedOwnTextReusableLesson,
    url: (ids) => `/create?reuseFrom=${ids.own}`,
    beforeParse(window) {
      Object.defineProperty(window, "crypto", { value: webcrypto, configurable: true });
      window.TextEncoder = TextEncoder;
    }
  }, async (page) => {
    await waitFor(() => page.document.getElementById("universalTextInput").value === "京都へ行きます。", "saved own-text inputs");
    const originalFetch = page.dom.window.fetch;
    const replacements = [];
    page.dom.window.fetch = (url, init) => {
      if (String(url).includes(`/lessons/${page.ids.own}/regenerate?`)) {
        replacements.push(JSON.parse(init.body));
        return Promise.resolve({
          body: null, headers: { get: () => "application/json" },
          json: async () => ({ status: "error", retryable: true, errorCodes: ["PROVIDER_ERROR"] })
        });
      }
      return originalFetch(url, init);
    };
    page.click("#memorizationManualBtn");
    const meaning = page.document.querySelector(".memorization-meaning-input");
    meaning.value = "Я отправлюсь в Киото.";
    page.fire(meaning, "input");
    page.click("#regenerateBtn");
    page.click("#regenerateConfirmOk");
    assert.equal(replacements.length, 0, "replacement still requires manual plan confirmation");
    assert.match(page.document.getElementById("memorizationConfirmBtn").textContent, /заменить/);
    page.click("#memorizationConfirmBtn");
    await waitFor(() => replacements.length === 1, "the manually confirmed replacement");
    assert.equal(replacements[0].ownTextConfirmation.meanings.S1, "Я отправлюсь в Киото.");
    assert.equal(replacements[0].ownTextConfirmation.hints.P1, "京都へ");
  });
});

test("a failed own-text replacement cannot be retried after leaving its reused inputs", async () => {
  await withApp({
    legacy: true,
    seed: seedOwnTextReusableLesson,
    url: (ids) => `/create?reuseFrom=${ids.own}`,
    beforeParse(window) {
      Object.defineProperty(window, "crypto", { value: webcrypto, configurable: true });
      window.TextEncoder = TextEncoder;
    }
  }, async (page) => {
    await waitFor(() => page.document.getElementById("universalTextInput").value === "京都へ行きます。", "saved own-text inputs");
    const originalFetch = page.dom.window.fetch;
    let attempts = 0;
    page.dom.window.fetch = (url, init) => {
      if (String(url).includes(`/lessons/${page.ids.own}/regenerate?`)) {
        attempts += 1;
        return Promise.resolve({
          body: null, headers: { get: () => "application/json" },
          json: async () => ({ status: "error", retryable: true, errorCodes: ["PROVIDER_ERROR"] })
        });
      }
      return originalFetch(url, init);
    };
    page.click("#regenerateBtn");
    page.click("#regenerateConfirmOk");
    await waitFor(() => !page.document.getElementById("retryGenerateBtn").hidden, "the failed replacement");
    const source = page.document.getElementById("universalTextInput");
    source.value = "京都へ行きます！";
    page.fire(source, "input");
    page.click("#retryGenerateBtn");
    assert.match(page.document.getElementById("errorList").textContent, /Исходный текст или занятие изменились/);
    assert.equal(attempts, 1);
    page.click('[data-nav="table"]');
    page.click('[data-nav="create"]');
    page.click("#retryGenerateBtn");
    assert.match(page.document.getElementById("errorList").textContent, /Исходный текст или занятие изменились/);
    assert.equal(attempts, 1);
  });
});

test("an image-only input is ignored by preview, then its image payload survives the format roundtrip", async () => {
  const generationBodies = [];
  await withApp({
    legacy: true,
    url: "/create",
    beforeParse(window) {
      const originalFetch = window.fetch;
      window.fetch = async (url, init) => {
        if (String(url).split("?")[0] === GENERATE_ROUTE) {
          generationBodies.push(JSON.parse(init.body));
          return {
            ok: false,
            status: 500,
            headers: { get: () => "application/json" },
            json: async () => ({ status: "error", retryable: false, errorCodes: ["TEST_FAILURE"] })
          };
        }
        return originalFetch(url, init);
      };
    }
  }, async (page) => {
    await waitFor(() => !page.document.getElementById("generateView").hidden, "the create form");
    const format = page.document.getElementById("practiceFormatSelect");
    const input = page.document.getElementById("universalTextInput");
    const imageList = page.document.getElementById("universalImageList");
    const imageSelect = page.document.getElementById("universalImageSelectBtn");
    const imageInput = page.document.getElementById("universalImageInput");
    const file = new page.dom.window.File(
      [Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")],
      "sample.png",
      { type: "image/png" }
    );
    Object.defineProperty(imageInput, "files", { configurable: true, value: [file] });
    page.fire(imageInput, "change");
    await waitFor(() => imageList.querySelector("img"), "the attached image");
    const imageDataUrl = imageList.querySelector("img").src;

    assert.equal(input.value, "");
    assert.equal(page.document.getElementById("generateBtn").disabled, false, "the ordinary format accepts image-only input");

    format.value = "own_text_memorization";
    page.fire(format, "change");
    assert.equal(page.document.getElementById("generateBtn").disabled, true, "preview readiness ignores images");
    assert.equal(imageSelect.disabled, true);
    assert.equal(imageInput.disabled, true);
    assert.deepEqual(generationBodies, []);

    format.value = "active_production_drill";
    page.fire(format, "change");
    assert.equal(imageSelect.disabled, false);
    assert.equal(imageList.querySelector("img").src, imageDataUrl);
    input.value = "京都へ行きます。";
    page.fire(input, "input");
    page.click("#generateBtn");

    await waitFor(() => generationBodies.length === 1, "the ordinary generation request");
    await waitFor(() => !page.document.getElementById("errorPanel").hidden, "the mocked request failure to settle");
    assert.equal(generationBodies[0].input.text, "京都へ行きます。");
    assert.deepEqual(generationBodies[0].input.images, [{ mimeType: "image/png", dataUrl: imageDataUrl }]);
  });
});

for (const action of ["leave", "leave-return", "leave-error", "edit", "format"]) {
  test(`a delayed saved-input response does not override the user's decision to ${action}`, async () => {
    let releaseResponse;
    let responseDelivered;
    const released = new Promise((resolve) => { releaseResponse = resolve; });
    const delivered = new Promise((resolve) => { responseDelivered = resolve; });
    await withApp({
      legacy: true,
      seed: seedManagedLesson,
      url: (ids) => `/create?reuseFrom=${ids.managed}`,
      beforeParse(window) {
        const originalFetch = window.fetch;
        window.fetch = async (url, init) => {
          const response = await originalFetch(url, init);
          if (String(url).endsWith("/source-inputs")) {
            await released;
            responseDelivered();
            if (action === "leave-error") {
              throw new Error("Synthetic network failure");
            }
          }
          return response;
        };
      }
    }, async (page) => {
      try {
        await waitFor(() => page.calls.some((call) => call.url.endsWith("/source-inputs")), "the saved-input request");
        const input = page.document.getElementById("universalTextInput");
        if (action.startsWith("leave")) {
          page.click("#backToLibraryFromGenBtn");
          assert.equal(page.dom.window.location.pathname, "/library");
          if (action === "leave-return") {
            page.click("#generateNewBtn");
            assert.equal(page.dom.window.location.pathname, "/create");
          }
        } else if (action === "format") {
          const format = page.document.getElementById("practiceFormatSelect");
          format.value = "dialogue_practice";
          page.fire(format, "change");
        } else {
          input.value = "My new request";
          page.fire(input, "input");
        }
        releaseResponse();
        await delivered;
        await new Promise((resolve) => setTimeout(resolve, 50));
        if (action === "leave" || action === "leave-error") {
          assert.equal(page.dom.window.location.pathname, "/library");
          assert.equal(page.document.getElementById("libraryView").hidden, false);
          assert.equal(input.value, "");
        } else if (action === "edit") {
          assert.equal(page.dom.window.location.pathname, "/create");
          assert.equal(input.value, "My new request");
        } else {
          assert.equal(page.dom.window.location.pathname, "/create");
          assert.equal(input.value, "");
          if (action === "format") {
            assert.equal(page.document.getElementById("practiceFormatSelect").value, "dialogue_practice");
          }
        }
        assert.equal(page.document.getElementById("reuseInputsNotice").hidden, true);
        assert.equal(page.document.getElementById("errorPanel").hidden, true);
        assert.deepEqual(page.generateCalls(), []);
      } finally {
        releaseResponse();
      }
    });
  });
}

test("leaving during startup does not restore Create or start a stale saved-input request", async () => {
  let releaseRuntime;
  const released = new Promise((resolve) => { releaseRuntime = resolve; });
  await withApp({
    legacy: true,
    seed: seedManagedLesson,
    url: (ids) => `/create?reuseFrom=${ids.managed}`,
    beforeParse(window) {
      const originalFetch = window.fetch;
      window.fetch = async (url, init) => {
        const response = await originalFetch(url, init);
        if (String(url) === "/api/runtime-modes") {
          await released;
        }
        return response;
      };
    }
  }, async (page) => {
    try {
      await waitFor(() => page.calls.some((call) => call.url === "/api/runtime-modes"), "startup runtime request");
      page.click("#backToLibraryFromGenBtn");
      releaseRuntime();
      await waitFor(() => page.calls.some((call) => call.url === "/api/library/lessons"), "startup library request");
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(page.dom.window.location.pathname, "/library");
      assert.equal(page.document.getElementById("libraryView").hidden, false);
      assert.equal(page.calls.some((call) => call.url.endsWith("/source-inputs")), false);
    } finally {
      releaseRuntime();
    }
  });
});

test("reusing a Mixed Review restores its saved topics and format in the create form", async () => {
  await withApp({
  legacy: true,
  seed: seedMixedReviewReusableLesson,
  url: (ids) => `/create?reuseFrom=${ids.mixedReusable}`
  }, async (page) => {
  await waitFor(() => {
    const input = page.document.getElementById("universalTextInput");
    return input && !page.document.getElementById("generateView").hidden && input.value.includes("Synthetic Mixed Review");
  }, "the prefilled Mixed Review request");
  assert.equal(page.document.getElementById("practiceFormatSelect").value, "active_production_drill");
  assert.equal(page.document.getElementById("mixedReviewNotice").hidden, false);
  assert.match(page.document.getElementById("mixedReviewSummary").textContent, /～たら/);
  assert.deepEqual(page.generateCalls(), []);
  });
});

test("the TXT menu link targets the revision-pinned local download without starting playback", async () => {
  await withApp({
    seed: seedManagedLesson,
    url: "/app/#/lessons"
  }, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    const id = page.ids.managed;
    const textLink = page.document.querySelector(`[data-episode="${id}"] .episode-actions-menu a[download$=".txt"]`);
    assert.ok(textLink);
    assert.match(textLink.href, new RegExp(`/api/library/lessons/${id}/transcript\\?download=txt&rev=`));
    assert.equal(page.media.plays, 0, "downloading text never starts playback");
    const response = await fetch(new URL(textLink.getAttribute("href"), page.origin));
    assert.equal(response.status, 200);
    assert.match(await response.text(), /\[EN\] x/);
  });
});

test("bulk MP3 downloads request only selected playable episodes", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    page.click('[data-action="lib-view"][data-value="table"]');
    const rows = [...page.document.querySelectorAll(".lessons-table tbody tr")];
    const selectedIds = rows.slice(0, 2).map((row) => row.getAttribute("data-episode"));
    for (const id of selectedIds) {
      const checkbox = page.document.querySelector(`input[data-select-episode][data-id="${id}"]`);
      checkbox.checked = true;
      page.fire(checkbox, "change");
    }

    const downloads = [];
    let objectUrlIndex = 0;
    page.dom.window.URL.createObjectURL = () => `blob:mock-${++objectUrlIndex}`;
    page.dom.window.URL.revokeObjectURL = () => {};
    page.dom.window.HTMLAnchorElement.prototype.click = function () {
      downloads.push({ href: this.href, name: this.download });
    };
    page.click('[data-action="lib-download"]');

    await waitFor(() => downloads.length === 2, "both selected downloads");
    const audioRequests = page.calls.filter((call) => /\/api\/library\/lessons\/[^/]+\/audio(?:\?|$)/.test(call.url));
    const downloadedIds = audioRequests.map((call) => decodeURIComponent(/\/lessons\/([^/]+)\/audio/.exec(call.url)[1]));
    assert.deepEqual(downloadedIds.sort(), selectedIds.slice().sort());
    assert.equal(audioRequests.length, 2, "an unselected episode is not fetched");
    assert.ok(downloads.every((download) => download.name.endsWith(".mp3")));
  });
});

test("bulk work temporarily disables row selection", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    page.click('[data-action="lib-view"][data-value="table"]');
    const checkbox = page.document.querySelector("input[data-select-episode]");
    checkbox.checked = true;
    page.fire(checkbox, "change");

    let finishAudioRequest;
    const originalFetch = page.dom.window.fetch.bind(page.dom.window);
    page.dom.window.fetch = (url, init) => {
      if (/\/audio(?:\?|$)/.test(String(url))) {
        return new Promise((resolve) => { finishAudioRequest = resolve; });
      }
      return originalFetch(url, init);
    };
    page.dom.window.URL.createObjectURL = () => "blob:mock-download";
    page.dom.window.URL.revokeObjectURL = () => {};
    page.dom.window.HTMLAnchorElement.prototype.click = function () {};

    page.click('[data-action="lib-download"]');
    await waitFor(() => finishAudioRequest, "the selected audio request");
    assert.equal(checkbox.disabled, true);
    assert.equal(page.document.getElementById("lessonsSelectAll").disabled, true);

    finishAudioRequest({ ok: true, blob: async () => new page.dom.window.Blob(["audio"]) });
    await waitFor(() => !checkbox.disabled, "selection to be enabled after download");
  });
});

test("bulk deletion confirms first and deletes exactly the selected lesson ids", async () => {
  await withApp({ ...seeded, verifiedCloud: true }, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    page.click('[data-action="lib-view"][data-value="table"]');
    await waitFor(() => page.document.querySelector(`[data-episode="${page.ids.both}"] .cloud-badge[data-cloud="not_published"]`), "a fresh cloud status");
    const selectedIds = [page.ids.both, page.ids.tara];
    for (const id of selectedIds) {
      const checkbox = page.document.querySelector(`input[data-select-episode][data-id="${id}"]`);
      assert.ok(checkbox, `expected selectable row for ${id}`);
      checkbox.checked = true;
      page.fire(checkbox, "change");
    }

    const confirmations = [];
    page.dom.window.confirm = (message) => {
      confirmations.push(message);
      return confirmations.length > 1;
    };
    page.click('[data-action="lib-delete"]');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(confirmations[0], "Удалить выбранные занятия (2) только с этого компьютера? Облачные копии не удаляются. Это нельзя отменить.");
    assert.equal(page.calls.filter((call) => call.method === "DELETE").length, 0, "canceling the confirmation changes nothing");

    page.click('[data-action="lib-delete"]');
    await waitFor(() => page.calls.filter((call) => call.method === "DELETE").length === 2, "both selected deletes");
    await waitFor(() => page.app.data.records.size === 3, "the table to drop the deleted episodes");
    const deletedIds = page.calls.filter((call) => call.method === "DELETE")
      .map((call) => decodeURIComponent(/\/lessons\/([^/?]+)/.exec(call.url)[1]));
    assert.deepEqual(deletedIds.sort(), selectedIds.slice().sort());

    const remaining = await (await fetch(`${page.origin}/api/library/lessons`)).json();
    const remainingIds = remaining.lessons.map((entry) => entry.lessonId);
    assert.equal(remaining.lessons.length, 3);
    assert.ok(!selectedIds.some((id) => remainingIds.includes(id)));
    assert.ok(remainingIds.includes(page.ids.review), "an unselected episode remains in the library");
  });
});

test("bulk deletion removes selected queue items and skips any episode that becomes active", async () => {
  await withApp({ ...seeded, verifiedCloud: true }, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    await waitFor(() => page.document.querySelector(`[data-episode="${page.ids.both}"] .cloud-badge[data-cloud="not_published"]`), "a fresh cloud status");
    page.app.player.playEpisode(page.ids.review);
    page.app.player.enqueue(page.ids.both);
    page.app.player.enqueue(page.ids.tara);
    page.click('[data-action="lib-view"][data-value="table"]');
    for (const id of [page.ids.both, page.ids.tara]) {
      const checkbox = page.document.querySelector(`input[data-select-episode][data-id="${id}"]`);
      checkbox.checked = true;
      page.fire(checkbox, "change");
    }

    let finishFirstDelete;
    const originalFetch = page.dom.window.fetch.bind(page.dom.window);
    page.dom.window.fetch = (url, init) => {
      if (init && init.method === "DELETE" && !finishFirstDelete) {
        return new Promise((resolve) => {
          finishFirstDelete = () => originalFetch(url, init).then(resolve);
        });
      }
      return originalFetch(url, init);
    };
    page.dom.window.confirm = () => true;
    page.click('[data-action="lib-delete"]');
    await waitFor(() => finishFirstDelete, "the first selected deletion");

    assert.deepEqual(Array.from(page.app.player.getState().queue, (record) => record.id), []);
    page.finishAudio();
    assert.notEqual(page.app.player.getState().currentId, page.ids.both);
    assert.notEqual(page.app.player.getState().currentId, page.ids.tara);

    page.app.player.playEpisode(page.ids.tara);
    finishFirstDelete();
    await waitFor(() => !page.app.ui.library.bulkBusy, "the deletion batch to finish");

    const deletedIds = page.calls.filter((call) => call.method === "DELETE")
      .map((call) => decodeURIComponent(/\/lessons\/([^/?]+)/.exec(call.url)[1]));
    assert.deepEqual(deletedIds, [page.ids.both]);
    assert.equal(page.app.data.records.has(page.ids.tara), true, "the newly active episode stays in the library");
    assert.equal(page.app.ui.library.selectedIds.has(page.ids.tara), false, "an episode that becomes active is removed from the selection");
  });
});

test("the saved /library route serves the sortable table without a second player", async () => {
  await withApp({ ...seeded, legacy: true, url: "/library" }, async (page) => {
    await waitFor(() => page.document.querySelector("#librarySortCreated"), "the legacy table");
    assert.ok(page.document.querySelector("#librarySortType"));
    assert.ok(page.document.querySelector("#bulkDownloadMp3Btn"));
    assert.ok(page.document.querySelector("#bulkDeleteBtn"));
    assert.equal(page.document.querySelector("#lessonAudio"), null);
    assert.equal(page.document.querySelector("#playView"), null);
  });
});

test("the legacy /library table blocks the whole selection before confirmation when a real recording is published", async () => {
  await withApp({
    ...seeded,
    legacy: true,
    url: "/library",
    verifiedCloud: true,
    cloudStatesById: { both: "published" }
  }, async (page) => {
    await waitFor(() => page.document.querySelector(`[data-lesson-id="${page.ids.both}"]`), "the legacy library row");

    for (const id of [page.ids.both, page.ids.tara]) {
      const checkbox = page.document.querySelector(`input[data-library-lesson-id="${id}"]`);
      assert.ok(checkbox, `expected selectable row for ${id}`);
      checkbox.click();
    }

    let confirmations = 0;
    page.dom.window.confirm = () => {
      confirmations += 1;
      return true;
    };
    page.click("#bulkDeleteBtn");
    const status = await waitFor(() => {
      const element = page.document.getElementById("libraryStatus");
      return element && element.classList.contains("is-error") ? element : null;
    }, "the visible published-recording deletion refusal");

    assert.equal(status.hidden, false);
    assert.equal(status.getAttribute("role"), "alert");
    assert.match(status.textContent, /найдена облачная копия/);
    assert.equal(status.querySelector("a").getAttribute("href"), "/#/lessons");
    assert.match(status.querySelector("a").textContent, /Мои занятия/);

    assert.equal(confirmations, 0);
    assert.equal(page.calls.filter((call) => call.method === "DELETE" && call.url.includes("/api/library/lessons/")).length, 0);
    assert.ok(await (await fetch(`${page.origin}/api/library/lessons/${page.ids.both}`)).json());
    assert.ok(await (await fetch(`${page.origin}/api/library/lessons/${page.ids.tara}`)).json());
  });
});

test("the legacy /library table deletes a verified unpublished recording only after confirmation", async () => {
  await withApp({ ...seeded, legacy: true, url: "/library", verifiedCloud: true }, async (page) => {
    await waitFor(() => page.document.querySelector(`[data-lesson-id="${page.ids.both}"]`), "the legacy library row");
    page.document.querySelector(`input[data-library-lesson-id="${page.ids.both}"]`).click();

    let confirmationCount = 0;
    page.dom.window.confirm = (message) => {
      confirmationCount += 1;
      assert.match(message, /только с этого компьютера/);
      return false;
    };
    page.click("#bulkDeleteBtn");
    await waitFor(() => page.calls.filter((call) => call.method === "POST" && call.url.endsWith("/api/publish/refresh-status")).length === 1,
      "the first fresh cloud check");
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(confirmationCount, 1);
    assert.equal(page.calls.filter((call) => call.method === "DELETE" && call.url.includes("/api/library/lessons/")).length, 0,
      "canceling the native confirmation does not delete");
    assert.ok(await (await fetch(`${page.origin}/api/library/lessons/${page.ids.both}`)).json());

    page.dom.window.confirm = () => {
      confirmationCount += 1;
      return true;
    };
    page.click("#bulkDeleteBtn");
    await waitFor(() => page.calls.filter((call) => call.method === "DELETE" && call.url.includes("/api/library/lessons/")).length === 1,
      "the confirmed local delete");
    assert.equal(confirmationCount, 2);
    assert.equal(page.calls.filter((call) => call.method === "POST" && call.url.endsWith("/api/publish/refresh-status")).length, 3,
      "each attempt checks the cloud before confirmation and again before deletion");
    const remaining = await (await fetch(`${page.origin}/api/library/lessons`)).json();
    assert.ok(!remaining.lessons.some((lessonEntry) => lessonEntry.lessonId === page.ids.both));
  });
});

test("the legacy /library table explains published, different, unknown, unconfigured, signed-out, and unavailable cloud checks visibly", async () => {
  const scenarios = [
    { name: "different", cloudState: "different", message: /найдена облачная копия/ },
    { name: "unknown", cloudState: "unknown", message: /Не удалось подтвердить состояние облака/ },
    { name: "not configured", cloudConfigured: false, message: /не настроено/ },
    { name: "signed out", cloudSignedIn: false, message: /не подтверждён/ },
    { name: "unavailable", cloudUnavailable: true, message: /Не удалось проверить состояние облака/ }
  ];
  for (const scenario of scenarios) {
    await withApp({ ...seeded, legacy: true, url: "/library", verifiedCloud: true, ...scenario }, async (page) => {
      await waitFor(() => page.document.querySelector(`[data-lesson-id="${page.ids.both}"]`), "the legacy library row");
      page.document.querySelector(`input[data-library-lesson-id="${page.ids.both}"]`).click();
      let confirmations = 0;
      page.dom.window.confirm = () => {
        confirmations += 1;
        return true;
      };
      page.click("#bulkDeleteBtn");
      const status = await waitFor(() => {
        const element = page.document.getElementById("libraryStatus");
        return element && element.classList.contains("is-error") ? element : null;
      }, `the visible ${scenario.name} refusal`);
      assert.equal(status.hidden, false, `${scenario.name} refusal is not hidden`);
      assert.equal(status.getAttribute("role"), "alert", `${scenario.name} refusal is announced`);
      assert.match(status.textContent, scenario.message);
      assert.equal(status.querySelector("a").getAttribute("href"), "/#/lessons");
      assert.equal(confirmations, 0, `${scenario.name} blocks before confirmation`);
      assert.equal(page.calls.filter((call) => call.method === "DELETE" && call.url.includes("/api/library/lessons/")).length, 0);
      assert.ok(await (await fetch(`${page.origin}/api/library/lessons/${page.ids.both}`)).json());
    });
  }
});

test("the legacy /library table rechecks cloud status after confirmation and blocks a newly published lesson", async () => {
  await withApp({
    ...seeded,
    legacy: true,
    url: "/library",
    verifiedCloud: true,
    cloudStates: ["not_published", "published"]
  }, async (page) => {
    await waitFor(() => page.document.querySelector(`[data-lesson-id="${page.ids.both}"]`), "the legacy library row");
    page.document.querySelector(`input[data-library-lesson-id="${page.ids.both}"]`).click();
    page.dom.window.confirm = () => true;
    page.click("#bulkDeleteBtn");
    const status = await waitFor(() => {
      const element = page.document.getElementById("libraryStatus");
      return element && element.classList.contains("is-error") ? element : null;
    }, "the second-check refusal");

    assert.match(status.textContent, /найдена облачная копия/);
    assert.equal(page.calls.filter((call) => call.method === "POST" && call.url.endsWith("/api/publish/refresh-status")).length, 2);
    assert.equal(page.calls.filter((call) => call.method === "DELETE" && call.url.includes("/api/library/lessons/")).length, 0);
    assert.ok(await (await fetch(`${page.origin}/api/library/lessons/${page.ids.both}`)).json());
  });
});

test("the legacy /library table keeps test-audio and text-only deletion available without cloud setup", async () => {
  await withApp({ ...seeded, legacy: true, url: "/library" }, async (page) => {
    await waitFor(() => page.document.querySelector(`[data-lesson-id="${page.ids.tone}"]`), "the legacy test-audio row");
    for (const id of [page.ids.tone, page.ids.text]) {
      page.document.querySelector(`input[data-library-lesson-id="${id}"]`).click();
    }
    page.dom.window.confirm = () => true;
    page.click("#bulkDeleteBtn");
    await waitFor(() => page.calls.filter((call) => call.method === "DELETE" && call.url.includes("/api/library/lessons/")).length === 2,
      "both confirmed non-managed records to be deleted");
    assert.equal(page.calls.some((call) => call.url.startsWith("/api/publish/")), false, "non-managed records do not need cloud checks");
    const remaining = await waitFor(async () => {
      const payload = await (await fetch(`${page.origin}/api/library/lessons`)).json();
      return payload.lessons.some((lessonEntry) => [page.ids.tone, page.ids.text].includes(lessonEntry.lessonId))
        ? null
        : payload;
    }, "test-audio and text-only records to leave the temporary library");
    assert.ok(!remaining.lessons.some((lessonEntry) => [page.ids.tone, page.ids.text].includes(lessonEntry.lessonId)));
  });
});

test("Practice: the current lesson is preselected and exact matches come before partial ones, with real titles and ids", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/practice/lesson");
    await waitFor(() => /Точное совпадение/.test(page.text()), "the matches");

    assert.ok(page.document.querySelector('input[data-topic="mn-25-tara"]').checked);
    assert.ok(page.document.querySelector('input[data-topic="mn-25-temo"]').checked);
    const headings = page.titles("#results h3").filter((text) => /совпадение|\w/.test(text));
    const exactAt = headings.findIndex((text) => /^Точное совпадение/.test(text));
    const partialAt = headings.findIndex((text) => /^Частичное совпадение/.test(text));
    assert.ok(exactAt >= 0 && partialAt > exactAt);

    const exact = [...page.document.querySelectorAll("#results .match-group")][0];
    const exactTitles = [...exact.querySelectorAll("article h3")].map((h) => h.textContent);
    assert.deepEqual(exactTitles.sort(), ["Говорю сам: ～たら и ～ても", "Повторение: уроки 23–25"].sort());
    assert.ok(!page.text().includes("Тестовый тон"), "the mock tone is not a result");
    assert.match(page.text(), /Покрыто 1 из 2\. Нет: ～ても\./);
    assert.match(page.text(), /темам, выбранным при создании занятия/);
    assert.match(page.text(), /Нужно что-то новое/);

    // The server was asked for study-ready episodes only, with the chosen topic ids.
    const search = page.calls.find((call) => call.url.startsWith("/api/library/episodes?topics="));
    assert.ok(search.url.includes("ready=true") && search.url.includes("mn-25-tara"));
  });
});

test("unticking a topic updates the matches, and a supporting word alone is explained instead of matched", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/practice/lesson");
    await waitFor(() => /Точное совпадение/.test(page.text()), "the matches");

    page.tick("mn-25-temo");
    await waitFor(() => /Точное совпадение 3/.test(page.text()), "tara-only matches");
    page.tick("mn-25-tara");
    await waitFor(() => /Отметьте хотя бы одну тему/.test(page.text()), "the empty-selection hint");
    page.tick("mn-25-moshi");
    await waitFor(() => /Слова-помощники и правила сами по себе не тема/.test(page.text()), "the supporting-only hint");
    assert.equal(page.document.querySelectorAll("#results article").length, 0);
  });
});

test("Mixed Review searches with the saved current and earlier topics, and says part of the earlier topics may be missing", async () => {
  await withApp({
    ...seeded,
    studyContext: {
      schemaVersion: 2, course: "minna_no_nihongo_2nd", currentLesson: 25, currentLessonStatus: "studying",
      currentFocusTopicIds: ["mn-25-tara", "mn-25-temo"], reviewTopicIds: ["mn-23-toki-tense", "mn-23-to-conditional"],
      legacyFocusText: [], languageForCues: "ru"
    }
  }, async (page) => {
    await page.loaded();
    await page.go("#/practice/review");
    await waitFor(() => /Точное совпадение/.test(page.text()), "the mixed matches");
    assert.deepEqual(page.titles("#results .match-group:first-of-type article h3"), ["Повторение: уроки 23–25"]);
    assert.match(page.text(), /часть прошлых тем могла не попасть в занятие/);
    const search = page.calls.find((call) => call.url.includes("current=") && call.url.includes("review="));
    assert.ok(search && search.url.includes("mn-23-toki-tense"));
    assert.ok(page.document.querySelector("details.lesson-fold[open]"), "the lesson with saved review topics is open");
  });
});

test("Create handoff: the link carries the chosen topics, nothing is generated, and a phone width shows only the explanation", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/practice/lesson");
    await waitFor(() => page.document.querySelector("a[data-create]"), "the create link");
    assert.equal(page.document.querySelector("a[data-create]").getAttribute("href"), "/create?lesson=25&topics=mn-25-tara%2Cmn-25-temo");
    page.tick("mn-25-temo");
    await waitFor(() => {
      const link = page.document.querySelector("a[data-create]");
      return link && link.getAttribute("href") === "/create?lesson=25&topics=mn-25-tara";
    }, "the link to follow the selection");
    assert.deepEqual(page.generateCalls(), []);
  });
  await withApp({ ...seeded, width: 400 }, async (page) => {
    await page.loaded();
    await page.go("#/practice/lesson");
    await waitFor(() => /Нужно что-то новое/.test(page.text()), "the create section");
    assert.equal(page.document.querySelector("a[data-create]"), null);
    assert.match(page.text(), /Создание занятий доступно на компьютере/);
  });
});

test("My lessons: study-ready only by default, search, goal, favourite and sort filters, and the test view on request", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    const titles = () => page.titles("#libList article h3");
    assert.equal(titles().length, 3);
    assert.ok(!titles().includes("Тестовый тон"));

    const query = page.document.getElementById("libQuery");
    query.value = "tara";
    page.fire(query, "input");
    assert.equal(titles().length, 0, "Latin text does not match the Japanese label");
    query.value = "たら";
    page.fire(query, "input");
    assert.equal(titles().length, 3, "tags are searchable by their Japanese label");
    query.value = "урок 25";
    page.fire(query, "input");
    assert.equal(titles().length, 3);
    query.value = "";
    page.fire(query, "input");

    page.click('[data-action="lib-goal"][data-value="grammar"]');
    assert.deepEqual(titles(), ["Разбираю: ～たら"]);
    page.click('[data-action="lib-goal"][data-value="all"]');

    const sort = page.document.getElementById("libSort");
    sort.value = "title";
    page.fire(sort, "change");
    assert.deepEqual(titles(), [...titles()].sort((a, b) => a.localeCompare(b, "ru")));

    const test = page.document.getElementById("showTest");
    test.checked = true;
    page.fire(test, "change");
    assert.ok(titles().includes("Тестовый тон") && titles().includes("Только текст"));
    const tone = [...page.document.querySelectorAll("#libList article")].find((card) => /Тестовый тон/.test(card.textContent));
    assert.match(tone.textContent, /Тест: не озвучка/);
    assert.match(tone.textContent, /синтетический/);
    assert.equal(tone.querySelector('[data-action="queue-add"]'), null, "a test recording cannot be queued");
    const textOnly = [...page.document.querySelectorAll("#libList article")].find((card) => /Только текст/.test(card.textContent));
    assert.equal(textOnly.querySelector('[data-action="play"]'), null, "nothing to listen to");
    const readLink = textOnly.querySelector(".actions a[href^=\"#/player/text-only/\"]");
    assert.ok(readLink, "the text-only card has a reading action");
    assert.equal(readLink.textContent, "Читать текст");
    readLink.click();
    await waitFor(() => page.document.querySelector("#textOnlyNotice"), "the text-only player opened from the card");
    await waitFor(() => page.document.querySelector("#transcript .segment-button"), "the text-only episode rows");
    assert.match(page.document.querySelector("#transcript").textContent, /x/);
    assert.equal(page.document.querySelector("#playBtn"), null, "the text-only view has no playback controls");
    assert.equal(page.media.plays, 0, "opening the text-only card does not start audio");
    const menu = page.document.querySelector(".page-player .episode-actions-menu");
    assert.ok(menu.querySelector('[data-action="lesson-rename"]'));
    assert.ok(menu.querySelector('[data-action="lesson-delete"]'));
  });
});

test("favourites go through the existing API and the filter uses them", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    page.click('article[data-episode="' + page.ids.tara + '"] [data-action="fav"]');
    await waitFor(() => page.calls.some((call) => call.method === "PATCH"), "the PATCH");
    await waitFor(() => page.app.data.records.get(page.ids.tara).isFavorite, "the record to update");
    page.click('[data-action="lib-fav"]');
    assert.deepEqual(page.titles("#libList article h3"), ["Разбираю: ～たら"]);
    const server = await (await fetch(`${page.origin}/api/library/episodes`)).json();
    assert.equal(server.episodes.find((record) => record.id === page.ids.tara).isFavorite, true);
  });
});

test("playing a card loads the real audio URL and plays; progress is saved and Home offers Continue after a reload", async () => {
  const saved = { version: 1, positions: {}, completed: {}, queue: [], resumeId: null, speed: 1 };
  let resumeId;
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    resumeId = page.ids.both;
    page.click(`article[data-episode="${resumeId}"] [data-action="play"]`);
    await waitFor(() => page.audio().readyState === 1, "the audio metadata");
    assert.ok(page.audio().src.endsWith(`/api/library/lessons/${resumeId}/audio?rev=initial`), page.audio().src);
    assert.equal(page.media.plays, 1);
    assert.equal(page.document.getElementById("mini").hidden, false, "the mini player appears");

    page.audio().currentTime = 37;
    page.audio().dispatchEvent(new page.dom.window.Event("timeupdate"));
    page.click("#miniBtn");
    assert.equal(page.saved().positions[resumeId], 37);
    assert.equal(page.saved().resumeId, resumeId);
    Object.assign(saved, page.saved());
  });

  // A "reload": a new page over the same browser storage.
  await withApp({ ...seeded, localStorage: (ids) => ({ ...saved, positions: { [ids.both]: 37 }, resumeId: ids.both }) }, async (page) => {
    await page.loaded();
    assert.match(page.text(), /Продолжить с 00:37/);
    assert.equal(page.media.plays, 0, "the resume point is shown, not played");
    page.click('[data-action="resume"]');
    await waitFor(() => page.audio().readyState === 1, "the audio metadata");
    assert.equal(page.dom.window.location.hash, "#/player");
    assert.equal(page.audio().currentTime, 37, "playback continues where it stopped");
    assert.equal(page.media.plays, 1);
  });
});

test("the player screen: real seek, skip, speed, and no timer: nothing advances without media events", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    page.app.player.playEpisode(page.ids.both);
    await waitFor(() => page.audio().readyState === 1, "the audio metadata");
    await page.go("#/player");

    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(page.audio().currentTime, 0, "no simulated clock moves the position");

    const seek = page.document.getElementById("seek");
    seek.value = "50";
    page.fire(seek, "input");
    assert.equal(page.audio().currentTime, 50);
    page.click('[data-action="skip"][data-value="15"]');
    assert.equal(page.audio().currentTime, 65);
    page.click('[data-action="skip"][data-value="-15"]');
    assert.equal(page.audio().currentTime, 50);

    page.audio().currentTime = 61;
    page.audio().dispatchEvent(new page.dom.window.Event("timeupdate"));
    assert.equal(page.document.getElementById("timeNow").textContent, "01:01");
    assert.equal(Number(page.document.getElementById("seek").value), 61, "the slider follows the real position");

    page.click("#speedBtn");
    assert.equal(page.audio().playbackRate, 1.25);
    assert.match(page.document.getElementById("speedBtn").textContent, /1,25×/);
  });
});

test("the queue: add, reorder, remove, and sequential play on the genuine ended event", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    const add = (id) => page.click(`article[data-episode="${id}"] [data-action="queue-add"]`);
    add(page.ids.both);
    add(page.ids.tara);
    add(page.ids.review);
    const order = () => Array.from(page.app.player.getState().queue, (record) => record.id);
    assert.deepEqual(order(), [page.ids.both, page.ids.tara, page.ids.review]);

    await page.go("#/player");
    page.click(`[data-action="queue-up"][data-id="${page.ids.review}"]`);
    assert.deepEqual(order(), [page.ids.both, page.ids.review, page.ids.tara]);
    page.click(`[data-action="queue-remove"][data-id="${page.ids.tara}"]`);
    assert.deepEqual(order(), [page.ids.both, page.ids.review]);
    page.click('[data-action="queue-start"]');
    await waitFor(() => page.audio().readyState === 1, "the first episode");
    assert.ok(page.audio().src.endsWith(`${page.ids.both}/audio?rev=initial`));

    page.finishAudio();
    await waitFor(() => page.audio().src.endsWith(`${page.ids.review}/audio?rev=initial`), "the next queued episode");
    assert.equal(page.saved().completed[page.ids.both], true);
    await waitFor(() => page.audio().readyState === 1, "the second episode");
    page.finishAudio();
    assert.equal(page.app.player.getState().playing, false, "the queue ends after the last episode");
  });
});

test("a saved queue and resume that point at deleted or unsuitable episodes are dropped instead of breaking the page", async () => {
  await withApp({
    ...seeded,
    localStorage: (ids) => ({
      version: 1,
      positions: { gone: 20, [ids.tone]: 5 },
      completed: {},
      queue: ["11111111-1111-4111-8111-111111111111", ids.tone, ids.text, ids.tara],
      resumeId: "11111111-1111-4111-8111-111111111111",
      speed: 1
    })
  }, async (page) => {
    await page.loaded();
    assert.deepEqual(page.saved().queue, [page.ids.tara], "only the real episode stays queued");
    assert.equal(page.saved().resumeId, null);
    assert.doesNotMatch(page.text(), /Продолжить с/);
    assert.equal(page.audio().src, "");
    await page.go("#/player");
    assert.equal(page.document.querySelectorAll(".q-item").length, 1);
  });
});

test("an audio that cannot be loaded is reported in Russian, skipped inside a queue, and does not break the app", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    page.media.failing.push(page.ids.both);
    page.click(`article[data-episode="${page.ids.both}"] [data-action="queue-add"]`);
    page.click(`article[data-episode="${page.ids.tara}"] [data-action="queue-add"]`);
    await page.go("#/player");
    page.click('[data-action="queue-start"]');

    await waitFor(() => page.audio().src.endsWith(`${page.ids.tara}/audio?rev=initial`), "the next episode after the failure");
    assert.match(document_text(page), /Не удалось загрузить запись/);
    await waitFor(() => page.audio().readyState === 1, "the working episode");
    assert.equal(page.app.player.getState().playing, true);
  });
});

function document_text(page) {
  return page.document.body.textContent.replace(/\s+/g, " ");
}

test("a failing library request shows a retryable Russian error instead of a blank page", async () => {
  await withApp({}, async (page) => {
    await page.loaded();
    page.dom.window.fetch = async () => ({ ok: false, status: 500, json: async () => ({ status: "error" }) });
    await page.app.reload();
    assert.match(page.text(), /Не удалось загрузить занятия/);
    assert.ok(page.document.querySelector('[data-action="reload"]'));
  });
});

test("all visible copy of the learning app is Russian, with Japanese only as learning content", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    const allowed = /Minna no Nihongo|APP_MODE=live|\biPhone\b|\b[NV]\d?\b/g; // iPhone: the product name in «Опубликовать на iPhone»
    const japanese = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/g;
    const notLatin = /[\p{Script=Cyrillic}\p{N}\p{P}\p{S}\p{Z}\s]/gu;
    const leftovers = new Set();
    // Catalog topic headings are textbook content (they carry notation such as N, V, X, I), not UI copy.
    const catalogStrings = catalog.catalog.lessons.flatMap((entry) => entry.topics.flatMap((topic) => [topic.ja, topic.ru, topic.hint].filter(Boolean)))
      .sort((a, b) => b.length - a.length);
    const scan = (rawText, where) => {
      const text = catalogStrings.reduce((rest, label) => rest.split(label).join(" "), rawText);
      for (const char of text.replace(allowed, " ").replace(japanese, " ").replace(notLatin, "")) {
        leftovers.add(`${char} @${where}`);
      }
    };
    const everything = () => {
      const clone = page.document.body.cloneNode(true);
      clone.querySelectorAll("script, style, noscript").forEach((element) => element.remove());
      const names = [...page.document.querySelectorAll("[aria-label],[title],[placeholder]")]
        .flatMap((element) => ["aria-label", "title", "placeholder"].map((attribute) => element.getAttribute(attribute))).filter(Boolean);
      return [clone.textContent, ...names].join(" ");
    };
    for (const hash of ["#/home", "#/practice/lesson", "#/practice/review", "#/lessons", "#/player"]) {
      await page.go(hash);
      await new Promise((resolve) => setTimeout(resolve, 120));
      scan(everything(), hash);
    }
    assert.deepEqual([...leftovers], [], "no English UI text");
    assert.equal(page.document.documentElement.getAttribute("lang"), "ru");
  });
});

test("keyboard focus stays put: the mini player button keeps focus when play state changes", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    page.app.player.playEpisode(page.ids.both);
    await waitFor(() => page.audio().readyState === 1, "the audio metadata");
    await page.go("#/lessons");
    const mini = page.document.getElementById("miniBtn");
    mini.focus();
    mini.click();
    assert.equal(page.document.activeElement, mini);
    assert.equal(mini.getAttribute("aria-label"), "Играть");
  });
});

// ---------------------------------------------------------------------------------------------
// Issue #49, phase A: the mini player can be hidden, outline icons are visible, the brand leads Home.
// ---------------------------------------------------------------------------------------------

const mini = (page) => page.document.getElementById("mini");
const miniShown = (page) => !mini(page).hidden && mini(page).innerHTML !== "";
const toastText = (page) => page.document.getElementById("toast").textContent;

test("the mini player has a close button that pauses and hides it, and keeps the place, the queue and the episode", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    const id = page.ids.both;
    page.click(`article[data-episode="${page.ids.review}"] [data-action="queue-add"]`);
    page.click(`article[data-episode="${page.ids.tara}"] [data-action="queue-add"]`);
    page.click(`article[data-episode="${id}"] [data-action="play"]`);
    await waitFor(() => page.audio().readyState === 1, "the audio metadata");
    assert.ok(miniShown(page));

    // A real button, last in the bar, with a name; the cross is decoration and is actually drawn.
    const controls = [...mini(page).querySelectorAll("a, button")];
    assert.deepEqual(controls.map((el) => el.getAttribute("aria-label")), [`Открыть плеер: ${page.app.data.records.get(id).title}`, "Пауза", "Скрыть плеер"]);
    const close = page.document.getElementById("miniClose");
    assert.deepEqual([close.tagName, close.type, close.disabled, close.getAttribute("title")], ["BUTTON", "button", false, "Скрыть плеер"]);
    assert.ok(!close.hasAttribute("tabindex"), "reachable with Tab like any button");
    const cross = close.querySelector("svg");
    assert.deepEqual([cross.getAttribute("aria-hidden"), cross.getAttribute("focusable"), cross.classList.contains("icon-line")], ["true", "false", true]);

    page.audio().currentTime = 37;
    page.audio().dispatchEvent(new page.dom.window.Event("timeupdate"));
    assert.equal(page.audio().paused, false);
    close.focus();
    close.click();

    assert.equal(page.audio().paused, true, "the audio is paused, not left playing unseen");
    assert.deepEqual([mini(page).hidden, mini(page).innerHTML, page.document.getElementById("app").hasAttribute("data-has-mini")], [true, "", false], "gone at once");
    assert.equal(page.document.activeElement, page.main(), "keyboard focus lands on the page, not on a removed button");
    assert.match(toastText(page), /Плеер скрыт, место сохранено\. Продолжить можно на Главной\./);
    const saved = page.saved();
    assert.deepEqual([saved.positions[id], saved.resumeId, saved.completed, saved.miniDismissed], [37, id, {}, true], "the place is kept and nothing is marked as listened");
    assert.deepEqual(saved.queue, [page.ids.review, page.ids.tara], "the queue is untouched");
    assert.ok(page.app.data.records.has(id), "the episode is still in the library");
    assert.deepEqual(page.calls.filter((call) => call.method !== "GET"), [], "nothing was sent to the server");

    // It stays hidden while moving around, and Home offers to continue from the same place.
    await page.go("#/practice/lesson");
    assert.equal(miniShown(page), false);
    await page.go("#/home");
    assert.equal(miniShown(page), false);
    assert.match(page.text(), /Продолжить с 00:37/);
    assert.equal(page.media.plays, 1, "nothing started again");

    // The full player is still there, with the episode loaded and paused.
    await page.go("#/player");
    assert.equal(page.document.getElementById("now-h").textContent, page.app.data.records.get(id).title);
    assert.equal(page.document.getElementById("playBtn").getAttribute("aria-label"), "Играть");
    assert.equal(page.document.querySelectorAll(".queue-list .q-item").length, 2);
  });
});

test("a hidden mini player stays hidden after a reload, and comes back when the episode is resumed from Home", async () => {
  await withApp({
    ...seeded,
    localStorage: (ids) => ({ version: 1, positions: { [ids.both]: 37 }, completed: {}, queue: [ids.review], resumeId: ids.both, speed: 1, miniDismissed: true })
  }, async (page) => {
    await page.loaded();
    const id = page.ids.both;
    await waitFor(() => page.audio().src.endsWith(`/api/library/lessons/${id}/audio?rev=initial`), "the resume episode to be restored for the full player");
    assert.equal(miniShown(page), false, "restoring the previous episode does not bring the bar back");
    assert.match(page.text(), /Продолжить с 00:37/, "Home still offers to continue");
    assert.equal(page.media.plays, 0);
    await page.go("#/lessons");
    assert.equal(miniShown(page), false);
    assert.equal(page.saved().miniDismissed, true);
    assert.deepEqual(page.saved().queue, [page.ids.review]);

    await page.go("#/home");
    page.click('[data-action="resume"]');
    await waitFor(() => page.audio().readyState === 1, "the audio metadata");
    assert.equal(page.dom.window.location.hash, "#/player");
    assert.equal(page.audio().currentTime, 37, "from the saved place");
    assert.equal(page.media.plays, 1);
    await page.go("#/home");
    assert.ok(miniShown(page), "resuming shows the mini player again");
    assert.equal(page.saved().miniDismissed, false);
    assert.equal(page.document.getElementById("miniBtn").getAttribute("aria-label"), "Пауза");
  });

  // Without the dismissal, the same reload shows the bar as before: normal resume behaviour is unchanged.
  await withApp({
    ...seeded,
    localStorage: (ids) => ({ version: 1, positions: { [ids.both]: 37 }, completed: {}, queue: [], resumeId: ids.both, speed: 1 })
  }, async (page) => {
    await page.loaded();
    await waitFor(() => miniShown(page), "the mini player with the resume episode");
    assert.equal(page.document.getElementById("miniBtn").getAttribute("aria-label"), "Играть");
    assert.equal(page.media.plays, 0);
  });
});

test("after hiding, starting another episode, playing the same one again or a headset button shows the mini player again", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    const hide = async () => {
      page.click("#miniClose");
      assert.equal(miniShown(page), false);
    };
    page.click(`article[data-episode="${page.ids.both}"] [data-action="play"]`);
    await waitFor(() => page.audio().readyState === 1, "the audio metadata");
    await hide();

    // A different episode.
    page.click(`article[data-episode="${page.ids.tara}"] [data-action="play"]`);
    await waitFor(() => page.audio().src.endsWith(`/api/library/lessons/${page.ids.tara}/audio?rev=initial`) && page.audio().readyState === 1, "the other episode");
    assert.ok(miniShown(page));
    assert.match(mini(page).textContent, /Разбираю: ～たら/);
    await hide();

    // The same episode, from its card.
    page.click(`article[data-episode="${page.ids.tara}"] [data-action="play"]`);
    await waitFor(() => miniShown(page), "the mini player for the same episode");
    await hide();
    assert.equal(page.audio().paused, true);

    // Something outside the page starts the sound (a headset or lock-screen button): it must not play unseen.
    page.audio().play();
    assert.ok(miniShown(page), "what plays is shown");
    assert.equal(page.document.getElementById("miniBtn").getAttribute("aria-label"), "Пауза");
    assert.equal(page.saved().miniDismissed, false);
  });
});

test("on a phone-sized screen the mini player can be hidden too, and the page gives the space back", async () => {
  await withApp({ ...seeded, width: 400 }, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    page.click(`article[data-episode="${page.ids.both}"] [data-action="play"]`);
    await waitFor(() => page.audio().readyState === 1, "the audio metadata");
    const app = page.document.getElementById("app");
    assert.equal(app.getAttribute("data-has-mini"), "true");
    page.click("#miniClose");
    assert.equal(miniShown(page), false);
    assert.equal(app.hasAttribute("data-has-mini"), false);
    assert.equal(page.audio().paused, true);
  });
});

test("outline icons are drawn: the request buttons show their plus, with no phantom control beside them", async () => {
  // The icon set and its stroke rule are shared by every desktop page (scripts/app-shell.js, styles/shell.css).
  const shell = require("../scripts/app-shell.js");
  const css = fs.readFileSync(path.join(__dirname, "..", "styles", "shell.css"), "utf8");
  const icons = Object.entries(shell.ICONS).map(([name, markup]) => ({ name, path: /^<path d="([^"]+)"\/>$/.exec(markup)[1] }));
  assert.ok(icons.length >= 12, `found ${icons.length} icons`);
  const lineIcons = shell.LINE_ICONS;
  // An icon with no closed shape has nothing to fill: it must be declared as a line icon, or a button that fills its icons shows a blank.
  const openOnly = icons.filter((entry) => !/z/i.test(entry.path)).map((entry) => entry.name);
  assert.deepEqual(openOnly.sort(), [...lineIcons].sort());
  assert.ok(openOnly.includes("create") && openOnly.includes("close"));
  assert.match(css, /svg\.icon\.icon-line\s*\{[^}]*fill:\s*none;[^}]*stroke:\s*currentColor;[^}]*stroke-width:/, "line icons are stroked wherever they sit");

  await withApp(seeded, async (page) => {
    await page.loaded();
    const createNav = page.document.querySelector('#nav a[href="/create"]');
    assert.ok(createNav, "creation stays available in desktop navigation");
    const svgs = createNav.querySelectorAll("svg");
    assert.equal(svgs.length, 1);
    assert.ok(svgs[0].classList.contains("icon-line"), "the plus is a stroked icon");
    assert.equal(svgs[0].getAttribute("aria-hidden"), "true");
    // Filled icons are not turned into outlines.
    assert.equal(page.document.querySelector('[data-action="play"] svg.icon-line'), null);
    await page.go("#/practice/lesson");
    await waitFor(() => page.document.querySelector("a[data-create] svg.icon-line"), "the create link's plus on the practice page");
  });
});

test("the brand in the sidebar is one link to Home, and the active section is still marked only in the navigation", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    const brand = page.document.querySelector("#nav a.brand");
    assert.deepEqual([brand.getAttribute("href"), brand.querySelector(".brand-name").textContent, brand.hasAttribute("aria-current")], ["#/home", "Мой японский", false]);
    assert.equal(brand.querySelector(".brand-mark").getAttribute("aria-hidden"), "true", "the logo tile is decoration; the link is named by the app's name");
    assert.equal(page.document.querySelectorAll("#nav .brand").length, 1);
    assert.deepEqual(page.titles('#nav [aria-current="page"]'), ["Мои занятия"]);

    brand.click();
    await waitFor(() => page.dom.window.location.hash === "#/home", "Home");
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(page.main().getAttribute("data-view"), "home");
    assert.deepEqual(page.titles('#nav [aria-current="page"]'), ["Главная"]);
  });
});

test("the production routes are untouched, and the generator page links to the new app", async () => {
  await withApp({}, async (page) => {
    for (const url of ["/app/", "/app", "/app/app.js", "/app/app.css", "/app/learning-player.js", "/app/learning-api.js", "/app/learning-format.js"]) {
      assert.equal((await fetch(`${page.origin}${url}`)).status, 200, url);
    }
    // The learning app is the front door; the generator stays at /create and the table at /library.
    const front = await (await fetch(`${page.origin}/`)).text();
    assert.match(front, /<title>Мой японский<\/title>/);
    for (const route of ["/create", "/library"]) {
      const legacy = await (await fetch(`${page.origin}${route}`)).text();
      // The way back to the app is the shared sidebar, rendered from scripts/app-shell.js
      // (its links are checked in desktop-shell.ui.test.js).
      assert.match(legacy, /<nav class="nav" id="nav"[^>]*><\/nav>\s*<script src="scripts\/app-shell\.js"><\/script>/, route);
      assert.match(legacy, /Создать занятие/, route);
    }
    const demoFiles = fs.readFileSync(path.join(__dirname, "..", "app", "app.js"), "utf8");
    assert.ok(!/ux-preview|UxPreview|setInterval/.test(demoFiles), "the production app uses no demo code and no timer");
  });
});

test("opening the generator with topics from the learning app prepares the form, saves nothing, generates nothing", async () => {
  await withApp({
    legacy: true,
    url: "/create?lesson=25&topics=mn-25-tara%2Cmn-25-temo"
  }, async (page) => {
    const { document } = page;
    await waitFor(() => (document.getElementById("universalTextInput") || {}).value, "the prepared request");
    const text = document.getElementById("universalTextInput").value;
    assert.match(text, /lesson 25/);
    assert.match(text, /mn-25-tara, mn-25-temo/);
    assert.equal(document.getElementById("practiceFormatSelect").value, "active_production_drill");
    assert.equal(document.getElementById("studySelectionNotice").hidden, false);
    assert.match(document.getElementById("studyContextStatus").textContent, /Запрос подготовлен из тем, выбранных в разделе «Практика»/);
    assert.deepEqual(page.generateCalls(), []);
    assert.equal(page.calls.filter((call) => call.method === "PUT").length, 0, "the saved Study Context is not changed");

    // The prepared tags are what a Generate would send.
    document.getElementById("generateBtn").click();
    const call = await waitFor(() => page.generateCalls()[0], "the explicit generate request");
    assert.deepEqual(JSON.parse(call.body).studySelection, { lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-temo"] });
    await waitFor(async () => (await (await fetch(`${page.origin}/api/library/lessons`)).json()).lessons.length === 1, "the saved episode", 20000);
    await new Promise((resolve) => setTimeout(resolve, 300));
  });

  await withApp({
    legacy: true,
    url: "/create?current=mn-25-tara%2Cmn-25-temo&review=mn-23-toki-tense"
  }, async (page) => {
    await waitFor(() => (page.document.getElementById("universalTextInput") || {}).value, "the prepared Mixed Review");
    assert.equal(page.document.getElementById("mixedReviewNotice").hidden, false);
    assert.deepEqual(page.generateCalls(), []);
  });

  // Ids that are not in the catalog are refused, not guessed.
  await withApp({ legacy: true, url: "/create?lesson=25&topics=mn-25-nope" }, async (page) => {
    await waitFor(() => /Не удалось подготовить запрос/.test(page.document.getElementById("studyContextError").textContent), "the refusal");
    assert.equal(page.document.getElementById("universalTextInput").value, "");
  });
});

test("a handoff with only a supporting word still prepares the form but warns that no library tags will be saved", async () => {
  await withApp({ legacy: true, url: "/create?lesson=25&topics=mn-25-moshi" }, async (page) => {
    await waitFor(() => (page.document.getElementById("universalTextInput") || {}).value, "the prepared request");
    const status = page.document.getElementById("studyContextStatus").textContent;
    assert.match(status, /Запрос подготовлен/);
    assert.match(status, /Темы в библиотеку сохранены не будут/);
    assert.equal(page.document.getElementById("studySelectionNotice").hidden, true);
    assert.deepEqual(page.generateCalls(), []);
  });
});
test("real lesson, then a test tone, then a reload: Home still offers the real lesson", async () => {
  let saved;
  let before;
  await withApp(seeded, async (page) => {
    await page.loaded();
    before = page.ids;
    page.app.player.playEpisode(page.ids.both);
    await waitFor(() => page.audio().readyState === 1, "the real episode");
    page.audio().currentTime = 37;
    page.audio().dispatchEvent(new page.dom.window.Event("timeupdate"));
    page.app.player.pause();

    await page.go("#/lessons");
    const test = page.document.getElementById("showTest");
    test.checked = true;
    page.fire(test, "change");
    page.click(`article[data-episode="${page.ids.tone}"] [data-action="play"]`);
    await waitFor(() => page.audio().src.endsWith(`${page.ids.tone}/audio?rev=initial`), "the test tone");
    page.app.player.pause();
    saved = page.saved();
    assert.equal(saved.resumeId, page.ids.both);
  });
  // A new library has new ids, so the saved state is carried over id by id (what a reload keeps).
  const carried = (ids) => ({
    ...saved,
    resumeId: saved.resumeId === before.both ? ids.both : saved.resumeId,
    positions: { [ids.both]: saved.positions[before.both], [ids.tone]: saved.positions[before.tone] }
  });
  await withApp({ ...seeded, localStorage: carried }, async (page) => {
    await page.loaded();
    assert.match(page.text(), /Продолжить с 00:37/);
    assert.ok(page.text().includes("Говорю сам: ～たら и ～ても"));
    assert.ok(!page.text().includes("Тестовый тон"));
    assert.equal(page.media.plays, 0);
  });
});

test("a test tone alone, then a reload: Home does not offer it as the lesson to continue", async () => {
  let saved;
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    const test = page.document.getElementById("showTest");
    test.checked = true;
    page.fire(test, "change");
    page.click(`article[data-episode="${page.ids.tone}"] [data-action="play"]`);
    await waitFor(() => page.audio().readyState === 1, "the test tone");
    page.audio().currentTime = 9;
    page.audio().dispatchEvent(new page.dom.window.Event("timeupdate"));
    page.app.player.pause();
    saved = page.saved();
    assert.equal(saved.resumeId, null);
  });
  await withApp({ ...seeded, localStorage: () => saved }, async (page) => {
    await page.loaded();
    assert.doesNotMatch(page.text(), /Продолжить с/);
    assert.ok(!page.text().includes("Тестовый тон"));
    assert.equal(page.audio().src, "");
    assert.equal(page.document.getElementById("mini").hidden, true);
  });
});

test("after a load error the same Play button retries once the problem is gone", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    await page.go("#/lessons");
    page.media.failing.push(page.ids.both);
    const play = () => page.click(`article[data-episode="${page.ids.both}"] [data-action="play"]`);
    play();
    await waitFor(() => /Не удалось загрузить запись/.test(page.document.body.textContent), "the error message");
    assert.equal(page.app.player.getState().playing, false);
    const loads = page.media.loads.length;

    page.media.failing.length = 0; // the transient problem is gone
    play();
    await waitFor(() => page.audio().readyState === 1, "the retry to load");
    assert.equal(page.media.loads.length, loads + 1, "exactly one new attempt");
    assert.equal(page.app.player.getState().error, null);
    assert.equal(page.app.player.getState().playing, true);
  });
});
test("Home names the one resolved mode and warns that demo recordings are test audio", async () => {
  await withApp({}, async (page) => {
    await page.loaded();
    await page.go("#/home");
    const modes = await (await fetch(`${page.origin}/api/runtime-modes`)).json();
    await waitFor(() => /Сейчас:/.test(page.main().textContent), "the mode notice");
    assert.match(page.main().textContent, /Демо \(без платных вызовов\)/);
    assert.match(page.main().textContent, /тестовый звук/);
    assert.equal(modes.appMode, "mock");
    assert.match(page.document.getElementById("nav").textContent, /Сейчас: Демо/);
    assert.ok(page.document.querySelector('#nav a[href="/library"]'), "the old table moved to /library");
    assert.ok(page.document.querySelector('#nav a[href="/create"]'), "the creation page stays one click away");
  });
});

// ---------------------------------------------------------------------------------------------
// Home (issue #102): listening, current lesson and queue. Creation stays in navigation and Practice.
// ---------------------------------------------------------------------------------------------

test("Home answers what to listen to now without repeated creation tiles", async () => {
  await withApp(seeded, async (page) => {
    await page.loaded();
    assert.equal(page.document.querySelector("[data-idea]"), null);
    assert.doesNotMatch(page.text(), /Что создать дальше|Нужно что-то новое/);
    assert.equal(page.document.querySelector("#main .tile"), null);
    assert.equal(page.document.querySelector("#main a[data-create]"), null);
    assert.match(page.text(), /Слушать дальше/);
    assert.match(page.text(), /Все мои занятия \(3\)/);
    assert.equal(page.document.getElementById("lesson-h").textContent, "Урок 25");
    assert.equal(page.document.querySelector('[data-action="practice-lesson"]') !== null, true);
    assert.equal(page.media.plays, 0);
    assert.deepEqual(page.generateCalls(), []);
  });
});

test("an empty library keeps one clear create action and no fictional listening cards", async () => {
  await withApp({}, async (page) => {
    await page.loaded();
    assert.match(page.text(), /Пока нет готовых занятий/);
    assert.match(page.text(), /Это стартовый урок/);
    assert.equal(page.document.querySelectorAll("#main article").length, 0);
    assert.equal(page.document.querySelectorAll("#main a[data-create]").length, 1);
    assert.equal(page.document.querySelector("#main a[data-create]").textContent.trim().includes("Создать занятие"), true);
  });
});

test("phone empty-library Home explains that creation is desktop-only and has no create link", async () => {
  await withApp({ width: 400 }, async (page) => {
    await page.loaded();
    assert.match(page.text(), /Пока нет готовых занятий/);
    assert.match(page.text(), /Создание занятий доступно на компьютере/);
    assert.equal(page.document.querySelectorAll("#main a[data-create]").length, 0);
  });
});

test("phone Home hides creation and keeps listening, lesson and queue readable", async () => {
  await withApp({ ...seeded, width: 400 }, async (page) => {
    await page.loaded();
    assert.equal(page.document.querySelector("[data-idea]"), null);
    assert.equal(page.document.querySelector("#main a[data-create]"), null);
    assert.doesNotMatch(page.text(), /Что создать дальше|Нужно что-то новое/);
    assert.match(page.text(), /Слушать дальше/);
    assert.match(page.text(), /Практиковать урок 25/);
  });
});

test("Home resume card keeps the saved position and never starts playback", async () => {
  let ids;
  await withApp({
    ...seeded,
    localStorage: (seededIds) => { ids = seededIds; return { version: 1, positions: { [seededIds.both]: 42 }, completed: {}, queue: [seededIds.both], resumeId: seededIds.both }; }
  }, async (page) => {
    await page.loaded();
    assert.match(page.text(), /Продолжить с 00:42/);
    assert.equal(page.document.querySelector('[data-action="restart"][data-id="' + ids.both + '"]')?.textContent.trim(), "С начала");
    assert.equal(page.document.querySelector('#main a.link[href="#/lessons"]')?.textContent.trim(), "Все мои занятия (3)");
    assert.match(page.text(), /Слушать очередь/);
    assert.equal(page.document.querySelector('#main a[href="#/player"]')?.textContent.trim(), "Открыть очередь");
    assert.equal(page.media.plays, 0);
    assert.ok(ids.both);
  });
});

test("Home keeps the lessons link when the only ready episode is the resume episode", async () => {
  let onlyId;
  await withApp({
    seed: async (store) => {
      const saved = await store.saveLessonPackage(pkg({
        title: "Единственное занятие",
        study: lesson(["mn-25-tara"]),
        seconds: 90
      }));
      return { only: saved.lessonId };
    },
    localStorage: (ids) => {
      onlyId = ids.only;
      return { version: 1, positions: { [onlyId]: 24 }, completed: {}, queue: [], resumeId: onlyId };
    }
  }, async (page) => {
    await page.loaded();
    assert.match(page.text(), /Продолжить с 00:24/);
    const lessonLinks = page.document.querySelectorAll('#main a[href="#/lessons"]');
    assert.equal(lessonLinks.length, 1);
    assert.equal(lessonLinks[0].textContent.trim(), "Все мои занятия (1)");
  });
});

test("Home offers a specific episode from the beginning when there is no saved resume", async () => {
  let ids;
  await withApp({
    ...seeded,
    localStorage: (seededIds) => {
      ids = seededIds;
      return { version: 1, positions: {}, completed: {}, queue: [], resumeId: null };
    }
  }, async (page) => {
    await page.loaded();
    const start = page.document.querySelector("#main .hero [data-action='restart']");
    assert.ok(start);
    assert.ok([ids.both, ids.tara, ids.review].includes(start.getAttribute("data-id")));
    assert.equal(start.textContent.trim(), "Слушать с начала");
    assert.equal(page.document.querySelectorAll('#main a[href="#/lessons"]').length, 1);
    assert.equal(page.document.querySelector("#main .hero .bar"), null, "no saved position is implied");
    page.click("#main .hero [data-action='restart']");
    await waitFor(() => page.dom.window.location.hash === "#/player", "the chosen episode to open in the player");
    assert.equal(page.app.player.getState().position, 0);
    assert.equal(page.media.plays, 1);
  });
});

test("Home offers a completed episode from the beginning when all ready episodes are done", async () => {
  let ids;
  await withApp({
    ...seeded,
    localStorage: (seededIds) => {
      ids = seededIds;
      return {
        version: 1,
        positions: {},
        completed: { [seededIds.both]: true, [seededIds.tara]: true, [seededIds.review]: true },
        queue: [],
        resumeId: null
      };
    }
  }, async (page) => {
    await page.loaded();
    const start = page.document.querySelector("#main .hero [data-action='restart']");
    assert.ok(start);
    assert.ok([ids.both, ids.tara, ids.review].includes(start.getAttribute("data-id")));
    assert.equal(start.textContent.trim(), "Слушать с начала");
    assert.equal(page.document.querySelectorAll('#main a[href="#/lessons"]').length, 1);
  });
});

test("Practice and navigation links prepare the generator and still wait for an explicit generate", async () => {
  await withApp({ legacy: true, url: "/create?lesson=25&topics=mn-25-tara%2Cmn-25-temo&format=dialogue_practice" }, async (page) => {
    const { document } = page;
    await waitFor(() => (document.getElementById("universalTextInput") || {}).value, "the prepared request");
    assert.match(document.getElementById("universalTextInput").value, /lesson 25/);
    assert.match(document.getElementById("universalTextInput").value, /mn-25-tara, mn-25-temo/);
    assert.equal(document.getElementById("practiceFormatSelect").value, "dialogue_practice");
    assert.match(document.getElementById("studyContextStatus").textContent, /Ничего ещё не создано/);
    assert.equal(document.getElementById("studySelectionNotice").hidden, false, "the library tags are shown");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(page.generateCalls(), [], "opening Practice never generates");
    assert.equal(page.calls.filter((call) => call.method !== "GET").length, 0, "and saves nothing");

    // The request stays editable, and only an explicit click sends it, with the chosen format and the same tags.
    document.getElementById("universalTextInput").value += "\nSomething I typed myself.";
    document.getElementById("generateBtn").click();
    const call = await waitFor(() => page.generateCalls()[0], "the explicit generate request");
    const body = JSON.parse(call.body);
    assert.equal(body.practiceFormat, "dialogue_practice");
    assert.deepEqual(body.studySelection, { lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-temo"] });
    assert.match(body.input.text, /Something I typed myself/);
    await waitFor(async () => (await (await fetch(`${page.origin}/api/library/lessons`)).json()).lessons.length === 1, "the saved episode", 20000);
    await new Promise((resolve) => setTimeout(resolve, 300));
  });

  await withApp({ legacy: true, url: "/create?lesson=25&topics=mn-25-tara%2Cmn-25-temo" }, async (page) => {
    await waitFor(() => (page.document.getElementById("universalTextInput") || {}).value, "the prepared request");
    assert.equal(page.document.getElementById("practiceFormatSelect").value, "active_production_drill");
    assert.deepEqual(page.generateCalls(), []);
  });
});

test("a Mixed Review Practice link opens the generator as a Mixed Review, whatever format the link names", async () => {
  await withApp({
    legacy: true,
    url: "/create?current=mn-25-tara%2Cmn-25-temo&review=mn-23-toki-tense&format=dialogue_practice"
  }, async (page) => {
    await waitFor(() => (page.document.getElementById("universalTextInput") || {}).value, "the prepared Mixed Review");
    assert.equal(page.document.getElementById("mixedReviewNotice").hidden, false);
    assert.equal(page.document.getElementById("practiceFormatSelect").value, "active_production_drill");
    assert.deepEqual(page.generateCalls(), []);
  });
});

test("an unknown or hostile format in the link is ignored, and a plain link keeps the old message", async () => {
  for (const format of ["auto", "nonsense", "transformation_drill", "%3Cscript%3E"]) {
    await withApp({ legacy: true, url: `/create?lesson=25&topics=mn-25-tara&format=${format}` }, async (page) => {
      await waitFor(() => (page.document.getElementById("universalTextInput") || {}).value, "the prepared request");
      assert.equal(page.document.getElementById("practiceFormatSelect").value, "active_production_drill", `format ${format}`);
      assert.deepEqual(page.generateCalls(), []);
    });
  }
  await withApp({ legacy: true, url: "/create?lesson=25&topics=mn-25-tara&format=dialogue_practice" }, async (page) => {
    await waitFor(() => (page.document.getElementById("universalTextInput") || {}).value, "the prepared request");
    assert.equal(page.document.getElementById("practiceFormatSelect").value, "dialogue_practice", "a format alone is honoured");
    assert.match(page.document.getElementById("studyContextStatus").textContent, /выбранных в разделе «Практика»/);
  });
});

test("Home and generator code run no timer and call no paid generation route", () => {
  const source = ["app.js", "learning-api.js"].map((name) => fs.readFileSync(path.join(__dirname, "..", "app", name), "utf8")).join("\n");
  assert.doesNotMatch(source, /generate-episode|\/api\/generate|setInterval/);
});