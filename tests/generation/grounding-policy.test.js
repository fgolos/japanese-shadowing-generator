"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  GROUNDING_MODES,
  GROUNDING_POLICY_ERROR_CODES,
  getGroundingCapability,
  getSupportedGroundingModes,
  enforceGrounding
} = require("../../server/generation/groundingPolicy");
const {
  buildGenerationServiceInput,
  createPlannedGenerationExecutor
} = require("../../server/generation/plannedGenerationExecutor");
const {
  PLANNED_GENERATION_INPUT_SCHEMA_VERSION,
  FORMAT_TO_CANONICAL_EPISODE_TYPE
} = require("../../server/generation/plannedGenerationInputContract");
const { PRACTICE_FORMAT_IDS } = require("../../server/generation/episodePracticeFormatRegistry");
const { DEFAULT_GENERATION_SETTINGS } = require("../../server/generation/generationSettings");
const { createGenerateLessonService } = require("../../server/generation/generateLessonService");
const { buildEpisodePlannerPrompt } = require("../../server/generation/episodePlannerPromptBuilder");

function emptyMaterial() {
  return { grammarPoints: [], vocabulary: [], examples: [], instructions: [] };
}

const EPISODE_PREVIEW_SYNTHESIS_OPTIONS = {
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

function grounding(mode, overrides) {
  return Object.assign({
    mode,
    observedMaterial: emptyMaterial(),
    generatedSupportingMaterial: emptyMaterial()
  }, overrides || {});
}

// A spy analyzer/generator set that records whether it was ever invoked. The
// grounding gate runs BEFORE any of these, so an unsupported / source-item-less
// combination must leave every recorded flag at zero.
function makeSpies() {
  const calls = { analyze: 0, drill: 0, vocab: 0 };
  return {
    calls,
    textbookExerciseAnalyzer: {
      async analyze() {
        calls.analyze += 1;
        return { ok: false, errorCode: "SPY_ANALYZER_REACHED", diagnostics: [] };
      }
    },
    textbookExerciseDrillGenerator: {
      async generate() {
        calls.drill += 1;
        return { ok: false, errorCode: "SPY_DRILL_REACHED", diagnostics: [] };
      }
    },
    vocabularyDrillGenerator: {
      async generate() {
        calls.vocab += 1;
        return { ok: false, errorCode: "SPY_VOCAB_REACHED", diagnostics: [] };
      }
    }
  };
}

// ---------------------------------------------------------------------------
// A1: image transformation source_bound succeeds.
// ---------------------------------------------------------------------------
test("A1: transformation source_bound with an image succeeds", () => {
  const result = enforceGrounding({
    canonicalEpisodeType: "transformation_drill",
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND),
    signals: { hasSourceImage: true }
  });
  assert.equal(result.ok, true);
  assert.equal(result.effectiveMode, GROUNDING_MODES.SOURCE_BOUND);
  assert.equal(result.provenanceCounts.generatedItemCount, 0);
});

// ---------------------------------------------------------------------------
// A2: source_bound transformation preserves all authoritative source items and
// never carries generated content.
// ---------------------------------------------------------------------------
test("A2: transformation source_bound preserves authoritative source items", () => {
  const capability = getGroundingCapability("transformation_drill");
  assert.equal(capability.exactSourcePreservationRequired, true);
  assert.equal(capability.generatedContentPermitted[GROUNDING_MODES.SOURCE_BOUND], false);
  const result = enforceGrounding({
    canonicalEpisodeType: "transformation_drill",
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND),
    signals: { hasSourceImage: true }
  });
  assert.equal(result.ok, true);
  assert.equal(result.provenanceCounts.generatedItemCount, 0);
});

// ---------------------------------------------------------------------------
// A3: instruction-only transformation source_bound fails before any provider
// call (no image => no authoritative source items).
// ---------------------------------------------------------------------------
test("A3: instruction-only transformation source_bound fails before provider calls", async () => {
  const spies = makeSpies();
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter: { mode: "real" },
      episodeMode: "podcast_drill_real",
      textbookExerciseAnalyzer: spies.textbookExerciseAnalyzer,
      textbookExerciseDrillGenerator: spies.textbookExerciseDrillGenerator
    }
  );
  const res = await service.generateLesson({
    topic: "polite requests",
    optionalInstruction: "Rewrite each sentence politely.",
    canonicalEpisodeType: "transformation_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND)
  });
  assert.equal(res.status, "error");
  assert.equal(res.errorCodes[0], GROUNDING_POLICY_ERROR_CODES.GROUNDING_SOURCE_BOUND_MISSING_SOURCE_ITEMS);
  assert.equal(spies.calls.analyze, 0, "analyzer must never be invoked when grounding fails closed");
  assert.equal(spies.calls.drill, 0);
});

// ---------------------------------------------------------------------------
// A4: instruction-only transformation topic_inspired passes the grounding gate
// and generation proceeds to the provider (analyzer) stage.
// ---------------------------------------------------------------------------
test("A4: instruction-only transformation topic_inspired passes the grounding gate", async () => {
  const spies = makeSpies();
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter: { mode: "real" },
      episodeMode: "podcast_drill_real",
      textbookExerciseAnalyzer: spies.textbookExerciseAnalyzer,
      textbookExerciseDrillGenerator: spies.textbookExerciseDrillGenerator
    }
  );
  const res = await service.generateLesson({
    topic: "ordering food",
    optionalInstruction: "Practise polite requests.",
    canonicalEpisodeType: "transformation_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED)
  });
  // The grounding gate allowed execution; any failure originates downstream of
  // grounding, never from a grounding error code.
  assert.equal(spies.calls.analyze, 1, "topic_inspired must reach the analyzer stage");
  const firstCode = res.errorCodes && res.errorCodes[0];
  assert.notEqual(firstCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_MODE_UNSUPPORTED_FOR_FORMAT);
  assert.notEqual(firstCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_SOURCE_BOUND_MISSING_SOURCE_ITEMS);
});

