const test = require("node:test");
const assert = require("node:assert/strict");

const { createGenerateLessonService } = require("../../server/generation/generateLessonService");

test("podcast-drill real transcript-only generation works when no audio generator provided", async () => {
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

  const service = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS
    }
  );

  const res = await service.generateLesson({
    topic: "weekend plans",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real"
  });

  assert.equal(res.status, "ok", "Generation should succeed");
  assert.equal(res.generationResult.kind, "episode_v1_podcast_drill_real");
  assert(!res.audio, "Audio should not be present when no generator provided");
  assert(!res.sync, "Sync should not be present when no generator provided");
  assert(!res.script, "Script should not be present when no generator provided");
});

module.exports = {};

