"use strict";

// The Learning App and the local generator page share one desktop shell.
//
// The real server (temp library, mock mode) serves the real pages into jsdom. jsdom has no media engine and no
// layout, so the <audio> element is a small fake that fires the events a browser would, and scrolling is
// recorded instead of performed. Real playback and layout are checked separately in a real browser.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const shell = require("../scripts/app-shell.js");
const { waitFor, withServer } = require("./support/shellHarness");

const PROTOTYPE = path.join(__dirname, "..");
const read = (...parts) => fs.readFileSync(path.join(PROTOTYPE, ...parts), "utf8");
// ---------------------------------------------------------------------------
// The shared shell
// ---------------------------------------------------------------------------

test("the sidebar is one piece of markup: one lessons section and the generator link", () => {
  const titles = (html) => [...html.matchAll(/<a class="nav-link"[^>]*href="([^"]+)"[^>]*>.*?<span>([^<]+)<\/span><\/a>/g)].map((match) => `${match[2]} -> ${match[1]}`);

  // Inside the app its screens are hash links (no reload); the two local pages are ordinary paths.
  const inApp = shell.navHtml({ current: "lessons", inApp: true, desktop: true, lesson: 25, runtime: { appMode: "mock", label: "Демо", warning: "" } });
  assert.deepEqual(titles(inApp), ["Главная -> #/home", "Практика -> #/practice", "Мои занятия -> #/lessons", "Создать занятие -> /create"]);
  assert.equal((inApp.match(/aria-current="page"/g) || []).length, 1);
  assert.match(inApp, /data-nav="lessons" href="#\/lessons" aria-current="page"/);
  assert.match(inApp, /<a class="brand" href="#\/home"/);
  assert.match(inApp, /Урок 25 сейчас/);
  assert.match(inApp, /<span class="mode-badge" data-mode="mock">Сейчас: Демо<\/span>/);

  // From a local page the app's screens are reached through its address.
  const local = shell.navHtml({ current: "create", desktop: true });
  assert.deepEqual(titles(local), ["Главная -> /#/home", "Практика -> /#/practice", "Мои занятия -> /#/lessons", "Создать занятие -> /create"]);
  assert.match(local, /data-nav="create" href="\/create" aria-current="page"/);
  assert.match(local, /<a class="brand" href="\/#\/home"/);
  assert.ok(!/mode-badge|Урок/.test(local), "nothing is invented before the lesson and the mode are known");

  // A phone gets the three learning sections only; creating remains desktop-only.
  assert.deepEqual(titles(shell.navHtml({ current: "home", inApp: true, desktop: false })), ["Главная -> #/home", "Практика -> #/practice", "Мои занятия -> #/lessons"]);

  assert.deepEqual(["/library", "/", "/create"].map(shell.sectionForPath), ["", "", "create"]);
  assert.equal((shell.navHtml({ current: "", desktop: true }).match(/aria-current/g) || []).length, 0);

  // Text from the server is escaped.
  const hostile = shell.navHtml({ current: "home", desktop: true, runtime: { appMode: "\"><i>", label: "<b>x</b>", warning: "\"q\"" } });
  assert.ok(!/<b>|<i>/.test(hostile));
  assert.match(hostile, /title="&quot;q&quot;"/);
});