// ---------------------------------------------------------------------------
// A5: transformation source_plus_generated is unsupported and fails before any
// provider call.
// ---------------------------------------------------------------------------
test("A5: transformation source_plus_generated fails before provider calls", () => {
  const result = enforceGrounding({
    canonicalEpisodeType: "transformation_drill",
    grounding: grounding(GROUNDING_MODES.SOURCE_PLUS_GENERATED),
    signals: { hasSourceImage: true }
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_MODE_UNSUPPORTED_FOR_FORMAT);
  assert.deepEqual(
    getSupportedGroundingModes("transformation_drill"),
    [GROUNDING_MODES.SOURCE_BOUND, GROUNDING_MODES.TOPIC_INSPIRED]
  );
});

// ---------------------------------------------------------------------------
// A6: manual vocabulary source_bound succeeds and reports exactly the supplied
// item count as provenance (no generated append, no double-count).
// ---------------------------------------------------------------------------
test("A6: manual vocabulary source_bound reports exactly the supplied count", () => {
  const suppliedVocabulary = ["改札", "座席", "運賃"];
  const result = enforceGrounding({
    canonicalEpisodeType: "vocabulary_drill",
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND, {
      observedMaterial: {
        grammarPoints: [], vocabulary: suppliedVocabulary, examples: [], instructions: []
      }
    }),
    signals: { suppliedVocabularyItemCount: suppliedVocabulary.length }
  });
  assert.equal(result.ok, true);
  assert.equal(result.effectiveMode, GROUNDING_MODES.SOURCE_BOUND);
  assert.equal(result.provenanceCounts.generatedItemCount, 0);
  assert.equal(result.provenanceCounts.suppliedSourceItemCount, suppliedVocabulary.length);
});

// ---------------------------------------------------------------------------
// A7: free-topic vocabulary topic_inspired succeeds end-to-end via the real
// generation path and reports no supplied source provenance.
// ---------------------------------------------------------------------------
test("A7: free-topic vocabulary topic_inspired succeeds", async () => {
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter: buildVocabularyAdapter(),
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS
    }
  );
  const res = await service.generateLesson({
    topic: "technology",
    contentSource: "free_topic",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    // The adapter fixture returns the normal (7-item) set; the default is long (#82).
    practiceLength: "normal",
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED)
  });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  assert.equal(res.validationMeta.grounding.mode, GROUNDING_MODES.TOPIC_INSPIRED);
  assert.equal(res.generationResult.diagnostics.grounding.provenanceCounts.suppliedSourceItemCount, 0);
});

// ---------------------------------------------------------------------------
// A8: vocabulary source_plus_generated is unsupported and fails before any
// provider call.
// ---------------------------------------------------------------------------
test("A8: vocabulary source_plus_generated fails before provider calls", async () => {
  const result = enforceGrounding({
    canonicalEpisodeType: "vocabulary_drill",
    grounding: grounding(GROUNDING_MODES.SOURCE_PLUS_GENERATED),
    signals: { suppliedVocabularyItemCount: 2 }
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_MODE_UNSUPPORTED_FOR_FORMAT);

  const spies = makeSpies();
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter: { mode: "real" },
      episodeMode: "podcast_drill_real",
      vocabularyDrillGenerator: spies.vocabularyDrillGenerator
    }
  );
  const res = await service.generateLesson({
    topic: "technology",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: grounding(GROUNDING_MODES.SOURCE_PLUS_GENERATED)
  });
  assert.equal(res.status, "error");
  assert.equal(res.errorCodes[0], GROUNDING_POLICY_ERROR_CODES.GROUNDING_MODE_UNSUPPORTED_FOR_FORMAT);
  assert.equal(spies.calls.vocab, 0, "vocabulary generator must never run for an unsupported mode");
});

// ---------------------------------------------------------------------------
// A9: progressive source_bound fails even when observedMaterial.examples is
// non-empty (generic examples are not authoritative supplied sentences, and the
// format supports only topic_inspired).
// ---------------------------------------------------------------------------
test("A9: progressive source_bound fails even with non-empty observed examples", () => {
  const result = enforceGrounding({
    canonicalEpisodeType: "progressive_grammar_drill",
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND, {
      observedMaterial: {
        grammarPoints: [], vocabulary: [], examples: ["これは例文です。"], instructions: []
      }
    }),
    signals: { hasSuppliedExampleSentences: false }
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_MODE_UNSUPPORTED_FOR_FORMAT);
});

// ---------------------------------------------------------------------------
// A10: progressive source_plus_generated fails (unsupported).
// ---------------------------------------------------------------------------
test("A10: progressive source_plus_generated fails", () => {
  const result = enforceGrounding({
    canonicalEpisodeType: "progressive_grammar_drill",
    grounding: grounding(GROUNDING_MODES.SOURCE_PLUS_GENERATED),
    signals: {}
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_MODE_UNSUPPORTED_FOR_FORMAT);
});

// ---------------------------------------------------------------------------
// A11: progressive topic_inspired succeeds.
// ---------------------------------------------------------------------------
test("A11: progressive topic_inspired succeeds", () => {
  const result = enforceGrounding({
    canonicalEpisodeType: "progressive_grammar_drill",
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED),
    signals: {}
  });
  assert.equal(result.ok, true);
  assert.equal(result.effectiveMode, GROUNDING_MODES.TOPIC_INSPIRED);
  assert.equal(result.provenanceCounts.suppliedSourceItemCount, 0);
  assert.deepEqual(getSupportedGroundingModes("progressive_grammar_drill"), [GROUNDING_MODES.TOPIC_INSPIRED]);
});

// ---------------------------------------------------------------------------
// A12: dialogue source_bound fails even when observedMaterial.examples is
// non-empty (unsupported mode for the format).
// ---------------------------------------------------------------------------
test("A12: dialogue source_bound fails even with non-empty observed examples", () => {
  const result = enforceGrounding({
    canonicalEpisodeType: "dialogue_practice",
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND, {
      observedMaterial: {
        grammarPoints: [], vocabulary: [], examples: ["A: こんにちは。", "B: こんにちは。"], instructions: []
      }
    }),
    signals: { hasSuppliedDialogueTurns: false }
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_MODE_UNSUPPORTED_FOR_FORMAT);
});

// ---------------------------------------------------------------------------
// A13: dialogue source_plus_generated fails (unsupported).
// ---------------------------------------------------------------------------
test("A13: dialogue source_plus_generated fails", () => {
  const result = enforceGrounding({
    canonicalEpisodeType: "dialogue_practice",
    grounding: grounding(GROUNDING_MODES.SOURCE_PLUS_GENERATED),
    signals: {}
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_MODE_UNSUPPORTED_FOR_FORMAT);
});

// ---------------------------------------------------------------------------
// A14: dialogue topic_inspired succeeds without false source provenance.
// ---------------------------------------------------------------------------
test("A14: dialogue topic_inspired succeeds", () => {
  const result = enforceGrounding({
    canonicalEpisodeType: "dialogue_practice",
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED),
    signals: {}
  });
  assert.equal(result.ok, true);
  assert.equal(result.effectiveMode, GROUNDING_MODES.TOPIC_INSPIRED);
  assert.equal(result.provenanceCounts.suppliedSourceItemCount, 0);
  assert.deepEqual(getSupportedGroundingModes("dialogue_practice"), [GROUNDING_MODES.TOPIC_INSPIRED]);
});

