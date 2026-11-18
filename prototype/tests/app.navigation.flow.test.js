const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  isLibraryLessonActive,
  isLibraryRowInteractiveTarget
} = require("../scripts/app.js");

function readAppSource() {
  const filePath = path.join(__dirname, "..", "scripts", "app.js");
  return fs.readFileSync(filePath, "utf8");
}

test("intent-level navigation functions are defined", () => {
  const source = readAppSource();

  assert.ok(source.includes("function openLibrary(options)"));
  assert.ok(source.includes("function openCreateEpisode(options)"));
  assert.ok(source.includes("async function openEpisodeById(lessonId, options)"));
  assert.ok(source.includes("function openGeneratedEpisode(normalizedResponse)"));
});

test("generation success path opens episode view via navigation intent", () => {
  const source = readAppSource();

  assert.ok(source.includes("openGeneratedEpisode(normalizedResponse);"));
});

test("generation refresh path remaps requestId to saved lessonId for active-row state", () => {
  const source = readAppSource();

  assert.ok(source.includes("async function refreshLibraryAfterGeneration(normalizedResponse)"));
  assert.ok(source.includes("const resolvedLessonId = resolveLibraryLessonIdForRequestId(state.libraryLessons, generatedRequestId);"));
  assert.ok(source.includes("state.currentLoadedLibraryLessonId = resolvedLessonId;"));
  assert.ok(source.includes("state.route.episodeId = resolvedLessonId;"));
  assert.ok(source.includes("refreshLibraryAfterGeneration(normalizedResponse).catch(() => null);"));
});

test("back/list buttons route to library via navigation intent", () => {
  const source = readAppSource();

  assert.ok(source.includes("dom.backToLibraryFromGenBtn.addEventListener(\"click\", function () {\n        openLibrary();"));
  assert.ok(source.includes("dom.backToLibraryFromPlayBtn.addEventListener(\"click\", function () {\n        openLibrary();"));
});

test("popstate restores route through applyRoute without history push", () => {
  const source = readAppSource();
  const popstateMatch = source.match(/globalScope\.addEventListener\("popstate", function \(event\) \{([\s\S]*?)\n    \}\);/m);

  assert.ok(popstateMatch, "expected popstate handler to exist");
  const popstateBlock = popstateMatch[1];

  assert.match(
    popstateBlock,
    /applyRoute\(normalized, \{ skipHistoryPush: true \}\);/m
  );
  assert.ok(!/viewManager\.setCurrentView\(/.test(popstateBlock));
});

test("initialize preserves /create route during startup without opening library first", () => {
  const source = readAppSource();

  assert.match(
    source,
    /const initialRoute = pathToRoute\(globalScope\.location \? globalScope\.location\.pathname : "\/"\);[\s\S]*applyRoute\(initialRoute, \{ skipHistoryPush: true \}\);[\s\S]*await applyMode\(\{ skipViewSwitch: true \}\);/m
  );
});

test("universal text input updates the generate button state on input", () => {
  const source = readAppSource();

  assert.match(
    source,
    /dom\.universalTextInput\.addEventListener\("input", function \(\) \{\s+updateGenerateButtonState\(\);\s+\}\);/m
  );
  // The universal multi-line textarea must NOT submit on Enter.
  assert.equal(source.includes("dom.topicInput.addEventListener(\"keydown\""), false);
});

test("new action resets loaded playback state before opening create view", () => {
  const source = readAppSource();

  // "New" first leaves reuse-inputs mode (unless a generation is in flight), then
  // resets loaded playback state before routing to the create view.
  assert.match(
    source,
    /function openCreateEpisode\(options\) \{\s+(?:\/\/[^\n]*\s+)*if \(!state\.isGenerating\) \{\s+endReuseInputsMode\(\);\s+\}\s+const nextTopic = resolveCreateEpisodeTopic\(options\);\s+resetLoadedLessonState\(\);\s+state\.enteredTopic = nextTopic;\s+if \(dom\.universalTextInput && nextTopic\) \{\s+dom\.universalTextInput\.value = nextTopic;\s+\}\s+applyRoute\(\{\s+view: "create"/m
  );
});

test("play view New action carries the viewed episode topic into create view", () => {
  const source = readAppSource();

  assert.match(
    source,
    /dom\.playNewBtn\.addEventListener\("click", function \(\) \{\s+const currentEpisodeTopic = state\.lesson \? resolveLibraryLessonRequestedTopic\(state\.lesson\) : state\.enteredTopic;\s+openCreateEpisode\(\{ topic: currentEpisodeTopic \}\);/m
  );
});

test("library topic link keeps real href and intercepts only plain left-clicks for SPA episode navigation", () => {
  const source = readAppSource();

  assert.match(
    source,
    /topicLink\.href = routeToPath\(\{\s+view: "episode",\s+episodeId: lessonId\s+\}\);/m
  );
  assert.match(
    source,
    /topicLink\.addEventListener\("click", async function \(event\) \{\s+if \(event\.defaultPrevented\) \{\s+return;\s+\}\s+if \(event\.button !== 0 \|\| event\.metaKey \|\| event\.ctrlKey \|\| event\.shiftKey \|\| event\.altKey\) \{\s+return;\s+\}\s+const target = String\(topicLink\.getAttribute\("target"\) \|\| ""\)\.trim\(\)\.toLowerCase\(\);\s+if \(target && target !== "_self"\) \{\s+return;\s+\}\s+event\.preventDefault\(\);\s+await openEpisodeById\(lessonId\);\s+\}\);/m
  );
});

test("active library row helper tracks currentLoadedLibraryLessonId", () => {
  assert.equal(isLibraryLessonActive("lesson-1", "lesson-1"), true);
  assert.equal(isLibraryLessonActive("lesson-1", "lesson-2"), false);
  assert.equal(isLibraryLessonActive(null, "lesson-2"), false);
});

test("library row interactive guard includes links", () => {
  const anchorLikeTarget = {
    closest(selector) {
      return selector === "input, button, label, select, a" ? {} : null;
    }
  };

  const plainTarget = {
    closest() {
      return null;
    }
  };

  assert.equal(isLibraryRowInteractiveTarget(anchorLikeTarget), true);
  assert.equal(isLibraryRowInteractiveTarget(plainTarget), false);
  assert.equal(isLibraryRowInteractiveTarget(null), false);
});
