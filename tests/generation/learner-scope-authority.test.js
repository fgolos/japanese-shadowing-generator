"use strict";

// A learner-stated course/lesson scope is authoritative (follow-up to Study Context
// v1, PR #24). When the planner declares `learnerScope`, Progressive Sentence Drill
// and Guided Grammar Lesson must receive that scope and NOT the built-in default
// level ("genki_16") next to it, in generation and in review. Without a stated
// scope nothing changes.
//
// Everything is offline. A recording provider captures the prompts the real service
// would send, so the assertions are about what the model would actually be told.
// They prove the plumbing; they cannot prove a real model obeys the scope.

const test = require("node:test");
const assert = require("node:assert/strict");

const { buildPracticeRequest, indexCatalog } = require("../../learning-app/scripts/study-context.js");
const { normalizeEpisodeInputRequest } = require("../../server/generation/episodeInputContract");
const { adaptEpisodePlanToGenerationInput } = require("../../server/generation/episodePlanToGenerationInputAdapter");
const { validatePlannedGenerationInput } = require("../../server/generation/plannedGenerationInputContract");
const { createPlannedGenerationExecutor, buildGenerationServiceInput } = require("../../server/generation/plannedGenerationExecutor");
const { createGenerateLessonService } = require("../../server/generation/generateLessonService");
const {
  EPISODE_PLAN_SCHEMA_VERSION,
  GROUNDING_MODES,
  validateGenerationBrief,
  BRIEF_LEARNER_SCOPE_MAX_CHARS
} = require("../../server/generation/episodePlanContract");
const { buildEpisodePlannerPrompt } = require("../../server/generation/episodePlannerPromptBuilder");
const { buildProgressiveReviewPrompt } = require("../../server/generation/progressiveDrillLinguisticReviewer");
const { buildProgressiveGrammarDrillPass1Prompt } = require("../../server/generation/progressiveGrammarDrillPass1PromptBuilder");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const {
  buildMockGrammarProfile,
  buildMockLessonContent,
  buildMockSemanticReview
} = require("../../server/generation/guidedGrammarMockContent");

const TARA = "\uFF5E\u305F\u3089";
const TEMO = "\uFF5E\u3066\u3082";
const SCOPE = "Minna no Nihongo 2nd edition: lessons 1\u201324 encountered, studying lesson 25; no grammar from later lessons";
const DEFAULT_LABEL = /genki/i;

const SYNTHESIS = Object.freeze({
  defaults: { locale: "ja-JP", outputFormat: "riff-24khz-16bit-mono-pcm", synthesisSettingsVersion: 1 },
  roleVoiceMap: {
    narrator_en: { voice: "en-US-JennyNeural", locale: "en-US" },
    narrator_ru: { voice: "ru-RU-SvetlanaNeural", locale: "ru-RU" },
    speaker_male_ja: { voice: "ja-JP-KeitaNeural" },
    speaker_female_ja: { voice: "ja-JP-NanamiNeural" }
  }
});

const prepared = buildPracticeRequest({
  currentLesson: 25,
  currentLessonStatus: "studying",
  currentFocusTopicIds: ["mn-25-tara", "mn-25-temo"],
  reviewTopicIds: [],
  legacyFocusText: []
}, indexCatalog(require("../../server/data/minna-catalog.json"))).text;

function emptyMaterial() {
  return { grammarPoints: [], vocabulary: [], examples: [], instructions: [] };
}

const BRIEFS = {
  progressive_sentence_drill: () => ({
    targetStructureOrGoal: `${TARA}, ${TEMO}`,
    progressionObjective: "short to longer sentences",
    sourceMaterialSummary: "the learner's own course position"
  }),
  guided_grammar_lesson: () => ({
    grammarFocus: `${TARA}, ${TEMO}`,
    lessonScopeSummary: "conditional and concessive forms in everyday sentences"
  })
};

function plan(format, { withScope }) {
  return {
    schemaVersion: EPISODE_PLAN_SCHEMA_VERSION,
    requestedPracticeFormat: format,
    selectedPracticeFormat: format,
    selectionReason: "The learner asked for this format.",
    confidence: 0.9,
    interpretedGoal: "Practise the learner's current lesson focus.",
    groundingMode: GROUNDING_MODES.TOPIC_INSPIRED,
    observedMaterial: emptyMaterial(),
    generatedSupportingMaterial: emptyMaterial(),
    generationBrief: {
      kind: format,
      ...BRIEFS[format](),
      ...(withScope ? { learnerScope: SCOPE } : {}),
      generationConstraints: withScope ? [SCOPE] : ["keep it natural"]
    }
  };
}