// ---------------------------------------------------------------------------
// A15: the AI planner prompt contains the authoritative supported-grounding
// capability matrix so the planner never routinely selects an unsupported combo.
// ---------------------------------------------------------------------------
test("A15: planner prompt contains the supported grounding capability matrix", () => {
  const prompt = buildEpisodePlannerPrompt({ practiceFormat: "auto", input: { text: "Practise polite requests." } });
  const system = prompt.systemPrompt;
  assert.match(system, /SUPPORTED GROUNDING MODES BY FORMAT/);
  // Retired formats are not advertised to the planner at all.
  assert.equal(system.includes("transformation_drill"), false);
  assert.match(system, new RegExp(`progressive_sentence_drill: ${GROUNDING_MODES.TOPIC_INSPIRED}`));
  assert.match(system, new RegExp(`dialogue_practice: ${GROUNDING_MODES.TOPIC_INSPIRED}`));
  // source_plus_generated is not advertised anywhere in the prompt.
  assert.equal(system.includes(GROUNDING_MODES.SOURCE_PLUS_GENERATED), false);
});

// ---------------------------------------------------------------------------
// A16: a compatible planner-selected grounding mode survives
// planner -> adapter -> executor -> service unchanged.
// ---------------------------------------------------------------------------
function buildPlannedInput(mode) {
  return {
    schemaVersion: PLANNED_GENERATION_INPUT_SCHEMA_VERSION,
    selectedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
    canonicalEpisodeType: FORMAT_TO_CANONICAL_EPISODE_TYPE[PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE],
    targetDurationSec: 300,
    practiceLength: DEFAULT_GENERATION_SETTINGS.practiceLength,
    settings: Object.assign({}, DEFAULT_GENERATION_SETTINGS),
    grounding: grounding(mode),
    generatorInput: {
      kind: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
      topic: "ordering coffee",
      grammarFocus: "polite requests",
      learnerBoundaryText: "Make a polite request.",
      bannedConcepts: []
    },
    planningMetadata: {
      requestedPracticeFormat: "auto",
      selectionReason: "Selected because it fits the interpreted goal.",
      confidence: 0.9,
      interpretedGoal: "Practise the target structure."
    },
    adaptationDiagnostics: { appliedPlanFields: [], unappliedPlanFields: [], warnings: [] }
  };
}

test("A16: compatible grounding mode survives adapter -> executor -> service", async () => {
  const planned = buildPlannedInput(GROUNDING_MODES.TOPIC_INSPIRED);
  const translated = buildGenerationServiceInput(planned);
  assert.deepEqual(translated.grounding, planned.grounding);

  const calls = [];
  const executor = createPlannedGenerationExecutor({
    generationService: {
      generateLesson(input) {
        calls.push(input);
        return { status: "ok", generationResult: { kind: "episode_v1_podcast_drill_real" } };
      }
    }
  });
  const result = await executor.execute(planned);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].grounding.mode, GROUNDING_MODES.TOPIC_INSPIRED);
});

// ---------------------------------------------------------------------------
// A17: an unsupported combination invokes no generator, analyzer, reviewer, or
// provider (fail closed before any downstream work).
// ---------------------------------------------------------------------------
test("A17: unsupported combination invokes no generator/analyzer/provider", async () => {
  const spies = makeSpies();
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter: { mode: "real" },
      episodeMode: "podcast_drill_real",
      textbookExerciseAnalyzer: spies.textbookExerciseAnalyzer,
      textbookExerciseDrillGenerator: spies.textbookExerciseDrillGenerator,
      vocabularyDrillGenerator: spies.vocabularyDrillGenerator
    }
  );
  const res = await service.generateLesson({
    topic: "trains",
    canonicalEpisodeType: "transformation_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: grounding(GROUNDING_MODES.SOURCE_PLUS_GENERATED)
  });
  assert.equal(res.status, "error");
  assert.equal(res.errorCodes[0], GROUNDING_POLICY_ERROR_CODES.GROUNDING_MODE_UNSUPPORTED_FOR_FORMAT);
  assert.deepEqual(spies.calls, { analyze: 0, drill: 0, vocab: 0 });
});

// ---------------------------------------------------------------------------
// A18: the supplied vocabulary count is never double-counted (signal only,
// not signal + observed container).
// ---------------------------------------------------------------------------
test("A18: supplied vocabulary count is not double-counted", () => {
  const supplied = ["改札", "座席"];
  const result = enforceGrounding({
    canonicalEpisodeType: "vocabulary_drill",
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND, {
      observedMaterial: {
        grammarPoints: [], vocabulary: supplied, examples: [], instructions: []
      }
    }),
    signals: { suppliedVocabularyItemCount: supplied.length }
  });
  assert.equal(result.ok, true);
  assert.equal(result.provenanceCounts.suppliedSourceItemCount, supplied.length);
});

// ---------------------------------------------------------------------------
// A19: a serialized grounding-enforcement failure contains no supplied source
// text, generated material, or image data.
// ---------------------------------------------------------------------------
test("A19: serialized grounding failure contains no supplied source content", async () => {
  const SECRET = "TOP_SECRET_SOURCE_SENTENCE_改札";
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter: { mode: "real" },
      episodeMode: "podcast_drill_real"
    }
  );
  const res = await service.generateLesson({
    topic: "trains",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: {
      mode: GROUNDING_MODES.SOURCE_BOUND,
      observedMaterial: { grammarPoints: [], vocabulary: [SECRET], examples: [], instructions: [] },
      generatedSupportingMaterial: { grammarPoints: [], vocabulary: [SECRET + "_GEN"], examples: [], instructions: [] }
    }
  });
  assert.equal(res.status, "error");
  assert.equal(res.errorCodes[0], GROUNDING_POLICY_ERROR_CODES.GROUNDING_SOURCE_BOUND_GENERATED_NOT_EMPTY);
  const serialized = JSON.stringify(res);
  assert.equal(serialized.includes(SECRET), false, "failure payload must not echo supplied source text");
});

