const test = require("node:test");
const assert = require("node:assert/strict");

const { buildPodcastDrillEpisode } = require("../../server/generation/podcastDrillEpisodeBuilder");
const { buildProgressiveGrammarDrillEpisode } = require("../../server/generation/progressiveGrammarDrillEpisodeBuilder");
const { buildVocabularyDrillEpisode } = require("../../server/generation/vocabularyDrillEpisodeBuilder");
const { buildTextbookExerciseDrillEpisode } = require("../../server/generation/textbookExerciseDrillEpisodeBuilder");
const { composeEpisodeScaffolding } = require("../../server/generation/episodeScaffoldingComposer");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const {
  isPracticeSectionType,
  MAX_PAUSE_MS,
  MAX_PRACTICE_PASSES
} = require("../../server/generation/episodeDurationBudgeter");
const {
  calibrateEpisodeDurationFromSynthesis
} = require("../../server/generation/measuredDurationCalibration");

// Stage B2 measured-recalibration acceptance matrix: 4 canonical episode types x
// {180, 300, 420}s, exercised through the REAL composition boundary and then the
// REAL measured-recalibration path. Fully offline (no Azure, no network); measured
// durations are injected deterministically from the synthesized request text so the
// recalibration runs WITHOUT a second speech-provider call. We assert that measured
// recalibration:
//   - never alters the canonical episode,
//   - never changes the unique teaching content (byte-identical set),
//   - never introduces a synthesis identity that was not already synthesized,
//   - lands within the target band when feasible, otherwise reports a limited
//     warning without silence filler.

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

// Deterministic measured duration from the request text length. A per-request
// scale factor makes measured speech differ from the deterministic estimate
// (proving recalibration is truly re-driven by measurement), while staying finite
// and positive so no per-step fallback is triggered.
function measuredMsForRequest(request, scale) {
  const text = String((request && request.text) || "");
  return 300 + Math.round(text.length * 90 * scale);
}

function synthesizeAll(plan, scale) {
  const byKey = {};
  for (const request of plan.synthesisRequests) {
    byKey[request.synthesisKey] = {
      synthesisKey: request.synthesisKey,
      durationMs: measuredMsForRequest(request, scale)
    };
  }
  return byKey;
}

function calibrate(initial, synthesizedByKey, targetDurationSec) {
  return calibrateEpisodeDurationFromSynthesis({
    sourcePlaybackSteps: initial.durationBudgetSourcePlaybackSteps,
    initialPlaybackSteps: initial.playbackSteps,
    initialPlaybackInstances: initial.playbackInstances,
    initialSynthesisPlan: initial.synthesisPlan,
    synthesizedByKey,
    targetDurationSec
  });
}

// --- Matrix ------------------------------------------------------------------

for (const formatId of Object.keys(FORMATS)) {
  for (const targetDurationSec of DURATIONS) {
    test(`measured recalibration preserves content and identity for ${formatId} @ ${targetDurationSec}s`, () => {
      const initial = composeEpisodeScaffolding(FORMATS[formatId](), ROLE_OPTIONS, { targetDurationSec });
      const referenceEpisode = JSON.parse(JSON.stringify(initial.episode));
      const sourceContent = practiceContentSet(initial.durationBudgetSourcePlaybackSteps);

      // Measured speech is ~1.6x the estimate to force a genuine recalibration.
      const synthesizedByKey = synthesizeAll(initial.synthesisPlan, 1.6);
      const calibration = calibrate(initial, synthesizedByKey, targetDurationSec);
      const budget = calibration.measuredDurationBudget;

      // Canonical episode is never touched, remains valid.
      assert.deepEqual(initial.episode, referenceEpisode, "canonical episode unchanged by recalibration");
      assert.ok(validateEpisodeV1(initial.episode).valid, "canonical episode still valid");
      assert.equal("episode" in calibration, false, "recalibration never emits an episode");

      // Unique teaching content is byte-identical to the pre-budget source.
      assert.deepEqual(
        [...practiceContentSet(calibration.playbackSteps)].sort(),
        [...sourceContent].sort(),
        "unique teaching content is invariant under measured recalibration"
      );

      // Measurement was complete and no new synthesis identity was introduced.
      assert.equal(budget.basis, "measured_synthesis");
      assert.equal(budget.missingMeasurementCount, 0, "all unique requests measured");
      const initialKeys = new Set(initial.synthesisPlan.synthesisRequests.map((r) => r.synthesisKey));
      for (const request of calibration.synthesisPlan.synthesisRequests) {
        assert.ok(initialKeys.has(request.synthesisKey), "no unsynthesized identity introduced");
      }
      for (const link of calibration.synthesisPlan.instanceToSynthesis) {
        assert.ok(initialKeys.has(link.synthesisKey), "every instance maps to a synthesized key");
      }

      // Playback step ids remain unique after any pass duplication.
      const stepIds = calibration.playbackSteps.map((step) => step.stepId);
      assert.equal(new Set(stepIds).size, stepIds.length, "playback step ids unique");

      // Within band when feasible, otherwise limited with a warning and no filler.
      assert.ok(["applied", "unchanged", "limited"].includes(budget.status), `unexpected status ${budget.status}`);
      if (budget.status === "limited") {
        assert.ok(budget.warnings.length > 0, "limited status carries a warning");
        assert.ok(budget.passCount <= MAX_PRACTICE_PASSES, "passes never exceed the maximum");
      } else {
        assert.ok(budget.ratio >= 0.7, `feasible budget must not starve below 0.7 (got ${budget.ratio})`);
      }

      // Pauses are always bounded — measured recalibration never pads with silence.
      for (const step of calibration.playbackSteps) {
        if (Number.isFinite(step.pauseAfterMs)) {
          assert.ok(step.pauseAfterMs <= MAX_PAUSE_MS, "pauses bounded by the maximum");
        }
      }
    });
  }
}
