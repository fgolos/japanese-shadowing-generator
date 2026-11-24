const test = require("node:test");
const assert = require("node:assert/strict");

const { createGenerateLessonService } = require("../../server/generation/generateLessonService");

const EPISODE_PREVIEW_SYNTHESIS_OPTIONS = {
  defaults: {
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm",
    synthesisSettingsVersion: 1
  },
  roleVoiceMap: {
    narrator_en: {
      voice: "en-US-JennyNeural",
      locale: "en-US"
    },
    speaker_male_ja: {
      voice: "ja-JP-KeitaNeural"
    },
    speaker_female_ja: {
      voice: "ja-JP-NanamiNeural"
    }
  }
};

test("generateLessonService succeeds for mocked real AI vocabulary episode with Latin terms", async () => {
  const adapter = {
    mode: "real",
    async generatePass1() {
      return {
        rawOutput: JSON.stringify({
          items: [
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
          ]
        })
      };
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

  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter,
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
    // The mocked provider returns the normal (7-item) set; the default is long (#82).
    practiceLength: "normal"
  });

  assert.equal(res.status, "ok", JSON.stringify(res, null, 2));
  assert.equal(res.generationResult.kind, "episode_v1_podcast_drill_real");
  assert.equal(res.generationResult.episode.episode_type, "vocabulary_drill");
  assert.equal(res.generationResult.episode.sections[1].type, "vocabulary_practice");
});
