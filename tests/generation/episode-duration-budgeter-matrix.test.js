const test = require("node:test");
const assert = require("node:assert/strict");

const { buildPodcastDrillEpisode } = require("../../server/generation/podcastDrillEpisodeBuilder");
const { buildProgressiveGrammarDrillEpisode } = require("../../server/generation/progressiveGrammarDrillEpisodeBuilder");
const { buildVocabularyDrillEpisode } = require("../../server/generation/vocabularyDrillEpisodeBuilder");
const { buildTextbookExerciseDrillEpisode } = require("../../server/generation/textbookExerciseDrillEpisodeBuilder");
const { composeEpisodeScaffolding } = require("../../server/generation/episodeScaffoldingComposer");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const {
  estimatePlaybackStepsDurationMs,
  isPracticeSectionType,
  MAX_REPEAT_COUNT,
  MIN_PAUSE_MS
} = require("../../server/generation/episodeDurationBudgeter");
const {
  buildProgressiveGrammarDrillPass1Prompt
} = require("../../server/generation/progressiveGrammarDrillPass1PromptBuilder");
const {
  buildPodcastDrillPass1Prompt
} = require("../../server/generation/podcastDrillPass1PromptBuilder");
const { buildPass2Episode } = require("../../server/generation/podcastDrillPass2Assembler");

// Stage 4 acceptance matrix: 4 canonical episode types x {180, 300, 420}s,
// exercised through the REAL integration boundary (composeEpisodeScaffolding),
// not the budgeter in isolation.
//
// These fixtures are fully offline (no Azure, no network). Each canonical episode
// is built ONCE from fixed deterministic input; the unique content is invariant
// across target durations. composeEpisodeScaffolding builds + validates the
// canonical episode, derives playback steps, budgets the PLAYBACK STEPS toward the
// target, and expands instances. We assert that targetDurationSec changes HOW the
// content is practised (passes / repeats / pauses on the playback steps) and never
// WHAT or HOW MUCH unique content exists, and that the returned canonical episode
// is left completely unchanged by budgeting.

const DURATIONS = [180, 300, 420];

const ROLE_OPTIONS = {
  defaults: {
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm",
    synthesisSettingsVersion: 1
  },
  roleVoiceMap: {
    narrator_en: { voice: "en-US-JennyNeural", locale: "en-US" },
    speaker_male_ja: { voice: "ja-JP-KeitaNeural" },
    speaker_female_ja: { voice: "ja-JP-NanamiNeural" }
  }
};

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

const PROGRESSIVE_SENTENCE_PAIRS = Array.from({ length: 8 }).map((_, i) => ({
  englishMeaning: `On weekends I do various things (${i + 1}).`,
  japaneseSentence: `毎日勉強したり、復習したり、記録したりします${"あ".repeat(i)}。`,
  targetEvidenceSpansJa: ["たり"],
  estimatedJapaneseSpeechDurationMs: 2300 + (i * 80)
}));

