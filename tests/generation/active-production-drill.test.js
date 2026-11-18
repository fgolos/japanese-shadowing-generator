"use strict";

// Active Production Drill (Issue #19). Everything runs offline: the generator is
// driven by scripted providers, and the audio topology is checked on the
// assembled episode. A scripted reviewer cannot prove linguistic quality; the
// fixture sentences here were checked by hand and the real reviewer is the gate
// for provider output.

const test = require("node:test");
const assert = require("node:assert/strict");

const policy = require("../../server/generation/activeProductionDrillPolicy");
const { buildActiveProductionDrillEpisode } = require("../../server/generation/activeProductionDrillEpisodeBuilder");
const { createActiveProductionDrillGenerator } = require("../../server/generation/activeProductionDrillGenerator");
const { buildActiveProductionDrillPrompt } = require("../../server/generation/activeProductionDrillPromptBuilder");
const {
  ACTIVE_PRODUCTION_REVIEW_CHECKS,
  buildActiveProductionReviewPrompt
} = require("../../server/generation/activeProductionDrillReviewer");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const { exportEpisodeScript } = require("../../server/generation/episodeScriptExporter");
const { validateGenerationBrief } = require("../../server/generation/episodePlanContract");
const { buildEpisodePlannerPrompt } = require("../../server/generation/episodePlannerPromptBuilder");
const { adaptEpisodePlanToGenerationInput } = require("../../server/generation/episodePlanToGenerationInputAdapter");
const { buildGenerationServiceInput } = require("../../server/generation/plannedGenerationExecutor");
const { getSupportedGroundingModes } = require("../../server/generation/groundingPolicy");

const items10 = () => policy.buildMockItems(10);

function buildEpisode(items) {
  return buildActiveProductionDrillEpisode({
    items,
    topic: "Условные и уступительные предложения",
    grammarFocus: "～たら／～ても",
    learnerBoundaryText: "Minna no Nihongo I, уроки 1–25",
    bannedConcepts: []
  });
}

function practiceSteps(episode) {
  return episode.sections[1].steps;
}

function mutated(mutate) {
  const episode = buildEpisode(items10());
  mutate(episode, practiceSteps(episode));
  return validateEpisodeV1(episode);
}

// ---------------------------------------------------------------------------
// Policy: windows and structural item checks
// ---------------------------------------------------------------------------

test("production window grows with the model and stays inside 5-10 s; repeat pause stays inside 2-4 s", () => {
  const measured = [4, 8, 12, 16, 20, 26, 40].map((chars) => {
    const model = "あ".repeat(chars);
    return { chars, window: policy.resolveProductionWindowMs(model), repeat: policy.resolveRepeatWindowMs(model) };
  });
  for (const entry of measured) {
    assert.ok(entry.window >= 5000 && entry.window <= 10000, `window ${entry.window} for ${entry.chars}`);
    assert.ok(entry.repeat >= 2000 && entry.repeat <= 4000, `repeat ${entry.repeat} for ${entry.chars}`);
  }
  for (let index = 1; index < measured.length; index += 1) {
    assert.ok(measured[index].window >= measured[index - 1].window);
    assert.ok(measured[index].repeat >= measured[index - 1].repeat);
  }
  // Ordinary sentences land in the 6-8 s band the format is designed around.
  assert.ok(policy.resolveProductionWindowMs("あ".repeat(14)) >= 6000);
  assert.ok(policy.resolveProductionWindowMs("あ".repeat(26)) <= 8000);
});

test("cue validation rejects English, Japanese, grammar hints and instructions but keeps short Russian cues", () => {
  assert.equal(policy.detectCueProblem("Попроси воды."), null);
  assert.equal(policy.detectCueProblem("Если завтра будет дождь, я останусь дома."), null);
  assert.equal(policy.detectCueProblem("Скажи, что завтра пойдёшь в IKEA."), null);
  assert.equal(policy.detectCueProblem("Да, I'll come tomorrow."), "cue_contains_english");
  assert.equal(policy.detectCueProblem("Если будет дождь, 家にいます."), "cue_contains_japanese");
  assert.equal(policy.detectCueProblem("It will rain tomorrow."), "cue_not_russian");
  assert.equal(policy.detectCueProblem("Используй условную форму: если будет дождь."), "cue_is_instruction_or_hint");
  assert.equal(policy.detectCueProblem("Скажи по-японски: я куплю."), "cue_is_instruction_or_hint");
  assert.equal(policy.detectCueProblem("Теперь послушай и повтори."), "cue_is_instruction_or_hint");
  assert.equal(policy.detectCueProblem("Первое. Второе. Третье."), "cue_too_long");
  assert.equal(policy.detectCueProblem("  "), "cue_empty");
});

