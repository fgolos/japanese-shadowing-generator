const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { validatePedagogicalStructure } = require("../../server/generation/validators/pedagogicalValidator");
const { WARNING_CODES, ERROR_CODES } = require("../../server/generation/constants");

function loadFixture(name) {
  const p = path.join(__dirname, "..", "..", "server", "fixtures", name);
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

test("introduction is limited to 1-2 segments", () => {
  const lesson = loadFixture("mock-pedagogical-coherent.json");
  lesson.sections.find((s) => s.type === "introduction").segments.push({
    id: "pc_extra_intro",
    text: "追加の文です。",
    chunkType: "sentence",
    repeatCount: 1,
    pauseAfterMs: 500,
    synthesisSpeed: 1,
    practiceMode: "listen"
  });

  const result = validatePedagogicalStructure(lesson);
  assert.equal(result.valid, false);
  assert.ok(result.errorCodes.includes(ERROR_CODES.INTRO_SEGMENT_COUNT_INVALID));
});

test("natural_speed is limited to 2-4 segments", () => {
  const lesson = loadFixture("mock-pedagogical-coherent.json");
  lesson.sections.find((s) => s.type === "natural_speed").segments = [
    lesson.sections.find((s) => s.type === "natural_speed").segments[0]
  ];

  const result = validatePedagogicalStructure(lesson);
  assert.equal(result.valid, false);
  assert.ok(result.errorCodes.includes(ERROR_CODES.NATURAL_SPEED_SEGMENT_COUNT_INVALID));
});

test("spoken text with textbook notation emits warning", () => {
  const lesson = loadFixture("mock-pedagogical-coherent.json");
  lesson.sections.find((s) => s.type === "short_practice").segments[0].text = "今日は～たり～たりするを練習します。";

  const result = validatePedagogicalStructure(lesson);
  assert.ok(result.warningCodes.includes(WARNING_CODES.SPOKEN_GRAMMAR_NOTATION));
});

test("repeat_after mostly reuses earlier content in coherent fixture", () => {
  const lesson = loadFixture("mock-pedagogical-coherent.json");
  const result = validatePedagogicalStructure(lesson);
  assert.equal(result.valid, true);
  assert.equal(result.experimentalWarningCodes.includes(WARNING_CODES.TOO_MUCH_NEW_CONTENT_IN_REPEAT_AFTER), false);
});

test("natural_speed mostly reuses lesson vocabulary in coherent fixture", () => {
  const lesson = loadFixture("mock-pedagogical-coherent.json");
  const result = validatePedagogicalStructure(lesson);
  assert.equal(result.valid, true);
  assert.equal(result.experimentalWarningCodes.includes(WARNING_CODES.TOO_MUCH_NEW_CONTENT_IN_NATURAL_SPEED), false);
});

test("coherent fixture passes objective pedagogical structure", () => {
  const lesson = loadFixture("mock-pedagogical-coherent.json");
  const result = validatePedagogicalStructure(lesson);
  assert.equal(result.valid, true);
  assert.equal(result.errorCodes.length, 0);
});

test("weak fixture produces pedagogical warnings", () => {
  const lesson = loadFixture("mock-pedagogical-weak.json");
  const result = validatePedagogicalStructure(lesson);

  assert.equal(result.valid, true);
  assert.ok(result.experimentalWarningCodes.includes(WARNING_CODES.WEAK_SECTION_PROGRESSION));
  assert.ok(result.experimentalWarningCodes.includes(WARNING_CODES.TOO_MUCH_NEW_CONTENT_IN_REPEAT_AFTER));
  assert.ok(result.experimentalWarningCodes.includes(WARNING_CODES.TOO_MUCH_NEW_CONTENT_IN_NATURAL_SPEED));
  assert.ok(result.warningCodes.includes(WARNING_CODES.SPOKEN_GRAMMAR_NOTATION));
});
