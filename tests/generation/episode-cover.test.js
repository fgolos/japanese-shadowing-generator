"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Cover = require("../../learning-app/scripts/episode-cover.js");
const ListenerCover = require("../../listener/js/episode-cover.js");

test("the same episode fields always produce the same local square cover on desktop and iPhone", () => {
  const episode = {
    id: "lesson-74",
    title: "Встретимся в выходные",
    goal: "dialogue",
    intent: "dialogue"
  };
  const desktop = Cover.dataUrl(episode);
  assert.equal(desktop, Cover.dataUrl(episode));
  assert.equal(desktop, ListenerCover.dataUrl(episode));
  assert.equal(Cover.sceneFor(episode), "park");
  assert.match(desktop, /^data:image\/svg\+xml;charset=utf-8,/);

  const svg = decodeURIComponent(desktop.split(",")[1]);
  assert.match(svg, /viewBox="0 0 480 480"/);
  assert.doesNotMatch(svg, /Встретимся|выходные/, "private episode text is never embedded in the illustration");
  assert.doesNotMatch(svg, /<script|<image\b|href=/i, "the image is fixed local vector artwork, not remote content");
});

test("a format supplies a consistent fallback scene when the title has no situation clue", () => {
  const grammar = { id: "lesson-grammar", title: "Японский", goal: "grammar" };
  assert.equal(Cover.sceneFor(grammar), "study");
  assert.equal(Cover.dataUrl(grammar), Cover.dataUrl({ ...grammar }));
  assert.notEqual(Cover.dataUrl(grammar), Cover.dataUrl({ ...grammar, id: "another-episode" }));
});

test("specific places outrank generic meeting words and speaking formats get conversation art", () => {
  const cases = [
    [{ title: "Готовим японский ужин", goal: "dialogue" }, "kitchen"],
    [{ title: "Встретимся на вокзале", goal: "dialogue" }, "station"],
    [{ title: "Разговор по телефону", goal: "dialogue" }, "phone"],
    [{ title: "Встретимся в кафе", goal: "dialogue" }, "cafe"],
    [{ title: "Встретимся", goal: "dialogue" }, "conversation"],
    [{ title: "Упражнение", goal: "dialogue" }, "conversation"],
    [{ title: "Японская практика", goal: "speak" }, "conversation"],
    [{ title: "Встретимся в выходные", goal: "dialogue" }, "park"],
    [{ title: "Японская грамматика", goal: "grammar" }, "study"]
  ];

  for (const [episode, expected] of cases) {
    assert.equal(Cover.sceneFor(episode), expected, episode.title);
  }
});