test("model validation requires one Japanese sentence without other scripts or meta language", () => {
  assert.equal(policy.detectModelProblem("高くても、買います。"), null);
  assert.equal(policy.detectModelProblem("takakutemo kaimasu"), "model_not_japanese");
  assert.equal(policy.detectModelProblem("買います。 (kaimasu)"), "model_contains_other_script");
  assert.equal(policy.detectModelProblem("買います。Купить."), "model_contains_other_script");
  assert.equal(policy.detectModelProblem("雨が降ったら、行きません。（あめがふったら）"), "model_contains_other_script");
  assert.equal(policy.detectModelProblem("これは例文です。"), "model_meta_language");
  assert.equal(policy.detectModelProblem("朝起きます。顔を洗います。歯をみがきます。"), "model_too_long");
});

test("item validation checks count, duplicates and every item", () => {
  assert.equal(policy.validateProductionItems(items10(), 10).valid, true);
  assert.equal(policy.validateProductionItems(items10(), 8).errorCode, "ACTIVE_PRODUCTION_DRILL_INVALID_ITEM_COUNT");

  const duplicated = items10();
  duplicated[3] = { ...duplicated[0] };
  const result = policy.validateProductionItems(duplicated, 10);
  assert.equal(result.valid, false);
  assert.deepEqual(result.diagnostics, ["item_4=duplicate_item"]);

  const broken = items10();
  broken[1] = { russianCue: "Hello there", japaneseModel: "高くても、買います。" };
  assert.deepEqual(policy.validateProductionItems(broken, 10).diagnostics, ["item_2=cue_not_russian"]);
});

test("the offline fixture is a valid, unique set of 14 items", () => {
  const all = policy.buildMockItems(14);
  assert.equal(all.length, 14);
  assert.equal(policy.validateProductionItems(all, 14).valid, true);
  assert.equal(new Set(all.map((item) => item.japaneseModel)).size, 14);
});

// ---------------------------------------------------------------------------
// Episode builder: topology on the assembled episode
// ---------------------------------------------------------------------------

test("the built episode is a valid active_production_drill with 10 unique prompts", () => {
  const episode = buildEpisode(items10());
  const validation = validateEpisodeV1(episode);
  assert.equal(validation.valid, true, validation.diagnostics.join(" | "));
  assert.equal(episode.episode_type, "active_production_drill");
  assert.deepEqual(episode.sections.map((section) => section.type), policy.SECTION_ORDER);

  const steps = practiceSteps(episode);
  assert.equal(steps.length, 20);
  const models = steps.filter((step) => step.role === policy.MODEL_JAPANESE_ROLE).map((step) => step.text);
  assert.equal(new Set(models).size, 10);
});

test("each item is a Russian cue with a silent window, then ONE Japanese model, then a repeat pause", () => {
  const steps = practiceSteps(buildEpisode(items10()));
  for (let index = 0; index < steps.length; index += 2) {
    const [cue, model] = [steps[index], steps[index + 1]];
    assert.equal(cue.role, "narrator_ru");
    assert.equal(cue.interaction, "answer");
    assert.equal(cue.expectsLearnerResponse, true);
    assert.ok(cue.pauseAfterMs >= 5000 && cue.pauseAfterMs <= 10000);
    assert.doesNotMatch(cue.text, /[\u3040-\u30FF\u4E00-\u9FFF]/);

    assert.equal(model.role, policy.MODEL_JAPANESE_ROLE);
    assert.equal(model.interaction, "repeat");
    assert.ok(model.pauseAfterMs >= 2000 && model.pauseAfterMs <= 4000);
    assert.equal(model.pauseAfterMs, policy.resolveRepeatWindowMs(model.text));
    assert.equal(cue.pauseAfterMs, policy.resolveProductionWindowMs(model.text));
  }
});

