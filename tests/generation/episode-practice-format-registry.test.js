const test = require("node:test");
const assert = require("node:assert/strict");

const {
  PRACTICE_FORMAT_IDS,
  listPracticeFormats,
  listEnabledPracticeFormats,
  getPracticeFormat,
  isKnownPracticeFormat,
  isEnabledPracticeFormat
} = require("../../server/generation/episodePracticeFormatRegistry");

const FINALIZED_FORMATS = [
  PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
  PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
  PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
  PRACTICE_FORMAT_IDS.VOCABULARY_DRILL
];

test("registry includes all finalized formats as enabled", () => {
  for (const id of FINALIZED_FORMATS) {
    assert.equal(isKnownPracticeFormat(id), true, `${id} should be known`);
    assert.equal(isEnabledPracticeFormat(id), true, `${id} should be enabled`);
  }
});

test("each registry entry exposes the documented pedagogical fields", () => {
  for (const entry of listPracticeFormats()) {
    assert.equal(typeof entry.id, "string");
    assert.equal(typeof entry.name, "string");
    assert.equal(typeof entry.purpose, "string");
    assert.equal(typeof entry.suitableActivity, "string");
    assert.equal(typeof entry.generationBriefSchemaId, "string");
    assert.equal(typeof entry.enabled, "boolean");
  }
});

test("enabled list excludes disabled placeholder", () => {
  const enabledIds = listEnabledPracticeFormats().map((entry) => entry.id);
  assert.equal(enabledIds.includes("reserved_future_format"), false);
  for (const id of FINALIZED_FORMATS) {
    assert.equal(enabledIds.includes(id), true);
  }
});

test("disabled placeholder is known but not enabled", () => {
  assert.equal(isKnownPracticeFormat("reserved_future_format"), true);
  assert.equal(isEnabledPracticeFormat("reserved_future_format"), false);
});

test("unknown format is neither known nor enabled", () => {
  assert.equal(isKnownPracticeFormat("not_a_format"), false);
  assert.equal(isEnabledPracticeFormat("not_a_format"), false);
  assert.equal(getPracticeFormat("not_a_format"), null);
});
