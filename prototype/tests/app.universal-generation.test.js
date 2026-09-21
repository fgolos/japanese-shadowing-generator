"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  PRACTICE_FORMATS,
  buildUniversalEpisodeRequestPayload,
  isUniversalEpisodeRequestReady
} = require("../scripts/app.js");

function readAppSource() {
  return fs.readFileSync(path.join(__dirname, "..", "scripts", "app.js"), "utf8");
}

const VALID_IMAGE = {
  mimeType: "image/png",
  dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
};

test("universal builder produces the exact canonical text-only request shape", () => {
  const payload = buildUniversalEpisodeRequestPayload({
    text: "  Practice ～といい for hopes.  ",
    image: null,
    practiceFormat: PRACTICE_FORMATS.AUTO,
    practiceLength: "normal"
  });

  assert.deepEqual(payload, {
    input: {
      text: "Practice ～といい for hopes.",
      images: []
    },
    practiceFormat: "auto",
    practiceLength: "normal"
  });
});

test("frontend sends practiceLength instead of minute duration", () => {
  // The minute-duration selector has been retired. The universal request builder
  // now emits a content-volume practiceLength and never a targetDurationSec.
  for (const practiceLength of ["short", "normal", "long"]) {
    const payload = buildUniversalEpisodeRequestPayload({
      text: "study",
      image: null,
      practiceFormat: PRACTICE_FORMATS.AUTO,
      practiceLength
    });
    assert.equal(payload.practiceLength, practiceLength, `practiceLength ${practiceLength} is forwarded`);
    assert.equal("targetDurationSec" in payload, false, "no legacy minute-duration field is sent");
  }

  // The app source no longer references the retired duration selector or field.
  const source = readAppSource();
  assert.equal(source.includes("getSelectedDurationSecFromDom"), false, "retired duration DOM reader is gone");
  assert.equal(source.includes("durationSelect"), false, "retired duration selector reference is gone");
});

test("universal builder wraps a single image into a one-item images array", () => {
  const payload = buildUniversalEpisodeRequestPayload({
    text: "",
    image: VALID_IMAGE,
    practiceFormat: PRACTICE_FORMATS.TRANSFORMATION_DRILL,
    practiceLength: "long"
  });

  assert.equal(payload.input.text, "");
  assert.equal(Array.isArray(payload.input.images), true);
  assert.equal(payload.input.images.length, 1);
  assert.deepEqual(payload.input.images[0], {
    mimeType: "image/png",
    dataUrl: VALID_IMAGE.dataUrl
  });
  assert.equal(payload.practiceFormat, "transformation_drill");
  assert.equal(payload.practiceLength, "long");
});

test("universal builder forwards text and a single image together", () => {
  const payload = buildUniversalEpisodeRequestPayload({
    text: "買い物",
    image: VALID_IMAGE,
    practiceFormat: PRACTICE_FORMATS.VOCABULARY_DRILL,
    targetDurationSec: 180
  });

  assert.equal(payload.input.text, "買い物");
  assert.equal(payload.input.images.length, 1);
  assert.equal(payload.practiceFormat, "vocabulary_drill");
});

test("universal builder defaults the practice format to auto", () => {
  const payload = buildUniversalEpisodeRequestPayload({ text: "hello" });
  assert.equal(payload.practiceFormat, "auto");
});

test("universal builder never emits content-source, topic, or requestedPracticeFormat fields", () => {
  const payload = buildUniversalEpisodeRequestPayload({
    text: "free topic style request",
    image: VALID_IMAGE,
    practiceFormat: PRACTICE_FORMATS.DIALOGUE_PRACTICE,
    targetDurationSec: 300
  });

  const serialized = JSON.stringify(payload);
  assert.equal(serialized.includes("contentSource"), false);
  assert.equal(serialized.includes("requestedPracticeFormat"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "topic"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "contentSource"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payload.input, "image"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payload.input, "topic"), false);
});