test("no Japanese is audible before its answer window, and one voice speaks every model", () => {
  const episode = buildEpisode(items10());
  const steps = practiceSteps(episode);
  const firstJapanese = steps.findIndex((step) => /_ja$/.test(step.role));
  assert.equal(firstJapanese, 1, "the first Japanese step must follow the first cue");
  assert.ok(steps[0].pauseAfterMs >= 5000);

  // The intro and outro carry no Japanese and no English.
  for (const section of [episode.sections[0], episode.sections[2]]) {
    assert.equal(section.steps.length, 1);
    assert.equal(section.steps[0].role, "narrator_ru");
    assert.doesNotMatch(section.steps[0].text, /[\u3040-\u30FF\u4E00-\u9FFFA-Za-z]/);
  }

  const modelRoles = new Set(steps.filter((step) => /_ja$/.test(step.role)).map((step) => step.role));
  assert.equal(modelRoles.size, 1, "a voice that varies could reveal the answer");
  assert.equal(episode.sections.flatMap((section) => section.steps).some((step) => step.role === "narrator_en"), false);
});

test("the narration is compact Russian only", () => {
  const episode = buildEpisode(items10());
  const intro = episode.sections[0].steps[0].text;
  const outro = episode.sections[2].steps[0].text;
  assert.ok(intro.length <= 120, `intro too long: ${intro.length}`);
  assert.ok(outro.length <= 30);
  assert.match(intro, /по-японски/);
});

test("the exported script labels the Russian cues and the Japanese models", () => {
  const script = exportEpisodeScript(buildEpisode(items10())).text;
  assert.match(script, /\[RU\] Если завтра будет дождь/);
  assert.match(script, /\[JP Female\] 明日雨が降ったら/);
  assert.equal(script.includes("[EN]"), false);
});

test("the builder refuses invalid items", () => {
  assert.throws(() => buildActiveProductionDrillEpisode({ items: [] }), /invalid/i);
  assert.throws(
    () => buildActiveProductionDrillEpisode({ items: [{ russianCue: "Да, I'll come", japaneseModel: "行きます。" }] }),
    /invalid/i
  );
});

// ---------------------------------------------------------------------------
// Episode contract: negative cases
// ---------------------------------------------------------------------------

test("contract rejects a model that is heard before its cue (answer leakage by order)", () => {
  const result = mutated((episode, steps) => {
    [steps[0], steps[1]] = [steps[1], steps[0]];
  });
  assert.equal(result.valid, false);
});

test("contract rejects a missing or too short silent window", () => {
  assert.equal(mutated((_e, steps) => { steps[0].pauseAfterMs = 0; }).valid, false);
  assert.equal(mutated((_e, steps) => { steps[0].pauseAfterMs = 2000; }).valid, false);
  assert.equal(mutated((_e, steps) => { steps[0].expectsLearnerResponse = false; }).valid, false);
  assert.equal(mutated((_e, steps) => { steps[0].interaction = "listen"; }).valid, false);
});

test("contract rejects a Japanese cue, Japanese spoken text in a cue, and an English cue", () => {
  assert.equal(mutated((_e, steps) => { steps[0].text = "家にいます。"; }).valid, false);
  assert.equal(mutated((_e, steps) => { steps[0].speechText = steps[1].text; }).valid, false);
  assert.equal(mutated((_e, steps) => { steps[0].text = "Да, I'll come tomorrow."; }).valid, false);
  assert.equal(mutated((_e, steps) => { steps[0].role = "narrator_en"; }).valid, false);
});

test("contract rejects role mismatches and a model voice that changes between items", () => {
  assert.equal(mutated((_e, steps) => { steps[1].role = "narrator_ru"; }).valid, false);
  assert.equal(mutated((_e, steps) => { steps[3].role = "speaker_male_ja"; }).valid, false);
});

test("contract rejects a missing repeat pause, a leaked grammar label and duplicate items", () => {
  assert.equal(mutated((_e, steps) => { steps[1].pauseAfterMs = 0; }).valid, false);
  assert.equal(mutated((_e, steps) => { steps[1].interaction = "listen"; }).valid, false);
  assert.equal(mutated((_e, steps) => { steps[0].text = "Используй форму たら: если будет дождь."; }).valid, false);
  assert.equal(mutated((_e, steps) => { steps[2].text = steps[0].text; steps[3].text = steps[1].text; }).valid, false);
});

