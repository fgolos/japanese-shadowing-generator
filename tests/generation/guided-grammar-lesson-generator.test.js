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
  PROFILE_REVIEW_CHECKS,
  buildGuidedGrammarProfileReviewPrompt,
  buildGuidedGrammarReviewPrompt,
  createGuidedGrammarSemanticReviewer
} = require("../../server/generation/guidedGrammarSemanticReviewer");
const {
  MAX_REVIEW_ROUNDS,
  MAX_ANALYSIS_ROUNDS,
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
  assert.match(prompt, /must be written in Russian/);
  assert.match(prompt, /scopeRu is one short learner-facing Russian sentence/);
  assert.match(prompt, /must contain neither Latin text nor Japanese script/);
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
  const prompt = buildGuidedGrammarContentPrompt({
    profile,
    budget: { recognition: 12, production: 12, contrastMatrices: 2, quiz: 12, dialogueLines: 12 }
  });
  assert.match(prompt, /warmup: .*Allowed primitives: model\./);
  assert.match(prompt, /production: .*Allowed primitives: produce\./);
  assert.match(prompt, /recognition\/recognize: promptSegments are exactly ja; answerSegments are exactly ru\./);
  assert.match(prompt, /production\/produce: promptSegments are exactly ru; answerSegments are exactly ja\./);
  assert.match(prompt, /quiz: .*Listening-only final test, same action as recognition/);
  assert.match(prompt, /quiz: .*Allowed primitives: recognize\./);
  assert.match(prompt, /Produce exactly 12 recognition drills, 12 production/);
  assert.match(prompt, /drills, 12 quiz drills and 12 dialogue lines/);
  assert.match(prompt, /Produce exactly 6 warmup drills/);
  assert.match(prompt, /Do not emit grammarProfile\. The runtime attaches the authoritative validated profile\./);
  assert.equal(prompt.includes("copy it back unchanged"), false);
  assert.match(prompt, /Do NOT emit pauses, voice ids, speeds, repeat counts, section ids or step ordering\./);
  assert.match(prompt, /Write exactly ONE coherent dialogue/);
  assert.match(prompt, /Never mix[\s\S]*scripts in one utterance/);
  assert.match(prompt, /Never use blanks, underscores, arrows, slashes, option/);
  assert.match(prompt, /Every contrast matrix declares ONE lexical core/);
  assert.match(prompt, /shared scene or topic word with different predicates is NOT a lexical core/);
  assert.match(prompt.replace(/\s+/g, " "), /complete contextual Russian meaning of the Japanese/);
  assert.equal(prompt.includes("sharedAnchor"), false);
});

test("a normal lesson whose targets need three compatible groups gets a prompt it can satisfy", () => {
  const { MAX_CONTRAST_MATRICES } = require("../../server/generation/guidedGrammarLessonContentContract");
  const { buildGuidedGrammarLessonEpisode } = require("../../server/generation/guidedGrammarLessonEpisodeBuilder");
  const { resolveGuidedGrammarLessonBudget } = require("../../server/generation/guidedGrammarLessonPolicy");
  const { cloneMixedFixtureContent } = require("./fixtures/guidedGrammarLessonFixtures");

  // Six word-class targets form three compatible groups; a normal lesson's own
  // matrix budget is two.
  const content = cloneMixedFixtureContent("word_class_targets");
  const budget = resolveGuidedGrammarLessonBudget({ practiceLength: "normal", targetCount: content.grammarProfile.targets.length });
  assert.equal(budget.contrastMatrices, 2);
  const groupsNeeded = content.phases.contrastOrVariation.matrices.length;
  assert.equal(groupsNeeded, 3);

  const prompt = buildGuidedGrammarContentPrompt({ profile: content.grammarProfile, budget });

  // The prompt never demands a fixed count the lesson cannot meet: no
  // "exactly N" in front of matrices, and the hard limit is stated.
  assert.equal(/exactly \d+ (?:contrast )?matri/.test(prompt), false);
  assert.equal(/\d+ contrast matrices,/.test(prompt), false);
  assert.match(prompt, /the number of matrices may then\s+exceed 2/);
  const stated = Number(/Produce at most (\d+) matrices in total/.exec(prompt)[1]);
  assert.equal(stated, MAX_CONTRAST_MATRICES);
  assert.ok(stated >= groupsNeeded, "the stated limit admits the groups this lesson needs");

  // And what the prompt asks for is what the validator accepts and the builder uses.
  assert.equal(validateGuidedGrammarLessonContent(content).valid, true);
  const episode = buildGuidedGrammarLessonEpisode({ content, practiceLength: "normal" });
  const contrast = episode.sections.find((section) => section.id === "contrast_or_variation_drill");
  assert.equal(contrast.steps.filter((step) => step.id.endsWith("-core-intro")).length, groupsNeeded);
});