function adapt(format, options) {
  const text = options.withScope ? prepared : "Practise the pattern.";
  const result = adaptEpisodePlanToGenerationInput(
    { input: { text, images: [] }, practiceFormat: format, targetDurationSec: 300, practiceLength: "normal" },
    plan(format, options)
  );
  assert.equal(result.ok, true, `${format}: ${JSON.stringify(result)}`);
  return result.plannedGenerationInput;
}

// ---------------------------------------------------------------------------
// Contract: the planner declares the scope; it is exclusive with the level
// ---------------------------------------------------------------------------

test("the brief accepts an optional bounded learnerScope for Progressive and Guided only", () => {
  for (const format of Object.keys(BRIEFS)) {
    const base = plan(format, { withScope: false }).generationBrief;
    assert.equal(validateGenerationBrief(base, format).ok, true, `${format} without a scope is unchanged`);
    assert.equal(validateGenerationBrief({ ...base, learnerScope: SCOPE }, format).ok, true, `${format} with a scope`);
    for (const bad of ["", "   ", null, 5, "x".repeat(BRIEF_LEARNER_SCOPE_MAX_CHARS + 1)]) {
      assert.equal(validateGenerationBrief({ ...base, learnerScope: bad }, format).ok, false, `${format}: ${String(bad).slice(0, 12)}`);
    }
  }
  // Dialogue never had the field; it stays unsupported rather than silently ignored.
  const dialogue = { kind: "dialogue_practice", scenario: "s", communicativeObjective: "o", targetLanguageOrMaterial: "t", generationConstraints: ["c"] };
  assert.equal(validateGenerationBrief(dialogue, "dialogue_practice").ok, true);
  assert.equal(validateGenerationBrief({ ...dialogue, learnerScope: SCOPE }, "dialogue_practice").ok, false);
});

