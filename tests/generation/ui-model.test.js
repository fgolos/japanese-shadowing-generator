const test = require("node:test");
const assert = require("node:assert/strict");

const { deriveSectionLabel, buildLessonRenderModel } = require("../../prototype/scripts/lesson-view-model.js");

test("UI section-label mapping derives labels from type", () => {
  assert.equal(deriveSectionLabel("introduction"), "Introduction");
  assert.equal(deriveSectionLabel("natural_speed"), "Natural speed");
});

test("generated lesson render model disables audio attachment", () => {
  const lesson = {
    title: "x",
    topic: "y",
    sections: [{ id: "a", type: "introduction", segments: [] }]
  };
  const model = buildLessonRenderModel(lesson, { generated: true });
  assert.equal(model.audioEnabled, false);
  assert.ok(model.audioNotice.includes("Milestone 3"));
});