// A proven, contract-valid vocabulary adapter fixture (Latin-term set) used by
// the real-path success test. generatePass1 returns a fixed 7-item list and the
// reviewer approves every item.
function buildVocabularyAdapter() {
  const items = [
    {
      id: "item-1",
      wordJa: "AI",
      readingKana: "えーあい",
      pronunciations: [{ surface: "AI", readingKana: "えーあい" }],
      meaningEn: "artificial intelligence",
      collocationJa: "AI技術を学ぶ。",
      collocationMeaningEn: "study AI technology.",
      exampleJa: "会社でAIを使います。",
      exampleEn: "I use AI at work."
    },
    {
      id: "item-2",
      wordJa: "Wi-Fi",
      readingKana: "わいふぁい",
      pronunciations: [{ surface: "Wi-Fi", readingKana: "わいふぁい" }],
      meaningEn: "wireless network",
      collocationJa: "Wi-Fi環境を確認する。",
      collocationMeaningEn: "check the Wi-Fi environment.",
      exampleJa: "会議の前にWi-Fi環境を確認します。",
      exampleEn: "I check the Wi-Fi environment before the meeting."
    },
    {
      id: "item-3",
      wordJa: "SNS広告",
      readingKana: "えすえぬえすこうこく",
      pronunciations: [{ surface: "SNS", readingKana: "えすえぬえす" }],
      meaningEn: "social media advertising",
      collocationJa: "SNS広告を見る。",
      collocationMeaningEn: "view social media ads.",
      exampleJa: "毎朝SNS広告を確認します。",
      exampleEn: "I check social media ads every morning."
    },
    {
      id: "item-4",
      wordJa: "Tシャツ",
      readingKana: "てぃーしゃつ",
      pronunciations: [{ surface: "T", readingKana: "てぃー" }],
      meaningEn: "T-shirt",
      collocationJa: "Tシャツを着る。",
      collocationMeaningEn: "wear a T-shirt.",
      exampleJa: "夏は白いTシャツを着ます。",
      exampleEn: "I wear a white T-shirt in summer."
    },
    {
      id: "item-5",
      wordJa: "PC",
      readingKana: "ぴーしー",
      pronunciations: [{ surface: "PC", readingKana: "ぴーしー" }],
      meaningEn: "personal computer",
      collocationJa: "PCで作業する。",
      collocationMeaningEn: "work on a PC.",
      exampleJa: "家ではPCで作業します。",
      exampleEn: "I work on a PC at home."
    },
    {
      id: "item-6",
      wordJa: "USB",
      readingKana: "ゆーえすびー",
      pronunciations: [{ surface: "USB", readingKana: "ゆーえすびー" }],
      meaningEn: "USB",
      collocationJa: "USBを使う。",
      collocationMeaningEn: "use a USB.",
      exampleJa: "通勤中にUSBを使います。",
      exampleEn: "I use a USB during my commute."
    },
    {
      id: "item-7",
      wordJa: "URL",
      readingKana: "ゆーあーるえる",
      pronunciations: [{ surface: "URL", readingKana: "ゆーあーるえる" }],
      meaningEn: "URL",
      collocationJa: "URLを送る。",
      collocationMeaningEn: "send a URL.",
      exampleJa: "朝に仕事のURLを送ります。",
      exampleEn: "I send a work URL in the morning."
    }
  ];
  return {
    mode: "real",
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items }) };
    },
    async reviewVocabularyDrill(request) {
      return {
        rawOutput: JSON.stringify(request.items.map((item) => ({
          id: item.id,
          valid: true,
          checks: {
            fullReadingCorrect: true,
            latinPronunciationsCorrect: true,
            pronunciationsConsistent: true,
            meaningAccurate: true,
            collocationNatural: true,
            exampleUsesIntendedSense: true,
            exampleMeaningAligned: true,
            naturalJapanese: true,
            learnerLevelAppropriate: true,
            topicRelevant: true
          },
          reason: null
        })))
      };
    }
  };
}

// Manual-list vocabulary adapter: pass1 reproduces the supplied terms byte-for-byte
// (so exact-term binding passes) and the reviewer emits the mode-specific
// `exactTermPreserved` check the manual path requires. Used to drive a real
// generated_supporting generation to success without any paid provider call.
function buildManualVocabularyAdapter(terms) {
  const items = terms.map((term, index) => ({
    id: `item-${index + 1}`,
    wordJa: term.wordJa,
    readingKana: term.readingKana,
    meaningEn: term.meaningEn,
    collocationJa: `${term.wordJa}をする。`,
    collocationMeaningEn: `do ${term.meaningEn}.`,
    exampleJa: `毎日${term.wordJa}をします。`,
    exampleEn: `I do ${term.meaningEn} every day.`
  }));
  return {
    mode: "real",
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items }) };
    },
    async reviewVocabularyDrill(request) {
      return {
        rawOutput: JSON.stringify(request.items.map((item) => ({
          id: item.id,
          valid: true,
          checks: {
            fullReadingCorrect: true,
            latinPronunciationsCorrect: true,
            pronunciationsConsistent: true,
            meaningAccurate: true,
            collocationNatural: true,
            exampleUsesIntendedSense: true,
            exampleMeaningAligned: true,
            naturalJapanese: true,
            learnerLevelAppropriate: true,
            exactTermPreserved: true
          },
          reason: null
        })))
      };
    }
  };
}

// ===========================================================================
// Vocabulary provenance origin contract (O1..O11).
//
// The explicit vocabularyItemOrigin enum is the single authority for how the
// grounding gate counts supplied vs generated vocabulary items and which
// mode/origin combinations are executable. Origin is NEVER inferred from term
// or mode presence, and the gate fails closed on impossible combinations before
// any vocabulary provider runs.
// ===========================================================================

// O1: source_bound supplied_source reports exactly N supplied and 0 generated.
test("O1: source_bound supplied_source vocabulary reports N supplied, 0 generated", () => {
  const supplied = ["改札", "座席", "運賃"];
  const result = enforceGrounding({
    canonicalEpisodeType: "vocabulary_drill",
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND, {
      observedMaterial: { grammarPoints: [], vocabulary: supplied, examples: [], instructions: [] }
    }),
    signals: { vocabularyItemOrigin: "supplied_source", suppliedVocabularyItemCount: supplied.length }
  });
  assert.equal(result.ok, true);
  assert.equal(result.provenanceCounts.suppliedSourceItemCount, supplied.length);
  assert.equal(result.provenanceCounts.generatedItemCount, 0);
  assert.equal(result.provenanceCounts.vocabularyItemOrigin, "supplied_source");
});

