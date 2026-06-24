const test = require("node:test");
const assert = require("node:assert/strict");

const { buildPodcastDrillEpisode } = require("../../server/generation/podcastDrillEpisodeBuilder");
const { buildProgressiveGrammarDrillEpisode } = require("../../server/generation/progressiveGrammarDrillEpisodeBuilder");
const { buildVocabularyDrillEpisode } = require("../../server/generation/vocabularyDrillEpisodeBuilder");
const { buildTextbookExerciseDrillEpisode } = require("../../server/generation/textbookExerciseDrillEpisodeBuilder");
const {
  budgetEpisodeDuration,
  estimateEpisodeDurationMs,
  isPracticeSection,
  MAX_REPEAT_COUNT,
  MIN_PAUSE_MS,
  MAX_PAUSE_MS
} = require("../../server/generation/episodeDurationBudgeter");

// Stage 4 acceptance matrix: 4 canonical episode types x {180, 300, 420}s.
//
// These fixtures are fully offline (no Azure, no network). Each canonical episode
// is built ONCE from fixed deterministic input; the unique content is invariant
// across target durations. The shared budgeter is then asked to fit that fixed
// content into each target. We assert that targetDurationSec changes HOW the
// content is practised (passes / repeats / pauses) and never WHAT or HOW MUCH
// unique content exists.

const DURATIONS = [180, 300, 420];

// --- Fixed offline inputs ---------------------------------------------------

const TRANSFORMATION_ANALYSIS = {
  schemaVersion: "textbook_exercise_analysis_v1",
  exerciseKind: "form_transformation",
  confidence: 0.97,
  objective: {
    description: "Convert polite to plain while preserving tense and polarity.",
    fromForm: "polite",
    toForm: "plain",
    mustPreserve: ["tense", "polarity", "meaning"]
  },
  items: [
    { id: "item-1", englishMeaning: "I eat sushi.", sourcePromptJa: "私は寿司を食べます。", answerJa: "私は寿司を食べる。" },
    { id: "item-2", englishMeaning: "I do not drink coffee.", sourcePromptJa: "私はコーヒーを飲みません。", answerJa: "私はコーヒーを飲まない。" },
    { id: "item-3", englishMeaning: "She reads a book.", sourcePromptJa: "彼女は本を読みます。", answerJa: "彼女は本を読む。" },
    { id: "item-4", englishMeaning: "He goes to school.", sourcePromptJa: "彼は学校へ行きます。", answerJa: "彼は学校へ行く。" },
    { id: "item-5", englishMeaning: "It is quiet.", sourcePromptJa: "ここは静かです。", answerJa: "ここは静かだ。" },
    { id: "item-6", englishMeaning: "The teacher is kind.", sourcePromptJa: "先生は親切です。", answerJa: "先生は親切だ。" },
    { id: "item-7", englishMeaning: "This town is near.", sourcePromptJa: "この町は近いです。", answerJa: "この町は近い。" },
    { id: "item-8", englishMeaning: "I studied yesterday.", sourcePromptJa: "昨日は勉強しました。", answerJa: "昨日は勉強した。" }
  ],
  ambiguities: [],
  diagnostics: []
};

const VOCABULARY_ITEMS = [
  { id: "item-1", wordJa: "勉強", readingKana: "べんきょう", pronunciations: [], meaningEn: "study", collocationJa: "毎日勉強する。", collocationMeaningEn: "study every day.", exampleJa: "週末も勉強します。", exampleEn: "I study on weekends too." },
  { id: "item-2", wordJa: "旅行", readingKana: "りょこう", pronunciations: [], meaningEn: "travel", collocationJa: "海外を旅行する。", collocationMeaningEn: "travel abroad.", exampleJa: "来月、海外を旅行します。", exampleEn: "I will travel abroad next month." },
  { id: "item-3", wordJa: "料理", readingKana: "りょうり", pronunciations: [], meaningEn: "cooking", collocationJa: "夕飯を料理する。", collocationMeaningEn: "cook dinner.", exampleJa: "毎晩、夕飯を料理します。", exampleEn: "I cook dinner every evening." },
  { id: "item-4", wordJa: "運動", readingKana: "うんどう", pronunciations: [], meaningEn: "exercise", collocationJa: "公園で運動する。", collocationMeaningEn: "exercise in the park.", exampleJa: "朝に公園で運動します。", exampleEn: "I exercise in the park in the morning." },
  { id: "item-5", wordJa: "買い物", readingKana: "かいもの", pronunciations: [], meaningEn: "shopping", collocationJa: "駅前で買い物する。", collocationMeaningEn: "shop near the station.", exampleJa: "土曜日に駅前で買い物します。", exampleEn: "I shop near the station on Saturdays." },
  { id: "item-6", wordJa: "掃除", readingKana: "そうじ", pronunciations: [], meaningEn: "cleaning", collocationJa: "部屋を掃除する。", collocationMeaningEn: "clean the room.", exampleJa: "日曜日に部屋を掃除します。", exampleEn: "I clean the room on Sundays." },
  { id: "item-7", wordJa: "散歩", readingKana: "さんぽ", pronunciations: [], meaningEn: "a walk", collocationJa: "犬と散歩する。", collocationMeaningEn: "walk the dog.", exampleJa: "夕方に犬と散歩します。", exampleEn: "I walk the dog in the evening." }
];

