"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

// DOM/browser-flow test for the universal generation path.
//
// This test drives the real Learning App UI flow inside a minimal fake DOM:
//   1. Open the Generate (create) view.
//   2. Ingest a single valid image via the image input change handler.
//   3. Leave the universal textarea empty.
//   4. Click Generate, intercepting fetch.
// It asserts the POSTed request keeps input.text === "" (image-only stays
// image-only, with no synthetic topic) and input.images.length === 1.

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
      // Unknown property: a no-op function that coerces to an empty scalar, so
      // unexpected reads (`Number(el.x)`, `String(el.x || "")`) and unexpected
      // method calls both stay safe.
      const noop = function () { return undefined; };
      noop.toString = () => "";
      noop.valueOf = () => "";
      return noop;
    }
  });
}

function installFakeDom() {
  const registry = new Map();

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
      pushState(stateValue) { this.state = stateValue; },
      replaceState(stateValue) { this.state = stateValue; }
    },
    location: { pathname: "/", href: "http://localhost/", search: "" },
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
  globalThis.FileReader = class {
    readAsDataURL() {
      this.result = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
      if (typeof this.onload === "function") {
        Promise.resolve().then(() => this.onload());
      }
    }
  };

  // The view model and sync helpers are normally provided as browser globals.
  globalThis.LessonViewModel = require("../scripts/lesson-view-model.js");
  globalThis.ShadowingSync = require("../scripts/sync.js");

  return { registry, fakeWindow, fakeDocument };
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

test("clicking Generate with an image and empty text posts an image-only request", async () => {
  const { registry, fakeWindow } = installFakeDom();

  const captured = { generateBody: null };
  const fetchImpl = async function (url, options) {
    const requestUrl = String(url);
    if (requestUrl.startsWith("/api/generate-episode")) {
      captured.generateBody = JSON.parse(options.body);
      return jsonResponse({ status: "error", userMessage: "halted in test", errorCodes: [] });
    }
    if (requestUrl.startsWith("/api/runtime-modes")) {
      return jsonResponse({ status: "ok", plannerMode: "mock", isGenerationMock: true, isSpeechMock: true, speechProvider: "mock" });
    }
    if (requestUrl.startsWith("/api/library/lessons")) {
      return jsonResponse({ status: "ok", lessons: [] });
    }
    return jsonResponse({ status: "ok" });
  };
  globalThis.fetch = fetchImpl;
  fakeWindow.fetch = fetchImpl;

  // Require a fresh copy so the IIFE runs against the fake DOM and wires events.
  const appPath = require.resolve("../scripts/app.js");
  delete require.cache[appPath];
  require(appPath);

  // Let initialize() settle (runtime-modes + library fetches resolve).
  await nextTick();
  await nextTick();

  const dispatch = (id, type) => {
    const element = registry.get(id);
    assert.ok(element, `expected element #${id} to be registered`);
    const handlers = element._handlers[type] || [];
    assert.ok(handlers.length > 0, `expected a ${type} handler on #${id}`);
    return handlers[0].call(element, { preventDefault() {}, clipboardData: null });
  };

  // 1. Open the Generate (create) view so image ingestion is allowed.
  dispatch("generateNewBtn", "click");
  await nextTick();

  // 2. Provide one valid image through the file input change handler.
  registry.get("universalImageInput").files = [{ type: "image/png", size: 2048, name: "textbook.png" }];
  await dispatch("universalImageInput", "change");
  await nextTick();

  // 3. Leave the universal textarea empty.
  assert.equal(String(registry.get("universalTextInput").value || ""), "");

  // 4. Click Generate.
  await dispatch("generateBtn", "click");
  await nextTick();

  assert.ok(captured.generateBody, "expected a request body to be captured");
  assert.equal(captured.generateBody.input.text, "");
  assert.equal(Array.isArray(captured.generateBody.input.images), true);
  assert.equal(captured.generateBody.input.images.length, 1);
});