// O2: topic_inspired generated_supporting reports 0 supplied and N generated.
test("O2: topic_inspired generated_supporting vocabulary reports 0 supplied, N generated", () => {
  const generated = ["用語A", "用語B", "用語C"];
  const result = enforceGrounding({
    canonicalEpisodeType: "vocabulary_drill",
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED, {
      generatedSupportingMaterial: { grammarPoints: [], vocabulary: generated, examples: [], instructions: [] }
    }),
    // The generated count is derived from the explicit vocabularyItemCount signal
    // (the aligned count the vocabulary generator consumes), never from counting
    // generatedSupportingMaterial arrays.
    signals: {
      vocabularyItemOrigin: "generated_supporting",
      vocabularyItemCount: generated.length,
      suppliedVocabularyItemCount: 0
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.provenanceCounts.suppliedSourceItemCount, 0);
  assert.equal(result.provenanceCounts.generatedItemCount, generated.length);
  assert.equal(result.provenanceCounts.vocabularyItemOrigin, "generated_supporting");
});

// O3: generated-supporting vocabulary is never counted twice. Driven through the
// real service, whose computeGroundingSignals derives the supplied count solely
// from the origin: even though the same N items appear as vocabularyItemModes AND
// in generatedSupportingMaterial, supplied stays 0 and generated stays N.
test("O3: generated_supporting vocabulary is not double-counted through the service", async () => {
  const terms = [
    { wordJa: "週末", readingKana: "しゅうまつ", meaningEn: "weekend" },
    { wordJa: "散歩", readingKana: "さんぽ", meaningEn: "a walk" }
  ];
  const generatedMaterial = terms.map((term) => term.wordJa);
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter: buildManualVocabularyAdapter(terms),
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS
    }
  );
  const res = await service.generateLesson({
    topic: "technology",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: generatedMaterial.join("\n"),
    vocabularyItemModes: terms.map(() => "exact_term"),
    vocabularyItemOrigin: "generated_supporting",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED, {
      generatedSupportingMaterial: { grammarPoints: [], vocabulary: generatedMaterial, examples: [], instructions: [] }
    })
  });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const counts = res.generationResult.diagnostics.grounding.provenanceCounts;
  assert.equal(counts.suppliedSourceItemCount, 0);
  assert.equal(counts.generatedItemCount, generatedMaterial.length);
  assert.equal(counts.vocabularyItemOrigin, "generated_supporting");
});

// O4: topic_inspired free_topic reports 0 supplied and 0 pre-generation material.
test("O4: topic_inspired free_topic vocabulary reports 0 supplied, 0 generated pre-material", () => {
  const result = enforceGrounding({
    canonicalEpisodeType: "vocabulary_drill",
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED),
    signals: { vocabularyItemOrigin: "free_topic", suppliedVocabularyItemCount: 0 }
  });
  assert.equal(result.ok, true);
  assert.equal(result.provenanceCounts.suppliedSourceItemCount, 0);
  assert.equal(result.provenanceCounts.generatedItemCount, 0);
  assert.equal(result.provenanceCounts.vocabularyItemOrigin, "free_topic");
});

// O5: source_bound + generated_supporting is impossible and fails before the
// vocabulary provider runs.
test("O5: source_bound with generated_supporting origin fails before the provider", async () => {
  const direct = enforceGrounding({
    canonicalEpisodeType: "vocabulary_drill",
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND),
    signals: { vocabularyItemOrigin: "generated_supporting" }
  });
  assert.equal(direct.ok, false);
  assert.equal(direct.errorCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_VOCABULARY_ORIGIN_MODE_MISMATCH);

  const spies = makeSpies();
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    { adapter: { mode: "real" }, episodeMode: "podcast_drill_real", vocabularyDrillGenerator: spies.vocabularyDrillGenerator }
  );
  const res = await service.generateLesson({
    topic: "technology",
    vocabularyItemOrigin: "generated_supporting",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND)
  });
  assert.equal(res.status, "error");
  assert.equal(res.errorCodes[0], GROUNDING_POLICY_ERROR_CODES.GROUNDING_VOCABULARY_ORIGIN_MODE_MISMATCH);
  assert.equal(spies.calls.vocab, 0);
});

// O6: source_bound + free_topic is impossible and fails before the provider.
test("O6: source_bound with free_topic origin fails before the provider", async () => {
  const direct = enforceGrounding({
    canonicalEpisodeType: "vocabulary_drill",
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND),
    signals: { vocabularyItemOrigin: "free_topic" }
  });
  assert.equal(direct.ok, false);
  assert.equal(direct.errorCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_VOCABULARY_ORIGIN_MODE_MISMATCH);

  const spies = makeSpies();
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    { adapter: { mode: "real" }, episodeMode: "podcast_drill_real", vocabularyDrillGenerator: spies.vocabularyDrillGenerator }
  );
  const res = await service.generateLesson({
    topic: "technology",
    vocabularyItemOrigin: "free_topic",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND)
  });
  assert.equal(res.status, "error");
  assert.equal(res.errorCodes[0], GROUNDING_POLICY_ERROR_CODES.GROUNDING_VOCABULARY_ORIGIN_MODE_MISMATCH);
  assert.equal(spies.calls.vocab, 0);
});

// O7: topic_inspired + supplied_source is impossible and fails closed.
test("O7: topic_inspired with supplied_source origin fails", () => {
  const result = enforceGrounding({
    canonicalEpisodeType: "vocabulary_drill",
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED),
    signals: { vocabularyItemOrigin: "supplied_source", suppliedVocabularyItemCount: 2 }
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_VOCABULARY_ORIGIN_MODE_MISMATCH);
});

// O8: an unknown origin fails closed at the grounding gate.
test("O8: an unknown vocabulary origin fails the grounding gate", () => {
  const result = enforceGrounding({
    canonicalEpisodeType: "vocabulary_drill",
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED),
    signals: { vocabularyItemOrigin: "mystery_origin" }
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_VOCABULARY_ORIGIN_INVALID);
});

// O9: supplied_source is accepted only under source_bound (matrix completeness).
test("O9: origin/mode matrix accepts exactly the legal combinations", () => {
  const legal = [
    [GROUNDING_MODES.SOURCE_BOUND, "supplied_source", 3],
    [GROUNDING_MODES.TOPIC_INSPIRED, "generated_supporting", 0],
    [GROUNDING_MODES.TOPIC_INSPIRED, "free_topic", 0]
  ];
  for (const [mode, origin, suppliedCount] of legal) {
    const result = enforceGrounding({
      canonicalEpisodeType: "vocabulary_drill",
      grounding: grounding(mode),
      signals: { vocabularyItemOrigin: origin, suppliedVocabularyItemCount: suppliedCount }
    });
    assert.equal(result.ok, true, `${mode}/${origin} should be legal`);
    assert.equal(result.provenanceCounts.vocabularyItemOrigin, origin);
  }
});

