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

// A deterministic, valid Pass-1 fixture of clean ～たり～たりする sentences. The
// mock episode planner declares the ～たり～たりする target, so the finalized
// generator's own guards validate the provider output against that structure.
// These 17 pairs (5 short + 7 medium + 5 longer, matching the 17-pair bucket for
// a 420-second target) form a genuine short→long progression and contain no
// meta-language, so the generator accepts them.
const PROGRESSIVE_TARI_PAIRS = [
  { englishMeaning: "In the morning, I run and sing.", japaneseSentence: "朝は走ったり、歌ったりします。" },
  { englishMeaning: "At noon, I rest and chat.", japaneseSentence: "昼は休んだり、話したりします。" },
  { englishMeaning: "At night, I read and write.", japaneseSentence: "夜は読んだり、書いたりします。" },
  { englishMeaning: "At home, I sing and dance.", japaneseSentence: "家で歌ったり、踊ったりします。" },
  { englishMeaning: "In the park, I walk and sit.", japaneseSentence: "公園で歩いたり、座ったりします。" },
  { englishMeaning: "On weekends, I go shopping and eat lunch at a shop.", japaneseSentence: "週末は買い物をしたり、店で昼ごはんを食べたりします。" },
  { englishMeaning: "On my days off, I tidy my room and wash clothes.", japaneseSentence: "休みの日は部屋を片づけたり、服を洗ったりします。" },
  { englishMeaning: "In the morning, I take walks in the park and take photos.", japaneseSentence: "午前中は公園で散歩をしたり、写真をとったりします。" },
  { englishMeaning: "In the evening, I cook in the kitchen and listen to music.", japaneseSentence: "夕方は台所で料理をしたり、音楽を聞いたりします。" },
  { englishMeaning: "Today, I write letters to friends and send packages.", japaneseSentence: "今日は友だちに手紙を書いたり、荷物を送ったりします。" },
  { englishMeaning: "Tomorrow, I will get up early and do light exercise.", japaneseSentence: "明日は朝早く起きたり、軽い運動をしたりします。" },
  { englishMeaning: "During the long weekend, I travel by train and swim in the sea.", japaneseSentence: "連休は電車で旅行に行ったり、海で泳いだりします。" },
  { englishMeaning: "When I have time, I cook, take photos, and invite friends over.", japaneseSentence: "時間があるときは、料理をしたり、写真をとったり、友だちを家に呼んだりします。" },
  { englishMeaning: "When I'm tired, I drink warm tea, listen to music I like, and rest a little.", japaneseSentence: "疲れたときは、温かいお茶を飲んだり、好きな音楽を聞いたり、少し体を休めたりします。" },
  { englishMeaning: "When the weather is nice, I walk in a nearby park, read a book on a bench, and gaze at the sky.", japaneseSentence: "天気がいいときは、近くの公園を歩いたり、ベンチで本を読んだり、空をながめたりします。" },
  { englishMeaning: "When I have spare time on weekends, I clean the house, cook, and go shopping.", japaneseSentence: "週末に余裕があるときは、家を掃除したり、料理を作ったり、買い物に行ったりします。" },
  { englishMeaning: "After school, I chat with friends, do homework, and make dinner.", japaneseSentence: "学校が終わったあとで、友だちと話したり、宿題をしたり、夕ごはんを作ったりします。" }
];

function buildProgressivePass1Adapter() {
  const sentencePairs = PROGRESSIVE_TARI_PAIRS.slice(0, 8).map((pair, index) => ({
    englishMeaning: pair.englishMeaning,
    japaneseSentence: pair.japaneseSentence,
    targetEvidenceSpansJa: ["たり"],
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
          englishMeaningAligned: true,
          learnerLevelAppropriate: true
        },
        reason: null
      })))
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