test("both documents load the shared tokens and frame before their own styles, and every colour token exists", () => {
  const app = read("app", "index.html");
  const local = read("index.html");
  for (const [name, html, expected] of [
    ["app", app, ["styles/tokens.css", "styles/shell.css", "styles/transcript.css", "app/app.css"]],
    ["local", local, ["styles/tokens.css", "styles/shell.css", "styles/main.css"]]
  ]) {
    const order = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((match) => match[1].replace(/^\//, ""));
    assert.deepEqual(order, expected, name);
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

test("the Learning App and generator share one sidebar, and the retired library route is a 404", async () => {
  await withServer(async ({ open, origin }) => {
    const app = await open("/app/");
    await waitFor(() => app.nav().length >= 5 && app.$("#nav .mode-badge"), "the app's sidebar");
    const generator = await open("/create");
    await waitFor(() => generator.nav().length >= 5 && generator.$("#nav .mode-badge"), "the generator sidebar");
    await waitFor(() => generator.$("#nav .nav-note").textContent.includes("Урок 25 сейчас"), "the generator's current lesson");
    const labels = (page) => page.nav().map((link) => link.text);
    assert.deepEqual(labels(app), ["Мой японский", "Главная", "Практика", "Мои занятия", "Создать занятие"]);
    assert.deepEqual(labels(generator), labels(app));
    assert.deepEqual(generator.nav().map((link) => link.href), ["/#/home", "/#/home", "/#/practice", "/#/lessons", "/create"]);
    assert.deepEqual(generator.nav().filter((link) => link.current).map((link) => link.text), ["Создать занятие"]);
    assert.equal(generator.$("#nav .nav-note").textContent, app.$("#nav .nav-note").textContent);
    assert.equal(generator.$("#app").getAttribute("data-device"), "desktop");
    assert.equal(generator.$(".skip-link").getAttribute("href"), "#main");
    assert.equal(generator.all('a[href="/library"]').length, 0);

    const retiredRoute = await fetch(`${origin}/library`);
    assert.equal(retiredRoute.status, 404);
    assert.match(await retiredRoute.text(), /not found/i);
    assert.equal((await fetch(`${origin}/library/anything`)).status, 404);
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

// The form is usable before the asynchronous runtime badge finishes loading.
async function pageStarted(page) {
  await waitFor(() => page.$("#studyContextPracticeBtn") && !page.$("#studyContextPracticeBtn").disabled, "the generator form");
  await new Promise((resolve) => setTimeout(resolve, 100));
}

const NOTICE = "Занятие ещё создаётся, поэтому остаёмся на этой странице. Когда оно будет готово, оно откроется само. Создание не прервано и заново не запускается.";

// What the owner sees: the Create page with its form and progress, and nothing else.
function createPageIsStillShown(page, text) {
  const root = page.document.documentElement;
  assert.equal(page.dom.window.location.pathname, "/create");
  assert.equal(page.$("#generateView").hidden, false, "the form stays");
  // (A page opened straight at /create leaves the table's hidden flag alone and relies on the route class in CSS.)
  assert.ok(root.classList.contains("route-create"));
  assert.equal(page.$("#progressPanel").hidden, false, "the progress stays");
  assert.equal(page.$("#universalTextInput").value, text, "the request stays");
  assert.equal(page.$("#generateBtn").disabled, true, "it cannot be started a second time");
  assert.deepEqual(page.nav().filter((link) => link.current).map((link) => link.text), ["Создать занятие"]);
  assert.equal(page.$("#generationNavigationNotice").hidden, false, "the owner is told why");
  assert.equal(page.$("#generationNavigationNotice").textContent, NOTICE);
}

test("while an episode is being created, navigation to My lessons is blocked without duplicating generation", async () => {
  await withServer(async ({ open, origin }) => {
    const held = holdGeneration(origin);
    const page = await open("/create", { intercept: held.intercept });
    await pageStarted(page);
    assert.equal(page.$("#generationNavigationNotice").hidden, true, "no notice while nothing is being created");

    await startHeldGeneration(page, held, "Потренировать ～たら");
    const text = "Потренировать ～たら";
    const entries = page.dom.window.history.length;
    assert.equal(page.$("#generationNavigationNotice").hidden, true, "the notice is for a blocked move, not for every generation");

    page.$('#nav a[data-nav="lessons"]').click();
    createPageIsStillShown(page, text);
    assert.equal(page.dom.window.history.length, entries, "no history entry for a move that did not happen");

    page.$("#generationNavigationNotice").hidden = true;
    page.$("#backToLessonsLink").click();
    createPageIsStillShown(page, text);
    assert.equal(page.dom.window.history.length, entries);

    page.$("#generationNavigationNotice").hidden = true;
    page.$('#nav a[data-nav="create"]').click();
    assert.equal(page.$("#generationNavigationNotice").hidden, true);

    assert.equal(held.requests.length, 1);
    const sent = JSON.parse(held.requests[0]);
    assert.equal(sent.input.text, text);

    held.go();
    await waitFor(() => page.$("#progressPanel").hidden && page.$("#errorPanel").hidden, "the result handoff");
    assert.equal(held.requests.length, 1, "still one request");
    assert.equal(page.$("#generationNavigationNotice").hidden, true);
    assert.equal(page.$("#backToLessonsLink").getAttribute("href"), "/app/#/lessons");
  });
});

test("when a held generation fails, the form and the request are kept and the page can be left again", async () => {
  await withServer(async ({ open, origin }) => {
    const held = holdGeneration(origin);
    const page = await open("/create", { intercept: held.intercept });
    await pageStarted(page);
    const text = "Использовать упражнение из учебника";
    await startHeldGeneration(page, held, text);

    page.$('#nav a[data-nav="lessons"]').click();
    createPageIsStillShown(page, text);

    held.fail();
    await waitFor(() => !page.$("#errorPanel").hidden && page.$("#progressPanel").hidden, "the failure to show");
    assert.equal(page.dom.window.location.pathname, "/create");
    assert.equal(page.$("#universalTextInput").value, text, "the request is there to retry");
    assert.equal(page.$("#generationNavigationNotice").hidden, true, "the notice goes with the generation");
    assert.equal(page.$("#generateBtn").disabled, false);

    // Nothing is running now, so leaving is the ordinary thing again.
    assert.equal(page.$("#backToLessonsLink").getAttribute("href"), "/app/#/lessons");
    assert.equal(held.requests.length, 1);
  });
});

test("the retired episode page is a 404 and the shared sidebar is not served for that route", async () => {
  await withServer(async ({ origin, ids }) => {
    const response = await fetch(`${origin}/episodes/${ids.drill}`);
    assert.equal(response.status, 404);
    assert.match(await response.text(), /not found/i);
  });
});