// O10: a direct caller omitting the origin keeps the legacy count-based behavior
// (backward compatibility for lower-level callers that predate the origin enum).
test("O10: omitting the origin preserves the legacy count-based gate", () => {
  const supplied = ["改札", "座席"];
  const result = enforceGrounding({
    canonicalEpisodeType: "vocabulary_drill",
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND, {
      observedMaterial: { grammarPoints: [], vocabulary: supplied, examples: [], instructions: [] }
    }),
    signals: { suppliedVocabularyItemCount: supplied.length }
  });
  assert.equal(result.ok, true);
  assert.equal(result.provenanceCounts.suppliedSourceItemCount, supplied.length);
  assert.equal(result.provenanceCounts.vocabularyItemOrigin, null);
});

// O11: serialized grounding diagnostics carry only integer counts and the origin
// enum — never supplied terms or planner prose.
test("O11: serialized grounding diagnostics contain counts and origin enum only", async () => {
  const SECRET = "秘密";
  // The secret term rides in the supplied manual list AND the generated supporting
  // material, so a leak would surface if grounding diagnostics serialized anything
  // beyond integer counts and the origin enum.
  const terms = [
    { wordJa: SECRET, readingKana: "ひみつ", meaningEn: "a secret" },
    { wordJa: "散歩", readingKana: "さんぽ", meaningEn: "a walk" }
  ];
  const generatedMaterial = terms.map((term) => term.wordJa);
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter: buildManualVocabularyAdapter(terms),
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS
    }
  );
  const res = await service.generateLesson({
    topic: "technology",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: generatedMaterial.join("\n"),
    vocabularyItemModes: terms.map(() => "exact_term"),
    vocabularyItemOrigin: "generated_supporting",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED, {
      generatedSupportingMaterial: { grammarPoints: [], vocabulary: generatedMaterial, examples: [], instructions: [] }
    })
  });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const groundingDiagnostics = res.generationResult.diagnostics.grounding;
  const serialized = JSON.stringify(groundingDiagnostics);
  assert.equal(serialized.includes(SECRET), false, "grounding diagnostics must not echo supplied terms");
  assert.equal(groundingDiagnostics.provenanceCounts.vocabularyItemOrigin, "generated_supporting");
  assert.equal(typeof groundingDiagnostics.provenanceCounts.suppliedSourceItemCount, "number");
  assert.equal(typeof groundingDiagnostics.provenanceCounts.generatedItemCount, "number");
});

// ===========================================================================
// Vocabulary provenance COUNT correctness (P1..P6).
//
// The vocabulary provenance counts must be derived from the aligned vocabulary
// item count the generator actually consumes (via the origin), NOT from counting
// generic generated-material arrays. These scenarios drive the REAL service and
// inspect the service-level grounding diagnostics so the count fix is proven at
// the layer that ships, not only in a direct enforceGrounding unit call.
// ===========================================================================

// P1: unrelated generated instructions must not inflate the vocabulary count.
test("P1: generated_supporting with 3 vocabulary terms and 2 generated instructions reports generatedItemCount 3, not 5 (service)", async () => {
  const terms = [
    { wordJa: "会議", readingKana: "かいぎ", meaningEn: "a meeting" },
    { wordJa: "資料", readingKana: "しりょう", meaningEn: "materials" },
    { wordJa: "予定", readingKana: "よてい", meaningEn: "a schedule" }
  ];
  const vocabulary = terms.map((t) => t.wordJa);
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter: buildManualVocabularyAdapter(terms),
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS
    }
  );
  const res = await service.generateLesson({
    topic: "work",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: vocabulary.join("\n"),
    vocabularyItemModes: terms.map(() => "exact_term"),
    vocabularyItemOrigin: "generated_supporting",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED, {
      generatedSupportingMaterial: {
        grammarPoints: [],
        vocabulary,
        examples: [],
        instructions: ["Introduce each term.", "Give one example sentence per term."]
      }
    })
  });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const counts = res.generationResult.diagnostics.grounding.provenanceCounts;
  // Three vocabulary items were consumed; the two generated instructions are NOT
  // vocabulary items and must never be folded into the count.
  assert.equal(counts.generatedItemCount, 3);
  assert.notEqual(counts.generatedItemCount, 5);
  assert.equal(counts.suppliedSourceItemCount, 0);
});

// P2: unrelated generated grammarPoints and examples must not inflate the count.
test("P2: generated_supporting with vocabulary plus unrelated grammarPoints and examples counts only vocabulary (service)", async () => {
  const terms = [
    { wordJa: "予約", readingKana: "よやく", meaningEn: "a reservation" },
    { wordJa: "案内", readingKana: "あんない", meaningEn: "guidance" }
  ];
  const vocabulary = terms.map((t) => t.wordJa);
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter: buildManualVocabularyAdapter(terms),
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS
    }
  );
  const res = await service.generateLesson({
    topic: "restaurants",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: vocabulary.join("\n"),
    vocabularyItemModes: terms.map(() => "exact_term"),
    vocabularyItemOrigin: "generated_supporting",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED, {
      generatedSupportingMaterial: {
        grammarPoints: ["～てもいいですか", "～ていただけますか"],
        vocabulary,
        examples: ["予約をお願いします。", "案内してください。"],
        instructions: []
      }
    })
  });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const counts = res.generationResult.diagnostics.grounding.provenanceCounts;
  // Only the two vocabulary items count; the grammar points and examples do not.
  assert.equal(counts.generatedItemCount, terms.length);
  assert.equal(counts.suppliedSourceItemCount, 0);
});

// P3: free_topic reports zero generated pre-material even when the grounding block
// carries generated instructions and examples.
test("P3: free_topic with non-empty generated instructions and examples reports generatedItemCount 0 (service)", async () => {
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter: buildVocabularyAdapter(),
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS
    }
  );
  const res = await service.generateLesson({
    topic: "technology",
    contentSource: "free_topic",
    vocabularyItemOrigin: "free_topic",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    // The adapter fixture returns the normal (7-item) set; the default is long (#82).
    practiceLength: "normal",
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED, {
      generatedSupportingMaterial: {
        grammarPoints: [],
        vocabulary: [],
        examples: ["例文その一。", "例文その二。"],
        instructions: ["導入する。", "説明する。", "確認する。"]
      }
    })
  });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const counts = res.generationResult.diagnostics.grounding.provenanceCounts;
  // free_topic consumes neither supplied nor pre-generated vocabulary items.
  assert.equal(counts.generatedItemCount, 0);
  assert.equal(counts.suppliedSourceItemCount, 0);
  assert.equal(counts.vocabularyItemOrigin, "free_topic");
});