test("the content generator allows the repair loop to reach three matrices from a two-matrix draft", async () => {
  const { cloneMixedFixtureContent } = require("./fixtures/guidedGrammarLessonFixtures");
  const full = cloneMixedFixtureContent("word_class_targets");
  const profile = full.grammarProfile;
  const twoOnly = JSON.parse(JSON.stringify(full));
  delete twoOnly.grammarProfile;
  twoOnly.phases.contrastOrVariation.matrices = twoOnly.phases.contrastOrVariation.matrices.slice(0, 2);
  const complete = JSON.parse(JSON.stringify(full));
  delete complete.grammarProfile;

  const prompts = [];
  const generator = createGuidedGrammarContentGenerator({
    mode: "real",
    adapter: {
      async generateGuidedGrammarLessonContent({ prompt }) {
        prompts.push(prompt);
        return { rawOutput: JSON.stringify(prompts.length === 1 ? twoOnly : complete) };
      }
    }
  });
  // A draft that follows the length budget of two misses the third group.
  const result = await generator.generate({ profile, budget: { contrastMatrices: 2, maxContrastMatrices: 3 } });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(prompts[1].includes("/phases/contrastOrVariation must practise target target_3"));
  assert.equal(result.content.phases.contrastOrVariation.matrices.length, 3);
});

test("the content generator attaches the authoritative profile instead of requiring the model to echo it", async () => {
  const fixture = getGuidedGrammarLessonFixture("contrast_set_reference");
  const profile = fixture.content.grammarProfile;
  const providerContent = JSON.parse(JSON.stringify(fixture.content));
  delete providerContent.grammarProfile;

  const generator = createGuidedGrammarContentGenerator({
    mode: "real",
    adapter: {
      async generateGuidedGrammarLessonContent() {
        return { rawOutput: JSON.stringify(providerContent) };
      }
    }
  });

  const result = await generator.generate({
    profile,
    budget: { recognition: 6, production: 6, contrastOrVariation: 3, quiz: 6, dialogueLines: 6 }
  });

  assert.equal(result.ok, true, JSON.stringify(result.diagnostics || []));
  assert.deepEqual(result.content.grammarProfile, profile);
  assert.equal(validateGuidedGrammarLessonContent(result.content).valid, true);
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

test("a content retry shows the model its rejected attempt next to the corrections", async () => {
  const fixture = getGuidedGrammarLessonFixture("contrast_set_reference");
  const profile = fixture.content.grammarProfile;
  const valid = JSON.parse(JSON.stringify(fixture.content));
  delete valid.grammarProfile;
  // The dictionary form inflects, so no row contains it. The live provider
  // produced exactly this stem and then repeated it on every blind retry.
  const rejected = JSON.parse(JSON.stringify(valid));
  const core = rejected.phases.contrastOrVariation.matrices[0].lexicalCore;
  core.stemJa = core.ja;

  const prompts = [];
  const generator = createGuidedGrammarContentGenerator({
    mode: "real",
    adapter: {
      async generateGuidedGrammarLessonContent({ prompt }) {
        prompts.push(prompt);
        return { rawOutput: JSON.stringify(prompts.length === 1 ? rejected : valid) };
      }
    }
  });

  const result = await generator.generate({ profile, budget: {} });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics || []));
  assert.deepEqual(result.diagnostics, ["GUIDED_GRAMMAR_CONTENT_OK attempts=2"]);
  assert.equal(prompts.length, 2);
  assert.equal(prompts[0].includes("Your previous attempt:"), false);
  assert.ok(prompts[1].includes(`Your previous attempt:\n${JSON.stringify(rejected)}`));
  assert.match(prompts[1], /Change only what the\s+problems require/);
  assert.ok(prompts[1].includes(`does not contain lexicalCore.stemJa "${core.ja}"`));
});

