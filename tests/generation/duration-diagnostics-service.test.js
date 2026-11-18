const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fsp = require("node:fs/promises");

const { createGenerateLessonService } = require("../../server/generation/generateLessonService");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { generatePodcastDrillAudioPackage } = require("../../server/generation/generatePodcastDrillAudioPackage");
const { resolveDrillContentCount } = require("../../server/generation/drillCoreProfiles");

// Stage B2 acceptance: the generation service must expose both the pre-synthesis
// (estimated) and post-synthesis (measured) duration diagnostics, the derived
// duration review, and the duration-budget lifecycle in the composition stages
// and progress log. Everything runs offline: mock generation OR real generation
// driven by a deterministic injected adapter, with mock speech synthesis.

const EPISODE_SYNTHESIS_OPTIONS = {
  defaults: {
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm",
    synthesisSettingsVersion: 1
  },
  roleVoiceMap: {
    narrator_en: { voice: "en-US-JennyNeural", locale: "en-US" },
    narrator_ru: { voice: "ru-RU-SvetlanaNeural", locale: "ru-RU" },
    speaker_male_ja: { voice: "ja-JP-KeitaNeural" },
    speaker_female_ja: { voice: "ja-JP-NanamiNeural" }
  }
};

const PROGRESSIVE_WISH_PREDICATES = [
  "電車が時間どおりに来る",
  "会議が予定どおりに終わる",
  "天気が晴れる",
  "資料が今日中に完成する",
  "予約が取れる",
  "荷物が明日届く",
  "試験の結果がいい",
  "店がまだ開いている"
];

