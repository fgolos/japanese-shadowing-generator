const test = require("node:test");
const assert = require("node:assert/strict");

const { createProviderAdapter } = require("../../server/generation/providerAdapter");
const {
  buildGrammarAnalysisPrompt,
  createGuidedGrammarAnalyzer
} = require("../../server/generation/guidedGrammarAnalyzer");
const {
  buildGuidedGrammarContentPrompt,
  createGuidedGrammarContentGenerator
} = require("../../server/generation/guidedGrammarContentGenerator");
const {
  REVIEW_CHECKS,
  createGuidedGrammarSemanticReviewer
} = require("../../server/generation/guidedGrammarSemanticReviewer");
const {
  MAX_REVIEW_ROUNDS,
  createGuidedGrammarLessonGenerator
} = require("../../server/generation/guidedGrammarLessonGenerator");
const {
  validateGrammarProfile,
  GRAMMAR_RELATIONSHIP_KINDS
} = require("../../server/generation/guidedGrammarProfileContract");
const { validateGuidedGrammarLessonContent } = require("../../server/generation/guidedGrammarLessonContentContract");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const {
  PRACTICE_FORMAT_IDS,
  isEnabledPracticeFormat
} = require("../../server/generation/episodePracticeFormatRegistry");
const { FORMAT_TO_CANONICAL_EPISODE_TYPE } = require("../../server/generation/plannedGenerationInputContract");
const { getGuidedGrammarLessonFixture } = require("./fixtures/guidedGrammarLessonFixtures");

const MOCK_ENV = { GENERATION_MODE: "mock" };
const GRAMMAR_FOCUS = "\u0447\u0430\u0441\u0442\u0438\u0446\u044b \u306f \u0438 \u304c";

function mockAdapter() {
  return createProviderAdapter(MOCK_ENV);
}

test("the guided grammar format is registered end to end", () => {
  assert.equal(PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON, "guided_grammar_lesson");
  assert.equal(isEnabledPracticeFormat("guided_grammar_lesson"), true);
  assert.equal(FORMAT_TO_CANONICAL_EPISODE_TYPE.guided_grammar_lesson, "guided_grammar_lesson");
});

test("the analyzer prompt constrains the profile without naming a grammar", () => {
  const prompt = buildGrammarAnalysisPrompt({ grammarFocus: GRAMMAR_FOCUS, learnerLevel: "genki_16" });
  assert.match(prompt, /grammar_profile_v1/);
  assert.match(prompt, /narrow it to an explicit teachable/);
  // Russian prose may legitimately cite a textbook name or a JLPT level, so the
  // prompt asks for Russian without banning Latin characters outright.
  assert.match(prompt, /must be written in Russian/);
  assert.equal(/contain any Latin letters/.test(prompt), false);
  for (const kind of GRAMMAR_RELATIONSHIP_KINDS) {
    assert.ok(prompt.includes(`"${kind}"`), `prompt advertises relationship kind ${kind}`);
  }
  assert.ok(prompt.includes(GRAMMAR_FOCUS));
});

test("the analyzer returns a validated profile for an arbitrary focus", async () => {
  const analyzer = createGuidedGrammarAnalyzer({ adapter: mockAdapter(), mode: "mock" });
  const result = await analyzer.analyze({ grammarFocus: GRAMMAR_FOCUS });
  assert.equal(result.ok, true);
  assert.equal(validateGrammarProfile(result.profile).valid, true);
});

test("the analyzer fails closed when the provider returns an invalid profile", async () => {
  const analyzer = createGuidedGrammarAnalyzer({
    mode: "real",
    adapter: {
      async analyzeGuidedGrammar() {
        return { rawOutput: JSON.stringify({ schemaVersion: "grammar_profile_v1" }) };
      }
    }
  });
  const result = await analyzer.analyze({ grammarFocus: GRAMMAR_FOCUS });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "GUIDED_GRAMMAR_ANALYSIS_INVALID");
});

test("the content prompt only offers allow-listed primitives per phase", () => {
  const profile = getGuidedGrammarLessonFixture("contrast_set_reference").content.grammarProfile;
  const prompt = buildGuidedGrammarContentPrompt({ profile, budget: { recognition: 5 } });
  assert.match(prompt, /warmup: .*Allowed primitives: model, compare\./);
  assert.match(prompt, /production: .*Allowed primitives: produce, transform, complete, correct\./);
  assert.match(prompt, /Do NOT emit pauses, voice ids, speeds, repeat counts, section ids or step ordering\./);
  assert.match(prompt, /Write exactly ONE coherent dialogue/);
});

