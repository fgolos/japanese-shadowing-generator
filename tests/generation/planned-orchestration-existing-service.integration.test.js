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

// Formats whose finalized generators are self-consistent in pure offline mock
// generation mode (no provider adapter). progressive_sentence_drill is
// intentionally excluded here: its finalized generator only produces a valid
// episode through a real provider adapter that returns exact duration-bucketed
// sentence pairs. Its offline mock fixtures are not self-consistent (they trip
// the generator's own Japanese meta-language guard), so it is exercised in its
// own dedicated generator suites rather than through this offline boundary test.
// The orchestrator unit suite already covers progressive end to end.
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