function buildProgressiveAdapter() {
  const sentencePairs = PROGRESSIVE_WISH_PREDICATES.map((predicate, index) => ({
    russianMeaning: `Надеюсь, пункт ${index + 1} пройдёт хорошо.`,
    japaneseSentence: `${predicate}といいですね。`,
    targetEvidenceSpansJa: ["といい"],
    estimatedJapaneseSpeechDurationMs: 2500 + index
  }));
  return {
    mode: "real",
    generatePass1: async () => ({
      rawOutput: JSON.stringify({ sentencePairs, diagnostics: ["provider_ok"], warnings: [] })
    }),
    reviewProgressiveGrammarDrill: async ({ items }) => ({
      rawOutput: JSON.stringify(items.map((item) => ({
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
    })
  };
}

const audioGenerator = async (scaffoldingResult, audioOptions) =>
  generatePodcastDrillAudioPackage(scaffoldingResult, audioOptions);

function progressiveRequest(targetDurationSec) {
  return {
    topic: "週末",
    canonicalEpisodeType: "progressive_grammar_drill",
    grammarTarget: "～といいですね",
    learnerLevel: "genki_16",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    settings: { targetDurationSec, learnerLevel: "genki_16" }
  };
}

async function withArtifactStore(fn) {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "dur-diag-"));
  try {
    await fn(createArtifactStore({ artifactRoot: base }));
  } finally {
    await fsp.rm(base, { recursive: true, force: true });
  }
}

test("audio success payload exposes durationBudget, measuredDurationBudget and durationReview", async () => {
  await withArtifactStore(async (artifactStore) => {
    const service = createGenerateLessonService(
      { GENERATION_MODE: "real", SPEECH_MODE: "mock" },
      {
        adapter: buildProgressiveAdapter(),
        episodeMode: "podcast_drill_real",
        episodeSynthesisOptions: EPISODE_SYNTHESIS_OPTIONS,
        artifactStore,
        podcastDrillAudioGenerator: audioGenerator
      }
    );

    const res = await service.generateLesson(progressiveRequest(300));

    assert.equal(res.status, "ok", "audio generation should succeed");
    assert.ok(res.audio, "audio present");

    // Estimated (pre-synthesis) budget.
    const diag = res.generationResult.diagnostics;
    assert.ok(diag.durationBudget, "generationResult diagnostics carry the estimated budget");
    assert.equal(diag.durationBudget.basis, "estimated");
    assert.equal(diag.durationBudget.schemaVersion, "duration_budget_v1");

    // Measured (post-synthesis) budget.
    assert.ok(diag.measuredDurationBudget, "generationResult diagnostics carry the measured budget");
    assert.equal(diag.measuredDurationBudget.basis, "measured_synthesis");

    // Derived duration review with calibration fields.
    assert.ok(diag.durationReview, "generationResult diagnostics carry the duration review");
    assert.equal(typeof diag.durationReview.calibrationApplied, "boolean");
    assert.equal(typeof diag.durationReview.calibrationStatus, "string");

    // Top-level diagnostics mirror the same objects.
    assert.ok(res.diagnostics.durationBudget, "top-level diagnostics carry the estimated budget");
    assert.ok(res.diagnostics.measuredDurationBudget, "top-level diagnostics carry the measured budget");
    assert.ok(res.diagnostics.durationReview, "top-level diagnostics carry the duration review");

    // Validation meta carries the duration review used by the UI.
    assert.ok(res.validationMeta.durationReview, "validationMeta carries the duration review");
    assert.equal(res.validationMeta.durationReview.basis, "observational");
    assert.equal(res.validationMeta.durationReview.practiceLength, "normal");
  });
});

test("transcript-only success payload exposes estimated duration diagnostics without calibration", async () => {
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real", SPEECH_MODE: "mock" },
    {
      adapter: buildProgressiveAdapter(),
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_SYNTHESIS_OPTIONS
      // No artifactStore / audio generator -> transcript-only.
    }
  );

  const res = await service.generateLesson(progressiveRequest(300));

  assert.equal(res.status, "ok");
  assert.ok(!res.audio, "transcript-only path has no audio");

  const diag = res.generationResult.diagnostics;
  assert.ok(diag.durationBudget, "estimated budget present on transcript path");
  assert.equal(diag.durationBudget.basis, "estimated");
  assert.ok(diag.durationReview, "duration review present on transcript path");
  assert.equal(diag.durationReview.calibrationApplied, false, "no calibration ran");
  assert.equal(diag.durationReview.calibrationStatus, "not_run", "calibration status is not_run");

  // No measured recalibration without synthesized audio.
  assert.equal(diag.measuredDurationBudget, undefined, "no measured budget without audio");
});

test("compositionStages includes episode_duration_budget in execution order", async () => {
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real", SPEECH_MODE: "mock" },
    {
      adapter: buildProgressiveAdapter(),
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_SYNTHESIS_OPTIONS
    }
  );

  const res = await service.generateLesson(progressiveRequest(300));

  assert.deepEqual(res.generationResult.diagnostics.compositionStages, [
    "episode_contract",
    "playback_step_adapter",
    "episode_duration_budget",
    "playback_instance_expander",
    "episode_synthesis_planner"
  ]);
});

test("progress log exposes duration_budgeted after composition and duration_calibrated after audio", async () => {
  await withArtifactStore(async (artifactStore) => {
    const service = createGenerateLessonService(
      { GENERATION_MODE: "real", SPEECH_MODE: "mock" },
      {
        adapter: buildProgressiveAdapter(),
        episodeMode: "podcast_drill_real",
        episodeSynthesisOptions: EPISODE_SYNTHESIS_OPTIONS,
        artifactStore,
        podcastDrillAudioGenerator: audioGenerator
      }
    );

    const events = [];
    const res = await service.generateLesson(progressiveRequest(300), {
      onProgress: (entry) => events.push(entry.stage)
    });

    assert.equal(res.status, "ok");

    // duration_budgeted immediately follows episode_composed.
    const composedIdx = events.indexOf("episode_composed");
    assert.ok(composedIdx >= 0, "episode_composed emitted");
    assert.equal(events[composedIdx + 1], "duration_budgeted", "duration_budgeted follows composition");

    // duration_calibrated immediately follows audio_generated.
    const audioIdx = events.indexOf("audio_generated");
    assert.ok(audioIdx >= 0, "audio_generated emitted");
    assert.equal(events[audioIdx + 1], "duration_calibrated", "duration_calibrated follows audio");

    // The progress log on the result matches the streamed stages.
    const loggedStages = res.generationLog.map((entry) => entry.stage);
    assert.deepEqual(loggedStages, events, "streamed stages match the recorded log");
  });
});

