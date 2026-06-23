const test = require("node:test");
const assert = require("node:assert/strict");

const { createAiEpisodePlanner } = require("../../server/generation/aiEpisodePlanner");
const { validateEpisodePlan } = require("../../server/generation/episodePlanContract");
const {
  AUTO_PRACTICE_FORMAT,
  isEnabledPracticeFormat
} = require("../../server/generation/episodePracticeFormatRegistry");

// This smoke test is discovered by `npm test` (it matches tests/generation/*.test.js),
// but it stays SKIPPED unless it is explicitly enabled AND Azure configuration is
// present. Under the default `npm test` environment no paid Azure call happens.
// It only makes a REAL, paid Azure OpenAI call when manually enabled with:
//
//   $env:RUN_AZURE_EPISODE_PLANNER_SMOKE = "1"
//   $env:MODEL_PROVIDER = "azure_openai"
//   $env:AZURE_OPENAI_ENDPOINT = "https://<resource>.openai.azure.com"
//   $env:AZURE_OPENAI_DEPLOYMENT = "<deployment>"
//   $env:AZURE_OPENAI_API_KEY = "<key>"
//   $env:AZURE_OPENAI_API_VERSION = "2024-10-01-preview"
//   node --test tests/generation/azure-episode-planner-smoke.test.js
//
// (PowerShell shown; adapt for your shell.)

function azureConfigPresent(env) {
  return (
    String(env.MODEL_PROVIDER || "").toLowerCase() === "azure_openai" &&
    Boolean(String(env.AZURE_OPENAI_ENDPOINT || "").trim()) &&
    Boolean(String(env.AZURE_OPENAI_DEPLOYMENT || "").trim()) &&
    Boolean(String(env.AZURE_OPENAI_API_KEY || "").trim())
  );
}

const smokeEnabled = String(process.env.RUN_AZURE_EPISODE_PLANNER_SMOKE || "") === "1";
const configReady = azureConfigPresent(process.env);
const skip = !smokeEnabled || !configReady;

test(
  "azure planner produces a valid auto plan for a simple text request",
  { skip: skip ? "RUN_AZURE_EPISODE_PLANNER_SMOKE!=1 or Azure config missing" : false },
  async () => {
    const planner = createAiEpisodePlanner(process.env);
    const result = await planner.planEpisode({
      input: { text: "I want to practice ordering coffee politely in Japanese." },
      practiceFormat: AUTO_PRACTICE_FORMAT,
      targetDurationSec: 180
    });

    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(validateEpisodePlan(result.plan).ok, true);
    assert.equal(result.plan.requestedPracticeFormat, AUTO_PRACTICE_FORMAT);
    assert.equal(isEnabledPracticeFormat(result.plan.selectedPracticeFormat), true);
  }
);