test("the review prompts state what deterministic code owns and keep the profile as fixed context", () => {
  const content = getGuidedGrammarLessonFixture("contrast_set_reference").content;
  // The planner restates the fixed lesson format as a constraint. The live
  // reviewer rejected every lesson for "missing" the three dialogue passes.
  const request = {
    grammarFocus: GRAMMAR_FOCUS,
    sourceMaterial: "Constraint: Conclude with one dialogue practiced three times"
  };

  const profilePrompt = buildGuidedGrammarProfileReviewPrompt({ request, profile: content.grammarProfile });
  const contentPrompt = buildGuidedGrammarReviewPrompt({ request, content });

  for (const prompt of [profilePrompt, contentPrompt]) {
    assert.match(prompt, /three passes over the\s+single dialogue/);
    assert.match(prompt, /Never fail a check or report an issue because\s+such elements are absent from the JSON/);
  }

  // The runtime-owned profile is context the content generator cannot repair,
  // so it is never part of the reviewed lesson.
  assert.match(contentPrompt, /Validated grammar profile \(fixed context, already reviewed; never report issues against it\)/);
  const reviewedLesson = JSON.parse(contentPrompt.split("Lesson content to review:\n")[1].split("\n")[0]);
  assert.equal(Object.prototype.hasOwnProperty.call(reviewedLesson, "grammarProfile"), false);
  assert.deepEqual(reviewedLesson.phases, content.phases);
  assert.deepEqual(reviewedLesson.dialogue, content.dialogue);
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
  const seenPreviousContent = [];
  const producedContent = [];

  const generator = createGuidedGrammarLessonGenerator(MOCK_ENV, {
    adapter,
    contentGenerator: {
      async generate(input) {
        contentCalls += 1;
        seenCorrections.push(input.corrections || []);
        seenPreviousContent.push(input.previousContent || null);
        const inner = createGuidedGrammarContentGenerator({ adapter, mode: "mock" });
        const produced = await inner.generate(input);
        producedContent.push(produced.content);
        return produced;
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
          // The objection differs each round: identical objections against an
          // identical lesson stop the loop early (see the no-progress test).
          corrections: [`/phases/warmup: \u0438\u0441\u043f\u0440\u0430\u0432\u044c ${reviewCalls}`],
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
  // Each repair round receives the attempt its corrections point into.
  assert.equal(seenPreviousContent[0], null);
  for (let round = 1; round < MAX_REVIEW_ROUNDS; round += 1) {
    assert.deepEqual(seenPreviousContent[round], producedContent[round - 1]);
  }
});

test("a profile that replaced the requested grammar is retried and then fails closed", async () => {
  const adapter = mockAdapter();
  const UNRELATED_FOCUS = "\u3053\u3068\u304c\u3042\u308b";
  const reviewPrompts = [];
  let analyzeCalls = 0;
  let contentCalls = 0;

  // A real reviewer over a stub provider that always reports the requested
  // focus as replaced. Every other profile check passes, so the profile is
  // structurally valid but semantically about a different grammar.
  const reviewer = createGuidedGrammarSemanticReviewer({
    mode: "real",
    adapter: {
      async reviewGuidedGrammarLesson({ prompt }) {
        reviewPrompts.push(prompt);
        const checks = {};
        for (const check of PROFILE_REVIEW_CHECKS) {
          checks[check] = true;
        }
        checks.requestedFocusPreserved = false;
        return {
          rawOutput: JSON.stringify({
            valid: true,
            checks,
            issues: [{
              pointer: "/targets",
              problemRu: "\u041f\u0440\u043e\u0444\u0438\u043b\u044c \u043e\u043f\u0438\u0441\u044b\u0432\u0430\u0435\u0442 \u0434\u0440\u0443\u0433\u0443\u044e \u0433\u0440\u0430\u043c\u043c\u0430\u0442\u0438\u043a\u0443."
            }]
          })
        };
      }
    }
  });

  const generator = createGuidedGrammarLessonGenerator(MOCK_ENV, {
    adapter,
    reviewer,
    analyzer: {
      async analyze(input) {
        analyzeCalls += 1;
        // A structurally valid profile that is about an unrelated grammar.
        const inner = createGuidedGrammarAnalyzer({ adapter, mode: "mock" });
        return inner.analyze({ ...input, grammarFocus: UNRELATED_FOCUS });
      }
    },
    contentGenerator: {
      async generate() {
        contentCalls += 1;
        throw new Error("content generation must never run for a replaced focus");
      }
    }
  });

  const result = await generator.generate({
    grammarFocus: GRAMMAR_FOCUS,
    learnerLevel: "Genki II",
    sourceMaterial: "\u0437\u0430\u043c\u0435\u0442\u043a\u0438 \u0438\u0437 \u0443\u0447\u0435\u0431\u043d\u0438\u043a\u0430"
  });

  assert.equal(result.ok, false);
  assert.equal(result.stage, "guided_grammar_profile_review");

  // The analyzer is retried with the reviewer's objections, but only up to the
  // bounded number of rounds; content generation is never reached.
  assert.equal(analyzeCalls, MAX_ANALYSIS_ROUNDS);
  assert.equal(reviewPrompts.length, MAX_ANALYSIS_ROUNDS);
  assert.equal(contentCalls, 0);

  // The original request is visible to the profile reviewer, which is what
  // makes the replaced-focus check possible at all.
  for (const prompt of reviewPrompts) {
    assert.ok(prompt.includes(GRAMMAR_FOCUS), "profile review prompt carries the requested focus");
    assert.ok(prompt.includes("Genki II"), "profile review prompt carries the learner level");
    assert.match(prompt, /requestedFocusPreserved/);
  }

  assert.ok(result.diagnostics.includes("failed_check=requestedFocusPreserved"));
  assert.ok(result.diagnostics.includes(`analysis_round=${MAX_ANALYSIS_ROUNDS}`));
});
