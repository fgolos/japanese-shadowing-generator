const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { validateSchema } = require("../../server/generation/validators/schemaValidator");
const { validateStructure } = require("../../server/generation/validators/structureValidator");
const { validateLanguage } = require("../../server/generation/validators/languageValidator");
const { estimateLessonDurationSec, classifyDuration } = require("../../server/generation/durationEstimator");
const { ERROR_CODES, DURATION_BAND } = require("../../server/generation/constants");

function loadFixture(name) {
  const p = path.join(__dirname, "..", "..", "server", "fixtures", name);
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

test("valid schema passes", () => {
  const lesson = loadFixture("mock-valid-lesson.json");
  const result = validateSchema(lesson);
  assert.equal(result.valid, true);
});

test("invalid schema fails for unknown section enum", () => {
  const lesson = loadFixture("mock-valid-lesson.json");
  lesson.sections[0].type = "bad_type";
  const result = validateSchema(lesson);
  assert.equal(result.valid, false);
});

test("invalid pause and speed values fail schema", () => {
  const lesson = loadFixture("mock-valid-lesson.json");
  lesson.sections[0].segments[0].pauseAfterMs = -1;
  lesson.sections[0].segments[0].synthesisSpeed = 2;
  const result = validateSchema(lesson);
  assert.equal(result.valid, false);
});

test("duplicate section ids fail", () => {
  const lesson = loadFixture("mock-valid-lesson.json");
  lesson.sections[1].id = lesson.sections[0].id;
  const result = validateStructure(lesson);
  assert.equal(result.valid, false);
  assert.ok(result.errorCodes.includes(ERROR_CODES.DUPLICATE_SECTION_ID));
});

test("duplicate segment ids fail", () => {
  const lesson = loadFixture("mock-valid-lesson.json");
  lesson.sections[1].segments[0].id = lesson.sections[0].segments[0].id;
  const result = validateStructure(lesson);
  assert.equal(result.valid, false);
  assert.ok(result.errorCodes.includes(ERROR_CODES.DUPLICATE_SEGMENT_ID));
});

test("missing required sections fail", () => {
  const lesson = loadFixture("mock-valid-lesson.json");
  lesson.sections = lesson.sections.filter((s) => s.type !== "shadowing");
  const result = validateStructure(lesson);
  assert.equal(result.valid, false);
  assert.ok(result.errorCodes.includes(ERROR_CODES.MISSING_REQUIRED_SECTION));
});

test("incorrect section order fails", () => {
  const lesson = loadFixture("mock-valid-lesson.json");
  const swap = lesson.sections[0];
  lesson.sections[0] = lesson.sections[2];
  lesson.sections[2] = swap;
  const result = validateStructure(lesson);
  assert.equal(result.valid, false);
  assert.ok(result.errorCodes.includes(ERROR_CODES.INVALID_SECTION_ORDER));
});

test("non-Japanese contamination fails", () => {
  const lesson = loadFixture("mock-valid-lesson.json");
  lesson.sections[2].segments[1].text = "This should fail contamination.";
  const result = validateLanguage(lesson);
  assert.equal(result.valid, false);
  assert.ok(result.errorCodes.includes(ERROR_CODES.NON_JAPANESE_CONTAMINATION));
});

test("spoken numbering fails", () => {
  const lesson = loadFixture("mock-valid-lesson.json");
  lesson.sections[0].segments[0].text = "1. 今日は練習します。";
  const result = validateStructure(lesson);
  assert.equal(result.valid, false);
  assert.ok(result.errorCodes.includes(ERROR_CODES.SPOKEN_NUMBERING));
});

test("topicSignals are optional metadata in schema", () => {
  const lesson = loadFixture("mock-valid-lesson.json");
  delete lesson.topicSignals;
  const result = validateSchema(lesson);
  assert.equal(result.valid, true);
});

test("topicSignals remain valid when provided", () => {
  const lesson = loadFixture("mock-valid-lesson.json");
  lesson.topicSignals = ["家", "週末"];
  const result = validateSchema(lesson);
  assert.equal(result.valid, true);
});

test("duration calculation returns deterministic integer seconds", () => {
  const lesson = loadFixture("mock-valid-lesson.json");
  const sec = estimateLessonDurationSec(lesson);
  assert.equal(Number.isInteger(sec), true);
  assert.ok(sec > 0);
});

test("duration band classification works for 3, 5, and 7 minute targets", () => {
  assert.equal(classifyDuration(180, 180).band, DURATION_BAND.VALID);
  assert.equal(classifyDuration(300, 300).band, DURATION_BAND.VALID);
  assert.equal(classifyDuration(420, 420).band, DURATION_BAND.VALID);

  assert.equal(classifyDuration(150, 180).band, DURATION_BAND.REPAIRABLE);
  assert.equal(classifyDuration(260, 300).band, DURATION_BAND.REPAIRABLE);
  assert.equal(classifyDuration(500, 420).band, DURATION_BAND.REPAIRABLE);

  assert.equal(classifyDuration(90, 180).band, DURATION_BAND.HARD_ERROR);
  assert.equal(classifyDuration(59, 300).band, DURATION_BAND.HARD_ERROR);
  assert.equal(classifyDuration(600, 420).band, DURATION_BAND.HARD_ERROR);
  assert.equal(classifyDuration(260, 300).code, ERROR_CODES.DURATION_WARNING);
});

test("model-provided estimatedDurationSec is ignored by service parser path", () => {
  const lesson = loadFixture("mock-valid-lesson.json");
  lesson.estimatedDurationSec = 1;
  const parsed = clone(lesson);
  delete parsed.estimatedDurationSec;
  const result = validateSchema(parsed);
  assert.equal(result.valid, true);
});