test("contract rejects a replayed cue or model, which would repeat the Japanese before the next window", () => {
  assert.equal(mutated((_e, steps) => { steps[1].repeatCount = 3; }).valid, false);
  assert.equal(mutated((_e, steps) => { steps[0].repeatCount = 2; }).valid, false);
});

test("contract rejects wrong section order and an English or two-step boundary", () => {
  assert.equal(mutated((episode) => { episode.sections.reverse(); }).valid, false);
  assert.equal(mutated((episode) => { episode.sections[0].steps[0].role = "narrator_en"; }).valid, false);
  assert.equal(mutated((episode) => {
    episode.sections[2].steps.push({ ...episode.sections[2].steps[0], id: "ap-outro-2" });
  }).valid, false);
});

// ---------------------------------------------------------------------------
// Generator: repair loop, fail-closed behavior and diagnostics
// ---------------------------------------------------------------------------

function realAdapter({ generations, reviews, generationPrompts = [], reviewPrompts = [] }) {
  let generationCall = 0;
  let reviewCall = 0;
  return {
    generationPrompts,
    reviewPrompts,
    generateActiveProductionDrill: async ({ prompt }) => {
      generationPrompts.push(prompt);
      const next = generations[Math.min(generationCall, generations.length - 1)];
      generationCall += 1;
      return { rawOutput: typeof next === "string" ? next : JSON.stringify({ items: next }) };
    },
    reviewActiveProductionDrill: async ({ prompt, items }) => {
      reviewPrompts.push(prompt);
      const verdict = reviews[Math.min(reviewCall, reviews.length - 1)];
      reviewCall += 1;
      return { rawOutput: JSON.stringify(verdict(items)) };
    },
    calls: () => ({ generation: generationCall, review: reviewCall })
  };
}

function allValid(items) {
  return items.map((item) => ({
    id: item.id,
    valid: true,
    checks: Object.fromEntries(ACTIVE_PRODUCTION_REVIEW_CHECKS.map((name) => [name, true])),
    reason: null
  }));
}

function rejectItem(position, failedCheck, reason) {
  return (items) => items.map((item, index) => {
    const bad = index === position - 1;
    return {
      id: item.id,
      valid: !bad,
      checks: Object.fromEntries(ACTIVE_PRODUCTION_REVIEW_CHECKS.map((name) => [name, !(bad && name === failedCheck)])),
      reason: bad ? reason : null
    };
  });
}

const REAL_ENV = { GENERATION_MODE: "real" };

test("mock mode generates the normal-length episode without any adapter", async () => {
  const generator = createActiveProductionDrillGenerator({ GENERATION_MODE: "mock" }, {});
  const result = await generator.generate({ topic: "x", grammarFocus: "y", practiceLength: "normal" });
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 10);
  assert.equal(validateEpisodeV1(result.episode).valid, true);
});

test("real mode generates and reviews through the adapter", async () => {
  const adapter = realAdapter({ generations: [items10()], reviews: [allValid] });
  const generator = createActiveProductionDrillGenerator(REAL_ENV, { adapter });
  const result = await generator.generate({
    topic: "говорить сам",
    grammarFocus: "～たら／～ても",
    learnerBoundaryText: "Minna no Nihongo I, уроки 1–25",
    practiceLength: "normal"
  });
  assert.equal(result.ok, true);
  assert.deepEqual(adapter.calls(), { generation: 1, review: 1 });
  assert.match(adapter.generationPrompts[0], /Minna no Nihongo I, уроки 1–25/);
});

test("a rejected item is repaired: the next prompt carries its position, text and fixed hint, never reviewer prose", async () => {
  const reviewerProse = "UNIQUE_REVIEWER_PROSE_ABOUT_TENSE";
  const adapter = realAdapter({
    generations: [items10()],
    reviews: [rejectItem(4, "modelRealizesCueMeaning", reviewerProse), allValid]
  });
  const generator = createActiveProductionDrillGenerator(REAL_ENV, { adapter });
  const result = await generator.generate({ topic: "t", grammarFocus: "g", practiceLength: "normal" });

  assert.equal(result.ok, true);
  assert.deepEqual(adapter.calls(), { generation: 2, review: 2 });
  const repairPrompt = adapter.generationPrompts[1];
  assert.match(repairPrompt, /item 4/);
  assert.match(repairPrompt, /Если будет время, пойдём вместе в кино\./);
  assert.match(repairPrompt, /modelRealizesCueMeaning/);
  assert.equal(repairPrompt.includes(reviewerProse), false);
  assert.equal(adapter.generationPrompts[0].includes("previous attempt"), false);
  // Each candidate is reviewed on its own, without earlier feedback.
  assert.equal(adapter.reviewPrompts[1].includes("modelRealizesCueMeaning (the"), false);
});

