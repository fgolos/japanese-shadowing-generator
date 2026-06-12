const test = require("node:test");
const assert = require("node:assert/strict");

const {
  SECTION_ORDER,
  buildPodcastDrillEpisode,
  isKanaLike,
  normalizePodcastDrillInput
} = require("../../server/generation/podcastDrillEpisodeBuilder");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");

test("input normalization trims and deduplicates podcast drill input", () => {
  const normalized = normalizePodcastDrillInput({
    topic: "  weekend plans  ",
    grammarFocus: "  ta-form  ",
    learnerBoundaryText: "   polite only   ",
    bannedConcepts: ["  slang ", "slang", "", "  "],
    ignored: true
  });

  assert.deepEqual(normalized, {
    topic: "weekend plans",
    grammarFocus: "ta-form",
    learnerBoundaryText: "polite only",
    bannedConcepts: ["slang"]
  });
});

test("topic is required and must be non-empty after trim", () => {
  assert.throws(
    () => buildPodcastDrillEpisode({ topic: "   " }),
    (error) => error && error.code === "PODCAST_DRILL_INPUT_INVALID"
  );
});

test("deterministic output is stable for same input", () => {
  const input = {
    topic: "weekend plans",
    grammarFocus: "ta-form",
    learnerBoundaryText: "polite only",
    bannedConcepts: ["slang", "politics"]
  };

  const first = buildPodcastDrillEpisode(input);
  const second = buildPodcastDrillEpisode(input);

  assert.deepEqual(first, second);
});

test("episode includes exactly five required section types in order", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });

  assert.equal(episode.sections.length, 5);
  assert.deepEqual(
    episode.sections.map((section) => section.type),
    SECTION_ORDER
  );
  assert.deepEqual(
    episode.sections.map((section) => section.id),
    ["sec-1", "sec-2", "sec-3", "sec-4", "sec-5"]
  );
});

test("roles include narrator_en and both Japanese speakers", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const roles = new Set(
    episode.sections
      .flatMap((section) => section.steps)
      .map((step) => step.role)
  );

  assert.equal(roles.has("narrator_en"), true);
  assert.equal(roles.has("speaker_male_ja"), true);
  assert.equal(roles.has("speaker_female_ja"), true);
});

test("Japanese speaker steps use Japanese script text", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const japaneseSpeakerSteps = episode.sections
    .flatMap((section) => section.steps)
    .filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja");

  assert.ok(japaneseSpeakerSteps.length > 0);
  for (const step of japaneseSpeakerSteps) {
    assert.ok(/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(step.text));
    assert.equal(/[A-Za-z]/.test(step.text), false);
  }
});

test("non-null pronunciation_kana for Japanese speaker steps is kana-like", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const japaneseSpeakerSteps = episode.sections
    .flatMap((section) => section.steps)
    .filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja");

  for (const step of japaneseSpeakerSteps) {
    if (step.pronunciation_kana === null) {
      continue;
    }
    assert.equal(isKanaLike(step.pronunciation_kana), true);
    assert.equal(/[A-Za-z]/.test(step.pronunciation_kana), false);
  }
});

test("pronunciation_kana is not populated from English topic text", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const warmupJapaneseStep = episode.sections[0].steps.find((step) => step.role === "speaker_female_ja");

  assert.ok(warmupJapaneseStep);
  assert.equal(warmupJapaneseStep.pronunciation_kana, null);
});

test("step fields are present and within schema bounds", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });

  for (const section of episode.sections) {
    assert.ok(Array.isArray(section.steps));
    assert.ok(section.steps.length >= 1);

    for (const step of section.steps) {
      assert.equal(typeof step.id, "string");
      assert.ok(step.id.length > 0);
      assert.equal(typeof step.role, "string");
      assert.equal(typeof step.text, "string");
      assert.ok(step.text.length > 0);
      assert.ok(step.speechText === null || typeof step.speechText === "string");
      assert.ok(step.pronunciation_kana === null || typeof step.pronunciation_kana === "string");
      assert.ok(step.chunkType === "phrase" || step.chunkType === "sentence");
      assert.ok(Number.isInteger(step.repeatCount));
      assert.ok(step.repeatCount >= 1 && step.repeatCount <= 4);
      assert.ok(Number.isInteger(step.pauseAfterMs));
      assert.ok(step.pauseAfterMs >= 0 && step.pauseAfterMs <= 10000);
      assert.ok(typeof step.synthesisSpeed === "number");
      assert.ok(step.synthesisSpeed >= 0.75 && step.synthesisSpeed <= 1.25);
      assert.ok(["listen", "repeat", "answer", "shadow"].includes(step.interaction));
      assert.equal(typeof step.expectsLearnerResponse, "boolean");
      assert.ok(step.pausePromptLabel === null || typeof step.pausePromptLabel === "string");
    }
  }
});

test("builder output passes episode_v1 contract validation", () => {
  const episode = buildPodcastDrillEpisode({
    topic: "weekend plans",
    grammarFocus: "ta-form"
  });

  const validation = validateEpisodeV1(episode);
  assert.equal(validation.valid, true);
});

test("bannedConcepts propagate into learnerBoundary", () => {
  const episode = buildPodcastDrillEpisode({
    topic: "weekend plans",
    bannedConcepts: ["slang", "  slang", " politics "]
  });

  assert.deepEqual(episode.learnerBoundary.bannedConcepts, ["slang", "politics"]);
});
