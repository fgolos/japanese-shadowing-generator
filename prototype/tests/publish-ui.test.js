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
const { seedSynthetic } = require("../../tests/generation/support/syntheticFixture");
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
    assert.match(text, /Текст этого занятия \(.+\) уйдёт с компьютера в вашу частную таблицу/, "the owner is told the text leaves the PC");
    assert.match(text, /Текст\s*будет опубликован: \d+ фраз/);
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
    assert.match(page.dialogText(), /Текст занятия .* загружен в облако/);
    assert.match(page.dialogText(), /Итоговая проверка/);

    assert.ok(page.mock.episodes.has(page.ids.real));
    assert.ok(page.mock.episodes.has("poc-synthetic-tone"), "the synthetic fixture is preserved");
    assert.ok([...page.mock.transcripts.keys()].some((key) => key.startsWith(`${page.ids.real}|`)), "the text of the episode is in the cloud");
    assert.deepEqual(page.mock.writes.map((w) => (w.path.startsWith("/storage/") ? "storage" : w.path.includes("transcripts") ? "text" : "catalog")), ["storage", "catalog", "text"], "bytes before the pointer, the text after its catalog row");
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
    assert.equal(page.document.querySelector('[data-action="unpublish"]'), null, "and no cloud removal either");
    assert.equal(page.document.querySelector('[data-action="leftovers"]'), null, "nor the leftovers check");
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

