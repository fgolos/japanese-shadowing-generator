const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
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
  assert.ok(source.includes("function openGeneratedEpisode(normalizedResponse)"));
});

test("generation success path hands the saved episode to the unified player", () => {
  const source = readAppSource();

  assert.ok(source.includes("if (!openGeneratedEpisode(normalizedResponse)) {"));
  assert.match(
    source,
    /function openGeneratedEpisode\(normalizedResponse\) \{\s+const generatedLessonId = String\(normalizedResponse && normalizedResponse\.lessonId \|\| ""\)\.trim\(\) \|\| null;\s+if \(!generatedLessonId\) \{\s+return false;\s+\}\s+globalScope\.location\.assign\(buildLearningPlayerUrl\(generatedLessonId, 0\)\);/m
  );
});

test("saved-input reuse handoff still fetches inputs by the requested library lesson id", () => {
  const source = readAppSource();

  assert.match(source, /episodeQuery\.get\("reuseFrom"\)/);
  assert.match(source, /await reuseInputsFromLibraryLesson\(reuseInputsOnOpen, reuseRequest\);/);
  assert.match(
    source,
    /fetch\("\/api\/library\/lessons\/" \+ encodeURIComponent\(normalizedLessonId\) \+ "\/source-inputs"\s*\+ \(revision \? "\?rev=" \+ encodeURIComponent\(revision\) : ""\)\s*\+ \(request\?\.switchId \? "&switchId=" \+ encodeURIComponent\(request\.switchId\) : ""\)\)/
  );
});

test("library topic links hand off to the unified player without intercepting browser navigation", () => {
  const source = readAppSource();

  assert.match(source, /topicLink\.href = buildLearningPlayerUrl\(lessonId, 0\);/m);
  assert.match(source, /topicLink\.setAttribute\("aria-label", "Открыть занятие " \+ displayName\);/m);
});

test("the active create Back button routes to library via navigation intent", () => {
  const source = readAppSource();

  assert.ok(source.includes("dom.backToLibraryFromGenBtn.addEventListener(\"click\", function () {\n        openLibrary();"));
  assert.doesNotMatch(source, /backToLibraryFromPlayBtn|playNewBtn/);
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
    /dom\.universalTextInput\.addEventListener\("input", function \(\) \{\s+const text = String\(dom\.universalTextInput\.value \|\| ""\);[\s\S]*?updateGenerateButtonState\(\);\s+\}\);/m
  );
  // The universal multi-line textarea must NOT submit on Enter.
  assert.equal(source.includes("dom.topicInput.addEventListener(\"keydown\""), false);
});

test("new action leaves the retired player flow and opens the create view", () => {
  const source = readAppSource();

  // "New" first leaves reuse-inputs mode (unless a generation is in flight),
  // then routes to the create view without restoring legacy player state.
  assert.match(
    source,
    /function openCreateEpisode\(options\) \{\s+state\.pendingReuseRequest = null;\s+(?:\/\/[^\n]*\s+)*if \(!state\.isGenerating\) \{\s+endReuseInputsMode\(\);\s+\}\s+const nextTopic = resolveCreateEpisodeTopic\(options\);\s+state\.enteredTopic = nextTopic;\s+if \(dom\.universalTextInput && nextTopic\) \{\s+dom\.universalTextInput\.value = nextTopic;\s+\}\s+applyRoute\(\{\s+view: "create"/m
  );
  assert.doesNotMatch(source, /resetLoadedLessonState|currentLoadedLibraryLessonId/);
});

test("the retired play view New action is absent", () => {
  const source = readAppSource();

  assert.doesNotMatch(source, /dom\.playNewBtn|backToLibraryFromPlayBtn/);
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