test("a structural failure is repaired with a hint and does not reach the reviewer", async () => {
  const broken = items10();
  broken[2] = { russianCue: "Да, I'll come tomorrow.", japaneseModel: "明日行きます。" };
  const adapter = realAdapter({ generations: [broken, items10()], reviews: [allValid] });
  const generator = createActiveProductionDrillGenerator(REAL_ENV, { adapter });
  const result = await generator.generate({ topic: "t", grammarFocus: "g", practiceLength: "normal" });

  assert.equal(result.ok, true);
  assert.deepEqual(adapter.calls(), { generation: 2, review: 1 });
  assert.match(adapter.generationPrompts[1], /item 3: the cue must be Russian only/);
});

test("repair stops after three attempts with code-only diagnostics", async () => {
  const reviewerProse = "PRIVATE_REVIEWER_REASON";
  const adapter = realAdapter({
    generations: [items10()],
    reviews: [rejectItem(2, "naturalJapanese", reviewerProse)]
  });
  const generator = createActiveProductionDrillGenerator(REAL_ENV, { adapter });
  const result = await generator.generate({ topic: "t", grammarFocus: "g", practiceLength: "normal" });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "ACTIVE_PRODUCTION_DRILL_REVIEW_REJECTED");
  assert.deepEqual(adapter.calls(), { generation: 3, review: 3 });
  assert.ok(result.diagnostics.includes("attempt_3_rejected_item_2=naturalJapanese"));
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(reviewerProse), false);
  assert.equal(serialized.includes("高くても"), false, "diagnostics must not echo content");
});

test("a malformed review stops the run instead of regenerating", async () => {
  const adapter = realAdapter({
    generations: [items10()],
    reviews: [(items) => items.map((item) => ({ id: item.id, valid: true, checks: { naturalJapanese: true }, reason: null }))]
  });
  const generator = createActiveProductionDrillGenerator(REAL_ENV, { adapter });
  const result = await generator.generate({ topic: "t", grammarFocus: "g", practiceLength: "normal" });
  assert.equal(result.ok, false);
  assert.equal(adapter.calls().generation, 1);
});

test("real mode fails closed without a reviewer or a provider", async () => {
  const noReviewer = { generateActiveProductionDrill: async () => ({ rawOutput: JSON.stringify({ items: items10() }) }) };
  const withoutReviewer = await createActiveProductionDrillGenerator(REAL_ENV, { adapter: noReviewer })
    .generate({ topic: "t", grammarFocus: "g", practiceLength: "normal" });
  assert.equal(withoutReviewer.ok, false);
  assert.equal(withoutReviewer.errorCode, "ACTIVE_PRODUCTION_DRILL_REVIEWER_UNAVAILABLE");

  const withoutProvider = await createActiveProductionDrillGenerator(REAL_ENV, {})
    .generate({ topic: "t", grammarFocus: "g", practiceLength: "normal" });
  assert.equal(withoutProvider.ok, false);
  assert.equal(withoutProvider.errorCode, "ACTIVE_PRODUCTION_DRILL_GENERATION_INVALID");
});

test("unparseable provider output is retried, then fails with a structural code", async () => {
  const adapter = realAdapter({ generations: ["not json"], reviews: [allValid] });
  const result = await createActiveProductionDrillGenerator(REAL_ENV, { adapter })
    .generate({ topic: "t", grammarFocus: "g", practiceLength: "normal" });
  assert.equal(result.ok, false);
  assert.equal(adapter.calls().generation, 3);
  assert.ok(result.diagnostics.includes("attempt_3_structural_output_not_json"));
});

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

