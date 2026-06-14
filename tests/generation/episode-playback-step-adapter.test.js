const test = require("node:test");
const assert = require("node:assert/strict");

const { buildEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const {
  buildPlaybackStepsFromEpisode,
  ADAPTER_ERROR_CODE
} = require("../../server/generation/episodePlaybackStepAdapter");

const TOPIC_WEEKEND = "\u9031\u672b";
const WEEKEND_SENTENCE = "\u4eca\u65e5\u306f\u9031\u672b\u306e\u4e88\u5b9a\u3092\u8a71\u3057\u307e\u3059\u3002";
const WEEKEND_MOVIE_SENTENCE = "\u9031\u672b\u306f\u6620\u753b\u3092\u898b\u307e\u3059\u3002";
const WEEKEND_MOVIE_KANA = "\u3057\u3085\u3046\u307e\u3064\u306f\u3048\u3044\u304c\u3092\u307f\u307e\u3059\u3002";

function buildEpisode(overrides) {
  const base = buildEpisodeV1({
    episodeType: "podcast_drill",
    title: "Adapter test",
    topic: TOPIC_WEEKEND,
    sections: [
      {
        id: "sec-1",
        type: "phrase_warmup",
        steps: [
          {
            id: "step-1",
            role: "narrator_en",
            text: "Repeat after me: weekend plans.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1000,
            synthesisSpeed: 1,
            interaction: "repeat",
            expectsLearnerResponse: true
          },
          {
            id: "step-2",
            role: "speaker_female_ja",
            text: WEEKEND_MOVIE_SENTENCE,
            speechText: WEEKEND_MOVIE_KANA,
            pronunciation_kana: WEEKEND_MOVIE_KANA,
            chunkType: "sentence",
            repeatCount: 2,
            pauseAfterMs: 600,
            synthesisSpeed: 0.95,
            interaction: "listen",
            expectsLearnerResponse: false
          }
        ]
      },
      {
        id: "sec-2",
        type: "controlled_variation",
        steps: [
          {
            id: "step-3",
            role: "speaker_male_ja",
            text: WEEKEND_SENTENCE,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 700,
            synthesisSpeed: 1,
            interaction: "answer",
            expectsLearnerResponse: true
          }
        ]
      }
    ]
  });

  return Object.assign({}, base, overrides || {});
}

test("adapter preserves ordering across sections", () => {
  const episode = buildEpisode();
  const result = buildPlaybackStepsFromEpisode(episode);

  assert.equal(result.playbackSteps.length, 3);
  assert.equal(result.playbackSteps[0].stepId, "step-1");
  assert.equal(result.playbackSteps[1].stepId, "step-2");
  assert.equal(result.playbackSteps[2].stepId, "step-3");

  assert.equal(result.playbackSteps[0].playbackOrder, 0);
  assert.equal(result.playbackSteps[1].playbackOrder, 1);
  assert.equal(result.playbackSteps[2].playbackOrder, 2);
});

test("adapter keeps repeatCount and marks repeat expansion deferred", () => {
  const episode = buildEpisode();
  const result = buildPlaybackStepsFromEpisode(episode);

  assert.equal(result.repeatExpansionDeferred, true);
  assert.equal(result.playbackSteps.length, 3);
  assert.equal(result.playbackSteps[1].repeatCount, 2);
});

test("adapter preserves mixed English and Japanese roles", () => {
  const episode = buildEpisode();
  const result = buildPlaybackStepsFromEpisode(episode);

  assert.equal(result.playbackSteps[0].role, "narrator_en");
  assert.equal(result.playbackSteps[1].role, "speaker_female_ja");
  assert.equal(result.playbackSteps[2].role, "speaker_male_ja");
});

test("adapter preserves speechText and pronunciation_kana without applying selection", () => {
  const episode = buildEpisode();
  const result = buildPlaybackStepsFromEpisode(episode);

  assert.equal(result.playbackSteps[1].text, WEEKEND_MOVIE_SENTENCE);
  assert.equal(result.playbackSteps[1].speechText, WEEKEND_MOVIE_KANA);
  assert.equal(result.playbackSteps[1].pronunciation_kana, WEEKEND_MOVIE_KANA);
});

test("adapter fails clearly for missing required step fields", () => {
  const episode = buildEpisode();
  delete episode.sections[0].steps[0].id;

  assert.throws(
    () => buildPlaybackStepsFromEpisode(episode),
    (error) => {
      assert.equal(error && error.code, ADAPTER_ERROR_CODE);
      return /steps\[0\]\.id/.test(String(error && error.message));
    }
  );
});

test("adapter fails clearly for invalid role", () => {
  const episode = buildEpisode();
  episode.sections[0].steps[0].role = "teacher_ja";

  assert.throws(
    () => buildPlaybackStepsFromEpisode(episode),
    (error) => {
      assert.equal(error && error.code, ADAPTER_ERROR_CODE);
      return /role/.test(String(error && error.message));
    }
  );
});

test("adapter fails clearly for invalid interaction", () => {
  const episode = buildEpisode();
  episode.sections[0].steps[0].interaction = "coach";

  assert.throws(
    () => buildPlaybackStepsFromEpisode(episode),
    (error) => {
      assert.equal(error && error.code, ADAPTER_ERROR_CODE);
      return /interaction/.test(String(error && error.message));
    }
  );
});