test("a retryable generation failure retries the same request and respects a terminal failure", async () => {
  const { registry, fakeWindow } = installFakeDom();
  let resolveFirstRequest;
  const requestBodies = [];
  const failure = {
    status: "error",
    retryable: true,
    errorCodes: ["SPEECH_SYNTHESIS_FAILED"],
    orchestrationStage: "generating_audio",
    errorMessage: "upstream speech provider detail",
    diagnostics: { validationErrors: ["technical validation detail"] },
    generationLog: [
      { stage: "planning" },
      { stage: "generating_audio" }
    ]
  };
  const fetchImpl = async function (url, options) {
    const requestUrl = String(url);
    if (requestUrl.startsWith("/api/generate-episode")) {
      requestBodies.push(JSON.parse(options.body));
      if (requestBodies.length === 1) {
        return new Promise((resolve) => { resolveFirstRequest = resolve; });
      }
      return jsonResponse({ ...failure, retryable: false });
    }
    if (requestUrl.startsWith("/api/runtime-modes")) {
      return jsonResponse({ status: "ok", plannerMode: "mock", isGenerationMock: true, isSpeechMock: true, speechProvider: "mock" });
    }
    if (requestUrl.startsWith("/api/library/lessons")) {
      return jsonResponse({ status: "ok", lessons: [] });
    }
    return jsonResponse({ status: "ok" });
  };
  globalThis.fetch = fetchImpl;
  fakeWindow.fetch = fetchImpl;

  const appPath = require.resolve("../scripts/app.js");
  delete require.cache[appPath];
  require(appPath);
  await nextTick();
  await nextTick();

  const dispatch = (id, type) => {
    const element = registry.get(id);
    assert.ok(element, `expected element #${id} to be registered`);
    const handlers = element._handlers[type] || [];
    assert.ok(handlers.length > 0, `expected a ${type} handler on #${id}`);
    return handlers[0].call(element, { preventDefault() {}, clipboardData: null });
  };

  dispatch("generateNewBtn", "click");
  await nextTick();
  registry.get("universalTextInput").value = "Мой запрос";
  const firstGeneration = dispatch("generateBtn", "click");
  await nextTick();

  assert.equal(requestBodies.length, 1);
  assert.equal(registry.get("progressPanel").hidden, false);
  assert.equal(registry.get("progressPhaseLabel").textContent, "Проверяю запрос");
  assert.equal(registry.get("progressDetails").open, false);
  assert.equal(registry.get("generationRequestFields").disabled, true);

  dispatch("generateBtn", "click");
  dispatch("backToLibraryFromGenBtn", "click");
  assert.equal(requestBodies.length, 1, "repeated create clicks do not start a second request");
  assert.equal(registry.get("generationNavigationNotice").hidden, false);

  resolveFirstRequest(jsonResponse(failure));
  await firstGeneration;

  assert.equal(registry.get("progressPanel").hidden, true);
  assert.equal(registry.get("generationRequestFields").disabled, false);
  assert.equal(registry.get("universalTextInput").value, "Мой запрос");
  assert.equal(registry.get("retryGenerateBtn").hidden, false);
  assert.equal(registry.get("errorDetails").hidden, false);
  assert.equal(registry.get("errorDetails").open, false);
  assert.ok(registry.get("errorList").children.some((item) => item.textContent.includes("Не удалось озвучить занятие")));
  assert.ok(registry.get("errorList").children.some((item) => item.textContent.includes("Готовлю озвучку")));
  const technicalText = registry.get("errorDetailsList").children.map((item) => item.textContent).join(" ");
  assert.match(technicalText, /SPEECH_SYNTHESIS_FAILED/);
  assert.match(technicalText, /technical validation detail/);
  assert.match(technicalText, /upstream speech provider detail/);

  registry.get("practiceFormatSelect").value = "own_text_memorization";
  await dispatch("practiceFormatSelect", "change");
  await dispatch("retryGenerateBtn", "click");
  assert.equal(requestBodies.length, 1, "a stale retry in preview mode makes no additional generation request");

  registry.get("practiceFormatSelect").value = "progressive_sentence_drill";
  await dispatch("practiceFormatSelect", "change");
  await dispatch("retryGenerateBtn", "click");
  assert.equal(requestBodies.length, 2);
  assert.deepEqual(requestBodies[1], requestBodies[0]);
  assert.equal(registry.get("retryGenerateBtn").hidden, true);
});