// P4: supplied_source counts each supplied item exactly once, even when the same
// items are mirrored into observedMaterial.
test("P4: supplied_source with mirrored observed vocabulary counts each supplied item once (service)", async () => {
  const terms = [
    { wordJa: "改札", readingKana: "かいさつ", meaningEn: "ticket gate" },
    { wordJa: "運賃", readingKana: "うんちん", meaningEn: "fare" }
  ];
  const vocabulary = terms.map((t) => t.wordJa);
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter: buildManualVocabularyAdapter(terms),
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS
    }
  );
  const res = await service.generateLesson({
    topic: "trains",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: vocabulary.join("\n"),
    vocabularyItemModes: terms.map(() => "exact_term"),
    vocabularyItemOrigin: "supplied_source",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND, {
      observedMaterial: { grammarPoints: [], vocabulary, examples: [], instructions: [] }
    })
  });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const counts = res.generationResult.diagnostics.grounding.provenanceCounts;
  // Each supplied item is counted once (from the aligned item count), never twice
  // despite also appearing in observedMaterial.
  assert.equal(counts.suppliedSourceItemCount, terms.length);
  assert.equal(counts.generatedItemCount, 0);
  assert.equal(counts.vocabularyItemOrigin, "supplied_source");
});

// P5: the origin and the aligned item count survive the adapter -> executor
// translation and are honored unchanged by the real service.
test("P5: vocabularyItemCount and vocabularyItemOrigin survive adapter -> executor -> service unchanged", async () => {
  const terms = [
    { wordJa: "会議", readingKana: "かいぎ", meaningEn: "a meeting" },
    { wordJa: "資料", readingKana: "しりょう", meaningEn: "materials" }
  ];
  const vocabulary = terms.map((t) => t.wordJa);
  const modes = terms.map(() => "exact_term");
  const planned = {
    schemaVersion: PLANNED_GENERATION_INPUT_SCHEMA_VERSION,
    selectedPracticeFormat: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
    canonicalEpisodeType: FORMAT_TO_CANONICAL_EPISODE_TYPE[PRACTICE_FORMAT_IDS.VOCABULARY_DRILL],
    targetDurationSec: 180,
    settings: Object.assign({}, DEFAULT_GENERATION_SETTINGS),
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED, {
      generatedSupportingMaterial: { grammarPoints: [], vocabulary, examples: [], instructions: [] }
    }),
    generatorInput: {
      kind: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
      topic: "work",
      learnerLevel: DEFAULT_GENERATION_SETTINGS.learnerLevel,
      contentSource: "manual_vocabulary_list",
      vocabularyTerms: vocabulary.join("\n"),
      vocabularyItemModes: modes,
      vocabularyItemOrigin: "generated_supporting"
    },
    planningMetadata: {
      requestedPracticeFormat: "auto",
      selectionReason: "Selected because it fits the interpreted goal.",
      confidence: 0.9,
      interpretedGoal: "Practise the target vocabulary."
    },
    adaptationDiagnostics: { appliedPlanFields: [], unappliedPlanFields: [], warnings: [] }
  };
  // Hop 1: adapter -> executor translation preserves origin and aligned modes.
  const translated = buildGenerationServiceInput(planned);
  assert.equal(translated.vocabularyItemOrigin, "generated_supporting");
  assert.deepEqual(translated.vocabularyItemModes, modes);

  // Hop 2: the real service consumes the translated input and reports the SAME
  // origin and a generated count equal to the aligned item count.
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter: buildManualVocabularyAdapter(terms),
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS
    }
  );
  const res = await service.generateLesson(translated);
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const counts = res.generationResult.diagnostics.grounding.provenanceCounts;
  assert.equal(counts.vocabularyItemOrigin, "generated_supporting");
  assert.equal(counts.generatedItemCount, terms.length);
  assert.equal(counts.suppliedSourceItemCount, 0);
});

// P6: malformed origin/mode combinations fail closed at the grounding gate,
// before the vocabulary provider is ever invoked.
test("P6: malformed vocabulary origin/mode combinations fail before any provider call (service)", async () => {
  // (a) an unknown origin is rejected as invalid.
  const spiesUnknown = makeSpies();
  const serviceUnknown = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    { adapter: { mode: "real" }, episodeMode: "podcast_drill_real", vocabularyDrillGenerator: spiesUnknown.vocabularyDrillGenerator }
  );
  const resUnknown = await serviceUnknown.generateLesson({
    topic: "technology",
    vocabularyItemOrigin: "mystery_origin",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED)
  });
  assert.equal(resUnknown.status, "error");
  assert.equal(resUnknown.errorCodes[0], GROUNDING_POLICY_ERROR_CODES.GROUNDING_VOCABULARY_ORIGIN_INVALID);
  assert.equal(spiesUnknown.calls.vocab, 0);

  // (b) an impossible mode/origin pairing (supplied_source under topic_inspired)
  // is rejected as a mismatch.
  const spiesMismatch = makeSpies();
  const serviceMismatch = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    { adapter: { mode: "real" }, episodeMode: "podcast_drill_real", vocabularyDrillGenerator: spiesMismatch.vocabularyDrillGenerator }
  );
  const resMismatch = await serviceMismatch.generateLesson({
    topic: "trains",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "改札",
    vocabularyItemModes: ["exact_term"],
    vocabularyItemOrigin: "supplied_source",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED)
  });
  assert.equal(resMismatch.status, "error");
  assert.equal(resMismatch.errorCodes[0], GROUNDING_POLICY_ERROR_CODES.GROUNDING_VOCABULARY_ORIGIN_MODE_MISMATCH);
  assert.equal(spiesMismatch.calls.vocab, 0);
});

// ===========================================================================
// source_bound "no generated supporting material" invariant is INDEPENDENT of
// the origin-specific vocabulary provenance count (R1..R8).
//
// supplied_source vocabulary reports generatedItemCount=0 by origin, but that
// count must NEVER be reused to decide whether generated supporting material is
// present. A source_bound request carrying ANY generated vocabulary, grammar
// point, example, or instruction must fail closed with
// GROUNDING_SOURCE_BOUND_GENERATED_NOT_EMPTY — before any provider runs.
// ===========================================================================