const FORMATS = {
  dialogue_practice: () => buildPodcastDrillEpisode({ topic: "weekend plans" }),
  progressive_grammar_drill: () => buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16",
    sentencePairs: PROGRESSIVE_SENTENCE_PAIRS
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
// PRACTICE playback steps. Additional whole passes replay these exact strings, so
// the set must be invariant regardless of target duration.
function practiceContentSet(playbackSteps) {
  const set = new Set();
  for (const step of playbackSteps) {
    if (!isPracticeSectionType(step.sectionType)) {
      continue;
    }
    const text = resolveSpeakable(step);
    if (text) {
      set.add(`${step.role || ""}::${text}`);
    }
  }
  return set;
}

// Distinct base (pass-1) practice step ids, recovering the canonical id from any
// duplicated pass id (`<baseId>__pN`).
function basePracticeStepIds(playbackSteps) {
  const ids = [];
  for (const step of playbackSteps) {
    if (!isPracticeSectionType(step.sectionType)) {
      continue;
    }
    ids.push(String(step.stepId).replace(/__p\d+$/, ""));
  }
  return ids;
}

function episodeStepTexts(episode) {
  const texts = new Set();
  for (const section of episode.sections) {
    for (const step of section.steps || []) {
      if (typeof step.text === "string") {
        texts.add(step.text);
      }
      if (typeof step.speechText === "string") {
        texts.add(step.speechText);
      }
    }
  }
  return texts;
}

// --- Matrix tests -----------------------------------------------------------

for (const [format, build] of Object.entries(FORMATS)) {
  // The unbudgeted canonical scaffolding is the invariant reference.
  const reference = composeEpisodeScaffolding(build(), ROLE_OPTIONS);
  const baseContent = practiceContentSet(reference.playbackSteps);
  const baseStepIds = basePracticeStepIds(reference.playbackSteps);

  for (const targetDurationSec of DURATIONS) {
    test(`${format} @ ${targetDurationSec}s budgets playback steps without altering the canonical episode`, () => {
      const result = composeEpisodeScaffolding(build(), ROLE_OPTIONS, { targetDurationSec });
      const diagnostics = result.durationBudget;

      // 1. The returned canonical episode is valid contract output.
      const validation = validateEpisodeV1(result.episode);
      assert.ok(validation.valid, `${format}@${targetDurationSec}s episode invalid: ${validation.diagnostics ? validation.diagnostics.join(" | ") : ""}`);

      // 2. The returned canonical episode is IDENTICAL to the unbudgeted episode;
      //    budgeting never touches episode content or structure.
      assert.deepEqual(result.episode, reference.episode, "budgeting must not modify the canonical episode");

      // 3. Target is honoured and a finite ratio is reported on the playback steps.
      assert.equal(diagnostics.targetDurationSec, targetDurationSec);
      assert.ok(Number.isFinite(diagnostics.ratio), "ratio must be finite");

      // 4. Acceptance band: never starved below 0.70; never wildly over 1.20 unless
      //    the mandatory single pass alone already exceeds the target, in which case
      //    content is preserved and the budgeter warns.
      assert.ok(diagnostics.ratio >= 0.70, `${format}@${targetDurationSec}s ratio ${diagnostics.ratio} < 0.70`);
      if (diagnostics.ratio > 1.20) {
        assert.ok(
          diagnostics.warnings.includes("BUDGET_MANDATORY_CONTENT_EXCEEDS_TARGET"),
          `${format}@${targetDurationSec}s ratio ${diagnostics.ratio} > 1.20 must warn`
        );
      }

      // 5. Unique semantic practice content is identical to the unbudgeted run.
      assert.deepEqual(
        [...practiceContentSet(result.playbackSteps)].sort(),
        [...baseContent].sort(),
        "budgeting must not invent, drop, or rewrite unique practice content"
      );

      // 6. The set of distinct canonical (base) practice step ids is unchanged:
      //    duplication only replays existing ids, never adds new content.
      assert.deepEqual(
        [...new Set(basePracticeStepIds(result.playbackSteps))].sort(),
        [...new Set(baseStepIds)].sort(),
        "additional passes must replay the same canonical step ids"
      );

      // 7. Playback step ids are globally unique after pass duplication.
      const stepIds = result.playbackSteps.map((step) => step.stepId);
      assert.equal(new Set(stepIds).size, stepIds.length, "all playback step ids must be unique");

      // 8. playbackOrder is a dense 0..n-1 sequence in deterministic order.
      result.playbackSteps.forEach((step, index) => {
        assert.equal(step.playbackOrder, index, "playbackOrder must be re-sequenced densely");
      });

      // 9. Repetition and pause caps respected on every practice playback step.
      const BUILDER_MAX_PAUSE_MS = 10000;
      for (const step of result.playbackSteps) {
        if (!isPracticeSectionType(step.sectionType)) {
          continue;
        }
        const repeatCount = Number.isInteger(step.repeatCount) ? step.repeatCount : 1;
        assert.ok(repeatCount >= 1 && repeatCount <= MAX_REPEAT_COUNT, `repeatCount ${repeatCount} out of bounds`);
        if (Number.isFinite(step.pauseAfterMs) && step.pauseAfterMs > 0) {
          assert.ok(
            step.pauseAfterMs >= MIN_PAUSE_MS && step.pauseAfterMs <= BUILDER_MAX_PAUSE_MS,
            `pauseAfterMs ${step.pauseAfterMs} out of [${MIN_PAUSE_MS}, ${BUILDER_MAX_PAUSE_MS}]`
          );
        }
      }

      // 10. The reported after-estimate matches a fresh estimate of the budgeted
      //     playback steps, and the expanded instances cover those steps.
      const freshEstimateSec = Math.round(estimatePlaybackStepsDurationMs(result.playbackSteps)) / 1000;
      assert.ok(
        Math.abs(freshEstimateSec - diagnostics.estimatedAfterSec) < 0.001,
        "diagnostics.estimatedAfterSec must match the budgeted playback steps"
      );
      assert.ok(result.playbackInstances.length >= result.playbackSteps.length, "instances must cover all steps");
    });
  }

  test(`${format} budgeting is deterministic for a fixed target`, () => {
    const first = composeEpisodeScaffolding(build(), ROLE_OPTIONS, { targetDurationSec: 300 });
    const second = composeEpisodeScaffolding(build(), ROLE_OPTIONS, { targetDurationSec: 300 });
    assert.deepEqual(first.playbackSteps, second.playbackSteps, "same input must yield byte-identical playback steps");
    assert.deepEqual(first.durationBudget, second.durationBudget);
    assert.deepEqual(first.episode, second.episode);
  });
}

// --- Guided dialogue structure stays canonical ------------------------------

test("dialogue practice guided structure remains canonical across durations", () => {
  const referenceTypes = composeEpisodeScaffolding(FORMATS.dialogue_practice(), ROLE_OPTIONS)
    .episode.sections.map((section) => section.type);
  for (const targetDurationSec of DURATIONS) {
    const result = composeEpisodeScaffolding(FORMATS.dialogue_practice(), ROLE_OPTIONS, { targetDurationSec });
    assert.deepEqual(
      result.episode.sections.map((section) => section.type),
      referenceTypes,
      "dialogue practice section structure must not change with duration"
    );
    assert.ok(
      result.episode.sections.some((section) => section.type === "guided_dialogue"),
      "guided_dialogue section must be present"
    );
  }
});

// --- Prompt + assembler are duration-independent ----------------------------

test("progressive Pass 1 prompt requests the same core count at 180/300/420", () => {
  const counts = DURATIONS.map((targetDurationSec) => {
    const prompt = buildProgressiveGrammarDrillPass1Prompt({
      topic: "週末",
      grammarTarget: "〜たり〜たりする",
      learnerLevel: "genki_16",
      targetDurationSec
    });
    const match = prompt.match(/Generate exactly (\d+) sentence pairs/);
    assert.ok(match, "prompt must state an explicit pair count");
    return Number(match[1]);
  });
  assert.equal(counts[0], 8, "progressive core count must be the stable value 8");
  assert.ok(counts.every((count) => count === counts[0]), "progressive count must be duration-independent");
});

test("dialogue Pass 1 prompt requests the same stable line range at 180/300/420", () => {
  const ranges = DURATIONS.map((targetDurationSec) => {
    const prompt = buildPodcastDrillPass1Prompt("weekend", null, null, [], targetDurationSec);
    const match = prompt.match(/targetDialogueLines:\s*([0-9-]+)/);
    assert.ok(match, "prompt must state the target dialogue line range");
    return match[1];
  });
  assert.ok(ranges.every((range) => range === ranges[0]), "dialogue line range must be duration-independent");
});

test("dialogue assembler line-count limits are duration-independent", () => {
  const fourLines = Array.from({ length: 4 }).map((_, i) => ({
    speaker: i % 2 === 0 ? "A" : "B",
    englishMeaning: `line ${i + 1}`,
    japaneseText: `文${i + 1}です。`
  }));
  const thirteenLines = Array.from({ length: 13 }).map((_, i) => ({
    speaker: i % 2 === 0 ? "A" : "B",
    englishMeaning: `line ${i + 1}`,
    japaneseText: `会話${i + 1}です。`
  }));

  for (const targetDurationSec of DURATIONS) {
    assert.throws(
      () => buildPass2Episode({ topic: "weekend", lines: fourLines }, targetDurationSec),
      (error) => error && error.code === "PODCAST_DRILL_PASS2_LINE_COUNT_TOO_SHORT",
      `4 lines must be rejected at ${targetDurationSec}s`
    );
    assert.throws(
      () => buildPass2Episode({ topic: "weekend", lines: thirteenLines }, targetDurationSec),
      (error) => error && error.code === "PODCAST_DRILL_PASS2_LINE_COUNT_TOO_LONG",
      `13 lines must be rejected at ${targetDurationSec}s`
    );
  }
});

// --- Content-integrity guarantees ------------------------------------------

test("source-bound transformation answers are preserved byte-identically at every duration", () => {
  for (const targetDurationSec of DURATIONS) {
    const result = composeEpisodeScaffolding(FORMATS.transformation_drill(), ROLE_OPTIONS, { targetDurationSec });
    const episodeTexts = episodeStepTexts(result.episode);
    const stepTexts = new Set(result.playbackSteps.map((step) => step.text));
    for (const item of TRANSFORMATION_ANALYSIS.items) {
      assert.ok(
        episodeTexts.has(item.answerJa),
        `transformation answer "${item.answerJa}" must survive into the canonical episode at ${targetDurationSec}s`
      );
      assert.ok(
        stepTexts.has(item.answerJa),
        `transformation answer "${item.answerJa}" must survive into playback steps at ${targetDurationSec}s`
      );
    }
  }
});

test("supplied vocabulary is complete and ordered at every duration", () => {
  for (const targetDurationSec of DURATIONS) {
    const result = composeEpisodeScaffolding(FORMATS.vocabulary_drill(), ROLE_OPTIONS, { targetDurationSec });
    const section = result.episode.sections.find((s) => s.type === "vocabulary_practice");
    const words = section.steps
      .filter((step) => /^vp-item-\d+-word-clear$/.test(step.id))
      .map((step) => step.text);
    assert.deepEqual(
      words,
      VOCABULARY_ITEMS.map((item) => item.wordJa),
      "every supplied term must appear exactly once, in order, in the canonical episode"
    );
  }
});

test("source whitespace (leading, trailing, internal) survives into the canonical episode and playback steps", () => {
  // Inject deliberate whitespace into a source-bound transformation answer (the
  // clear+natural pair, which the contract compares only after trimming, so the
  // padded input remains valid) and drive it through composeEpisodeScaffolding.
  const base = FORMATS.transformation_drill();
  const practice = base.sections.find((s) => s.type === "transformation_practice");
  const clearStep = practice.steps[2];
  const naturalStep = practice.steps[3];
  const original = clearStep.text;
  const inner = original.length > 2 ? `${original.slice(0, 2)} ${original.slice(2)}` : `${original} ${original}`;
  const padded = `\u3000  ${inner}  \u3000`;
  clearStep.text = padded;
  naturalStep.text = padded;

  const result = composeEpisodeScaffolding(base, ROLE_OPTIONS, { targetDurationSec: 300 });

  const validation = validateEpisodeV1(result.episode);
  assert.ok(validation.valid, `padded episode must stay valid: ${validation.diagnostics ? validation.diagnostics.join(" | ") : ""}`);

  // Canonical episode keeps the padded text exactly.
  const canonicalClear = result.episode.sections
    .find((s) => s.type === "transformation_practice")
    .steps.find((step) => step.id === clearStep.id);
  assert.equal(canonicalClear.text, padded, "canonical episode text must preserve source whitespace exactly");

  // Playback step keeps the same exact text (no trimming in the adapter).
  const playbackClear = result.playbackSteps.find((step) => step.stepId === clearStep.id);
  assert.ok(playbackClear, "clear playback step must exist");
  assert.equal(playbackClear.text, padded, "playback step text must equal canonical episode text exactly");
});

test("mandatory content exceeding a tiny target is preserved with a warning, never truncated", () => {
  // A 10s target cannot hold even one pass of the dialogue; the budgeter must keep
  // all unique content and emit the over-target warning rather than cut.
  const reference = composeEpisodeScaffolding(FORMATS.dialogue_practice(), ROLE_OPTIONS);
  const baseContent = practiceContentSet(reference.playbackSteps);
  const result = composeEpisodeScaffolding(FORMATS.dialogue_practice(), ROLE_OPTIONS, { targetDurationSec: 10 });
  const diagnostics = result.durationBudget;

  assert.ok(diagnostics.ratio > 1.20, "tiny target must overshoot");
  assert.ok(diagnostics.warnings.includes("BUDGET_MANDATORY_CONTENT_EXCEEDS_TARGET"));
  assert.deepEqual(
    [...practiceContentSet(result.playbackSteps)].sort(),
    [...baseContent].sort(),
    "no unique content may be dropped to fit a tiny target"
  );
  assert.equal(diagnostics.passCount, 1, "a tiny target uses exactly one mandatory pass");
  // The canonical episode is still untouched even for an impossible target.
  assert.deepEqual(result.episode, reference.episode);
});
