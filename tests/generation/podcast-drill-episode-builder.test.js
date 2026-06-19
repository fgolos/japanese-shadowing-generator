const test = require("node:test");
const assert = require("node:assert/strict");

const {
  SECTION_ORDER,
  buildPodcastDrillEpisode,
  normalizePodcastDrillInput
} = require("../../server/generation/podcastDrillEpisodeBuilder");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");

test("input normalization trims and deduplicates", () => {
  const normalized = normalizePodcastDrillInput({
    topic: "  weekend plans  ",
    grammarFocus: "  ta-form  ",
    learnerBoundaryText: " polite only ",
    bannedConcepts: [" slang ", "slang", "  "]
  });

  assert.deepEqual(normalized, {
    topic: "weekend plans",
    grammarFocus: "ta-form",
    learnerBoundaryText: "polite only",
    bannedConcepts: ["slang"]
  });
});

test("builder emits canonical dialogue_practice metadata", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });

  assert.equal(episode.formatVersion, "episode_v1");
  assert.equal(episode.format, "podcast_drill");
  assert.equal(episode.episode_type, "dialogue_practice");
  assert.deepEqual(episode.sections.map((s) => s.type), SECTION_ORDER);
});

test("guided triplets preserve text identity and role identity", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const first = episode.sections[1].steps;
  const guided = episode.sections[2].steps;
  const final = episode.sections[3].steps;

  assert.equal(guided.length, first.length * 3);
  assert.equal(final.length, first.length);

  for (let i = 0; i < first.length; i += 1) {
    const en = guided[i * 3];
    const clear = guided[i * 3 + 1];
    const natural = guided[i * 3 + 2];

    assert.equal(en.role, "narrator_en");
    assert.equal(clear.text, natural.text);
    assert.equal(clear.role, natural.role);
    assert.equal(clear.text, first[i].text);
    assert.equal(natural.text, final[i].text);
    assert.equal(clear.role, first[i].role);
    assert.equal(natural.role, final[i].role);
  }
});

test("builder output passes episode_v1 contract validation", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans", grammarFocus: "ta-form" });
  const validation = validateEpisodeV1(episode);
  assert.equal(validation.valid, true, validation.diagnostics.join(" | "));
});