test("transcript-only progress log never emits duration_calibrated", async () => {
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real", SPEECH_MODE: "mock" },
    {
      adapter: buildProgressiveAdapter(),
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_SYNTHESIS_OPTIONS
    }
  );

  const res = await service.generateLesson(progressiveRequest(300));
  const loggedStages = res.generationLog.map((entry) => entry.stage);

  assert.ok(loggedStages.includes("duration_budgeted"), "estimated budget lifecycle is logged");
  assert.ok(!loggedStages.includes("audio_generated"), "no audio stage on transcript path");
  assert.ok(!loggedStages.includes("duration_calibrated"), "no calibration stage without audio");
});

test("public duration diagnostics never leak raw text, synthesis keys or voices", async () => {
  await withArtifactStore(async (artifactStore) => {
    const service = createGenerateLessonService(
      { GENERATION_MODE: "real", SPEECH_MODE: "mock" },
      {
        adapter: buildProgressiveAdapter(),
        episodeMode: "podcast_drill_real",
        episodeSynthesisOptions: EPISODE_SYNTHESIS_OPTIONS,
        artifactStore,
        podcastDrillAudioGenerator: audioGenerator
      }
    );

    const res = await service.generateLesson(progressiveRequest(300));
    assert.equal(res.status, "ok");

    // Sentinels that MUST NOT appear anywhere in the public duration diagnostics:
    // raw Japanese teaching text, any configured voice name, and the "Neural"
    // voice-family marker. Synthesis keys/text are also scanned structurally.
    const voiceNames = ["en-US-JennyNeural", "ja-JP-KeitaNeural", "ja-JP-NanamiNeural"];
    const rawTextSentinels = PROGRESSIVE_WISH_PREDICATES;

    const publicDiagnostics = [
      res.generationResult.diagnostics.durationBudget,
      res.generationResult.diagnostics.measuredDurationBudget,
      res.generationResult.diagnostics.durationReview,
      res.diagnostics.durationBudget,
      res.diagnostics.measuredDurationBudget,
      res.diagnostics.durationReview,
      res.validationMeta.durationReview
    ];

    for (const diagnostic of publicDiagnostics) {
      assert.ok(diagnostic, "diagnostic object present");
      const serialized = JSON.stringify(diagnostic);
      for (const voice of voiceNames) {
        assert.equal(serialized.includes(voice), false, `voice ${voice} must not leak`);
      }
      assert.equal(serialized.includes("Neural"), false, "voice family marker must not leak");
      for (const sentinel of rawTextSentinels) {
        assert.equal(serialized.includes(sentinel), false, "raw teaching text must not leak");
      }
      // No synthesis-key or SSML/text shaped fields survive into public output.
      assert.equal(/synthesisKey|ssml|"text"|wavBuffer|voice/i.test(serialized), false,
        "no synthesis identity or text field may appear in public duration diagnostics");
    }
  });
});

// A pool of 12 unique wish predicates so the deterministic adapter can supply the
// exact content-volume count for every practiceLength (short 5 / normal 8 / long
// 12) without duplicates.
const PROGRESSIVE_LENGTH_PREDICATES = [
  "電車が時間どおりに来る",
  "会議が予定どおりに終わる",
  "天気が晴れる",
  "資料が今日中に完成する",
  "予約が取れる",
  "荷物が明日届く",
  "試験の結果がいい",
  "店がまだ開いている",
  "友だちが元気でいる",
  "旅行の計画がうまくいく",
  "新しい仕事が見つかる",
  "週末にゆっくり休める"
];

