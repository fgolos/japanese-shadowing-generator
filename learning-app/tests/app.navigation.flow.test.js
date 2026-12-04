"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const appDirectory = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(appDirectory, file), "utf8");

test("saved-input reuse resolves a lesson from the canonical list before loading its source inputs", () => {
  const source = read("scripts/app.js");

  assert.match(source, /episodeQuery\.get\("reuseFrom"\)/);
  assert.match(source, /await reuseInputsFromLibraryLesson\(reuseInputsOnOpen, reuseRequest\);/);
  assert.match(source, /fetch\("\/api\/library\/episodes"\)/);
  assert.match(source, /episodes\.find\(function \(entry\) \{\s+return String\(entry && entry\.id \|\| ""\)\.trim\(\) === normalizedLessonId;/);
  assert.match(
    source,
    /fetch\("\/api\/library\/lessons\/" \+ encodeURIComponent\(normalizedLessonId\) \+ "\/source-inputs"\s*\+ \(revision \? "\?rev=" \+ encodeURIComponent\(revision\) : ""\)\s*\+ \(request\?\.switchId \? "&switchId=" \+ encodeURIComponent\(request\.switchId\) : ""\)\)/
  );
});

test("generator return and recovery links point to the canonical My lessons section", () => {
  const html = read("index.html");

  assert.match(html, /id="backToLessonsLink"[^>]*href="\/app\/#\/lessons"[^>]*>Мои занятия</);
  assert.match(html, /id="checkLessonsLink"[^>]*href="\/app\/#\/lessons"[^>]*>Открыть «Мои занятия»/);
  assert.doesNotMatch(html, /backToLibraryFromGenBtn|libraryView|Таблица занятий/);
});

test("the generator keeps its create route during startup", () => {
  const source = read("scripts/app.js");

  assert.match(
    source,
    /const initialRoute = pathToRoute\(globalScope\.location \? globalScope\.location\.pathname : "\/"\) \|\| \{ view: "create" \};[\s\S]*applyRoute\(initialRoute, \{ skipHistoryPush: true \}\);[\s\S]*await applyMode\(\{ skipViewSwitch: true \}\);/m
  );
});