const FORMATS = {
  dialogue_practice: () => buildPodcastDrillEpisode({ topic: "weekend plans" }),
  progressive_grammar_drill: () => buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16"
  }),
  vocabulary_drill: () => buildVocabularyDrillEpisode({ items: VOCABULARY_ITEMS }),
  transformation_drill: () => buildTextbookExerciseDrillEpisode({
    analysis: TRANSFORMATION_ANALYSIS,
    topic: "Textbook exercise",
    items: TRANSFORMATION_ANALYSIS.items
  })
};

// --- Helpers ----------------------------------------------------------------

function resolveSpeakable(step) {
  if (step && typeof step.speechText === "string" && step.speechText.trim()) {
    return step.speechText.trim();
  }
  return String((step && step.text) || "").trim();
}

// Unique practice content = the set of distinct speakable utterances across all
// practice sections. Additional whole passes replay these exact strings, so the
// set must be invariant regardless of target duration.
function practiceContentSet(episode) {
  const set = new Set();
  for (const section of episode.sections) {
    if (!isPracticeSection(section)) {
      continue;
    }
    for (const step of section.steps) {
      const text = resolveSpeakable(step);
      if (text) {
        set.add(`${step.role || ""}::${text}`);
      }
    }
  }
  return set;
}

function allStepIds(episode) {
  const ids = [];
  for (const section of episode.sections) {
    for (const step of section.steps || []) {
      ids.push(step.id);
    }
  }
  return ids;
}

function sectionTypes(episode) {
  return episode.sections.map((section) => section.type);
}

function practiceSteps(episode) {
  const steps = [];
  for (const section of episode.sections) {
    if (isPracticeSection(section)) {
      steps.push(...(section.steps || []));
    }
  }
  return steps;
}

// --- Matrix tests -----------------------------------------------------------