test("universal builder forwards each explicit format unchanged with no client-side Auto resolution", () => {
  const formats = [
    PRACTICE_FORMATS.AUTO,
    PRACTICE_FORMATS.DIALOGUE_PRACTICE,
    PRACTICE_FORMATS.VOCABULARY_DRILL,
    PRACTICE_FORMATS.TRANSFORMATION_DRILL,
    PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL,
    PRACTICE_FORMATS.GUIDED_GRAMMAR_LESSON
  ];

  for (const format of formats) {
    const payload = buildUniversalEpisodeRequestPayload({
      text: "material",
      practiceFormat: format,
      targetDurationSec: 300
    });
    assert.equal(payload.practiceFormat, format);
  }
});

test("the guided grammar lesson is a selectable universal practice format", () => {
  assert.equal(PRACTICE_FORMATS.GUIDED_GRAMMAR_LESSON, "guided_grammar_lesson");

  const payload = buildUniversalEpisodeRequestPayload({
    text: "\u0440\u0430\u0437\u043d\u0438\u0446\u0430 \u043c\u0435\u0436\u0434\u0443 \u0447\u0430\u0441\u0442\u0438\u0446\u0430\u043c\u0438",
    practiceFormat: PRACTICE_FORMATS.GUIDED_GRAMMAR_LESSON,
    targetDurationSec: 420
  });

  assert.equal(payload.practiceFormat, "guided_grammar_lesson");
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "topic"), false);
});

test("readiness: empty text and no image is not ready", () => {
  assert.equal(isUniversalEpisodeRequestReady({ text: "   ", hasImage: false }), false);
  assert.equal(isUniversalEpisodeRequestReady({}), false);
});

test("readiness: text-only, image-only, and text+image are ready", () => {
  assert.equal(isUniversalEpisodeRequestReady({ text: "x", hasImage: false }), true);
  assert.equal(isUniversalEpisodeRequestReady({ text: "", hasImage: true }), true);
  assert.equal(isUniversalEpisodeRequestReady({ text: "x", hasImage: true }), true);
});

test("readiness: never ready while a generation is in progress", () => {
  assert.equal(isUniversalEpisodeRequestReady({ text: "x", hasImage: true, isGenerating: true }), false);
});

test("browser generation posts to the universal /api/generate-episode endpoint", () => {
  const source = readAppSource();
  assert.match(source, /fetch\("\/api\/generate-episode\?streamProgress=1"/);
  // The active generation flow must not target the legacy lesson endpoint.
  assert.equal(source.includes("fetch(\"/api/generate-lesson?streamProgress=1\""), false);
});

test("planned generation failures display sanitized validation diagnostics", () => {
  const source = readAppSource();
  assert.match(source, /payload\.diagnostics\.validationErrors/);
  assert.match(source, /plannedFailureDiagnostics/);
});

test("active generation flow uses the universal builder, not the legacy content-source builder", () => {
  const source = readAppSource();
  assert.match(source, /const requestPayload = buildUniversalEpisodeRequestPayload\(\{/);
  assert.equal(source.includes("const requestPayload = buildGenerationRequestPayload("), false);
});

test("progress labels include the six orchestration stages and the generation stages", () => {
  const source = readAppSource();
  for (const stage of [
    "input_validation",
    "planning",
    "plan_validation",
    "adaptation",
    "planned_input_validation",
    "execution"
  ]) {
    assert.ok(source.includes(stage + ":"), "expected orchestration stage label for " + stage);
  }
  assert.ok(source.includes("generating_script:"));
  assert.ok(source.includes("generating_audio:"));
});

test("runtime badge renders planner, generation, and speech combinations", () => {
  const source = readAppSource();
  assert.ok(source.includes("Mock planner"));
  assert.ok(source.includes("AI planner"));
  assert.ok(source.includes("Mock generation"));
  assert.ok(source.includes("Real generation"));
  assert.ok(source.includes("Mock speech"));
  assert.ok(source.includes("Azure speech"));
  // Badge must read only the runtime-modes endpoint.
  assert.match(source, /fetch\("\/api\/runtime-modes"\)/);
});

test("developer review surfaces selected practice format and planner mode from server metadata", () => {
  const source = readAppSource();
  assert.match(source, /appendReviewRow\("Planner mode", orchestrationReviewMeta\.plannerMode\)/);
  assert.match(source, /appendReviewRow\("Selected practice format", orchestrationReviewMeta\.selectedPracticeFormat\)/);
});
