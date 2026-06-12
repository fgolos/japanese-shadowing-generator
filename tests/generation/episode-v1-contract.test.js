const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildEpisodeV1,
  validateEpisodeV1,
  EPISODE_TYPES,
  EPISODE_CANONICAL_FORMAT,
  EPISODE_CANONICAL_TYPE,
  SHADOWING_MARATHON_SECTION_ORDER
} = require("../../server/generation/episodeV1Contract");

function buildStep(id, role, text) {
  return {
    id,
    role,
    text,
    speechText: null,
    pronunciation_kana: role === "narrator_en" ? null : "てすと",
    chunkType: "sentence",
    repeatCount: 1,
    pauseAfterMs: 500,
    synthesisSpeed: 1,
    interaction: role === "narrator_en" ? "listen" : "repeat",
    expectsLearnerResponse: role !== "narrator_en",
    pausePromptLabel: role === "narrator_en" ? null : "repeat"
  };
}

function buildCanonicalSections() {
  const stepRoles = [
    "narrator_en",
    "speaker_female_ja",
    "speaker_male_ja",
    "narrator_en",
    "speaker_female_ja",
    "speaker_male_ja"
  ];

  return SHADOWING_MARATHON_SECTION_ORDER.map((type, index) => ({
    id: `sec-${index + 1}`,
    type,
    steps: [buildStep(`step-${index + 1}`, stepRoles[index], `Line ${index + 1}`)]
  }));
}

function buildValidEpisode(overrides) {
  const episode = buildEpisodeV1(
    Object.assign(
      {
        format: "podcast_drill",
        episode_type: "shadowing_marathon",
        title: "Shadowing Marathon",
        topic: "週末",
        sections: buildCanonicalSections(),
        generationWarnings: []
      },
      overrides || {}
    )
  );

  return episode;
}

test("supports only canonical episodeType", () => {
  assert.deepEqual(EPISODE_TYPES, ["podcast_drill"]);
  assert.equal(EPISODE_CANONICAL_FORMAT, "podcast_drill");
  assert.equal(EPISODE_CANONICAL_TYPE, "shadowing_marathon");
});

test("valid canonical episode passes contract", () => {
  const episode = buildValidEpisode();
  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, true);
  assert.equal(episode.formatVersion, "episode_v1");
  assert.equal(episode.format, "podcast_drill");
  assert.equal(episode.episode_type, "shadowing_marathon");
  assert.equal(Object.prototype.hasOwnProperty.call(episode, "episodeType"), false);
});

test("episodeType is not required on canonical episode objects", () => {
  const episode = buildValidEpisode();
  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, true);
  assert.equal(Object.prototype.hasOwnProperty.call(episode, "episodeType"), false);
});

test("legacy section names fail validation", () => {
  const oldSections = [
    "vocabulary_warmup",
    "grammar_sandwich",
    "flowing_dialogue",
    "active_challenge",
    "outro_challenge",
    "final_natural_pass"
  ].map((type, index) => ({
    id: `sec-${index + 1}`,
    type,
    steps: [buildStep(`legacy-step-${index + 1}`, "speaker_male_ja", "テスト")]
  }));

  const episode = buildValidEpisode({ sections: oldSections });
  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/sections/0/type")));
});

test("incorrect section order fails validation", () => {
  const sections = buildCanonicalSections();
  const swapped = [sections[0], sections[2], sections[1], sections[3], sections[4], sections[5]];

  const episode = buildValidEpisode({ sections: swapped });
  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/sections/1/type")));
});

test("raw episode missing format fails validation", () => {
  const episode = buildValidEpisode();
  delete episode.format;

  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("must have required property 'format'")));
});

test("raw episode missing episode_type fails validation", () => {
  const episode = buildValidEpisode();
  delete episode.episode_type;

  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("must have required property 'episode_type'")));
});

test("wrong format fails validation", () => {
  const episode = buildValidEpisode({ format: "not_podcast_drill" });
  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/format")));
});

test("wrong episode_type fails validation", () => {
  const episode = buildValidEpisode({ episode_type: "not_shadowing_marathon" });
  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/episode_type")));
});

test("exact six-section order passes validation", () => {
  const result = validateEpisodeV1(buildValidEpisode());
  assert.equal(result.valid, true);
});

test("buildEpisodeV1 keeps explicit step playback attributes", () => {
  const inputStep = {
    id: "step-1",
    role: "speaker_female_ja",
    text: "今日は映画を見たりします。",
    speechText: "きょうはえいがをみたりします。",
    pronunciation_kana: "きょうはえいがをみたりします。",
    chunkType: "sentence",
    repeatCount: 2,
    pauseAfterMs: 1400,
    synthesisSpeed: 0.92,
    interaction: "shadow",
    expectsLearnerResponse: true,
    pausePromptLabel: "shadow"
  };

  const episode = buildValidEpisode({
    sections: [
      {
        id: "sec-1",
        type: "setup",
        steps: [buildStep("setup-1", "narrator_en", "Intro")]
      },
      {
        id: "sec-2",
        type: "phrase_warmup",
        steps: [buildStep("warmup-1", "speaker_male_ja", "映画を見たり")]
      },
      {
        id: "sec-3",
        type: "sentence_build",
        steps: [inputStep]
      },
      {
        id: "sec-4",
        type: "controlled_variation",
        steps: [buildStep("variation-1", "speaker_female_ja", "本を読んだりします。")]
      },
      {
        id: "sec-5",
        type: "mini_dialogue",
        steps: [buildStep("dialogue-1", "speaker_male_ja", "週末は何をしますか。")]
      },
      {
        id: "sec-6",
        type: "final_natural_pass",
        steps: [buildStep("final-1", "speaker_female_ja", "映画を見たり、本を読んだりします。")]
      }
    ]
  });

  const step = episode.sections[2].steps[0];
  assert.equal(step.pauseAfterMs, 1400);
  assert.equal(step.repeatCount, 2);
  assert.equal(step.interaction, "shadow");
  assert.equal(step.expectsLearnerResponse, true);
  assert.equal(step.speechText, "きょうはえいがをみたりします。");

  const validation = validateEpisodeV1(episode);
  assert.equal(validation.valid, true);
});