test("the planner prompt tells the model when to set learnerScope, and forbids guessing an equivalent level", () => {
  const { systemPrompt } = buildEpisodePlannerPrompt({ practiceFormat: "progressive_sentence_drill", input: { text: prepared, images: [] } });
  const rule = systemPrompt.slice(systemPrompt.indexOf("LEARNER SCOPE"), systemPrompt.indexOf("SELECTABLE FORMATS"));
  assert.match(rule, /learnerScope is\s+OPTIONAL/);
  assert.match(rule, /ONLY when they stated one/);
  assert.match(rule, /replaces the application's\s+default level/);
  assert.match(rule, /never guess, convert or restate it as another level, textbook\s+series or CEFR grade/);
  assert.equal(DEFAULT_LABEL.test(rule), false);
  assert.match(systemPrompt, new RegExp(`"learnerScope": "non-empty string, at most ${BRIEF_LEARNER_SCOPE_MAX_CHARS} characters"`));
});

test("with a stated scope the generator input carries the scope and NO level; the planned input stays valid", () => {
  for (const format of Object.keys(BRIEFS)) {
    const planned = adapt(format, { withScope: true });
    assert.equal(planned.generatorInput.learnerScope, SCOPE, format);
    assert.equal("learnerLevel" in planned.generatorInput, false, `${format} must not also carry the default level`);
    assert.equal(validatePlannedGenerationInput(planned).ok, true, format);
    assert.ok(planned.adaptationDiagnostics.appliedPlanFields.includes("generationBrief.learnerScope"));

    // The same text carried by the constraints still reaches the generator.
    const service = buildGenerationServiceInput(planned);
    assert.equal(service.learnerScope, SCOPE);
    assert.equal("learnerLevel" in service, false);
  }
  const progressive = adapt("progressive_sentence_drill", { withScope: true });
  assert.ok(progressive.generatorInput.topicPreferences.some((entry) => entry.includes("studying lesson 25")));
});

test("without a stated scope nothing changes: the settings level is sent exactly as before", () => {
  for (const format of Object.keys(BRIEFS)) {
    const planned = adapt(format, { withScope: false });
    assert.equal(planned.generatorInput.learnerLevel, "genki_16", format);
    assert.equal("learnerScope" in planned.generatorInput, false, format);
    assert.equal(validatePlannedGenerationInput(planned).ok, true);
    const service = buildGenerationServiceInput(planned);
    assert.equal(service.learnerLevel, "genki_16");
    assert.equal("learnerScope" in service, false);
    assert.equal(planned.adaptationDiagnostics.appliedPlanFields.includes("generationBrief.learnerScope"), false);
  }
});

test("the contract rejects both a level and a scope, a missing Progressive level, and an invalid scope", () => {
  const withScope = adapt("progressive_sentence_drill", { withScope: true });
  const both = structuredClone(withScope);
  both.generatorInput.learnerLevel = "genki_16";
  assert.equal(validatePlannedGenerationInput(both).ok, false);

  const neither = structuredClone(withScope);
  delete neither.generatorInput.learnerScope;
  assert.equal(validatePlannedGenerationInput(neither).ok, false, "Progressive still needs a level or a scope");

  for (const bad of ["", "  ", 7, "x".repeat(BRIEF_LEARNER_SCOPE_MAX_CHARS + 1)]) {
    const invalid = structuredClone(withScope);
    invalid.generatorInput.learnerScope = bad;
    assert.equal(validatePlannedGenerationInput(invalid).ok, false, String(bad).slice(0, 10));
  }

  // A stated level must still be a known level (strict validation is kept).
  const unknownLevel = adapt("progressive_sentence_drill", { withScope: false });
  unknownLevel.generatorInput.learnerLevel = "minna_25";
  assert.equal(validatePlannedGenerationInput(unknownLevel).ok, false);

  // Guided may carry neither (as before) but never both.
  const guided = adapt("guided_grammar_lesson", { withScope: true });
  const guidedBoth = structuredClone(guided);
  guidedBoth.generatorInput.learnerLevel = "genki_16";
  assert.equal(validatePlannedGenerationInput(guidedBoth).ok, false);
  const guidedNeither = structuredClone(guided);
  delete guidedNeither.generatorInput.learnerScope;
  assert.equal(validatePlannedGenerationInput(guidedNeither).ok, true);
});

// ---------------------------------------------------------------------------
// Prompts: the scope is the only level statement, in generation and in review
// ---------------------------------------------------------------------------

test("the Progressive generation and review prompts state the scope and never the default level", () => {
  const generation = buildProgressiveGrammarDrillPass1Prompt({ grammarTarget: TARA, learnerScope: SCOPE, requestedPairCount: 8 });
  assert.match(generation, /learnerScope \(stated by the learner; authoritative, no other level applies\)/);
  assert.ok(generation.includes(SCOPE));
  assert.equal(/learnerLevel:/.test(generation), false);
  assert.equal(DEFAULT_LABEL.test(generation), false);

  const review = buildProgressiveReviewPrompt({ grammarTarget: TARA, learnerScope: SCOPE }, [
    { id: "ps-pair-1", russianMeaning: "x", japaneseSentence: "y", targetEvidenceSpansJa: ["z"] }
  ]);
  assert.ok(review.includes(SCOPE));
  assert.match(review, /authoritative, no other level applies and none may be inferred/);
  assert.match(review, /"learnerLevelAppropriate": true if the sentence stays within the stated learner scope/);
  assert.equal(/Learner level:/.test(review), false);
  assert.equal(DEFAULT_LABEL.test(review), false);
});

test("the Progressive prompts are unchanged when no scope was stated", () => {
  const generation = buildProgressiveGrammarDrillPass1Prompt({ grammarTarget: TARA, learnerLevel: "genki_16", requestedPairCount: 8 });
  assert.match(generation, /- learnerLevel: genki_16/);
  assert.equal(/learnerScope/.test(generation), false);

  const review = buildProgressiveReviewPrompt({ grammarTarget: TARA, learnerLevel: "genki_16" }, []);
  assert.match(review, /Learner level: genki_16/);
  assert.match(review, /"learnerLevelAppropriate": true if the sentence is appropriate for the learner level/);
  assert.equal(/Learner scope/.test(review), false);
});

// ---------------------------------------------------------------------------
// End to end through the real service: what the provider would actually receive
// ---------------------------------------------------------------------------

function recordingProvider() {
  const prompts = [];
  const pairs = Array.from({ length: 8 }, (_, index) => ({
    russianMeaning: `Если пойдёт дождь, пункт ${index + 1} отменят.`,
    japaneseSentence: `\u96E8\u304C\u964D\u3063\u305F\u3089\u3001\u4E88\u5B9A${index + 1}\u3092\u3084\u3081\u307E\u3059\u3002`,
    targetEvidenceSpansJa: ["\u305F\u3089"],
    estimatedJapaneseSpeechDurationMs: 2500 + index
  }));
  const record = (kind, request) => {
    prompts.push({ kind, prompt: String((request && request.prompt) || ""), context: request && request.context });
  };
  return {
    prompts,
    adapter: {
      mode: "real",
      generatePass1: async (request) => {
        record("progressive_generation", request);
        return { rawOutput: JSON.stringify({ sentencePairs: pairs, diagnostics: [], warnings: [] }) };
      },
      reviewProgressiveGrammarDrill: async (request) => {
        record("progressive_review", request);
        return {
          rawOutput: JSON.stringify(request.items.map((item) => ({
            id: item.id,
            valid: true,
            checks: {
              requestedGrammarUsedCorrectly: true,
              evidenceSpansAccurate: true,
              requestedVariantOrNuancePreserved: true,
              naturalJapanese: true,
              russianMeaningAligned: true,
              learnerLevelAppropriate: true
            },
            reason: null
          })))
        };
      },
      analyzeGuidedGrammar: async (request) => {
        record("guided_analysis", request);
        return { rawOutput: JSON.stringify(buildMockGrammarProfile(request.request)) };
      },
      generateGuidedGrammarLessonContent: async (request) => {
        record("guided_content", request);
        return { rawOutput: JSON.stringify(buildMockLessonContent(request.profile || buildMockGrammarProfile(request.request))) };
      },
      reviewGuidedGrammarLesson: async (request) => {
        record("guided_review", request);
        return { rawOutput: JSON.stringify(buildMockSemanticReview()) };
      }
    }
  };
}

async function runThroughService(format, { withScope }) {
  const provider = recordingProvider();
  const text = withScope ? prepared : "Practise the pattern.";
  const normalized = normalizeEpisodeInputRequest({ input: { text, images: [] }, practiceFormat: format, practiceLength: "normal" });
  assert.equal(normalized.ok, true);
  const adapted = adaptEpisodePlanToGenerationInput(normalized.normalizedRequest, plan(format, { withScope }));
  assert.equal(adapted.ok, true, JSON.stringify(adapted));

  const service = createGenerateLessonService(
    { GENERATION_MODE: "real", SPEECH_MODE: "mock" },
    { adapter: provider.adapter, episodeMode: "podcast_drill_real", episodeSynthesisOptions: SYNTHESIS }
  );
  const executed = await createPlannedGenerationExecutor({ generationService: service }).execute(adapted.plannedGenerationInput, {});
  assert.equal(executed.ok, true, JSON.stringify(executed.errorCodes || executed));
  return { provider, episode: executed.generationResult.generationResult.episode };
}

test("Progressive, end to end: every prompt the provider sees carries the Minna scope and none carries the default level", async () => {
  const { provider, episode } = await runThroughService("progressive_sentence_drill", { withScope: true });

  const kinds = provider.prompts.map((entry) => entry.kind);
  assert.ok(kinds.includes("progressive_generation") && kinds.includes("progressive_review"), kinds.join(","));
  for (const entry of provider.prompts) {
    assert.equal(DEFAULT_LABEL.test(entry.prompt), false, `${entry.kind} must not mention the default level`);
    assert.equal(DEFAULT_LABEL.test(JSON.stringify(entry.context || {})), false, `${entry.kind} context`);
  }
  for (const kind of ["progressive_generation", "progressive_review"]) {
    const entry = provider.prompts.find((candidate) => candidate.kind === kind);
    assert.ok(entry.prompt.includes(SCOPE), `${kind} must state the scope`);
  }
  assert.equal(provider.prompts.find((entry) => entry.kind === "progressive_review").context.learnerScope, SCOPE);

  // The saved episode's own boundary says the same, not the default level.
  assert.equal(episode.learnerBoundary.boundaryText, `Scope: ${SCOPE}`);
  assert.equal(validateEpisodeV1(episode).valid, true);
});

test("Guided, end to end: the analyzer, content and review prompts carry the Minna scope as authoritative and never the default level", async () => {
  const { provider, episode } = await runThroughService("guided_grammar_lesson", { withScope: true });

  const kinds = new Set(provider.prompts.map((entry) => entry.kind));
  for (const kind of ["guided_analysis", "guided_content", "guided_review"]) {
    assert.ok(kinds.has(kind), `${kind} ran`);
  }
  for (const entry of provider.prompts) {
    assert.equal(DEFAULT_LABEL.test(entry.prompt), false, `${entry.kind} must not mention the default level`);
  }
  const analysis = provider.prompts.find((entry) => entry.kind === "guided_analysis");
  assert.ok(analysis.prompt.includes(SCOPE));
  assert.match(analysis.prompt, /authoritative, no other level applies and none may be inferred/);
  assert.equal(/Learner level:/.test(analysis.prompt), false);
  assert.ok(provider.prompts.find((entry) => entry.kind === "guided_review").prompt.includes(SCOPE));
  // The content prompt used to be built without the request, so the scope only reached
  // it indirectly through the analyzed profile.
  const content = provider.prompts.find((entry) => entry.kind === "guided_content");
  assert.ok(content.prompt.includes(SCOPE), "the content prompt must state the scope itself");
  assert.match(content.prompt, /authoritative, no other level applies and none may be inferred/);
  assert.equal(validateEpisodeV1(episode).valid, true);
});

test("without a stated scope the default level still reaches Progressive and Guided as before", async () => {
  const progressive = await runThroughService("progressive_sentence_drill", { withScope: false });
  const generation = progressive.provider.prompts.find((entry) => entry.kind === "progressive_generation");
  assert.match(generation.prompt, /- learnerLevel: genki_16/);
  const review = progressive.provider.prompts.find((entry) => entry.kind === "progressive_review");
  assert.match(review.prompt, /Learner level: genki_16/);
  assert.equal(progressive.episode.learnerBoundary.boundaryText, "Level: genki_16");

  const guided = await runThroughService("guided_grammar_lesson", { withScope: false });
  const analysis = guided.provider.prompts.find((entry) => entry.kind === "guided_analysis");
  assert.match(analysis.prompt, /Learner level: genki_16/);
  assert.equal(/Learner's stated course scope/.test(analysis.prompt), false);
  const content = guided.provider.prompts.find((entry) => entry.kind === "guided_content");
  assert.equal(/Learner's stated course scope/.test(content.prompt), false, "the content prompt is unchanged without a scope");
});

// ---------------------------------------------------------------------------
// Active Production and Dialogue are untouched
// ---------------------------------------------------------------------------

test("Active Production and Dialogue are unchanged: no level label, the scope still travels as boundary text", () => {
  const baseActive = {
    kind: "active_production_drill",
    productionObjective: "say sentences unaided",
    targetLanguageOrMaterial: `${TARA}, ${TEMO}`,
    learnerScope: SCOPE,
    generationConstraints: [SCOPE]
  };
  const dialogue = {
    kind: "dialogue_practice",
    scenario: "weekend plans",
    communicativeObjective: "arrange to meet",
    targetLanguageOrMaterial: `${TARA}, ${TEMO}`,
    generationConstraints: [SCOPE]
  };
  for (const [format, brief] of [["active_production_drill", baseActive], ["dialogue_practice", dialogue]]) {
    const result = adaptEpisodePlanToGenerationInput(
      { input: { text: prepared, images: [] }, practiceFormat: format, targetDurationSec: 300, practiceLength: "normal" },
      { ...plan("progressive_sentence_drill", { withScope: false }), requestedPracticeFormat: format, selectedPracticeFormat: format, generationBrief: brief }
    );
    assert.equal(result.ok, true, format);
    const generatorInput = result.plannedGenerationInput.generatorInput;
    assert.equal("learnerLevel" in generatorInput, false, format);
    assert.equal("learnerScope" in generatorInput, false, `${format} keeps its own field names`);
    assert.match(generatorInput.learnerBoundaryText, /studying lesson 25/);
    const service = buildGenerationServiceInput(result.plannedGenerationInput);
    assert.equal("learnerLevel" in service, false);
    assert.equal("learnerScope" in service, false);
  }
});
