const test = require("node:test");
const assert = require("node:assert/strict");

const { deriveSectionLabel, buildLessonRenderModel } = require("../../learning-app/scripts/lesson-view-model.js");

test("UI section-label mapping derives labels from type", () => {
  assert.equal(deriveSectionLabel("introduction"), "Introduction");
  assert.equal(deriveSectionLabel("natural_speed"), "Natural Speed");
});

test("playback-ready episode render model disables audio attachment", () => {
  const lesson = {
    title: "x",
    topic: "y",
    sections: [{ id: "a", type: "introduction", segments: [] }]
  };
  const model = buildLessonRenderModel(lesson, { generated: true });
  assert.equal(model.audioEnabled, false);
  assert.equal(model.audioNotice, "Звук приложен к занятиям, готовым к воспроизведению.");
});