// Direct-policy helper: source_bound + supplied_source with one supplied item and
// a caller-chosen stray generated supporting field.
function sourceBoundSuppliedWithGenerated(generatedOverride) {
  return enforceGrounding({
    canonicalEpisodeType: "vocabulary_drill",
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND, {
      observedMaterial: { grammarPoints: [], vocabulary: ["改札"], examples: [], instructions: [] },
      generatedSupportingMaterial: Object.assign(
        { grammarPoints: [], vocabulary: [], examples: [], instructions: [] },
        generatedOverride
      )
    }),
    signals: {
      vocabularyItemOrigin: "supplied_source",
      vocabularyItemCount: 1,
      suppliedVocabularyItemCount: 1
    }
  });
}

test("R1: source_bound supplied_source with one generated instruction fails (generated-not-empty)", () => {
  const result = sourceBoundSuppliedWithGenerated({ instructions: ["invent an example"] });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_SOURCE_BOUND_GENERATED_NOT_EMPTY);
});

test("R2: source_bound supplied_source with one generated example fails (generated-not-empty)", () => {
  const result = sourceBoundSuppliedWithGenerated({ examples: ["改札を通ります。"] });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_SOURCE_BOUND_GENERATED_NOT_EMPTY);
});

test("R3: source_bound supplied_source with one generated grammar point fails (generated-not-empty)", () => {
  const result = sourceBoundSuppliedWithGenerated({ grammarPoints: ["～ています"] });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_SOURCE_BOUND_GENERATED_NOT_EMPTY);
});

test("R4: source_bound supplied_source with one generated vocabulary item fails (generated-not-empty)", () => {
  const result = sourceBoundSuppliedWithGenerated({ vocabulary: ["運賃"] });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, GROUNDING_POLICY_ERROR_CODES.GROUNDING_SOURCE_BOUND_GENERATED_NOT_EMPTY);
});

test("R5: source_bound supplied_source with fully empty generated material succeeds with N supplied and 0 generated", () => {
  const supplied = ["改札", "座席", "運賃"];
  const result = enforceGrounding({
    canonicalEpisodeType: "vocabulary_drill",
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND, {
      observedMaterial: { grammarPoints: [], vocabulary: supplied, examples: [], instructions: [] },
      generatedSupportingMaterial: { grammarPoints: [], vocabulary: [], examples: [], instructions: [] }
    }),
    signals: {
      vocabularyItemOrigin: "supplied_source",
      vocabularyItemCount: supplied.length,
      suppliedVocabularyItemCount: supplied.length
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.provenanceCounts.suppliedSourceItemCount, supplied.length);
  assert.equal(result.provenanceCounts.generatedItemCount, 0);
});

test("R6: topic_inspired generated_supporting counts only consumed vocabulary and ignores unrelated generated instructions and examples (direct policy)", () => {
  const result = enforceGrounding({
    canonicalEpisodeType: "vocabulary_drill",
    grounding: grounding(GROUNDING_MODES.TOPIC_INSPIRED, {
      generatedSupportingMaterial: {
        grammarPoints: ["～てもいいですか"],
        vocabulary: ["用語A", "用語B"],
        examples: ["例文その一。", "例文その二。", "例文その三。"],
        instructions: ["導入する。", "説明する。"]
      }
    }),
    signals: {
      vocabularyItemOrigin: "generated_supporting",
      vocabularyItemCount: 2
    }
  });
  assert.equal(result.ok, true);
  // Only the two consumed vocabulary items count; the unrelated grammar points,
  // examples, and instructions never inflate the provenance count.
  assert.equal(result.provenanceCounts.generatedItemCount, 2);
  assert.equal(result.provenanceCounts.suppliedSourceItemCount, 0);
});

test("R7: service source_bound supplied_source with stray generated material fails before any vocabulary provider or reviewer call", async () => {
  const spies = makeSpies();
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    { adapter: { mode: "real" }, episodeMode: "podcast_drill_real", vocabularyDrillGenerator: spies.vocabularyDrillGenerator }
  );
  const res = await service.generateLesson({
    topic: "trains",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "改札",
    vocabularyItemModes: ["exact_term"],
    vocabularyItemOrigin: "supplied_source",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND, {
      observedMaterial: { grammarPoints: [], vocabulary: ["改札"], examples: [], instructions: [] },
      generatedSupportingMaterial: { grammarPoints: [], vocabulary: [], examples: [], instructions: ["invent an example"] }
    })
  });
  assert.equal(res.status, "error");
  assert.equal(res.errorCodes[0], GROUNDING_POLICY_ERROR_CODES.GROUNDING_SOURCE_BOUND_GENERATED_NOT_EMPTY);
  // The gate fails closed BEFORE the vocabulary generator or reviewer is reached.
  assert.equal(spies.calls.vocab, 0);
  assert.equal(spies.calls.analyze, 0);
  assert.equal(spies.calls.drill, 0);
});

test("R8: service source_bound generated-not-empty failure echoes no generated or supplied material", async () => {
  const SUPPLIED_SENTINEL = "SENTINEL_SUPPLIED_改札_UNIQUE";
  const GENERATED_SENTINEL = "SENTINEL_GENERATED_例文_UNIQUE";
  const spies = makeSpies();
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    { adapter: { mode: "real" }, episodeMode: "podcast_drill_real", vocabularyDrillGenerator: spies.vocabularyDrillGenerator }
  );
  const res = await service.generateLesson({
    topic: "trains",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: SUPPLIED_SENTINEL,
    vocabularyItemModes: ["exact_term"],
    vocabularyItemOrigin: "supplied_source",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    grounding: grounding(GROUNDING_MODES.SOURCE_BOUND, {
      observedMaterial: { grammarPoints: [], vocabulary: [SUPPLIED_SENTINEL], examples: [], instructions: [] },
      generatedSupportingMaterial: { grammarPoints: [], vocabulary: [], examples: [], instructions: [GENERATED_SENTINEL] }
    })
  });
  assert.equal(res.status, "error");
  assert.equal(res.errorCodes[0], GROUNDING_POLICY_ERROR_CODES.GROUNDING_SOURCE_BOUND_GENERATED_NOT_EMPTY);
  assert.equal(spies.calls.vocab, 0);
  const serialized = JSON.stringify(res);
  assert.equal(serialized.includes(SUPPLIED_SENTINEL), false, "failure payload must not echo supplied source text");
  assert.equal(serialized.includes(GENERATED_SENTINEL), false, "failure payload must not echo generated supporting text");
});
