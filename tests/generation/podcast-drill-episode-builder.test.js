const test = require("node:test");
const assert = require("node:assert/strict");

const {
  SECTION_ORDER,
  buildPodcastDrillEpisode,
  isKanaLike,
  normalizePodcastDrillInput
} = require("../../server/generation/podcastDrillEpisodeBuilder");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");

const FINAL_NATURAL_ACTION_WORD_RE = /\b(shadow|repeat|answer|say)\b/i;

function assertListenOnlyFinalNaturalNarration(section) {
  const hasLearnerResponsePauses = section.steps.some((step) => step.expectsLearnerResponse && step.pauseAfterMs > 0);
  if (hasLearnerResponsePauses) {
    return;
  }

  const narratorSteps = section.steps.filter((step) => step.role === "narrator_en");
  for (const step of narratorSteps) {
    assert.equal(
      FINAL_NATURAL_ACTION_WORD_RE.test(step.text),
      false,
      `listen-only final_natural_pass narrator text must avoid action words: ${step.text}`
    );
  }
}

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

test("episode includes six canonical section types in exact order", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });

  assert.equal(episode.sections.length, 6);
  assert.deepEqual(
    episode.sections.map((section) => section.type),
    SECTION_ORDER
  );
  assert.deepEqual(
    episode.sections.map((section) => section.id),
    ["sec-1", "sec-2", "sec-3", "sec-4", "sec-5", "sec-6"]
  );
});

test("builder emits canonical format markers", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });

  assert.equal(episode.formatVersion, "episode_v1");
  assert.equal(episode.format, "podcast_drill");
  assert.equal(episode.episode_type, "shadowing_marathon");
  assert.equal(Object.prototype.hasOwnProperty.call(episode, "episodeType"), false);
});

test("phrase_warmup contains 6-8 phrase steps", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const section = episode.sections.find((item) => item.type === "phrase_warmup");

  assert.ok(section);
  assert.ok(section.steps.length >= 6 && section.steps.length <= 8);
  for (const step of section.steps) {
    assert.equal(step.chunkType, "phrase");
  }
});

test("sentence_build contains 4-6 Japanese sentence model steps", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const section = episode.sections.find((item) => item.type === "sentence_build");
  const japaneseSteps = section.steps.filter((step) => step.role !== "narrator_en");

  assert.ok(japaneseSteps.length >= 4 && japaneseSteps.length <= 6);
  for (const step of japaneseSteps) {
    assert.equal(step.chunkType, "sentence");
  }
});

test("controlled_variation contains 4-6 English prompt and Japanese answer pairs", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const section = episode.sections.find((item) => item.type === "controlled_variation");
  const pairCount = section.steps.length / 2;

  assert.equal(section.steps.length % 2, 0);
  assert.ok(pairCount >= 4 && pairCount <= 6);

  for (let index = 0; index < pairCount; index += 1) {
    const prompt = section.steps[index * 2];
    const answer = section.steps[index * 2 + 1];

    assert.equal(prompt.role, "narrator_en");
    assert.equal(prompt.interaction, "answer");
    assert.ok(prompt.pauseAfterMs > 0);
    assert.equal(/^Say:/i.test(prompt.text), true);
    assert.equal(/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(prompt.text), false);

    assert.equal(answer.role === "speaker_male_ja" || answer.role === "speaker_female_ja", true);
    assert.equal(answer.interaction === "repeat" || answer.interaction === "shadow", true);
    assert.equal(answer.expectsLearnerResponse, true);
    assert.ok(answer.pauseAfterMs > 0);
  }
});

test("controlled_variation Japanese repeat/shadow expectations always have pause", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const section = episode.sections.find((item) => item.type === "controlled_variation");

  for (const step of section.steps) {
    const isJapaneseSpeaker = step.role === "speaker_male_ja" || step.role === "speaker_female_ja";
    if (!isJapaneseSpeaker) {
      continue;
    }
    if ((step.interaction === "repeat" || step.interaction === "shadow") && step.expectsLearnerResponse) {
      assert.ok(step.pauseAfterMs > 0);
    }
  }
});