for (const [format, build] of Object.entries(FORMATS)) {
  const base = build();
  const baseContent = practiceContentSet(base);
  const baseSectionTypes = sectionTypes(base);

  for (const targetDurationSec of DURATIONS) {
    test(`${format} @ ${targetDurationSec}s budgets playback without altering unique content`, () => {
      const { episode, diagnostics } = budgetEpisodeDuration(build(), { targetDurationSec });

      // 1. Target is honoured and a finite ratio is reported.
      assert.equal(diagnostics.targetDurationSec, targetDurationSec);
      assert.ok(Number.isFinite(diagnostics.ratio), "ratio must be finite");

      // 2. Acceptance band: never starved below 0.70; never wildly over 1.20
      //    unless the mandatory single pass alone already exceeds the target, in
      //    which case the content is preserved and the budgeter warns.
      assert.ok(diagnostics.ratio >= 0.70, `${format}@${targetDurationSec}s ratio ${diagnostics.ratio} < 0.70`);
      if (diagnostics.ratio > 1.20) {
        assert.ok(
          diagnostics.warnings.includes("BUDGET_MANDATORY_CONTENT_EXCEEDS_TARGET"),
          `${format}@${targetDurationSec}s ratio ${diagnostics.ratio} > 1.20 must warn`
        );
      }

      // 3. Unique semantic content is identical to the unbudgeted episode.
      const budgetedContent = practiceContentSet(episode);
      assert.deepEqual(
        [...budgetedContent].sort(),
        [...baseContent].sort(),
        "budgeting must not invent, drop, or rewrite unique practice content"
      );

      // 4. No new section types are introduced (no filler sections).
      assert.deepEqual(sectionTypes(episode), baseSectionTypes);

      // 5. Step ids remain globally unique after pass duplication.
      const ids = allStepIds(episode);
      assert.equal(new Set(ids).size, ids.length, "all step ids must be unique");

      // 6. Repetition and pause caps are respected on every practice step. The
      //    repeat lever is purely budgeter-controlled, so it must stay within
      //    [1, MAX_REPEAT_COUNT]. Pauses must never drop below the budgeter floor;
      //    their ceiling is the originating builder's own cap (the budgeter only
      //    ever clamps the pauses it actively scales down into [400, 5600]).
      const BUILDER_MAX_PAUSE_MS = 10000;
      for (const step of practiceSteps(episode)) {
        const repeatCount = Number.isInteger(step.repeatCount) ? step.repeatCount : 1;
        assert.ok(repeatCount >= 1 && repeatCount <= MAX_REPEAT_COUNT, `repeatCount ${repeatCount} out of bounds`);
        if (Number.isFinite(step.pauseAfterMs) && step.pauseAfterMs > 0) {
          assert.ok(
            step.pauseAfterMs >= MIN_PAUSE_MS && step.pauseAfterMs <= BUILDER_MAX_PAUSE_MS,
            `pauseAfterMs ${step.pauseAfterMs} out of [${MIN_PAUSE_MS}, ${BUILDER_MAX_PAUSE_MS}]`
          );
        }
      }

      // 7. The reported after-estimate matches a fresh estimate of the episode.
      const freshEstimateSec = Math.round(estimateEpisodeDurationMs(episode)) / 1000;
      assert.ok(
        Math.abs(freshEstimateSec - diagnostics.estimatedAfterSec) < 0.001,
        "diagnostics.estimatedAfterSec must match the budgeted episode"
      );
    });
  }

  test(`${format} budgeting is deterministic for a fixed target`, () => {
    const first = budgetEpisodeDuration(build(), { targetDurationSec: 300 });
    const second = budgetEpisodeDuration(build(), { targetDurationSec: 300 });
    assert.deepEqual(first.episode, second.episode, "same input must yield byte-identical episodes");
    assert.deepEqual(first.diagnostics, second.diagnostics);
  });
}

// --- Content-integrity guarantees ------------------------------------------

test("source-bound transformation answers are preserved byte-identically at every duration", () => {
  for (const targetDurationSec of DURATIONS) {
    const { episode } = budgetEpisodeDuration(FORMATS.transformation_drill(), { targetDurationSec });
    const allTexts = new Set();
    for (const section of episode.sections) {
      for (const step of section.steps || []) {
        if (typeof step.text === "string") {
          allTexts.add(step.text);
        }
        if (typeof step.speechText === "string") {
          allTexts.add(step.speechText);
        }
      }
    }
    for (const item of TRANSFORMATION_ANALYSIS.items) {
      assert.ok(
        allTexts.has(item.answerJa),
        `transformation answer "${item.answerJa}" must survive budgeting at ${targetDurationSec}s`
      );
    }
  }
});

test("supplied vocabulary is complete and ordered at every duration", () => {
  for (const targetDurationSec of DURATIONS) {
    const { episode } = budgetEpisodeDuration(FORMATS.vocabulary_drill(), { targetDurationSec });
    const section = episode.sections.find((s) => s.type === "vocabulary_practice");
    // First pass keeps original ids (vp-item-N-...). Read the ordered word-clear
    // surface for each item from that first pass only.
    const firstPassWords = section.steps
      .filter((step) => /^vp-item-\d+-word-clear$/.test(step.id))
      .map((step) => step.text);
    assert.deepEqual(
      firstPassWords,
      VOCABULARY_ITEMS.map((item) => item.wordJa),
      "every supplied term must appear exactly once, in order, in the first pass"
    );
  }
});

test("mandatory content exceeding a tiny target is preserved with a warning, never truncated", () => {
  // A 10s target cannot hold even one pass of the dialogue; the budgeter must
  // keep all unique content and emit the over-target warning rather than cut.
  const base = FORMATS.dialogue_practice();
  const baseContent = practiceContentSet(base);
  const { episode, diagnostics } = budgetEpisodeDuration(FORMATS.dialogue_practice(), { targetDurationSec: 10 });

  assert.ok(diagnostics.ratio > 1.20, "tiny target must overshoot");
  assert.ok(diagnostics.warnings.includes("BUDGET_MANDATORY_CONTENT_EXCEEDS_TARGET"));
  assert.deepEqual(
    [...practiceContentSet(episode)].sort(),
    [...baseContent].sort(),
    "no unique content may be dropped to fit a tiny target"
  );
  assert.equal(diagnostics.passCount, 1, "a tiny target uses exactly one mandatory pass");
});