test("the generation prompt demands exactly N Russian cues and natural Japanese models and does not assume a level", () => {
  const prompt = buildActiveProductionDrillPrompt({
    topic: "t",
    grammarFocus: "～たら／～ても",
    learnerBoundaryText: "",
    requestedCount: 10
  });
  assert.match(prompt, /exactly 10 items/);
  assert.match(prompt, /Natural Russian only/);
  assert.match(prompt, /never a grammar label/);
  assert.match(prompt, /ONE good answer/);
  assert.match(prompt, /not specified; use simple, common beginner Japanese/);
  assert.equal(/genki/i.test(prompt), false);
});

test("the prompts choose ты or вы from the relationship and allow other valid phrasings", () => {
  const generation = buildActiveProductionDrillPrompt({ requestedCount: 6 });
  assert.match(generation, /not from the Japanese verb form/);
  assert.match(generation, /です\/ます between friends or acquaintances may well be ты/);

  const review = buildActiveProductionReviewPrompt({}, [{ id: "ap-item-1", russianCue: "Да.", japaneseModel: "はい。" }]);
  assert.match(review, /polite です\/ます between friends or acquaintances may well be ты/);
  assert.match(review, /Another valid phrasing is NOT a failure/);
  assert.match(review, /English words or clauses are not allowed/);
  assert.match(review, /Wi-Fi or IKEA/);
});

// ---------------------------------------------------------------------------
// Planner, grounding and execution wiring
// ---------------------------------------------------------------------------

const validBrief = () => ({
  kind: "active_production_drill",
  productionObjective: "say conditional sentences without help",
  targetLanguageOrMaterial: "～たら／～ても",
  learnerScope: "Minna no Nihongo I, lessons 1-25",
  generationConstraints: ["everyday situations"]
});

test("the brief contract accepts a complete brief and rejects missing or extra fields", () => {
  assert.equal(validateGenerationBrief(validBrief(), "active_production_drill").ok, true);
  const { learnerScope: _removed, ...incomplete } = validBrief();
  assert.equal(validateGenerationBrief(incomplete, "active_production_drill").ok, false);
  assert.equal(validateGenerationBrief({ ...validBrief(), extra: "x" }, "active_production_drill").ok, false);
});

test("the planner prompt offers the format with Auto selection guidance", () => {
  const prompt = buildEpisodePlannerPrompt({ practiceFormat: "auto", input: { text: "Хочу тренироваться говорить." } });
  const text = typeof prompt === "string" ? prompt : JSON.stringify(prompt);
  assert.match(text, /active_production_drill/);
  assert.match(text, /productionObjective/);
  assert.match(text, /producing sentences themselves/);
});

test("it supports only topic_inspired grounding, so a source-bound request fails closed", () => {
  assert.deepEqual(getSupportedGroundingModes("active_production_drill"), ["topic_inspired"]);
});

function plannedInput() {
  const plan = {
    schemaVersion: "episode_plan_v1",
    requestedPracticeFormat: "auto",
    selectedPracticeFormat: "active_production_drill",
    selectionReason: "x",
    confidence: 0.9,
    interpretedGoal: "Practise producing sentences.",
    groundingMode: "topic_inspired",
    observedMaterial: { grammarPoints: [], vocabulary: [], examples: [], instructions: [] },
    generatedSupportingMaterial: { grammarPoints: [], vocabulary: [], examples: [], instructions: [] },
    generationBrief: validBrief()
  };
  return adaptEpisodePlanToGenerationInput(
    { input: { text: "Хочу тренироваться говорить сам.", images: [] }, practiceFormat: "auto", targetDurationSec: 300 },
    plan
  );
}

test("the planner's learner scope reaches the generator and the request level is not substituted", () => {
  const adapted = plannedInput();
  assert.equal(adapted.ok, true, JSON.stringify(adapted));
  const generatorInput = adapted.plannedGenerationInput.generatorInput;
  assert.equal(generatorInput.kind, "active_production_drill");
  assert.match(generatorInput.learnerBoundaryText, /Minna no Nihongo I, lessons 1-25/);
  assert.equal("learnerLevel" in generatorInput, false);

  const serviceInput = buildGenerationServiceInput(adapted.plannedGenerationInput);
  assert.equal(serviceInput.canonicalEpisodeType, "active_production_drill");
  assert.equal(serviceInput.grammarFocus, "～たら／～ても");
  assert.match(serviceInput.learnerBoundaryText, /lessons 1-25/);
  assert.equal("learnerLevel" in serviceInput, false);
});