test("mini_dialogue has 4-8 base Japanese dialogue lines", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const section = episode.sections.find((item) => item.type === "mini_dialogue");
  const stage1Start = section.steps.findIndex((step) => step.text === "Stage 1: Listen to the full dialogue at clear speed.");
  const stage2Start = section.steps.findIndex((step) => step.text === "Stage 2: Repeat each line after the pause.");
  const stage1Dialogue = section.steps
    .slice(stage1Start + 1, stage2Start)
    .filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja");

  assert.ok(stage1Dialogue.length >= 4 && stage1Dialogue.length <= 8);
});

test("mini_dialogue contains all three required MVP stages", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const section = episode.sections.find((item) => item.type === "mini_dialogue");
  const stage1Start = section.steps.findIndex((step) => step.text === "Stage 1: Listen to the full dialogue at clear speed.");
  const stage2Start = section.steps.findIndex((step) => step.text === "Stage 2: Repeat each line after the pause.");
  const stage3Start = section.steps.findIndex((step) => step.text === "Stage 3: Listen to the full dialogue at natural speed.");

  assert.ok(stage1Start >= 0);
  assert.ok(stage2Start > stage1Start);
  assert.ok(stage3Start > stage2Start);
});

test("mini_dialogue repeat-mode dialogue lines have nonzero pauses", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const section = episode.sections.find((item) => item.type === "mini_dialogue");
  const stage2Start = section.steps.findIndex((step) => step.text === "Stage 2: Repeat each line after the pause.");
  const stage3Start = section.steps.findIndex((step) => step.text === "Stage 3: Listen to the full dialogue at natural speed.");
  const repeatStageDialogue = section.steps
    .slice(stage2Start + 1, stage3Start)
    .filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja");

  assert.ok(repeatStageDialogue.length >= 4 && repeatStageDialogue.length <= 8);
  for (const step of repeatStageDialogue) {
    assert.equal(step.interaction, "repeat");
    assert.equal(step.expectsLearnerResponse, true);
    assert.ok(step.pauseAfterMs > 0);
  }
});

test("mini_dialogue does not expect repeat/shadow without pause", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const section = episode.sections.find((item) => item.type === "mini_dialogue");

  for (const step of section.steps) {
    if ((step.interaction === "repeat" || step.interaction === "shadow") && step.expectsLearnerResponse) {
      assert.ok(step.pauseAfterMs > 0);
    }
  }
});

test("final_natural_pass stays listen-only with zero-pause Japanese lines", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const section = episode.sections.find((item) => item.type === "final_natural_pass");
  const japaneseSteps = section.steps.filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja");

  for (const step of japaneseSteps) {
    assert.equal(step.interaction, "listen");
    assert.equal(step.expectsLearnerResponse, false);
    assert.equal(step.pauseAfterMs, 0);
  }

  for (const step of section.steps) {
    if (step.expectsLearnerResponse) {
      assert.ok(step.pauseAfterMs > 0);
    }
  }

  assertListenOnlyFinalNaturalNarration(section);
});

test("final_natural_pass narrator action words fail in listen-only mode", () => {
  const episode = buildPodcastDrillEpisode({ topic: "weekend plans" });
  const section = episode.sections.find((item) => item.type === "final_natural_pass");
  const mutated = JSON.parse(JSON.stringify(section));
  mutated.steps[0].text = "Now shadow one more time at natural speed.";

  assert.throws(() => assertListenOnlyFinalNaturalNarration(mutated));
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

test("deterministic builder setup narration includes the provided topic", () => {
  const episode = buildPodcastDrillEpisode({ topic: "～たり～たりする" });
  const setupSection = episode.sections.find((section) => section.type === "setup");
  const setupText = setupSection.steps[0].text;

  assert.ok(setupText.includes("～たり～たりする"), "setup narration must include the topic");
  assert.ok(setupText.includes("shadowing topic:"), "setup should mention 'shadowing topic'");
});

