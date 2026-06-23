const test = require("node:test");
const assert = require("node:assert/strict");

const { createGenerateLessonService } = require("../../server/generation/generateLessonService");
const { createPlannedGenerationExecutor } = require("../../server/generation/plannedGenerationExecutor");
const { createPlannedEpisodeGenerationOrchestrator } = require("../../server/generation/plannedEpisodeGenerationOrchestrator");
const { createMockEpisodePlanner } = require("../../server/generation/mockEpisodePlanner");
const { PRACTICE_FORMAT_IDS } = require("../../server/generation/episodePracticeFormatRegistry");
const { FORMAT_TO_CANONICAL_EPISODE_TYPE } = require("../../server/generation/plannedGenerationInputContract");

// Deterministic synthesis options accepted by the finalized episode composer.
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

// 1x1 PNG data URL: a structurally valid image for transformation requests.
const PNG_1X1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const VALID_IMAGE = { mimeType: "image/png", dataUrl: PNG_1X1 };

// Build the orchestrator wired to the ACTUAL finalized generation service in
// mock generation mode: no artifactStore, no audio generator, no network
// provider. This exercises the real boundary while staying offline.
function buildOrchestrator() {
  const generationService = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS
    }
  );
  const executor = createPlannedGenerationExecutor({ generationService });
  const planner = createMockEpisodePlanner({
    defaultPracticeFormat: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL
  });
  return createPlannedEpisodeGenerationOrchestrator({ planner, executor });
}

function buildRequest(format) {
  if (format === PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL) {
    return { input: { images: [VALID_IMAGE] }, practiceFormat: format, targetDurationSec: 300 };
  }
  return { input: { text: "Practice the target structure." }, practiceFormat: format, targetDurationSec: 300 };
}

// Each finalized generator is exercised through the actual generation service.
// dialogue_practice, vocabulary_drill, and transformation_drill are
// self-consistent in pure offline mock generation mode (no provider adapter).
// progressive_sentence_drill is driven below through the real progressive
// branch with an injected deterministic Pass-1 fixture, since its generator
// produces sentence pairs through a provider adapter rather than a static mock.
const OFFLINE_DRIVEABLE_FORMATS = [
  PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
  PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
  PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL
];

for (const format of OFFLINE_DRIVEABLE_FORMATS) {
  test(`isolated orchestration drives the real service to a ${format} episode`, async () => {
    const orchestrator = buildOrchestrator();
    const result = await orchestrator.generate(buildRequest(format));

    assert.equal(result.ok, true, JSON.stringify(result, null, 2));
    assert.equal(result.orchestrationMeta.selectedPracticeFormat, format);

    const serviceResult = result.generationResult;
    assert.equal(serviceResult.status, "ok");
    assert.equal(serviceResult.generationResult.kind, "episode_v1_podcast_drill_real");
    assert.equal(
      serviceResult.generationResult.episode.episode_type,
      FORMAT_TO_CANONICAL_EPISODE_TYPE[format]
    );
    // No audio or artifacts are required for this offline path.
    assert.ok(!serviceResult.audio, "audio must not be produced without a generator");
  });
}

// --- progressive_sentence_drill through the actual service + real branch ---

// A deterministic, valid Pass-1 fixture reused from the progressive generator's
// own real-flow tests. 17 sentence pairs match the 17-pair duration bucket for a
// 420-second target. The sentences are clean Japanese (no meta-language), so the
// finalized generator's own guards accept them.
const PROGRESSIVE_WISH_PREDICATES = [
  "電車が時間どおりに来る",
  "会議が予定どおりに終わる",
  "天気が晴れる",
  "資料が今日中に完成する",
  "予約が取れる",
  "荷物が明日届く",
  "試験の結果がいい",
  "店がまだ開いている",
  "バスがすぐ来る",
  "静かな席に座れる",
  "発表がうまくいく",
  "渋滞が少ない",
  "友だちが参加できる",
  "体調が早く良くなる",
  "予算内で買える",
  "操作が簡単に終わる",
  "連絡が早く来る"
];

function buildProgressivePass1Adapter() {
  const sentencePairs = PROGRESSIVE_WISH_PREDICATES.map((predicate, index) => ({
    englishMeaning: `I hope item ${index + 1} goes well.`,
    japaneseSentence: `${predicate}といいですね。`,
    estimatedJapaneseSpeechDurationMs: 2500 + index
  }));
  return {
    mode: "real",
    generatePass1: async () => ({
      rawOutput: JSON.stringify({ sentencePairs, diagnostics: ["provider_ok"], warnings: [] })
    })
  };
}

function buildProgressiveOrchestrator() {
  // The real progressive branch consumes a deterministic injected Pass-1
  // adapter. No network provider is used; the adapter returns a fixed fixture.
  const generationService = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter: buildProgressivePass1Adapter(),
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS
    }
  );
  const executor = createPlannedGenerationExecutor({ generationService });
  const planner = createMockEpisodePlanner({
    defaultPracticeFormat: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL
  });
  return createPlannedEpisodeGenerationOrchestrator({ planner, executor });
}

test("isolated orchestration drives the real service to a progressive_grammar_drill episode", async () => {
  const orchestrator = buildProgressiveOrchestrator();
  const result = await orchestrator.generate({
    input: { text: "Practice the target structure." },
    practiceFormat: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
    targetDurationSec: 420
  });

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(
    result.orchestrationMeta.selectedPracticeFormat,
    PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL
  );

  const serviceResult = result.generationResult;
  assert.equal(serviceResult.status, "ok");
  assert.equal(serviceResult.generationResult.kind, "episode_v1_podcast_drill_real");
  assert.equal(serviceResult.generationResult.episode.episode_type, "progressive_grammar_drill");
});