// Deterministic real-mode adapter that returns EXACTLY the shared-profile pair
// count for the resolved practiceLength (5/8/12). It reads practiceLength from
// the normalized generator input, never from a legacy duration target.
function buildLengthAwareProgressiveAdapter() {
  return {
    mode: "real",
    generatePass1: async ({ input }) => {
      const count = resolveDrillContentCount("progressive", input.practiceLength);
      const sentencePairs = PROGRESSIVE_LENGTH_PREDICATES.slice(0, count).map((predicate, index) => ({
        russianMeaning: `Надеюсь, пункт ${index + 1} пройдёт хорошо.`,
        japaneseSentence: `${predicate}といいですね。`,
        targetEvidenceSpansJa: ["といい"],
        estimatedJapaneseSpeechDurationMs: 2500 + index
      }));
      return {
        rawOutput: JSON.stringify({ sentencePairs, diagnostics: ["provider_ok"], warnings: [] })
      };
    },
    reviewProgressiveGrammarDrill: async ({ items }) => ({
      rawOutput: JSON.stringify(items.map((item) => ({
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
    })
  };
}

function progressiveLengthRequest(practiceLength) {
  return {
    topic: "週末",
    canonicalEpisodeType: "progressive_grammar_drill",
    grammarTarget: "～といいですね",
    learnerLevel: "genki_16",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    settings: { practiceLength, learnerLevel: "genki_16" }
  };
}

test("progressive practiceLength drives the FINAL canonical episode unique pair count (5/8/12)", async () => {
  // End-to-end through the real service: pass-1 generation -> episode builder ->
  // final canonical episode. The assertions inspect the FINAL episode's
  // progressive_sentences section and the final-episode duration diagnostics, not
  // the pass-1 generator result. Long must reach 12 (the previously truncated case).
  for (const [practiceLength, expected] of [["short", 5], ["normal", 8], ["long", 12]]) {
    const service = createGenerateLessonService(
      { GENERATION_MODE: "real", SPEECH_MODE: "mock" },
      {
        adapter: buildLengthAwareProgressiveAdapter(),
        episodeMode: "podcast_drill_real",
        episodeSynthesisOptions: EPISODE_SYNTHESIS_OPTIONS
      }
    );

    const res = await service.generateLesson(progressiveLengthRequest(practiceLength));
    assert.equal(res.status, "ok", `${practiceLength}: generation should succeed`);

    // 1) Final canonical episode sections/steps.
    const episode = res.generationResult.episode;
    const progressiveSection = episode.sections.find((section) => section.type === "progressive_sentences");
    assert.ok(progressiveSection, `${practiceLength}: progressive_sentences section is present`);

    const clearStepIds = progressiveSection.steps
      .map((step) => step.id)
      .filter((id) => /^ps-step-\d+-ja-clear$/.test(id));
    const uniqueClearStepIds = new Set(clearStepIds);

    assert.equal(
      uniqueClearStepIds.size,
      expected,
      `${practiceLength}: the final episode contains exactly ${expected} unique progressive pairs`
    );
    assert.equal(
      clearStepIds.length,
      expected,
      `${practiceLength}: no duplicated or pass-suffixed progressive step ids`
    );

    // 2) Final-episode duration diagnostics.
    const review = res.generationResult.diagnostics.durationReview;
    assert.equal(review.practiceLength, practiceLength, `${practiceLength}: diagnostics report the practiceLength`);
    assert.equal(
      review.requestedUniqueCount,
      expected,
      `${practiceLength}: diagnostics requestedUniqueCount comes from the shared progressive profile`
    );
    assert.equal(
      review.actualUniqueCount,
      expected,
      `${practiceLength}: diagnostics actualUniqueCount counts the final canonical episode`
    );
  }
});
