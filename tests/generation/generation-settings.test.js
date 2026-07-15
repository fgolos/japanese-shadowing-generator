const test = require("node:test");
const assert = require("node:assert/strict");

const {
  DEFAULT_GENERATION_SETTINGS,
  validateAndNormalizeGenerationSettings,
  getTargetDurationBand
} = require("../../server/generation/generationSettings");

test("settings normalization uses defaults for topic-only compatibility", () => {
  const result = validateAndNormalizeGenerationSettings(undefined);
  assert.equal(result.ok, true);
  assert.deepEqual(result.settings, DEFAULT_GENERATION_SETTINGS);
});

test("settings normalization accepts partial settings and fills defaults", () => {
  const result = validateAndNormalizeGenerationSettings({
    targetDurationSec: 180,
    lessonFocus: "conversation_flow"
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.settings, {
    targetDurationSec: 180,
    practiceLength: "normal",
    learnerLevel: "genki_16",
    lessonFocus: "conversation_flow",
    repetitionIntensity: "standard",
    pauseStyle: "standard"
  });
});

test("settings normalization preserves valid values", () => {
  const result = validateAndNormalizeGenerationSettings({
    targetDurationSec: 420,
    learnerLevel: "lower_intermediate",
    lessonFocus: "conversation_flow",
    repetitionIntensity: "heavy",
    pauseStyle: "long"
  });

  assert.equal(result.ok, true);
  assert.equal(result.settings.targetDurationSec, 420);
  assert.equal(result.settings.learnerLevel, "lower_intermediate");
  assert.equal(result.settings.lessonFocus, "conversation_flow");
  assert.equal(result.settings.repetitionIntensity, "heavy");
  assert.equal(result.settings.pauseStyle, "long");
});

test("settings normalization rejects invalid explicit values", () => {
  const result = validateAndNormalizeGenerationSettings({
    targetDurationSec: 999,
    learnerLevel: "invalid",
    lessonFocus: "invalid",
    repetitionIntensity: "invalid",
    pauseStyle: "invalid"
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, "INVALID_GENERATION_SETTINGS");
  assert.ok(Array.isArray(result.diagnostics));
  assert.ok(result.diagnostics.length > 0);
});

test("target duration bands support 3, 5, and 7 minute settings", () => {
  assert.deepEqual(getTargetDurationBand(180), { minSec: 160, maxSec: 210, repairableMinSec: 100, repairableMaxSec: 300 });
  assert.deepEqual(getTargetDurationBand(300), { minSec: 270, maxSec: 330, repairableMinSec: 180, repairableMaxSec: 450 });
  assert.deepEqual(getTargetDurationBand(420), { minSec: 380, maxSec: 470, repairableMinSec: 300, repairableMaxSec: 560 });
});
