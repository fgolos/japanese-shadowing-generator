const test = require("node:test");
const assert = require("node:assert/strict");

const { createProviderAdapter } = require("../../server/generation/providerAdapter");
const {
  createGuidedGrammarLessonGenerator
} = require("../../server/generation/guidedGrammarLessonGenerator");
const { validateGrammarProfile } = require("../../server/generation/guidedGrammarProfileContract");
const {
  validateGuidedGrammarLessonContent
} = require("../../server/generation/guidedGrammarLessonContentContract");
const {
  validateEpisodeV1,
  GUIDED_GRAMMAR_LESSON_SECTION_ORDER
} = require("../../server/generation/episodeV1Contract");

// This smoke test is discovered by `npm test` (it matches tests/generation/*.test.js),
// but it stays SKIPPED unless it is explicitly enabled AND Azure configuration is
// present. Under the default `npm test` environment no paid Azure call happens.
// It only makes REAL, paid Azure OpenAI calls when manually enabled with:
//
//   $env:RUN_AZURE_GUIDED_GRAMMAR_SMOKE = "1"
//   $env:MODEL_PROVIDER = "azure_openai"
//   $env:AZURE_OPENAI_ENDPOINT = "https://<resource>.openai.azure.com"
//   $env:AZURE_OPENAI_DEPLOYMENT = "<deployment>"
//   $env:AZURE_OPENAI_API_KEY = "<key>"
//   $env:AZURE_OPENAI_API_VERSION = "2024-10-01-preview"
//   node --test tests/generation/azure-guided-grammar-lesson-smoke.test.js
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

const smokeEnabled = String(process.env.RUN_AZURE_GUIDED_GRAMMAR_SMOKE || "") === "1";
const configReady = azureConfigPresent(process.env);
const skip = !smokeEnabled || !configReady;

test(
  "azure guided grammar lesson produces a valid profile, content, and episode",
  { skip: skip ? "RUN_AZURE_GUIDED_GRAMMAR_SMOKE!=1 or Azure config missing" : false },
  async () => {
    const env = { ...process.env, GENERATION_MODE: "real" };
    const adapter = createProviderAdapter(env);
    const generator = createGuidedGrammarLessonGenerator(env, { adapter });

    const result = await generator.generate({
      grammarFocus:
        "Сделай hands-free урок уровня Genki II по конструкциям "
        + "～なければいけない, ～てはいけない, ～てもいい, ～なくてもいい, "
        + "～たほうがいい и ～ないほうがいい.",
      learnerLevel: "Genki II",
      practiceLength: "normal"
    });

    assert.equal(result.ok, true, JSON.stringify(result.diagnostics || result));

    // Every intermediate artifact is independently valid.
    const profileValidation = validateGrammarProfile(result.grammarProfile);
    assert.equal(profileValidation.valid, true, JSON.stringify(profileValidation.diagnostics || []));

    const contentValidation = validateGuidedGrammarLessonContent(result.lessonContent);
    assert.equal(contentValidation.valid, true, JSON.stringify(contentValidation.diagnostics || []));

    const episodeValidation = validateEpisodeV1(result.episode);
    assert.equal(episodeValidation.valid, true, JSON.stringify(episodeValidation.diagnostics || []));
    assert.equal(result.episode.episode_type, "guided_grammar_lesson");
    assert.deepEqual(
      result.episode.sections.map((section) => section.type),
      GUIDED_GRAMMAR_LESSON_SECTION_ORDER.slice()
    );

    // The real provider must not have replaced the requested grammar focus.
    assert.equal(result.grammarProfile.targets.length, 6, "all six requested constructions are preserved");
  }
);
