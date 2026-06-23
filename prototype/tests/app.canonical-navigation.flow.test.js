"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// DOM/browser-flow navigation test for Task 4.
//
// Covers: generate -> canonical /episodes/{lessonId} URL -> reload.
//   * After a successful generation, the app routes to the saved lessonId and
//     pushes the canonical /episodes/{lessonId} history entry (wiring asserted
//     against the real source, since the full success render path is heavy).
//   * Reloading that canonical URL re-fetches the same episode by id (driven as
//     a real browser flow inside a minimal fake DOM).

function readAppSource() {
  return fs.readFileSync(path.join(__dirname, "..", "scripts", "app.js"), "utf8");
}

function buildFakeElement(tagName) {
  const handlers = Object.create(null);
  const attrs = Object.create(null);
  const classSet = new Set();

  const target = {
    tagName: String(tagName || "div").toUpperCase(),
    _handlers: handlers,
    id: "",
    value: "",
    textContent: "",
    innerHTML: "",
    className: "",
    src: "",
    href: "",
    hidden: false,
    disabled: false,
    checked: false,
    open: false,
    files: null,
    paused: true,
    children: [],
    childElementCount: 0,
    style: {},
    dataset: Object.create(null),
    classList: {
      add(...names) { names.forEach((name) => classSet.add(name)); },
      remove(...names) { names.forEach((name) => classSet.delete(name)); },
      toggle(name, force) {
        const shouldHave = typeof force === "boolean" ? force : !classSet.has(name);
        if (shouldHave) { classSet.add(name); } else { classSet.delete(name); }
        return shouldHave;
      },
      contains(name) { return classSet.has(name); }
    },
    addEventListener(type, handler) {
      (handlers[type] || (handlers[type] = [])).push(handler);
    },
    removeEventListener() {},
    appendChild(child) {
      this.children.push(child);
      this.childElementCount = this.children.length;
      return child;
    },
    append() {},
    prepend() {},
    insertBefore(node) { return node; },
    removeChild(child) { return child; },
    remove() {},
    replaceChildren() { this.children = []; this.childElementCount = 0; },
    setAttribute(name, val) { attrs[name] = String(val); },
    removeAttribute(name) { delete attrs[name]; },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    hasAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    matches() { return false; },
    contains() { return false; },
    focus() {},
    blur() {},
    click() {},
    scrollIntoView() {},
    getBoundingClientRect() {
      return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
    },
    cloneNode() { return buildFakeElement(this.tagName); },
    load() {},
    play() { return Promise.resolve(); },
    pause() {},
    setSelectionRange() {},
    insertAdjacentHTML() {}
  };

  return new Proxy(target, {
    get(obj, prop) {
      if (prop === "ownerDocument") {
        return globalThis.document;
      }
      if (prop in obj) {
        return obj[prop];
      }
      if (typeof prop === "symbol") {
        return undefined;
      }
      const noop = function () { return undefined; };
      noop.toString = () => "";
      noop.valueOf = () => "";
      return noop;
    }
  });
}

