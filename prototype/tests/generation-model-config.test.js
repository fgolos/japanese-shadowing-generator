const test = require("node:test");
const assert = require("node:assert/strict");

const {
  CONTENT_SOURCES,
  PRACTICE_FORMATS,
  getDefaultPracticeFormat,
  resolveAutoPracticeFormat,
  getCombinationState
} = require("../scripts/generationModelConfig.js");

test("textbook screenshot defaults practice format to auto", () => {
  assert.equal(getDefaultPracticeFormat(CONTENT_SOURCES.TEXTBOOK_SCREENSHOT), PRACTICE_FORMATS.AUTO);
});

test("combination matrix enables supported combinations", () => {
  assert.equal(getCombinationState(CONTENT_SOURCES.TEXTBOOK_SCREENSHOT, PRACTICE_FORMATS.TRANSFORMATION_DRILL).enabled, true);
  assert.equal(getCombinationState(CONTENT_SOURCES.MANUAL_GRAMMAR_POINT, PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL).enabled, true);
  assert.equal(getCombinationState(CONTENT_SOURCES.FREE_TOPIC, PRACTICE_FORMATS.DIALOGUE_PRACTICE).enabled, true);
  assert.equal(getCombinationState(CONTENT_SOURCES.FREE_TOPIC, PRACTICE_FORMATS.VOCABULARY_DRILL).enabled, true);
  assert.equal(getCombinationState(CONTENT_SOURCES.MANUAL_VOCABULARY_LIST, PRACTICE_FORMATS.VOCABULARY_DRILL).enabled, true);
});

test("combination matrix disables incompatible combinations with reason", () => {
  const state = getCombinationState(CONTENT_SOURCES.MANUAL_GRAMMAR_POINT, PRACTICE_FORMATS.DIALOGUE_PRACTICE);
  assert.equal(state.enabled, false);
  assert.ok(String(state.reason || "").length > 0);
});

test("coming-later formats are disabled", () => {
  const state = getCombinationState(CONTENT_SOURCES.FREE_TOPIC, PRACTICE_FORMATS.COMMON_PHRASE_DRILL);
  assert.equal(state.enabled, false);
  assert.equal(state.reason, "Coming later");
});

test("auto resolution is deterministic for all supported sources", () => {
  assert.equal(resolveAutoPracticeFormat(CONTENT_SOURCES.TEXTBOOK_SCREENSHOT).practiceFormat, PRACTICE_FORMATS.TRANSFORMATION_DRILL);
  assert.equal(resolveAutoPracticeFormat(CONTENT_SOURCES.MANUAL_GRAMMAR_POINT).practiceFormat, PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL);
  assert.equal(resolveAutoPracticeFormat(CONTENT_SOURCES.FREE_TOPIC).practiceFormat, PRACTICE_FORMATS.DIALOGUE_PRACTICE);
  assert.equal(resolveAutoPracticeFormat(CONTENT_SOURCES.MANUAL_VOCABULARY_LIST).practiceFormat, PRACTICE_FORMATS.VOCABULARY_DRILL);
});
