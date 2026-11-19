"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveAppMode, requireAppMode } = require("../../server/config/appMode");

test("APP_MODE defaults safely to mock without legacy flags", () => {
  const x = resolveAppMode({});
  assert.equal(x.ok, true);
  assert.equal(x.appMode, "mock");
  assert.deepEqual([x.plannerMode, x.generationMode, x.speechMode], ["mock", "mock", "mock"]);
  assert.equal(x.effectiveEnv.SPEECH_PROVIDER, "mock");
});

test("APP_MODE=live selects AI planner, real generation and Azure speech together", () => {
  const x = requireAppMode({ APP_MODE: " LIVE ", SPEECH_PROVIDER: "azure" });
  assert.deepEqual([x.plannerMode, x.generationMode, x.speechMode, x.speechProvider], ["ai", "real", "real", "azure"]);
  assert.deepEqual([x.effectiveEnv.EPISODE_PLANNER_MODE, x.effectiveEnv.GENERATION_MODE, x.effectiveEnv.SPEECH_MODE], ["ai", "real", "real"]);
});

test("APP_MODE=mock overrides nothing and never activates a paid service", () => {
  const x = requireAppMode({ APP_MODE: "mock", MODEL_PROVIDER: "azure_openai", AZURE_OPENAI_API_KEY: "redacted" });
  assert.deepEqual([x.plannerMode, x.generationMode, x.speechMode], ["mock", "mock", "mock"]);
  assert.equal(x.effectiveEnv.MODEL_PROVIDER, "azure_openai");
});

test("old consistent all-real flags remain supported during migration", () => {
  const x = requireAppMode({ EPISODE_PLANNER_MODE: "ai", GENERATION_MODE: "real", SPEECH_MODE: "azure" });
  assert.equal(x.appMode, "live");
});

test("old consistent mock flags remain safe", () => {
  const x = requireAppMode({ EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" });
  assert.equal(x.appMode, "mock");
});

test("partial real legacy values fail closed instead of buying some services", () => {
  for (const env of [
    { EPISODE_PLANNER_MODE: "ai" },
    { GENERATION_MODE: "real" },
    { SPEECH_MODE: "real" },
    { EPISODE_PLANNER_MODE: "ai", GENERATION_MODE: "real", SPEECH_MODE: "mock" }
  ]) {
    const x = resolveAppMode(env);
    assert.equal(x.ok, false);
    assert.equal(x.code, "APP_MODE_LEGACY_CONFLICT");
  }
});

test("contradictory APP_MODE and old flags fail closed with a clear error", () => {
  for (const env of [
    { APP_MODE: "live", GENERATION_MODE: "mock" },
    { APP_MODE: "mock", SPEECH_MODE: "azure" },
    { APP_MODE: "live", EPISODE_PLANNER_MODE: "mock" }
  ]) {
    const x = resolveAppMode(env);
    assert.equal(x.ok, false);
    assert.equal(x.code, "APP_MODE_CONFLICT");
    assert.match(x.message, /APP_MODE/);
  }
});

test("invalid mode and invalid override switch fail closed", () => {
  assert.equal(resolveAppMode({ APP_MODE: "unknown" }).code, "APP_MODE_INVALID");
  assert.equal(resolveAppMode({ APP_MODE: "mock", GENERATION_MODE: "invalid" }).code, "APP_MODE_LEGACY_INVALID");
  assert.equal(resolveAppMode({ APP_MODE: "live", ALLOW_MODE_OVERRIDES: "yes" }).code, "APP_MODE_OVERRIDES_INVALID");
});

test("developer-only mixed mode is explicit, auditable and never mislabeled as mock/live", () => {
  const x = requireAppMode({
    APP_MODE: "mock", ALLOW_MODE_OVERRIDES: "1",
    EPISODE_PLANNER_MODE: "ai", GENERATION_MODE: "real", SPEECH_MODE: "mock"
  });
  assert.equal(x.appMode, "custom");
  assert.equal(x.presetMode, "mock");
  assert.equal(x.hasOverride, true);
  assert.deepEqual([x.plannerMode, x.generationMode, x.speechMode], ["ai", "real", "mock"]);
});

test("Azure speech is the only real speech provider", () => {
  const x = resolveAppMode({ APP_MODE: "live", SPEECH_PROVIDER: "other" });
  assert.equal(x.code, "APP_MODE_SPEECH_PROVIDER_INVALID");
});