function installFakeDom(pathname) {
  const registry = new Map();
  const fetchedUrls = [];
  const pushedPaths = [];
  const replacedPaths = [];

  const fakeDocument = {
    getElementById(id) {
      if (!registry.has(id)) {
        const element = buildFakeElement("div");
        element.id = id;
        registry.set(id, element);
      }
      return registry.get(id);
    },
    createElement(tag) { return buildFakeElement(tag); },
    createElementNS() { return buildFakeElement("div"); },
    createDocumentFragment() { return buildFakeElement("fragment"); },
    createTextNode(textValue) { return { textContent: String(textValue) }; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    removeEventListener() {},
    documentElement: buildFakeElement("html"),
    body: buildFakeElement("body"),
    head: buildFakeElement("head"),
    readyState: "complete"
  };

  const fakeWindow = {
    document: fakeDocument,
    history: {
      state: null,
      pushState(stateValue, _title, path) { this.state = stateValue; pushedPaths.push(path); },
      replaceState(stateValue, _title, path) { this.state = stateValue; replacedPaths.push(path); }
    },
    location: { pathname: pathname || "/", href: "http://localhost" + (pathname || "/"), search: "" },
    localStorage: {
      _store: Object.create(null),
      getItem(key) {
        return Object.prototype.hasOwnProperty.call(this._store, key) ? this._store[key] : null;
      },
      setItem(key, val) { this._store[key] = String(val); },
      removeItem(key) { delete this._store[key]; }
    },
    matchMedia() {
      return { matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
    },
    addEventListener() {},
    removeEventListener() {},
    setInterval() { return 0; },
    clearInterval() {},
    setTimeout(fn) { return 0; },
    clearTimeout() {},
    requestAnimationFrame() { return 0; },
    cancelAnimationFrame() {},
    navigator: { userAgent: "node-test" }
  };
  fakeWindow.window = fakeWindow;

  globalThis.window = fakeWindow;
  globalThis.document = fakeDocument;
  globalThis.LessonViewModel = require("../scripts/lesson-view-model.js");
  globalThis.ShadowingSync = require("../scripts/sync.js");

  return { registry, fakeWindow, fetchedUrls, pushedPaths, replacedPaths };
}

function jsonResponse(payload) {
  return {
    ok: true,
    status: 200,
    body: null,
    headers: {
      get(name) {
        return String(name).toLowerCase() === "content-type" ? "application/json" : null;
      }
    },
    json: async () => payload,
    text: async () => JSON.stringify(payload)
  };
}

function nextTick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function loadFreshApp() {
  const appPath = require.resolve("../scripts/app.js");
  delete require.cache[appPath];
  require(appPath);
}

const CANONICAL_LESSON_ID = "lesson-canonical-001";

test("generation routes to the canonical /episodes/{lessonId} URL", () => {
  const source = readAppSource();

  // A successful generation routes to the episode view using the saved
  // lessonId returned in the normalized response.
  assert.match(
    source,
    /function openGeneratedEpisode\(normalizedResponse\) \{\s+const generatedLessonId = String\(normalizedResponse && normalizedResponse\.lessonId \|\| ""\)\.trim\(\) \|\| null;\s+state\.currentLoadedLibraryLessonId = generatedLessonId;\s+applyRoute\(\{\s+view: "episode",\s+episodeId: generatedLessonId\s+\}\);/m
  );
  assert.ok(source.includes("openGeneratedEpisode(normalizedResponse);"));

  // The episode route serializes to the canonical /episodes/{lessonId} path.
  assert.match(
    source,
    /if \(route\.view === "episode" && route\.episodeId\) \{\s+return "\/episodes\/" \+ encodeURIComponent\(route\.episodeId\);/m
  );

  // When the saved library ID resolves after the async refresh, history is
  // REPLACED with the canonical episode route (not merely mutated in state).
  assert.match(
    source,
    /if \(onEpisodeView && !alreadyCanonical\) \{\s+applyRoute\(\{ view: "episode", episodeId: resolvedLessonId \}, \{ historyMode: "replace" \}\);/m
  );
});

test("reloading the canonical /episodes/{lessonId} URL re-fetches that episode", async () => {
  const canonicalPath = "/episodes/" + CANONICAL_LESSON_ID;
  const harness = installFakeDom(canonicalPath);
  const { fakeWindow } = harness;

  const fetchedUrls = [];
  const fetchImpl = async function (url) {
    const requestUrl = String(url);
    fetchedUrls.push(requestUrl);
    if (requestUrl.startsWith("/api/runtime-modes")) {
      return jsonResponse({ status: "ok", plannerMode: "mock", isGenerationMock: true, isSpeechMock: true, speechProvider: "mock" });
    }
    if (requestUrl === "/api/library/lessons") {
      return jsonResponse({ status: "ok", lessons: [] });
    }
    if (requestUrl.startsWith("/api/library/lessons/")) {
      // Episode lookup during reload — respond with a benign error so we do not
      // exercise the heavy render path; the fetched URL is what we assert on.
      return jsonResponse({ status: "error" });
    }
    return jsonResponse({ status: "ok" });
  };
  globalThis.fetch = fetchImpl;
  fakeWindow.fetch = fetchImpl;

  loadFreshApp();
  await nextTick();
  await nextTick();
  await nextTick();

  assert.ok(
    fetchedUrls.includes("/api/library/lessons/" + CANONICAL_LESSON_ID),
    `expected reload to fetch the canonical episode, saw: ${JSON.stringify(fetchedUrls)}`
  );
});
