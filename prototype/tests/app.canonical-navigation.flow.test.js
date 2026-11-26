"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Navigation contract for the retired episode route and the unified player.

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

test("generation and table links hand episodes to the unified Learning App player", () => {
  const source = readAppSource();

  assert.match(
    source,
    /function openGeneratedEpisode\(normalizedResponse\) \{\s+const generatedLessonId = String\(normalizedResponse && normalizedResponse\.lessonId \|\| ""\)\.trim\(\) \|\| null;\s+if \(!generatedLessonId\) \{\s+return false;\s+\}\s+globalScope\.location\.assign\(buildLearningPlayerUrl\(generatedLessonId, 0\)\);/m
  );
  assert.match(source, /openGeneratedEpisode\(normalizedResponse\)/);

  assert.match(source, /topicLink\.href = buildLearningPlayerUrl\(lessonId, 0\);/);
  assert.equal(require("../scripts/app.js").buildLearningPlayerUrl(CANONICAL_LESSON_ID, 0), `/?play=${CANONICAL_LESSON_ID}&mode=text#/player`);
  const legacyShell = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.doesNotMatch(legacyShell, /id="(?:playView|lessonAudio|transcriptList)"/);
});

test("the legacy pathname is not routed or fetched by the generator page", () => {
  const source = readAppSource();
  const routeParser = source.match(/function pathToRoute\(pathname\) \{([\s\S]*?)\n  \}/)[1];
  assert.match(routeParser, /return \{ view: "library", episodeId: null \};/);
  assert.doesNotMatch(routeParser, /episodes/);
});
