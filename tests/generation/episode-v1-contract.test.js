const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildEpisodeV1,
  validateEpisodeV1,
  EPISODE_TYPES
} = require("../../server/generation/episodeV1Contract");

const TOPIC_WEEKEND = "\u9031\u672b";
const WEEKEND_SENTENCE = "\u4eca\u65e5\u306f\u9031\u672b\u306e\u4e88\u5b9a\u3092\u8a71\u3057\u307e\u3059\u3002";
const TEST_TEXT = "\u30c6\u30b9\u30c8";
const WEEKEND_MOVIE_SENTENCE = "\u9031\u672b\u306f\u6620\u753b\u3092\u898b\u307e\u3059\u3002";
const WEEKEND_KANA = "\u3057\u3085\u3046\u307e\u3064";

function buildValidMinimalEpisode(overrides) {
  const input = Object.assign({
    episodeType: "shadowing",
    title: "Test episode",
    topic: TOPIC_WEEKEND,
    sections: [
      {
        id: "sec-1",
        type: "intro",
        steps: [
          {
            id: "step-1",
            role: "speaker_male_ja",
            text: WEEKEND_SENTENCE,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 500,
            synthesisSpeed: 1,
            interaction: "listen",
            expectsLearnerResponse: false
          }
        ]
      }
    ]
  }, overrides || {});

  return buildEpisodeV1(input);
}

test("valid minimal episode_v1 passes", () => {
  const episode = buildValidMinimalEpisode();
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, true);
});

test("supports expected episodeType values", () => {
  assert.deepEqual(EPISODE_TYPES, ["shadowing", "podcast_drill", "monologue", "vocabulary_drill"]);
});

test("invalid episodeType fails validation", () => {
  const episode = buildValidMinimalEpisode({ episodeType: "unknown_type" });
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("episodeType")));
});

test("missing sections fails validation", () => {
  const episode = buildValidMinimalEpisode({ sections: [] });
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("sections")));
});

test("missing learnerBoundary fails validation", () => {
  const episode = buildValidMinimalEpisode();
  delete episode.learnerBoundary;

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("learnerBoundary")));
});

test("missing speakerMap fails validation", () => {
  const episode = buildValidMinimalEpisode();
  delete episode.speakerMap;

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("speakerMap")));
});

test("missing steps fails validation", () => {
  const episode = buildValidMinimalEpisode({
    sections: [
      {
        id: "sec-1",
        type: "intro",
        steps: []
      }
    ]
  });
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("steps")));
});

test("invalid role fails validation", () => {
  const episode = buildValidMinimalEpisode({
    sections: [
      {
        id: "sec-1",
        type: "intro",
        steps: [
          {
            id: "step-1",
            role: "teacher_ja",
            text: TEST_TEXT,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 1,
            interaction: "listen",
            expectsLearnerResponse: false
          }
        ]
      }
    ]
  });

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("role")));
});

test("mixed English and Japanese steps are allowed by role", () => {
  const episode = buildValidMinimalEpisode({
    episodeType: "podcast_drill",
    sections: [
      {
        id: "sec-1",
        type: "vocabulary_warmup",
        steps: [
          {
            id: "step-1",
            role: "narrator_en",
            text: "Repeat after me: weekend plans.",
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1200,
            synthesisSpeed: 1,
            interaction: "repeat",
            expectsLearnerResponse: true
          },
          {
            id: "step-2",
            role: "speaker_female_ja",
            text: WEEKEND_MOVIE_SENTENCE,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 600,
            synthesisSpeed: 0.95,
            interaction: "listen",
            expectsLearnerResponse: false
          }
        ]
      }
    ]
  });

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, true);
});

test("speechText and pronunciation_kana fields are accepted", () => {
  const episode = buildValidMinimalEpisode({
    episodeType: "podcast_drill",
    sections: [
      {
        id: "sec-1",
        type: "vocabulary_warmup",
        steps: [
          {
            id: "step-1",
            role: "speaker_male_ja",
            text: TOPIC_WEEKEND,
            speechText: WEEKEND_KANA,
            pronunciation_kana: WEEKEND_KANA,
            chunkType: "phrase",
            repeatCount: 2,
            pauseAfterMs: 900,
            synthesisSpeed: 0.9,
            interaction: "repeat",
            expectsLearnerResponse: true
          }
        ]
      }
    ]
  });

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, true);
});

test("pronunciation_kana accepts readable kana text", () => {
  const episode = buildValidMinimalEpisode({
    episodeType: "podcast_drill",
    topic: TOPIC_WEEKEND,
    sections: [
      {
        id: "sec-1",
        type: "vocabulary_warmup",
        steps: [
          {
            id: "step-1",
            role: "speaker_male_ja",
            text: TOPIC_WEEKEND,
            speechText: WEEKEND_KANA,
            pronunciation_kana: WEEKEND_KANA,
            chunkType: "phrase",
            repeatCount: 1,
            pauseAfterMs: 700,
            synthesisSpeed: 1,
            interaction: "repeat",
            expectsLearnerResponse: true
          }
        ]
      }
    ]
  });

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, true);
  assert.equal(episode.sections[0].steps[0].pronunciation_kana, WEEKEND_KANA);
});

test("buildEpisodeV1 does not generate podcast drill sections when absent", () => {
  const episode = buildEpisodeV1({
    episodeType: "podcast_drill",
    title: "Podcast Drill",
    topic: TOPIC_WEEKEND
  });

  assert.equal(episode.episodeType, "podcast_drill");
  assert.deepEqual(episode.sections, []);

  const validation = validateEpisodeV1(episode);
  assert.equal(validation.valid, false);
  assert.ok(validation.diagnostics.some((line) => line.includes("sections")));
});

test("pre-shaped sections are normalized and validated without synthesis side effects", () => {
  const episode = buildEpisodeV1({
    episodeType: "podcast_drill",
    title: "Podcast Drill",
    topic: TOPIC_WEEKEND,
    sections: [
      {
        id: " sec-1 ",
        type: "vocabulary_warmup",
        steps: [
          {
            id: " step-1 ",
            role: "narrator_en",
            text: "  Repeat after me.  ",
            speechText: "  repeat after me  ",
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1000,
            synthesisSpeed: 1,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          }
        ]
      }
    ]
  });

  assert.equal(episode.sections.length, 1);
  assert.equal(episode.sections[0].id, "sec-1");
  assert.equal(episode.sections[0].steps[0].id, "step-1");
  assert.equal(episode.sections[0].steps[0].text, "Repeat after me.");
  assert.equal(episode.sections[0].steps[0].speechText, "  repeat after me  ");

  const validation = validateEpisodeV1(episode);
  assert.equal(validation.valid, true);
});