test("the content generator returns validated lesson content", async () => {
  const adapter = mockAdapter();
  const analyzer = createGuidedGrammarAnalyzer({ adapter, mode: "mock" });
  const analysis = await analyzer.analyze({ grammarFocus: GRAMMAR_FOCUS });

  const generator = createGuidedGrammarContentGenerator({ adapter, mode: "mock" });
  const result = await generator.generate({ profile: analysis.profile, budget: {} });
  assert.equal(result.ok, true);
  assert.equal(validateGuidedGrammarLessonContent(result.content).valid, true);
});

test("the semantic reviewer rejects content when any check fails", async () => {
  const checks = {};
  for (const check of REVIEW_CHECKS) {
    checks[check] = true;
  }
  checks.russianMeaningFaithful = false;

  const reviewer = createGuidedGrammarSemanticReviewer({
    adapter: {
      async reviewGuidedGrammarLesson() {
        return {
          rawOutput: JSON.stringify({
            valid: true,
            checks,
            issues: [{ pointer: "/phases/recognition/drills/0", problemRu: "\u041d\u0435\u0432\u0435\u0440\u043d\u044b\u0439 \u0441\u043c\u044b\u0441\u043b." }]
          })
        };
      }
    }
  });

  const result = await reviewer.review({ content: {} });
  assert.equal(result.ok, true);
  assert.equal(result.valid, false);
  assert.deepEqual(result.failedChecks, ["russianMeaningFaithful"]);
  assert.equal(result.corrections.length, 1);
});

test("the full pipeline produces a valid episode for an arbitrary grammar focus", async () => {
  const generator = createGuidedGrammarLessonGenerator(MOCK_ENV, { adapter: mockAdapter() });
  const result = await generator.generate({ grammarFocus: GRAMMAR_FOCUS, practiceLength: "normal" });

  assert.equal(result.ok, true);
  assert.equal(validateGrammarProfile(result.grammarProfile).valid, true);
  assert.equal(validateGuidedGrammarLessonContent(result.lessonContent).valid, true);
  assert.equal(validateEpisodeV1(result.episode).valid, true);
  assert.equal(result.episode.episode_type, "guided_grammar_lesson");
  assert.equal(result.episode.learnerBoundary.grammarFocus, GRAMMAR_FOCUS);
});

test("a missing grammar focus fails closed", async () => {
  const generator = createGuidedGrammarLessonGenerator(MOCK_ENV, { adapter: mockAdapter() });
  const result = await generator.generate({});
  assert.equal(result.ok, false);
  assert.deepEqual(result.diagnostics, ["guided_grammar_focus_missing"]);
});

test("semantic rejection triggers a bounded correction path and never loops", async () => {
  const adapter = mockAdapter();
  let contentCalls = 0;
  let reviewCalls = 0;
  const seenCorrections = [];

  const generator = createGuidedGrammarLessonGenerator(MOCK_ENV, {
    adapter,
    contentGenerator: {
      async generate(input) {
        contentCalls += 1;
        seenCorrections.push(input.corrections || []);
        const inner = createGuidedGrammarContentGenerator({ adapter, mode: "mock" });
        return inner.generate(input);
      }
    },
    reviewer: {
      async reviewProfile() {
        return { ok: true, valid: true, failedChecks: [], issues: [], corrections: [], diagnostics: [] };
      },
      async review() {
        reviewCalls += 1;
        return {
          ok: true,
          valid: false,
          failedChecks: ["japaneseNatural"],
          issues: [],
          corrections: ["/phases/warmup: \u0438\u0441\u043f\u0440\u0430\u0432\u044c"],
          diagnostics: ["GUIDED_GRAMMAR_REVIEW_REJECTED"]
        };
      }
    }
  });

  const result = await generator.generate({ grammarFocus: GRAMMAR_FOCUS });
  assert.equal(result.ok, false);
  assert.equal(contentCalls, MAX_REVIEW_ROUNDS);
  assert.equal(reviewCalls, MAX_REVIEW_ROUNDS);
  assert.deepEqual(seenCorrections[0], []);
  assert.equal(seenCorrections[1].length, 1);
});