test("the dialog code never stores anything, never uses timers that run forever, and has no delete-everything or garbage-collection route", () => {
  const source = ["publish-panel.js", "cloud-library.js"].map((name) => fs.readFileSync(path.join(__dirname, "..", "app", name), "utf8")).join("\n");
  assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|document\.cookie|XMLHttpRequest|setInterval|eval\(|new Function|console\./);
  assert.doesNotMatch(source, /DELETE|\/api\/publish\/(delete|gc|unpublish-all)|\/api\/publish\/unpublish["'`]/);
  assert.doesNotMatch(source, /service_role|sb_secret_/);
  const app = fs.readFileSync(path.join(__dirname, "..", "app", "app.js"), "utf8");
  assert.match(app, /case "publish":\s+if \(publishPanel && isDesktop\(\)\)/, "the action is desktop-only");
  assert.match(app, /case "unpublish":\s+if \(publishPanel && isDesktop\(\)\)/, "and so is the removal");
  assert.match(app, /case "leftovers":\s+if \(publishPanel && isDesktop\(\)\)/, "and the leftovers check");
});

// ---- «Удалить из облака» (issue #52) ---------------------------------------------------------------------------

const CONFIRM = "УДАЛИТЬ";
const removeCard = (page, id) => page.document.querySelector(`button[data-action="unpublish"][data-id="${id}"]`);
const deleteWrites = (page) => page.mock.writes.filter((w) => w.method === "DELETE");

async function openRemoval(page, id) {
  const button = await waitFor(() => removeCard(page, id), `the «Удалить из облака» button of ${id}`);
  button.click();
  await page.see(/Составляем план удаления|Звук в облаке|Войти и составить план удаления/);
  return button;
}

async function typeConfirmation(page, text = CONFIRM) {
  const field = await waitFor(() => page.document.getElementById("pubConfirm"), "the confirmation field");
  field.value = text;
  field.dispatchEvent(new page.dom.window.Event("input", { bubbles: true }));
  return field;
}

const deleteButton = (page) => page.document.querySelector("[data-publish-overlay] [data-pub-delete]");

// Two published episodes, so that removing one is not the "last episode" case.
async function publishTwo(page) {
  await page.publishViaDialog(page.ids.real);
  await page.publishViaDialog(page.ids.second);
  await page.seeBadge(page.ids.real, "published");
  await page.seeBadge(page.ids.second, "published");
}

test("«Удалить из облака» is offered only for an episode the live check shows as published, and opening it removes nothing", async () => {
  await withApp(async (page) => {
    await waitFor(() => page.document.querySelector(`[data-episode="${page.ids.real}"]`), "the card");
    assert.equal(page.document.querySelector('[data-action="unpublish"]'), null, "not signed in: nothing is known about the cloud");
    await page.publishViaDialog(page.ids.real);
    await page.seeBadge(page.ids.real, "published");
    assert.ok(removeCard(page, page.ids.real));
    assert.equal(removeCard(page, page.ids.second), null, "a not published episode has no removal");
    assert.equal(page.document.querySelector('[data-action="unpublish"][data-id="' + page.ids.test + '"]'), null);
    assert.ok(page.document.querySelector(`button[data-action="publish"][data-id="${page.ids.real}"]`), "the publish button is still there, and a different button");
    assert.equal(removeCard(page, page.ids.real).textContent.trim(), "Удалить из облака");

    // After signing out the status is only historical: the destructive button disappears.
    await page.clickBar("Выйти из облака");
    await waitFor(() => !removeCard(page, page.ids.real), "the removal button to go away without a live check");
    await page.seeBar(/вход не выполнен/);
  });
});

test("the removal dialog shows the exact plan, keeps the local episode out of it, and the final button needs the confirmation word", async () => {
  await withApp(async (page) => {
    await publishTwo(page);
    const row = page.mock.episodes.get(page.ids.real);
    for (const revision of ["1111111111111111", "2222222222222222"]) {
      page.mock.objects.set(`episodes/${page.ids.real}/${revision}.mp3`, mp3(13, 500));
      page.mock.objectMeta.set(`episodes/${page.ids.real}/${revision}.mp3`, { createdAt: "2026-01-01T00:00:00.000Z" });
    }
    page.mock.writes.length = 0;
    const signInsBefore = page.passwordSignIns();
    await openRemoval(page, page.ids.real);
    await page.see(/Звук в облаке/);
    const text = page.dialogText();
    assert.match(text, /Удалить из облака/);
    assert.match(text, /Говорю сам/, "the title");
    assert.ok(text.includes(page.ids.real), "the episode id");
    assert.match(text, /Куда\s*127\.0\.0\.1:\d+/, "the destination");
    assert.match(text, /Запись в каталоге\s*будет удалена/);
    assert.match(text, /Звук в облаке\s*3 файла, .*текущая версия: 1, прежних версий: 2/);
    assert.match(text, /Локальное занятие останется на компьютере/);
    assert.match(text, /Удаление нельзя отменить/);
    assert.match(text, /Ссылки на звук, выданные раньше, могут работать до конца своего срока/);
    assert.match(text, /тестовую запись проекта/);
    assert.equal(page.passwordSignIns(), signInsBefore, "the owner was already signed in: no password asked");
    assert.equal(deleteWrites(page).length, 0, "a plan is read-only");
    assert.equal(page.mock.episodes.get(page.ids.real).revision, row.revision);

    const button = deleteButton(page);
    assert.equal(button.disabled, true, "disabled until the word is typed");
    await typeConfirmation(page, "УДАЛИ");
    assert.equal(deleteButton(page).disabled, true);
    await typeConfirmation(page, "delete");
    assert.equal(deleteButton(page).disabled, true);
    // Even a forced submit with the wrong word starts nothing.
    const jobCallsBefore = page.calls.filter((c) => c.url === "/api/publish/jobs").length;
    const form = page.document.querySelector("[data-pub-form=\"remove\"]");
    form.dispatchEvent(new page.dom.window.Event("submit", { bubbles: true, cancelable: true }));
    await page.see(/Чтобы удалить, введите слово УДАЛИТЬ/);
    assert.equal(page.calls.filter((c) => c.url === "/api/publish/jobs").length, jobCallsBefore, "no job was requested");
    await typeConfirmation(page, CONFIRM);
    assert.equal(deleteButton(page).disabled, false);
    assert.equal(deleteWrites(page).length, 0, "typing is not deleting");
    await page.clickButton("Отмена");
    await waitFor(() => !page.dialog(), "the dialog to close");
    assert.equal(page.document.activeElement.getAttribute("data-action"), "unpublish", "focus goes back to the removal button, not to the publish button");
    assert.equal(deleteWrites(page).length, 0, "cancel removes nothing");
    assert.ok(page.mock.episodes.has(page.ids.real));
    assert.ok(page.calls.some((c) => c.url === "/api/publish/cancel"), "the reviewed plan was dropped");
  });
});

test("the whole removal: plan, type the word, delete, see the result; the badge becomes «Не опубликовано» and the local episode is untouched", async () => {
  await withApp(async (page) => {
    await publishTwo(page);
    const { inspectEpisodes } = require("../../server/publication/publicationPackage");
    const localBefore = JSON.stringify((await inspectEpisodes({ libraryStore: page.libraryStore, approvalStore: page.approvalStore })).map((r) => [r.id, r.status, r.revision, r.sha256, r.bytes]));
    const audioFiles = () => fs.readdirSync(page.libraryRoot, { recursive: true }).filter((f) => /\.(mp3|wav)$/.test(String(f))).sort();
    const filesBefore = audioFiles();
    page.mock.writes.length = 0;

    const opener = await openRemoval(page, page.ids.real);
    await page.see(/Звук в облаке/);
    await typeConfirmation(page);
    await page.clickButton("Удалить из облака");
    await page.see(/Готово: занятие удалено из облака/);
    await page.seeBadge(page.ids.real, "not_published"); // the list behind the dialog has been redrawn
    const text = page.dialogText();
    assert.match(text, /Запись убрана из каталога/);
    assert.match(text, /Файл звука удалён из хранилища/);
    assert.match(text, /Итоговая проверка: в облаке не осталось ни записи, ни звука/);
    assert.match(text, /Локальное занятие осталось на компьютере/);
    assert.match(text, /Не опубликовано/);

    const sent = deleteWrites(page);
    assert.equal(sent[0].path, "/rest/v1/episodes", "the catalog row first");
    assert.ok(sent.slice(1).every((w) => w.path.includes(`/episodes/${page.ids.real}/`)));
    assert.ok(page.mock.writes.every((w) => w.method === "DELETE"));
    assert.deepEqual([...page.mock.episodes.keys()].sort(), ["poc-synthetic-tone", page.ids.second].sort());
    assert.ok([...page.mock.objects.keys()].some((p) => p.includes(page.ids.second)), "the other episode's audio stays");

    await page.clickButton("Закрыть");
    await waitFor(() => !page.dialog(), "the dialog to close");
    await page.seeBadge(page.ids.real, "not_published");
    assert.equal(page.badge(page.ids.real).text, "Не опубликовано");
    assert.equal(page.badge(page.ids.second).state, "published");
    assert.equal(removeCard(page, page.ids.real), null, "nothing left to remove");
    assert.equal(opener.isConnected, false);
    assert.equal(page.document.activeElement.getAttribute("data-action"), "publish", "focus goes to the same card's publish button");
    assert.equal(page.document.activeElement.getAttribute("data-id"), page.ids.real);

    const localAfter = JSON.stringify((await inspectEpisodes({ libraryStore: page.libraryStore, approvalStore: page.approvalStore })).map((r) => [r.id, r.status, r.revision, r.sha256, r.bytes]));
    assert.equal(localAfter, localBefore, "the local episodes, their audio and their approvals are exactly as before");
    assert.deepEqual(audioFiles(), filesBefore);
    assert.ok(!page.dom.serialize().includes(PASSWORD));

    // It can be published again the ordinary way, without a new approval.
    await page.publishViaDialog(page.ids.real);
    await page.seeBadge(page.ids.real, "published");
    assert.ok(page.mock.episodes.has(page.ids.real));
  });
});

test("the last published episode needs its own explicit step, and the synthetic test record stays", async () => {
  await withApp(async (page) => {
    await page.publishViaDialog(page.ids.real);
    await page.seeBadge(page.ids.real, "published");
    page.mock.writes.length = 0;
    await openRemoval(page, page.ids.real);
    await page.see(/Это последнее опубликованное занятие/);
    assert.match(page.dialogText(), /на iPhone не останется ни одного занятия/);
    assert.equal(page.document.getElementById("pubConfirm"), null, "no confirmation field yet");
    assert.ok(!page.buttons().includes("Удалить из облака"), "and no delete button");
    assert.equal(deleteWrites(page).length, 0);

    await page.clickButton("Понимаю, удалить последнее занятие…");
    await page.see(/Вы подтвердили это отдельно/);
    assert.equal(deleteButton(page).disabled, true, "the typed word is still required");
    assert.equal(deleteWrites(page).length, 0);
    await typeConfirmation(page);
    await page.clickButton("Удалить из облака");
    await page.see(/Готово: занятие удалено из облака/);
    assert.deepEqual([...page.mock.episodes.keys()], ["poc-synthetic-tone"]);
    await page.clickButton("Закрыть");
    await page.seeBadge(page.ids.real, "not_published");
  });
});

test("a plan that went stale deletes nothing and offers a safe re-plan, without asking for the password again", async () => {
  await withApp(async (page) => {
    await publishTwo(page);
    await openRemoval(page, page.ids.real);
    await page.see(/Звук в облаке/);
    // Someone adds another file for this episode after the plan was shown.
    const extra = `episodes/${page.ids.real}/3333333333333333.mp3`;
    page.mock.objects.set(extra, mp3(17, 400));
    page.mock.objectMeta.set(extra, { createdAt: "2026-01-01T00:00:00.000Z" });
    page.mock.writes.length = 0;
    await typeConfirmation(page);
    await page.clickButton("Удалить из облака");
    await page.see(/План устарел/);
    assert.equal(deleteWrites(page).length, 0, "nothing was deleted");
    assert.ok(page.mock.episodes.has(page.ids.real));

    const signIns = page.passwordSignIns();
    await page.clickButton("Составить план заново");
    await page.see(/Звук в облаке\s*2 файла/);
    assert.equal(page.passwordSignIns(), signIns, "no second password sign-in");
    await typeConfirmation(page);
    await page.clickButton("Удалить из облака");
    await page.see(/Готово: занятие удалено из облака/);
    assert.ok(!page.mock.objects.has(extra));
  });
});

test("a failure after the catalog row was removed is reported honestly as partial, and the re-plan finishes only what is left", async () => {
  await withApp(async (page) => {
    await publishTwo(page);
    await openRemoval(page, page.ids.real);
    await page.see(/Звук в облаке/);
    page.mock.faults.push({ match: (method, p) => method === "DELETE" && p.startsWith("/storage/"), times: 1, drop: true });
    await typeConfirmation(page);
    await page.clickButton("Удалить из облака");
    await page.see(/Нет связи с Supabase\. Удаление могло выполниться частично/);
    const text = page.dialogText();
    assert.match(text, /Что успело выполниться/);
    assert.match(text, /Запись убрана из каталога/);
    assert.doesNotMatch(text, /Готово/, "no false success");
    assert.ok(!page.mock.episodes.has(page.ids.real));
    await page.seeBadge(page.ids.real, "not_published");

    await page.clickButton("Составить план заново");
    await page.see(/её уже нет, осталось убрать только звук/);
    await typeConfirmation(page);
    await page.clickButton("Удалить из облака");
    await page.see(/Готово: занятие удалено из облака/);
    assert.ok(![...page.mock.objects.keys()].some((p) => p.startsWith(`episodes/${page.ids.real}/`)));
    assert.ok(page.mock.episodes.has(page.ids.second));
  });
});

test("an expired sign-in asks for the password before any removal plan, and plans nothing without it", async () => {
  await withApp(async (page) => {
    await publishTwo(page);
    const button = await waitFor(() => removeCard(page, page.ids.real), "the removal button");
    // The sign-in ends on the server while the page still shows the old status.
    await fetch(`${page.origin}/api/publish/logout`, { method: "POST", headers: { "Content-Type": "application/json", Origin: page.origin, "Sec-Fetch-Site": "same-origin", "X-Publish-Token": (await (await fetch(`${page.origin}/api/publish/config`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json()).token }, body: "{}" });
    page.mock.writes.length = 0;
    button.click();
    await page.see(/Войти и составить план удаления/);
    assert.ok(page.document.getElementById("pubPassword"), "the password form is shown");
    assert.equal(deleteWrites(page).length, 0);
    await page.fillPassword(PASSWORD);
    await page.see(/Звук в облаке/);
    assert.ok(!page.dom.serialize().includes(PASSWORD));
  });
});

// ---- resuming an interrupted removal: «Проверить остатки в облаке» (PR #54 review) ----------------------------------

const leftoversCard = (page, id) => page.document.querySelector(`button[data-action="leftovers"][data-id="${id}"]`);
const storageListings = (page) => page.mock.log.filter((line) => line.startsWith("POST /storage/v1/object/list/")).length;
const cloudFilesOf = (page, id) => [...page.mock.objects.keys()].filter((p) => p.startsWith(`episodes/${id}/`)).sort();

// Everything local that a cloud removal must leave alone: each episode's state and audio identity, the audio files, the approvals.
async function localState(page) {
  const { inspectEpisodes } = require("../../server/publication/publicationPackage");
  const rows = (await inspectEpisodes({ libraryStore: page.libraryStore, approvalStore: page.approvalStore })).map((r) => [r.id, r.status, r.revision, r.sha256, r.bytes, JSON.stringify(r.metadata)]);
  const audio = fs.readdirSync(page.libraryRoot, { recursive: true }).filter((f) => /\.(mp3|wav)$/.test(String(f))).sort()
    .map((f) => [String(f), fs.statSync(path.join(page.libraryRoot, String(f))).size]);
  return JSON.stringify({ rows, audio, approvals: fs.readFileSync(page.approvalStore.filePath, "utf8") });
}

test("an interrupted removal can be finished later: after closing the dialog and refreshing, the card's check shows exactly the files that are left and removes only them", async () => {
  await withApp(async (page) => {
    await publishTwo(page);
    const id = page.ids.real;
    for (const revision of ["1111111111111111", "2222222222222222"]) {
      page.mock.objects.set(`episodes/${id}/${revision}.mp3`, mp3(13, 500));
      page.mock.objectMeta.set(`episodes/${id}/${revision}.mp3`, { createdAt: "2026-01-01T00:00:00.000Z" });
    }
    const local = await localState(page);
    const otherRow = JSON.stringify(page.mock.episodes.get(page.ids.second));
    const otherFiles = cloudFilesOf(page, page.ids.second);
    const syntheticRow = JSON.stringify(page.mock.episodes.get("poc-synthetic-tone"));
    const syntheticFiles = cloudFilesOf(page, "poc-synthetic-tone");
    assert.equal(leftoversCard(page, id), null, "a published episode has «Удалить из облака», not the check");

    // The removal stops on the second file: the catalog row and one file are gone, two files are stranded.
    await openRemoval(page, id);
    await page.see(/Звук в облаке\s*3 файла/);
    let seen = 0;
    page.mock.faults.push({ match: (method, p) => method === "DELETE" && p.startsWith("/storage/") && (seen += 1) === 2, times: 1, drop: true });
    await typeConfirmation(page);
    await page.clickButton("Удалить из облака");
    await page.see(/Удаление могло выполниться частично/);
    assert.match(page.dialogText(), /Это окно можно закрыть\..*«Проверить остатки в облаке»/, "the dialog says how to come back");
    const left = cloudFilesOf(page, id);
    assert.equal(left.length, 2, "two audio files are stranded");
    assert.ok(!page.mock.episodes.has(id));

    // The owner closes the failed dialog; the reviewed plan is dropped with it.
    await page.clickButton("Закрыть");
    await waitFor(() => !page.dialog(), "the dialog to close");
    await page.seeBadge(id, "not_published");
    assert.equal(removeCard(page, id), null, "«Удалить из облака» is gone with the catalog row");

    // Refreshing the library reads the catalog only: no Storage listing for every card.
    const listings = storageListings(page);
    const reads = page.catalogReads();
    await page.clickBar("Обновить статусы");
    await waitFor(() => page.catalogReads() > reads, "the status refresh");
    await page.seeBadge(id, "not_published");
    assert.equal(page.badge(id).stale, false);
    assert.equal(storageListings(page), listings, "a refresh does not scan Storage");
    assert.equal(cloudFilesOf(page, id).length, 2, "and «Не опубликовано» is not proof that nothing is stored");

    // The sign-in ends (as after a restart): no check is offered; signing in again brings it back.
    await page.clickBar("Выйти из облака");
    await waitFor(() => !leftoversCard(page, id), "the check to go away without a live sign-in");
    await page.clickBar("Войти в облако");
    await page.fillPassword(PASSWORD);
    await waitFor(() => !page.dialog(), "the sign-in dialog to close");
    const check = await waitFor(() => leftoversCard(page, id), "«Проверить остатки в облаке» on the affected card");
    assert.equal(check.textContent.trim(), "Проверить остатки в облаке");
    assert.equal(leftoversCard(page, page.ids.second), null, "the still published episode keeps «Удалить из облака» instead");
    assert.ok(removeCard(page, page.ids.second));

    // The explicit, read-only check of this one episode.
    page.mock.writes.length = 0;
    check.click();
    await page.see(/В облаке остались данные этого занятия/);
    const text = page.dialogText();
    assert.match(text, /^Остатки в облаке/, "a check, not a deletion, by its title");
    assert.match(text, /Говорю сам/);
    assert.ok(text.includes(id), "the episode id");
    assert.match(text, /Куда\s*127\.0\.0\.1:\d+/);
    assert.match(text, /Запись в каталоге\s*её уже нет, осталось убрать только звук/);
    assert.match(text, /Звук в облаке\s*2 файла/);
    const listed = [...page.dialog().querySelectorAll(".pub-files code")].map((el) => el.textContent).sort();
    assert.deepEqual(listed, left.map((p) => path.posix.basename(p)), "exactly the stranded files, by name");
    assert.doesNotMatch(text, /текущая версия|прежняя версия/, "without a catalog row no file is called current");
    for (const file of [...otherFiles, ...syntheticFiles]) assert.ok(!text.includes(path.posix.basename(file)), "no other episode's file is in the plan");
    assert.match(text, /Локальное занятие останется на компьютере/);
    assert.match(text, /Удаление нельзя отменить\. Будут удалены только оставшиеся файлы звука/, "the warning is about the files, not about a row that no longer exists");
    assert.doesNotMatch(text, /последнее опубликованное занятие/);
    assert.equal(deleteButton(page).disabled, true, "the same typed confirmation as any removal");
    assert.equal(deleteWrites(page).length, 0, "the check deletes nothing");

    await typeConfirmation(page);
    await page.clickButton("Удалить из облака");
    await page.see(/Готово: остатки занятия удалены из облака/);
    assert.match(page.dialogText(), /Итоговая проверка: в облаке не осталось ни записи, ни звука/);
    assert.doesNotMatch(page.dialogText(), /Запись убрана из каталога|iPhone перестанет показывать/, "there was no row to remove");

    assert.deepEqual(page.mock.writes.map((w) => `${w.method} ${w.path}`).sort(), left.map((p) => `DELETE /storage/v1/object/listening-audio/${p}`), "only the stranded files were removed");
    assert.deepEqual(cloudFilesOf(page, id), [], "no audio of the episode is left");
    assert.ok(!page.mock.episodes.has(id), "and no catalog row");
    assert.equal(JSON.stringify(page.mock.episodes.get(page.ids.second)), otherRow, "the unrelated episode's row is untouched");
    assert.deepEqual(cloudFilesOf(page, page.ids.second), otherFiles, "and so is its audio");
    assert.equal(JSON.stringify(page.mock.episodes.get("poc-synthetic-tone")), syntheticRow, "the synthetic record is untouched");
    assert.deepEqual(cloudFilesOf(page, "poc-synthetic-tone"), syntheticFiles);
    assert.equal(await localState(page), local, "local audio, metadata and approvals are unchanged");

    await page.clickButton("Закрыть");
    await waitFor(() => !page.dialog(), "the dialog to close");
    await page.seeBadge(id, "not_published");
    assert.equal(page.badge(page.ids.second).state, "published");
    assert.equal(page.document.activeElement.getAttribute("data-action"), "leftovers", "focus goes back to the check");

    // Checking again finds nothing and offers nothing to delete.
    page.mock.writes.length = 0;
    leftoversCard(page, id).click();
    await page.see(/Остатков нет: в облаке нет ни записи в каталоге, ни файлов звука этого занятия\. Удалять нечего/);
    assert.equal(page.document.getElementById("pubConfirm"), null);
    assert.equal(deleteButton(page), null);
    assert.deepEqual(page.mock.writes, []);
  });
});

test("the check on an episode that was never in the cloud is a harmless no-op, and it is offered only with a live sign-in for a real not published episode", async () => {
  await withApp(async (page) => {
    await waitFor(() => page.document.querySelector(`[data-episode="${page.ids.second}"]`), "the card");
    assert.equal(page.document.querySelector('[data-action="leftovers"]'), null, "not signed in: no check");
    await page.publishViaDialog(page.ids.real);
    await page.seeBadge(page.ids.real, "published");
    await page.seeBadge(page.ids.second, "not_published");
    page.document.getElementById("showTest").click();
    await page.seeBadge(page.ids.test, "not_publishable");
    assert.ok(leftoversCard(page, page.ids.second), "a real, not published episode can be checked");
    assert.equal(leftoversCard(page, page.ids.real), null, "a published one has «Удалить из облака» instead");
    assert.equal(leftoversCard(page, page.ids.test), null, "a test recording is never in the cloud");

    const cloudBefore = JSON.stringify([[...page.mock.episodes.entries()], [...page.mock.objects.keys()]]);
    const local = await localState(page);
    const signIns = page.passwordSignIns();
    page.mock.writes.length = 0;
    leftoversCard(page, page.ids.second).click();
    await page.see(/Остатков нет: в облаке нет ни записи в каталоге, ни файлов звука этого занятия\. Удалять нечего/);
    const text = page.dialogText();
    assert.match(text, /^Остатки в облаке/);
    assert.match(text, /Второе занятие/);
    assert.ok(text.includes(page.ids.second));
    assert.match(text, /Локальное занятие осталось на компьютере/);
    assert.equal(page.document.getElementById("pubConfirm"), null, "nothing to confirm");
    assert.equal(deleteButton(page), null, "and no delete button");
    assert.deepEqual(page.buttons(), ["Закрыть"]);
    assert.equal(page.passwordSignIns(), signIns, "no password asked");
    await page.clickButton("Закрыть");
    await waitFor(() => !page.dialog(), "the dialog to close");
    assert.deepEqual(page.mock.writes, [], "nothing was written or deleted");
    assert.equal(JSON.stringify([[...page.mock.episodes.entries()], [...page.mock.objects.keys()]]), cloudBefore);
    assert.equal(await localState(page), local);
    await page.seeBadge(page.ids.second, "not_published");
    assert.equal(page.badge(page.ids.real).state, "published");
  });
});
