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
    narrator_ru: { voice: "ru-RU-SvetlanaNeural", locale: "ru-RU" },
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
// Transformation and vocabulary drills are retired from the product: see learner-format-policy.test.js.
const OFFLINE_DRIVEABLE_FORMATS = [
  PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE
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
  { russianMeaning: "По утрам я то бегаю, то пою.", japaneseSentence: "朝は走ったり、歌ったりします。" },
  { russianMeaning: "В обед я отдыхаю и болтаю.", japaneseSentence: "昼は休んだり、話したりします。" },
  { russianMeaning: "Вечером я то читаю, то пишу.", japaneseSentence: "夜は読んだり、書いたりします。" },
  { russianMeaning: "Дома я то пою, то танцую.", japaneseSentence: "家で歌ったり、踊ったりします。" },
  { russianMeaning: "В парке я то гуляю, то сижу.", japaneseSentence: "公園で歩いたり、座ったりします。" },
  { russianMeaning: "По выходным я хожу за покупками и обедаю в каком-нибудь заведении.", japaneseSentence: "週末は買い物をしたり、店で昼ごはんを食べたりします。" },
  { russianMeaning: "В выходные я прибираюсь в комнате и стираю одежду.", japaneseSentence: "休みの日は部屋を片づけたり、服を洗ったりします。" },
  { russianMeaning: "Утром я гуляю в парке и фотографирую.", japaneseSentence: "午前中は公園で散歩をしたり、写真をとったりします。" },
  { russianMeaning: "Вечером я готовлю на кухне и слушаю музыку.", japaneseSentence: "夕方は台所で料理をしたり、音楽を聞いたりします。" },
  { russianMeaning: "Сегодня я пишу друзьям письма и отправляю посылки.", japaneseSentence: "今日は友だちに手紙を書いたり、荷物を送ったりします。" },
  { russianMeaning: "Завтра я рано встаю и делаю лёгкую зарядку.", japaneseSentence: "明日は朝早く起きたり、軽い運動をしたりします。" },
  { russianMeaning: "В длинные выходные я езжу в путешествия на поезде и плаваю в море.", japaneseSentence: "連休は電車で旅行に行ったり、海で泳いだりします。" },
  { russianMeaning: "Когда есть время, я готовлю, фотографирую и приглашаю друзей домой.", japaneseSentence: "時間があるときは、料理をしたり、写真をとったり、友だちを家に呼んだりします。" },
  { russianMeaning: "Когда я устал, я пью горячий чай, слушаю любимую музыку и немного отдыхаю.", japaneseSentence: "疲れたときは、温かいお茶を飲んだり、好きな音楽を聞いたり、少し体を休めたりします。" },
  { russianMeaning: "В хорошую погоду я гуляю по ближайшему парку, читаю книгу на скамейке и смотрю на небо.", japaneseSentence: "天気がいいときは、近くの公園を歩いたり、ベンチで本を読んだり、空をながめたりします。" },
  { russianMeaning: "Когда в выходные есть время, я убираю дом, готовлю и хожу за покупками.", japaneseSentence: "週末に余裕があるときは、家を掃除したり、料理を作ったり、買い物に行ったりします。" },
  { russianMeaning: "После школы я болтаю с друзьями, делаю уроки и готовлю ужин.", japaneseSentence: "学校が終わったあとで、友だちと話したり、宿題をしたり、夕ごはんを作ったりします。" }
];

function buildProgressivePass1Adapter() {
  const sentencePairs = PROGRESSIVE_TARI_PAIRS.slice(0, 8).map((pair, index) => ({
    russianMeaning: pair.russianMeaning,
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
          russianMeaningAligned: true,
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
    targetDurationSec: 300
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
