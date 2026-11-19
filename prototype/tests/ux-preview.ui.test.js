"use strict";

// UX preview in a real page: the real server (mock providers, temp stores) serves
// /ux-preview/ into jsdom and a learner's taps are simulated. fetch is wrapped only to
// RECORD calls: the preview is a prototype, so it must never reach any API.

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

const ROUTES = ["#/home", "#/practice/lesson", "#/practice/review", "#/practice/dialogues", "#/lessons", "#/player"];

async function waitFor(check, description, timeoutMs = 5000) {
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

async function withServer(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ux-preview-"));
  const server = createAppServer({
    env: { ...process.env, EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" },
    artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    libraryStore: createLibraryStore({ libraryRoot: path.join(base, "library") }),
    studyContextStore: createStudyContextStore({ filePath: path.join(base, "study-context.json") })
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(origin);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
}

async function withPreview(fn) {
  await withServer(async (origin) => {
    const calls = [];
    const dom = await JSDOM.fromURL(`${origin}/ux-preview/`, {
      runScripts: "dangerously",
      resources: "usable",
      pretendToBeVisual: true,
      virtualConsole: new VirtualConsole(),
      beforeParse(window) {
        window.fetch = (url, init) => {
          calls.push(`${(init && init.method) || "GET"} ${url}`);
          return fetch(new URL(url, origin), init);
        };
      }
    });
    const { document } = dom.window;
    await waitFor(() => dom.window.UxPreviewApp, "the preview to start");
    const app = dom.window.UxPreviewApp;
    const page = {
      calls,
      document,
      app,
      main: () => document.getElementById("main"),
      text: () => document.getElementById("main").textContent.replace(/\s+/g, " "),
      async go(hash) {
        dom.window.location.hash = hash;
        await waitFor(() => dom.window.location.hash === hash, `hash ${hash}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      },
      hash: () => dom.window.location.hash,
      fire(element, type) {
        element.dispatchEvent(new dom.window.Event(type, { bubbles: true }));
      },
      device(value) {
        const radio = document.querySelector(`input[name="device"][value="${value}"]`);
        radio.checked = true;
        page.fire(radio, "change");
      },
      click(selector) {
        const element = document.querySelector(selector);
        assert.ok(element, `missing ${selector}`);
        element.click();
      },
      // Visible text plus accessible names, so hidden English labels cannot slip through.
      allText() {
        const clone = document.body.cloneNode(true);
        clone.querySelectorAll("script, style, noscript").forEach((element) => element.remove());
        const names = [...document.querySelectorAll("[aria-label],[title],[placeholder],[alt]")]
          .flatMap((element) => ["aria-label", "title", "placeholder", "alt"].map((a) => element.getAttribute(a)))
          .filter(Boolean);
        return [clone.textContent, ...names].join(" ");
      }
    };
    try {
      await fn(page);
    } finally {
      app.stopTimer();
      dom.window.close();
    }
  });
}

test("the preview is served from /ux-preview/ with and without the trailing slash, and the production page is untouched", async () => {
  await withServer(async (origin) => {
    for (const url of ["/ux-preview/", "/ux-preview", "/ux-preview/app.js", "/ux-preview/logic.js", "/ux-preview/data.js", "/ux-preview/preview.css"]) {
      const response = await fetch(`${origin}${url}`);
      assert.equal(response.status, 200, url);
    }
    const production = await (await fetch(`${origin}/create`)).text();
    assert.ok(!/ux-preview/.test(production), "the production page must not link to the prototype");
    assert.equal((await fetch(`${origin}/api/study-context`)).status, 200, "existing APIs keep working");
  });
});

test("Home opens silent, labelled as a demo, and resumes in one tap", async () => {
  await withPreview(async (page) => {
    assert.equal(page.document.documentElement.getAttribute("lang"), "ru");
    assert.match(page.document.body.textContent, /Демо-прототип/);
    assert.equal(page.document.querySelectorAll("audio, video").length, 0, "the prototype has no real audio");

    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(page.app.player.getState().playing, false, "nothing plays by itself");

    const resume = page.document.querySelector('[data-action="resume"]');
    assert.ok(resume, "a one-tap continue button");
    assert.match(resume.textContent, /03:12/, "it says where it will continue");
    resume.click();
    assert.equal(page.hash(), "#/player");
    const state = page.app.player.getState();
    assert.equal(state.current.id, "e-25-grammar-tara");
    assert.equal(state.playing, true);
    assert.equal(Math.round(state.position), 192);
    assert.deepEqual(page.calls, [], "the preview never calls any API");
  });
});

test("Practice shows existing matches BEFORE the option to create something new, and creating is desktop-only", async () => {
  await withPreview(async (page) => {
    await page.go("#/practice/lesson");
    page.device("desktop");
    const headings = [...page.main().querySelectorAll("h2")].map((h) => h.textContent);
    const found = headings.indexOf("Уже есть подходящее");
    const generate = headings.indexOf("Нужно что-то новое?");
    assert.ok(found >= 0 && generate > found, `matches first, then the create section: ${headings.join(" | ")}`);
    assert.ok(page.main().querySelector('[data-action="generate"]'), "desktop can prepare a new episode");

    page.click('[data-action="generate"]');
    assert.ok(page.document.querySelector(".sheet"), "a draft is shown");
    assert.match(page.document.querySelector(".sheet").textContent, /ничего не отправляется|демо/i);
    page.click('[data-action="sheet-close"]');
    assert.equal(page.document.querySelector(".sheet"), null);

    page.device("phone");
    assert.equal(page.main().querySelector('[data-action="generate"]'), null, "a phone never offers generation");
    assert.match(page.text(), /Создание доступно на компьютере/);
    assert.deepEqual(page.calls, [], "preparing a draft sends nothing");
  });
});

test("choosing topics updates the matches, and a supporting word alone never matches", async () => {
  await withPreview(async (page) => {
    await page.go("#/practice/lesson");
    const box = (id) => page.document.querySelector(`input[data-topic="${id}"]`);
    const set = (id, checked) => {
      box(id).checked = checked;
      page.fire(box(id), "change");
    };
    assert.equal(box("mn-25-tara").checked && box("mn-25-temo").checked, true, "the current focus starts selected");
    assert.match(page.text(), /Точное совпадение 2/);

    set("mn-25-temo", false);
    assert.match(page.text(), /Точное совпадение 4/, "fewer topics, more episodes cover them");

    set("mn-25-tara", false);
    set("mn-25-moshi", true);
    assert.doesNotMatch(page.text(), /Точное совпадение/, "a supporting word alone never matches");
  });
});

test("Mixed Review and Conversation practice have their own screens", async () => {
  await withPreview(async (page) => {
    await page.go("#/practice/review");
    assert.match(page.text(), /4 — про текущий урок и 6 — про прошлые/);
    assert.match(page.text(), /Повторение: уроки 23–25/);

    await page.go("#/practice/dialogues");
    assert.match(page.text(), /Какая ситуация\?/);
    const scenarios = [...page.main().querySelectorAll(".scenario")];
    assert.equal(scenarios.length, 4);
    scenarios[3].click();
    assert.match(page.text(), /Диалогов на эту тему пока нет/, "an honest empty state");
    page.main().querySelectorAll(".scenario")[0].click();
    assert.match(page.text(), /Договариваемся о встрече/);
  });
});

test("My lessons: search, filters and the empty state", async () => {
  await withPreview(async (page) => {
    await page.go("#/lessons");
    const count = () => page.main().querySelectorAll("#libList article").length;
    assert.equal(count(), 14);

    const query = page.document.getElementById("libQuery");
    query.value = "кафе";
    page.fire(query, "input");
    assert.equal(count(), 1);

    query.value = "zzz-ничего";
    page.fire(query, "input");
    assert.equal(count(), 0);
    assert.ok(page.main().querySelector("#libList .empty"), "an explanation instead of a blank list");

    page.click('[data-action="lib-reset"]');
    assert.equal(count(), 14);
  });
});

test("a walking queue can be built, reordered and listened to hands-free", async () => {
  await withPreview(async (page) => {
    page.click('[data-action="queue-suggest"]');
    const queue = () => page.app.player.getState().queue.map((e) => e.id);
    assert.equal(queue().length, 3);

    await page.go("#/lessons");
    const addable = page.main().querySelector('[data-action="queue-add"]:not([aria-disabled="true"])');
    addable.click();
    assert.equal(queue().length, 4);
    page.click('[data-action="queue-add"][aria-disabled="true"]');
    assert.equal(queue().length, 4, "no duplicates");

    await page.go("#/player");
    const second = queue()[1];
    page.click(`[data-action="queue-up"][data-id="${second}"]`);
    assert.equal(queue()[0], second, "reordered");

    page.click('[data-action="queue-start"]');
    const state = page.app.player.getState();
    assert.equal(state.current.id, queue()[0]);
    assert.equal(state.playing, true);

    // Jump to the end of the first episode: the queue moves on by itself.
    page.app.player.seek(state.current.durationSec - 1);
    page.app.player.tick(2);
    assert.equal(page.app.player.getState().current.id, queue()[1]);
    assert.equal(page.app.store.load().completed[queue()[0]], true);
  });
});

test("the mini player appears after the first play and stays out of the player screen", async () => {
  await withPreview(async (page) => {
    page.click('[data-action="resume"]');
    await page.go("#/home");
    assert.equal(page.document.getElementById("mini").hidden, false);
    assert.ok(page.document.querySelector('#mini [data-action="toggle"]'));
    await page.go("#/player");
    assert.equal(page.document.getElementById("mini").hidden, true);
  });
});

test("all copy is Russian, with Japanese only as learning content", async () => {
  await withPreview(async (page) => {
    const allowedLatin = /Minna no Nihongo|\b[NV]\d?\b/g; // the course name and textbook notation (N, V)
    const japanese = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/g;
    const notLatin = /[\p{Script=Cyrillic}\p{N}\p{P}\p{S}\p{Z}\s]/gu;
    const leftovers = new Set();
    const scan = (text, where) => {
      for (const char of text.replace(allowedLatin, " ").replace(japanese, " ").replace(notLatin, "")) {
        leftovers.add(`${char} @${where}`);
      }
    };
    for (const device of ["phone", "desktop"]) {
      page.device(device);
      for (const hash of ROUTES) {
        await page.go(hash);
        scan(page.allText(), `${device}${hash}`);
      }
      page.click('[data-action="about"]');
      scan(page.document.querySelector(".sheet").textContent, `${device} about`);
      page.click('[data-action="sheet-close"]');
    }
    assert.deepEqual([...leftovers], [], "no English or other-language copy in the interface");
  });
});

test("basic accessibility: one h1, named buttons, labelled fields, landmarks and a skip link", async () => {
  await withPreview(async (page) => {
    for (const hash of ROUTES) {
      await page.go(hash);
      assert.equal(page.document.querySelectorAll("main h1").length, 1, `${hash}: one h1`);
      for (const button of page.document.querySelectorAll("button")) {
        const name = (button.getAttribute("aria-label") || button.textContent || "").trim();
        assert.ok(name, `${hash}: a button without an accessible name: ${button.outerHTML.slice(0, 80)}`);
      }
      for (const input of page.document.querySelectorAll("main input, main select")) {
        const labelled = input.getAttribute("aria-label") || input.closest("label")
          || (input.id && page.document.querySelector(`label[for="${input.id}"]`));
        assert.ok(labelled, `${hash}: an unlabelled field: ${input.outerHTML.slice(0, 80)}`);
      }
    }
    assert.ok(page.document.querySelector("nav[aria-label]"), "a labelled navigation");
    assert.ok(page.document.querySelector(".skip-link"), "a skip link");
    assert.ok(page.document.querySelector('meta[name="viewport"]').content.includes("viewport-fit=cover"));
  });
});

test("unknown or inherited hash names fall back to Home instead of breaking the page", async () => {
  await withPreview(async (page) => {
    for (const hash of ["#/constructor", "#/__proto__", "#/toString", "#/nonsense"]) {
      await page.go(hash);
      assert.equal(page.main().getAttribute("data-view"), "home", hash);
      assert.doesNotMatch(page.text(), /\[object|undefined/, hash);
    }
  });
});

test("keyboard focus stays on the mini-player button and survives Next, and the slider keeps following playback", async () => {
  await withPreview(async (page) => {
    page.app.player.setQueue(["e-25-speak-1", "e-24-speak"]);
    page.app.player.playEpisode("e-25-speak-1", { fromStart: true });
    await page.go("#/lessons");

    const mini = page.document.getElementById("miniBtn");
    mini.focus();
    mini.click();
    assert.equal(page.document.activeElement, mini, "pausing keeps focus on the same button");
    assert.equal(mini.getAttribute("aria-label"), "Играть");

    await page.go("#/player");
    const next = page.document.querySelector('[data-action="next"]');
    next.focus();
    next.click();
    assert.equal(page.app.player.getState().current.id, "e-24-speak");
    assert.notEqual(page.document.activeElement, page.document.body, "focus is not dropped to the page body");
    assert.ok(page.main().contains(page.document.activeElement) || page.document.activeElement === page.main());

    // A focused slider must keep tracking playback so the next arrow key starts from "now".
    page.app.player.play();
    const seek = page.document.getElementById("seek");
    seek.focus();
    page.app.player.tick(10);
    assert.equal(Number(seek.value), Math.floor(page.app.player.getState().position));
  });
});
test("the lesson tab lists the tightest fit first while the Mixed Review tab leads with the Mixed Review episode", async () => {
  await withPreview(async (page) => {
    const firstExact = () => page.main().querySelector(".match-group article h3").textContent;
    await page.go("#/practice/lesson");
    assert.equal(firstExact(), "Говорю сам: ～たら и ～ても");
    await page.go("#/practice/review");
    assert.equal(firstExact(), "Повторение: уроки 23–25");
  });
});

test("an open dialog traps Tab and Shift+Tab, closes on Escape and returns focus to the opener", async () => {
  await withPreview(async (page) => {
    const key = (key, options) => {
      const event = new page.document.defaultView.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
      page.document.activeElement.dispatchEvent(event);
      return event;
    };
    await page.go("#/practice/lesson");
    page.device("desktop");
    const opener = page.main().querySelector('[data-action="generate"]');
    opener.focus();
    opener.click();

    const sheet = page.document.querySelector(".sheet");
    assert.ok(sheet && sheet.contains(page.document.activeElement) || page.document.activeElement === sheet, "focus moves into the dialog");

    const focusable = [...sheet.querySelectorAll("button, a[href], input, select, [tabindex]:not([tabindex='-1'])")];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    last.focus();
    assert.equal(key("Tab").defaultPrevented, true);
    assert.equal(page.document.activeElement, first, "Tab from the last control wraps to the first");

    assert.equal(key("Tab", { shiftKey: true }).defaultPrevented, true);
    assert.equal(page.document.activeElement, last, "Shift+Tab from the first control wraps to the last");

    // Focus that escaped to the page behind is pulled back in.
    opener.focus();
    key("Tab");
    assert.ok(sheet.contains(page.document.activeElement), "Tab cannot reach the background");

    key("Escape");
    assert.equal(page.document.querySelector(".sheet"), null, "Escape closes the dialog");
    assert.equal(page.document.activeElement, opener, "focus returns to the control that opened it");
  });
});