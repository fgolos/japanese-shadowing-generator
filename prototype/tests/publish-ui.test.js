"use strict";

// End-to-end tests of the desktop «Опубликовать на iPhone» dialog: the real app page (jsdom), the real local
// server and its guarded /api/publish/* routes, and a mock Supabase. Nothing leaves this machine, and the
// library is a disposable temp folder: the owner's real library, .env and cloud are never touched.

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
const { createApprovalStore } = require("../../server/publication/approvalStore");
const { getMinnaCatalog } = require("../../server/minnaCatalog");
const { buildStudyMetadata } = require("../../server/generation/studySelection");
const { seedSynthetic } = require("../../server/cloudPoc/checks");
const { startMockSupabase } = require("../../tests/generation/support/mockSupabase");

const PASSWORD = "owner-password-1";
const LISTENER = "https://listener.example.test";
const study = buildStudyMetadata({ studySelection: { lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-temo"] } }, getMinnaCatalog());
const mp3 = (seed, length = 3000) => Buffer.concat([Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00", "latin1"), Buffer.from(Array.from({ length }, (_, i) => (i * seed) % 251))]);

function pkg({ title, audio, real = true }) {
  return {
    storageKind: "episode_real_package", formatVersion: "episode_v1", episodeType: "podcast_drill",
    generationResult: { kind: "episode_v1", formatVersion: "episode_v1", episode: { format: "podcast_drill", episode_type: "active_production_drill", title, topic: title, language: "ja", sections: [{ id: "s", type: "setup", steps: [{ id: "a", role: "narrator_ru", text: "TRANSCRIPT-MARKER", repeatCount: 1, pauseAfterMs: 0 }] }] } },
    settings: {}, diagnostics: { generationMode: real ? "real" : "mock", speechMode: real ? "azure" : "mock" },
    validationMeta: { requestedTopic: title, calculatedEstimatedDurationSec: 60 }, requestId: `req-${title}`,
    sourceInputs: { input: { text: "PRIVATE-SOURCE-MARKER", images: [] }, practiceFormat: "active_production_drill", practiceLength: "normal" },
    sync: { sampleRate: 8000, durationMs: 1000, instances: [{ sourceStepId: "a", startMs: 0, speechEndMs: 900, endMs: 60000 }] },
    scriptText: "TRANSCRIPT-MARKER", audioBuffer: audio, study
  };
}

async function waitFor(check, description, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function withApp(fn, { width = 1280, config = {}, configured = true } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "publish-panel-"));
  const libraryRoot = path.join(base, "library");
  const libraryStore = createLibraryStore({ libraryRoot });
  const mock = await startMockSupabase();
  await seedSynthetic({ config: mock.config, audio: mp3(5, 800), durationSec: 20 });
  mock.writes.length = 0;
  const env = {
    ...process.env, EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock",
    PUBLICATION_ROOT: path.join(base, "publication"), CLOUD_LISTENER_URL: LISTENER, ...config
  };
  if (configured) Object.assign(env, { SUPABASE_URL: mock.url, SUPABASE_PUBLISHABLE_KEY: mock.publishableKey, CLOUD_PUBLISH_EMAIL: "owner@example.test" });
  else for (const key of ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "CLOUD_PUBLISH_EMAIL"]) delete env[key];
  const server = createAppServer({
    env, libraryStore, artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    studyContextStore: createStudyContextStore({ filePath: path.join(base, "study.json") })
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const calls = [];
  const ids = {};
  ids.real = (await libraryStore.saveLessonPackage(pkg({ title: "Говорю сам: ～たら", audio: mp3(3) }))).lessonId;
  ids.test = (await libraryStore.saveLessonPackage(pkg({ title: "Тестовый тон", audio: mp3(4), real: false }))).lessonId;
  ids.second = (await libraryStore.saveLessonPackage(pkg({ title: "Второе занятие: ～ても", audio: mp3(9) }))).lessonId;
  let dom = null;
  try {
    dom = await JSDOM.fromURL(`${origin}/app/#/lessons`, {
      runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: new VirtualConsole(),
      beforeParse(window) {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
        const proto = window.HTMLMediaElement.prototype;
        proto.load = () => {}; proto.play = () => Promise.resolve(); proto.pause = () => {};
        // The app's own page sends these headers from a real browser; Node's fetch does not.
        window.fetch = (url, init = {}) => {
          calls.push({ method: init.method || "GET", url: String(url), body: init.body ? String(init.body) : null });
          return fetch(new URL(url, origin), { ...init, headers: { ...(init.headers || {}), Origin: origin, "Sec-Fetch-Site": "same-origin" } });
        };
      }
    });
    const { document } = dom.window;
    const app = await waitFor(() => dom.window.LearningApp, "the app to start");
    await waitFor(() => app.data.loaded || app.data.loadError, "the library to load");
    const passwordSignInsAtStart = mock.rawUrls.filter((url) => url.includes("grant_type=password")).length;
    const page = {
      signInsAtStart: mock.log.filter((line) => line.startsWith("POST /auth")).length,
      origin, ids, calls, mock, dom, document, base, libraryStore, libraryRoot, env,
      approvalStore: createApprovalStore({ env, libraryRoot }),
      dialog: () => document.querySelector("[data-publish-overlay]"),
      dialogText: () => (page.dialog() ? page.dialog().textContent.replace(/\s+/g, " ") : ""),
      buttons: () => [...document.querySelectorAll("[data-publish-overlay] button")].map((b) => b.textContent.trim()),
      async clickButton(label) {
        const button = await waitFor(() => [...document.querySelectorAll("[data-publish-overlay] button:not([disabled])")].find((b) => b.textContent.trim() === label), `button «${label}»`);
        button.click();
      },
      async see(pattern) { await waitFor(() => pattern.test(page.dialogText()), `${pattern} in the dialog; now: ${page.dialogText().slice(0, 400)}`); },
      openFor: async (id) => {
        const button = await waitFor(() => document.querySelector(`button[data-action="publish"][data-id="${id}"]`), "the publish button");
        button.click();
        return button;
      },
      async signInAndPlan(password = PASSWORD) {
        await page.see(/Войти и составить план/);
        const field = document.getElementById("pubPassword");
        field.value = password;
        field.form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      },
      nonGetCalls: () => calls.filter((c) => c.method !== "GET"),
      publishCalls: () => calls.filter((c) => c.url.includes("/api/publish")).map((c) => `${c.method} ${c.url.split("?")[0]}`),
      passwordSignIns: () => mock.rawUrls.filter((url) => url.includes("grant_type=password")).length - passwordSignInsAtStart,
      catalogReads: () => mock.log.filter((line) => line === "GET /rest/v1/episodes").length,
      barText: () => { const bar = document.getElementById("cloudBar"); return bar ? bar.textContent.replace(/\s+/g, " ") : ""; },
      async seeBar(pattern) { await waitFor(() => pattern.test(page.barText()), `${pattern} in the account bar; now: ${page.barText()}`); },
      barButtons: () => [...document.querySelectorAll("#cloudBar button")].map((b) => b.textContent.trim()),
      async clickBar(label) {
        const button = await waitFor(() => [...document.querySelectorAll("#cloudBar button:not([disabled])")].find((b) => b.textContent.trim() === label), `bar button «${label}»`);
        button.click();
        return button;
      },
      badge(id) {
        const el = document.querySelector(`[data-episode="${id}"] .cloud-badge`);
        return el ? { state: el.getAttribute("data-cloud"), text: el.textContent.trim(), stale: el.classList.contains("is-stale"), title: el.getAttribute("title") || "" } : null;
      },
      async seeBadge(id, state) { await waitFor(() => (page.badge(id) || {}).state === state, `badge ${state} on ${id}; now ${JSON.stringify(page.badge(id))}`); },
      async fillPassword(password) {
        const field = await waitFor(() => document.getElementById("pubPassword"), "the password field");
        field.value = password;
        field.form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      },
      // The whole dialog journey for one episode: approve if needed, sign in if needed, plan, publish, close.
      async publishViaDialog(id) {
        await page.openFor(id);
        await waitFor(() => /Утвердить для публикации|Составить план|Войти и составить план/.test(page.buttons().join("|")), "the review or ready step");
        if (page.buttons().includes("Утвердить для публикации")) await page.clickButton("Утвердить для публикации");
        await waitFor(() => /Составить план|Войти и составить план/.test(page.buttons().join("|")), "the ready step");
        if (document.getElementById("pubPassword")) await page.fillPassword(PASSWORD);
        else await page.clickButton("Составить план");
        await page.clickButton("Опубликовать на iPhone");
        await page.see(/Готово: опубликовано и проверено/);
        await page.clickButton("Закрыть");
        await waitFor(() => !page.dialog(), "the dialog to close");
      }
    };
    await fn(page);
  } finally {
    if (dom) dom.window.close();
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections && server.closeAllConnections(); });
    await mock.close();
    // The server ends any open publish session on close and removes its package copy; give that a moment.
    await fsp.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

test("the button appears only on real-speech episodes, on the desktop, and opening the dialog changes nothing", async () => {
  await withApp(async (page) => {
    await waitFor(() => page.document.querySelector(`[data-episode="${page.ids.real}"]`), "the real episode card");
    assert.ok(page.document.querySelector(`button[data-action="publish"][data-id="${page.ids.real}"]`));
    assert.equal(page.document.querySelector(`button[data-action="publish"][data-id="${page.ids.test}"]`), null, "a test/scaffold episode has no publish button");
    assert.equal(page.nonGetCalls().length, 0, "listing the library sends nothing");
    await page.seeBar(/вход не выполнен/);
    assert.deepEqual(page.publishCalls(), ["GET /api/publish/config", "GET /api/publish/cloud-status"], "loading the library only reads the local server: no sign-in, no Supabase");
    assert.equal(page.mock.log.filter((line) => line.startsWith("POST /auth")).length, page.signInsAtStart, "and Supabase has not been contacted");

    await page.openFor(page.ids.real);
    await page.see(/Ещё не утверждено для публикации/);
    assert.match(page.dialogText(), /Говорю сам/);
    assert.match(page.dialogText(), /Темы выбраны при создании занятия\. Это не проверка, что они прозвучали/);
    assert.doesNotMatch(page.dialogText(), /TRANSCRIPT-MARKER|PRIVATE-SOURCE-MARKER/, "private inputs and transcripts are never shown");
    assert.deepEqual(page.nonGetCalls(), [], "only reads so far");
    assert.equal(page.mock.log.filter((line) => line.startsWith("POST /auth")).length, page.signInsAtStart, "no sign-in while reviewing");
    assert.equal(page.dialog().querySelector('[role="dialog"]').getAttribute("aria-modal"), "true");
    assert.equal(page.document.getElementById("app").hasAttribute("inert"), true, "the page behind is inert");
  });
});

test("the whole journey: approve, sign in, review the plan, confirm, watch it publish and verify, open the listener", async () => {
  await withApp(async (page) => {
    const opener = await page.openFor(page.ids.real);
    await page.see(/Утвердить для публикации/);
    await page.clickButton("Утвердить для публикации");
    await page.see(/Утверждено для публикации/);
    assert.equal(page.mock.writes.length, 0);

    await page.signInAndPlan();
    await page.see(/Новая запись/);
    const text = page.dialogText();
    assert.match(text, /Куда\s*127\.0\.0\.1:\d+/, "the destination host");
    assert.match(text, /Говорю сам/, "the title");
    assert.match(text, /Файл\s*\d/, "the size");
    assert.match(text, /Новая запись/);
    assert.match(text, /уйдёт с компьютера/);
    assert.match(text, /Ничего не удаляется/);
    assert.match(text, /тестовая запись проекта остаётся как есть/);
    assert.equal(page.mock.writes.length, 0, "a plan changes nothing in the cloud");
    assert.equal(page.document.getElementById("pubPassword"), null, "the password field is gone");
    assert.ok(!page.dom.serialize().includes(PASSWORD), "the password is nowhere in the page");

    await page.clickButton("Опубликовать на iPhone");
    await page.see(/Готово: опубликовано и проверено/);
    const link = page.document.querySelector("[data-pub-listener]");
    assert.equal(link.getAttribute("href"), LISTENER);
    assert.equal(link.getAttribute("rel"), "noopener noreferrer");
    assert.match(page.dialogText(), /Звук загружен в облако/);
    assert.match(page.dialogText(), /Итоговая проверка/);

    assert.ok(page.mock.episodes.has(page.ids.real));
    assert.ok(page.mock.episodes.has("poc-synthetic-tone"), "the synthetic fixture is preserved");
    assert.deepEqual(page.mock.writes.map((w) => (w.path.startsWith("/storage/") ? "storage" : "catalog")), ["storage", "catalog"], "bytes before the pointer");
    assert.ok(page.mock.writes.every((w) => w.method !== "DELETE"), "nothing deleted");
    assert.ok([...page.mock.refreshTokens.values()].some((entry) => !entry.revoked), "the owner stays signed in for the next episode");
    await page.seeBadge(page.ids.real, "published");
    assert.equal(page.badge(page.ids.real).stale, false, "a status read in this sign-in is live");

    // Nothing sensitive in the page, the address bar or browser storage.
    const { window } = page.dom;
    const html = page.dom.serialize();
    assert.ok(!html.includes(PASSWORD));
    assert.equal(window.location.search, "");
    assert.doesNotMatch(window.location.href, /token|password/i);
    const stored = [...Array(window.localStorage.length).keys()].map((i) => window.localStorage.key(i) + window.localStorage.getItem(window.localStorage.key(i))).join("\n");
    assert.doesNotMatch(stored, /password|token|publish|owner@/i, "nothing from publishing is kept in the browser");
    assert.equal(window.sessionStorage.length, 0);
    assert.ok(!page.calls.some((c) => c.url.includes(PASSWORD) || (c.url.includes("token") && !c.url.startsWith("/api/publish"))), "no password or token in any URL");

    await page.clickButton("Закрыть");
    await waitFor(() => !page.dialog(), "the dialog to close");
    assert.equal(page.document.getElementById("app").hasAttribute("inert"), false);
    // The list was redrawn behind the dialog (the new status), so the original button is gone: focus is on its replacement.
    assert.equal(page.document.activeElement.getAttribute("data-action"), "publish", "focus goes back to the button");
    assert.equal(page.document.activeElement.getAttribute("data-id"), page.ids.real);
    assert.equal(opener.isConnected, false);
    await page.seeBar(/вы вошли как owner@example\.test/);
  });
});

test("a wrong password keeps the form, clears the field and changes nothing", async () => {
  await withApp(async (page) => {
    await page.openFor(page.ids.real);
    await page.clickButton("Утвердить для публикации");
    await page.signInAndPlan("not-the-password");
    await page.see(/Не удалось войти: проверьте пароль/);
    const field = page.document.getElementById("pubPassword");
    assert.ok(field, "the password form is back");
    assert.equal(field.value, "", "the field was emptied");
    assert.ok(!page.dom.serialize().includes("not-the-password"));
    assert.equal(page.mock.writes.length, 0);
    await page.signInAndPlan();
    await page.see(/Новая запись/);
  });
});

test("an unconfigured install explains the three .env lines and never asks for a password or key", async () => {
  await withApp(async (page) => {
    await page.openFor(page.ids.real);
    await page.see(/Публикация ещё не настроена/);
    const text = page.dialogText();
    assert.match(text, /SUPABASE_URL=/);
    assert.match(text, /SUPABASE_PUBLISHABLE_KEY=sb_publishable_/);
    assert.match(text, /CLOUD_PUBLISH_EMAIL=/);
    assert.match(text, /Секретные ключи и пароль сюда не вписывают/);
    assert.equal(page.document.getElementById("pubPassword"), null);
    assert.equal(page.mock.log.filter((line) => line.startsWith("POST /auth")).length, page.signInsAtStart);
  }, { configured: false });
});

test("changing the episode after approval requires a new approval, and the dialog says what changed", async () => {
  await withApp(async (page) => {
    await page.openFor(page.ids.real);
    await page.clickButton("Утвердить для публикации");
    await page.see(/Утверждено для публикации/);
    await page.clickButton("Закрыть");
    await waitFor(() => !page.dialog(), "close");

    await page.libraryStore.updateLesson(page.ids.real, { displayName: "Новое название" });
    await page.openFor(page.ids.real);
    await page.see(/Изменилось после утверждения: название\. Нужно утвердить заново/);
    assert.ok(page.buttons().includes("Утвердить для публикации"));
    assert.ok(!page.buttons().includes("Войти и составить план"), "no sign-in until it is approved again");
  });
});

test("a plan that went stale while the owner was reading it publishes nothing and offers a safe retry", async () => {
  await withApp(async (page) => {
    await page.openFor(page.ids.real);
    await page.clickButton("Утвердить для публикации");
    await page.signInAndPlan();
    await page.see(/Новая запись/);
    // Someone else changes the cloud catalog before the click.
    page.mock.episodes.set("00000000-0000-4000-8000-000000000099", { id: "00000000-0000-4000-8000-000000000099", revision: "a".repeat(16), audio_path: "episodes/x/y.mp3", title: "Someone else", audio_bytes: 10 });
    await page.clickButton("Опубликовать на iPhone");
    await page.see(/План устарел/);
    assert.deepEqual(page.mock.writes, [], "nothing was uploaded or switched");
    page.mock.episodes.delete("00000000-0000-4000-8000-000000000099");

    // The retry re-plans on the open session: no password is asked for again.
    const signIns = page.mock.log.filter((line) => line === "POST /auth/v1/token").length;
    await page.clickButton("Повторить (план составится заново)");
    await page.see(/Новая запись/);
    assert.equal(page.mock.log.filter((line) => line === "POST /auth/v1/token").length, signIns, "no second sign-in");
    await page.clickButton("Опубликовать на iPhone");
    await page.see(/Готово: опубликовано и проверено/);
    assert.ok(page.mock.episodes.has(page.ids.real));
  });
});

test("a lost connection mid-upload shows a calm message, leaves no catalog row, and the retry finishes", async () => {
  await withApp(async (page) => {
    await page.openFor(page.ids.real);
    await page.clickButton("Утвердить для публикации");
    await page.signInAndPlan();
    await page.see(/Новая запись/);
    page.mock.faults.push({ match: (method, p) => method === "POST" && p.startsWith("/storage/v1/object/listening-audio/episodes/"), times: 1, drop: true });
    await page.clickButton("Опубликовать на iPhone");
    await page.see(/Нет связи с Supabase/);
    assert.ok(!page.mock.episodes.has(page.ids.real), "no catalog row points at missing audio");
    await page.clickButton("Повторить (план составится заново)");
    await page.see(/Новая запись|Звук этого занятия/);
    await page.clickButton("Опубликовать на iPhone");
    await page.see(/Готово: опубликовано и проверено/);
    assert.ok(page.mock.episodes.has(page.ids.real));
  });
});

test("a second publication of an unchanged episode says there is nothing to upload and offers a check instead", async () => {
  await withApp(async (page) => {
    await page.openFor(page.ids.real);
    await page.clickButton("Утвердить для публикации");
    await page.signInAndPlan();
    await page.clickButton("Опубликовать на iPhone");
    await page.see(/Готово: опубликовано и проверено/);
    await page.clickButton("Закрыть");
    await waitFor(() => !page.dialog(), "close");

    page.mock.writes.length = 0;
    await page.openFor(page.ids.real);
    await page.see(/Вы вошли в облако как owner@example\.test/);
    assert.equal(page.document.getElementById("pubPassword"), null, "no password field: the owner is signed in");
    await page.clickButton("Составить план");
    await page.see(/Уже опубликовано, и всё совпадает/);
    assert.ok(!page.buttons().includes("Опубликовать на iPhone"), "no publish button when there is nothing to publish");
    await page.clickButton("Проверить звук в облаке");
    await page.see(/Проверено: звук в облаке совпадает с утверждённым/);
    assert.deepEqual(page.mock.writes, []);
  });
});

test("Escape closes the dialog and drops the reviewed plan with its package copy, but keeps the owner signed in", async () => {
  await withApp(async (page) => {
    await page.openFor(page.ids.real);
    await page.clickButton("Утвердить для публикации");
    await page.signInAndPlan();
    await page.see(/Новая запись/);
    const uiDir = path.join(page.base, "publication", "ui");
    assert.equal(fs.readdirSync(uiDir).length, 1);
    page.document.dispatchEvent(new page.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await waitFor(() => !page.dialog(), "the dialog to close");
    await waitFor(() => page.calls.some((c) => c.url === "/api/publish/cancel"), "the plan to be cancelled");
    await waitFor(() => fs.readdirSync(uiDir).length === 0, "the package copy to be removed");
    assert.ok([...page.mock.refreshTokens.values()].some((entry) => !entry.revoked), "the sign-in is kept for the next episode");
    await page.seeBar(/вы вошли как owner@example\.test/);
    assert.deepEqual(page.mock.writes, [], "closing publishes nothing");
  });
});

test("the dialog cannot be closed while sign-in and planning are in flight", async () => {
  await withApp(async (page) => {
    await page.openFor(page.ids.real);
    await page.clickButton("Утвердить для публикации");
    let release;
    const hold = new Promise((resolve) => { release = resolve; });
    const gate = { match: (method, p) => method === "POST" && p === "/auth/v1/token", times: 1, hold };
    page.mock.faults.push(gate);
    await page.signInAndPlan();
    await waitFor(() => gate.entered, "the sign-in to be in flight");
    page.document.dispatchEvent(new page.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.ok(page.dialog(), "Escape does nothing while the request runs");
    const close = [...page.document.querySelectorAll("[data-publish-overlay] button")].find((b) => b.textContent.trim() === "Закрыть");
    assert.equal(close.disabled, true);
    release();
    await page.see(/Новая запись/);
    await page.clickButton("Отмена");
    await waitFor(() => !page.dialog(), "the dialog to close");
    await page.seeBar(/вы вошли как owner@example\.test/);
    assert.ok([...page.mock.refreshTokens.values()].some((entry) => !entry.revoked));
  });
});

test("on a phone-sized screen there is no publish button at all", async () => {
  await withApp(async (page) => {
    await waitFor(() => page.document.querySelector(`[data-episode="${page.ids.real}"]`), "the card");
    assert.equal(page.document.querySelector('[data-action="publish"]'), null);
    assert.equal(page.document.querySelector(".cloud-badge"), null, "no cloud status on a phone");
    assert.equal(page.document.getElementById("cloudBar").hidden, true, "and no account bar");
    assert.deepEqual(page.publishCalls(), [], "a phone never calls the publish endpoints");
  }, { width: 390 });
});

test("another page or machine cannot use the endpoints the dialog uses", async () => {
  await withApp(async (page) => {
    const call = (init) => fetch(`${page.origin}/api/publish/approve`, { method: "POST", body: JSON.stringify({ lessonId: page.ids.real }), ...init });
    const config = await (await fetch(`${page.origin}/api/publish/config`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json();
    const headers = (extra) => ({ "Content-Type": "application/json", Origin: page.origin, "X-Publish-Token": config.token, ...extra });
    assert.equal((await call({ headers: headers({ Origin: "https://evil.example" }) })).status, 403, "another website");
    assert.equal((await call({ headers: headers({ "X-Publish-Token": "wrong" }) })).status, 403, "a missing or wrong token");
    assert.equal((await call({ headers: headers({ "Content-Type": "text/plain" }) })).status, 403, "a form-style request");
    assert.equal((await call({ headers: headers({ "Sec-Fetch-Site": "cross-site" }) })).status, 403, "cross-site");
    assert.equal(page.nonGetCalls().length, 0);
  });
});

test("before any sign-in the account bar says so and every real episode is «Не проверено», never «Не опубликовано»", async () => {
  await withApp(async (page) => {
    await page.seeBar(/Облако iPhone: вход не выполнен\. Статусы не проверены\./);
    assert.deepEqual(page.barButtons(), ["Войти в облако"]);
    await page.seeBadge(page.ids.real, "unknown");
    assert.equal(page.badge(page.ids.real).text, "Не проверено");
    assert.equal(page.badge(page.ids.second).state, "unknown");
    assert.equal(page.catalogReads(), 0, "nothing was asked of the cloud");
  });
});

test("signing in from the account bar checks the cloud once and shows live statuses; the password never stays", async () => {
  await withApp(async (page) => {
    await page.clickBar("Войти в облако");
    await page.see(/Вход в облако/);
    await page.fillPassword("not-the-password");
    await page.see(/Не удалось войти: проверьте пароль/);
    assert.equal(page.document.getElementById("pubPassword").value, "", "the field was emptied");
    assert.ok(!page.dom.serialize().includes("not-the-password"));
    assert.equal(page.catalogReads(), 0);

    const reads = page.catalogReads();
    await page.fillPassword(PASSWORD);
    await waitFor(() => !page.dialog(), "the dialog to close after signing in");
    await page.seeBar(/вы вошли как owner@example\.test\. Статусы проверены в \d\d:\d\d\./);
    assert.deepEqual(page.barButtons(), ["Обновить статусы", "Выйти из облака"]);
    assert.equal(page.catalogReads(), reads + 1, "one catalog read for the whole library");
    for (const id of [page.ids.real, page.ids.second]) {
      await page.seeBadge(id, "not_published");
      assert.deepEqual([page.badge(id).text, page.badge(id).stale], ["Не опубликовано", false]);
    }
    assert.ok(!page.dom.serialize().includes(PASSWORD), "the password is nowhere in the page");
    assert.deepEqual(page.mock.writes, [], "signing in and checking write nothing");
  });
});

test("one password serves two different episodes in a row, and both end up «Опубликовано»", async () => {
  await withApp(async (page) => {
    await page.publishViaDialog(page.ids.real);
    await page.publishViaDialog(page.ids.second);
    assert.equal(page.passwordSignIns(), 1, "a single password sign-in for both");
    assert.deepEqual([...page.mock.episodes.keys()].sort(), ["poc-synthetic-tone", page.ids.real, page.ids.second].sort());
    await page.seeBadge(page.ids.real, "published");
    await page.seeBadge(page.ids.second, "published");
    assert.ok(page.mock.writes.every((w) => w.method !== "DELETE" && w.upsert !== "true"));
    assert.ok(page.mock.episodes.has("poc-synthetic-tone"), "the synthetic fixture is preserved");
  });
});

test("switching episodes inside one sign-in starts from the next episode's own approval", async () => {
  await withApp(async (page) => {
    await page.publishViaDialog(page.ids.real);
    await page.openFor(page.ids.second);
    await page.see(/Ещё не утверждено для публикации/);
    assert.ok(page.buttons().includes("Утвердить для публикации"), "the second episode is not approved because the first was");
    assert.ok(!page.buttons().includes("Составить план"), "no plan before its own approval");
    await page.clickButton("Утвердить для публикации");
    await page.see(/Вы вошли в облако как/);
    assert.equal(page.document.getElementById("pubPassword"), null);
    await page.clickButton("Закрыть");
    await waitFor(() => !page.dialog(), "close");
    assert.ok(!page.mock.episodes.has(page.ids.second), "nothing was published for it");
  });
});

test("statuses: published, changed after publication, not published, and an old result is labelled with the time of its check", async () => {
  await withApp(async (page) => {
    await page.publishViaDialog(page.ids.real);
    await page.seeBadge(page.ids.real, "published");
    await page.seeBadge(page.ids.second, "not_published");

    // Renamed locally after publication: the cloud has another version.
    await page.libraryStore.updateLesson(page.ids.real, { displayName: "Переименовано после публикации" });
    const reads = page.catalogReads();
    await page.clickBar("Обновить статусы");
    await page.seeBadge(page.ids.real, "different");
    assert.equal(page.catalogReads(), reads + 1, "one catalog read per refresh, however many episodes");
    assert.match(page.badge(page.ids.real).text, /^Изменено после публикации$/);
    assert.match(page.badge(page.ids.real).title, /отличается название/);
    assert.equal(page.badge(page.ids.second).state, "not_published");

    // The cloud cannot be reached: the old result stays, but it is no longer presented as live.
    page.mock.faults.push({ match: (method, p) => method === "GET" && p === "/rest/v1/episodes", times: 1, drop: true });
    await page.clickBar("Обновить статусы");
    await page.seeBar(/Нет связи с облаком: показаны данные последней проверки/);
    await page.seeBar(/Статусы устарели: последняя проверка в \d\d:\d\d\./);
    assert.equal(page.badge(page.ids.real).state, "different");
    assert.equal(page.badge(page.ids.real).stale, true);
    assert.match(page.badge(page.ids.real).text, /· проверено в \d\d:\d\d$/);
    assert.match(page.badge(page.ids.real).title, /результат прошлой проверки/);

    // Explicit sign-out: still historical, never live, and the sign-in is really ended.
    await page.clickBar("Выйти из облака");
    await page.seeBar(/вход не выполнен\. Статусы устарели/);
    assert.deepEqual(page.barButtons(), ["Войти в облако"]);
    assert.equal(page.badge(page.ids.second).stale, true);
    assert.ok([...page.mock.refreshTokens.values()].every((entry) => entry.revoked), "the Supabase session was ended");

    // A new sign-in alone does not turn the old result live; the fresh check does.
    await page.clickBar("Войти в облако");
    await page.see(/Вход в облако/);
    await page.fillPassword(PASSWORD);
    await waitFor(() => !page.dialog(), "the dialog to close");
    await page.seeBar(/Статусы проверены в/);
    assert.equal(page.badge(page.ids.real).stale, false);
  });
});

test("an episode that is not for the cloud is marked as such, never as published", async () => {
  await withApp(async (page) => {
    await page.clickBar("Войти в облако");
    await page.fillPassword(PASSWORD);
    await waitFor(() => !page.dialog(), "close");
    page.document.getElementById("showTest").click();
    await page.seeBadge(page.ids.test, "not_publishable");
    assert.equal(page.badge(page.ids.test).text, "Не для облака");
    assert.equal(page.document.querySelector(`button[data-action="publish"][data-id="${page.ids.test}"]`), null);
  });
});

test("an unconfigured install shows no account bar and no cloud badges", async () => {
  await withApp(async (page) => {
    await waitFor(() => page.publishCalls().length >= 1, "the setup question");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(page.document.getElementById("cloudBar").hidden, true);
    assert.equal(page.document.querySelector(".cloud-badge"), null);
  }, { configured: false });
});

test("the dialog code never stores anything, never uses timers that run forever, and has no delete or unpublish", () => {
  const source = ["publish-panel.js", "cloud-library.js"].map((name) => fs.readFileSync(path.join(__dirname, "..", "app", name), "utf8")).join("\n");
  assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|document\.cookie|XMLHttpRequest|setInterval|eval\(|new Function|console\./);
  assert.doesNotMatch(source, /DELETE|\/api\/publish\/(unpublish|delete|gc)|Удалить/);
  assert.doesNotMatch(source, /service_role|sb_secret_/);
  const app = fs.readFileSync(path.join(__dirname, "..", "app", "app.js"), "utf8");
  assert.match(app, /case "publish":\s+if \(publishPanel && isDesktop\(\)\)/, "the action is desktop-only");
});