test("an interrupted progress stream cannot be blindly retried", async () => {
  const { registry, fakeWindow } = installFakeDom();
  const requestBodies = [];
  let libraryRequestCount = 0;
  const fetchImpl = async function (url, options) {
    const requestUrl = String(url);
    if (requestUrl.startsWith("/api/generate-episode")) {
      requestBodies.push(JSON.parse(options.body));
      return {
        body: {
          getReader() {
            let readCount = 0;
            return {
              async read() {
                if (readCount++ === 0) {
                  return {
                    done: false,
                    value: new TextEncoder().encode(JSON.stringify({ type: "milestone", stage: "saving_artifacts" }) + "\n")
                  };
                }
                throw new Error("connection lost before final result");
              }
            };
          }
        },
        headers: {
          get(name) {
            return String(name).toLowerCase() === "content-type" ? "application/x-ndjson" : null;
          }
        }
      };
    }
    if (requestUrl.startsWith("/api/runtime-modes")) {
      return jsonResponse({ status: "ok", plannerMode: "mock", isGenerationMock: true, isSpeechMock: true, speechProvider: "mock" });
    }
    if (requestUrl.startsWith("/api/library/lessons")) {
      libraryRequestCount += 1;
      return jsonResponse({ status: "ok", lessons: [] });
    }
    return jsonResponse({ status: "ok" });
  };
  globalThis.fetch = fetchImpl;
  fakeWindow.fetch = fetchImpl;

  const appPath = require.resolve("../scripts/app.js");
  delete require.cache[appPath];
  require(appPath);
  await nextTick();
  await nextTick();

  const dispatch = (id, type) => {
    const element = registry.get(id);
    assert.ok(element, `expected element #${id} to be registered`);
    const handlers = element._handlers[type] || [];
    assert.ok(handlers.length > 0, `expected a ${type} handler on #${id}`);
    return handlers[0].call(element, { preventDefault() {}, clipboardData: null });
  };

  dispatch("generateNewBtn", "click");
  await nextTick();
  registry.get("universalTextInput").value = "Мой запрос";
  await dispatch("generateBtn", "click");

  assert.equal(requestBodies.length, 1);
  assert.equal(registry.get("retryGenerateBtn").hidden, true);
  assert.equal(registry.get("checkLibraryBtn").hidden, false);
  assert.ok(registry.get("errorList").children.some((item) => item.textContent.includes("Проверьте таблицу занятий")));
  const technicalText = registry.get("errorDetailsList").children.map((item) => item.textContent).join(" ");
  assert.match(technicalText, /saving_artifacts/);

  const previousLibraryRequestCount = libraryRequestCount;
  await dispatch("checkLibraryBtn", "click");
  assert.equal(registry.get("generateView").hidden, true);
  assert.equal(registry.get("libraryView").hidden, false);
  assert.equal(libraryRequestCount, previousLibraryRequestCount + 1, "checking the library reloads saved lessons");
  assert.equal(requestBodies.length, 1, "checking the library does not submit another generation request");
});

test("a successful but incomplete response does not offer a duplicate-producing retry", async () => {
  const { registry, fakeWindow } = installFakeDom();
  const fetchImpl = async function (url) {
    const requestUrl = String(url);
    if (requestUrl.startsWith("/api/generate-episode")) {
      return jsonResponse({ status: "ok" });
    }
    if (requestUrl.startsWith("/api/runtime-modes")) {
      return jsonResponse({ status: "ok", plannerMode: "mock", isGenerationMock: true, isSpeechMock: true, speechProvider: "mock" });
    }
    if (requestUrl.startsWith("/api/library/lessons")) {
      return jsonResponse({ status: "ok", lessons: [] });
    }
    return jsonResponse({ status: "ok" });
  };
  globalThis.fetch = fetchImpl;
  fakeWindow.fetch = fetchImpl;

  const appPath = require.resolve("../scripts/app.js");
  delete require.cache[appPath];
  require(appPath);
  await nextTick();
  await nextTick();

  const dispatch = (id, type) => {
    const element = registry.get(id);
    assert.ok(element, `expected element #${id} to be registered`);
    const handlers = element._handlers[type] || [];
    assert.ok(handlers.length > 0, `expected a ${type} handler on #${id}`);
    return handlers[0].call(element, { preventDefault() {}, clipboardData: null });
  };

  dispatch("generateNewBtn", "click");
  await nextTick();
  registry.get("universalTextInput").value = "Мой запрос";
  await dispatch("generateBtn", "click");

  assert.equal(registry.get("retryGenerateBtn").hidden, true);
  assert.ok(registry.get("errorList").children.some((item) => item.textContent.includes("Проверьте таблицу занятий")));
  assert.equal(registry.get("generationRequestFields").disabled, false);
});
