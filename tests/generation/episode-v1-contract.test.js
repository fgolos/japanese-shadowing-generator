const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildEpisodeV1,
  validateEpisodeV1,
  EPISODE_TYPES,
  EPISODE_CANONICAL_FORMAT,
  EPISODE_CANONICAL_TYPE,
  EPISODE_CANONICAL_TYPES,
  PROGRESSIVE_GRAMMAR_DRILL_SECTION_ORDER,
  TEXTBOOK_EXERCISE_DRILL_SECTION_ORDER,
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
  const phraseLines = [
    "映画を見たり",
    "本を読んだり",
    "料理をしたり",
    "友だちと話したり",
    "家でゆっくりしたり",
    "カフェに行ったり"
  ];
  const sentenceLines = [
    "週末は映画を見たり、本を読んだりします。",
    "休みの日は料理をしたり、カフェに行ったりします。",
    "夜は音楽を聞いたり、日記を書いたりします。",
    "朝は散歩をしたり、コーヒーを飲んだりします。"
  ];
  const miniDialogueLines = [
    "週末は何をしますか。",
    "午前は公園を歩いたりします。",
    "午後は本を読んだり、カフェに行ったりします。",
    "夜は音楽を聞いたり、日記を書いたりします。"
  ];

  return [
    {
      id: "sec-1",
      type: "setup",
      steps: [buildStep("s1-step-1", "narrator_en", "Today we practice natural weekend activity patterns.")]
    },
    {
      id: "sec-2",
      type: "phrase_warmup",
      steps: phraseLines.map((line, index) => ({
        ...buildStep(`s2-step-${index + 1}`, index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja", line),
        chunkType: "phrase"
      }))
    },
    {
      id: "sec-3",
      type: "sentence_build",
      steps: [
        buildStep("s3-step-1", "narrator_en", "Build one natural sentence with the same pattern."),
        ...sentenceLines.map((line, index) => ({
          ...buildStep(`s3-step-${index + 2}`, index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja", line),
          chunkType: "sentence"
        }))
      ]
    },
    {
      id: "sec-4",
      type: "controlled_variation",
      steps: sentenceLines.flatMap((line, index) => [
        buildStep(`s4-step-${index * 2 + 1}`, "narrator_en", `Say: ${["On weekends, I watch movies and read books.", "At night, I listen to music and write in my journal.", "On holidays, I walk in the park and drink coffee.", "In the morning, I check the news and write notes."][index]}`),
        {
          ...buildStep(`s4-step-${index * 2 + 2}`, index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja", line),
          interaction: "repeat",
          expectsLearnerResponse: true,
          pauseAfterMs: 1200
        }
      ])
    },
    {
      id: "sec-5",
      type: "mini_dialogue",
      steps: [
        buildStep("s5-step-1", "narrator_en", "Stage 1: Listen to the full dialogue at clear speed."),
        ...miniDialogueLines.map((line, index) => ({
          ...buildStep(`s5-step-${index + 2}`, index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja", line),
          interaction: "listen",
          expectsLearnerResponse: false,
          pauseAfterMs: 0,
          synthesisSpeed: 0.94
        })),
        buildStep("s5-step-6", "narrator_en", "Stage 2: Repeat each line after the pause."),
        ...miniDialogueLines.map((line, index) => ({
          ...buildStep(`s5-step-${index + 7}`, index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja", line),
          interaction: "repeat",
          expectsLearnerResponse: true,
          pauseAfterMs: 1200,
          synthesisSpeed: 0.94
        })),
        buildStep("s5-step-11", "narrator_en", "Stage 3: Listen to the full dialogue at natural speed."),
        ...miniDialogueLines.map((line, index) => ({
          ...buildStep(`s5-step-${index + 12}`, index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja", line),
          interaction: "listen",
          expectsLearnerResponse: false,
          pauseAfterMs: 0,
          synthesisSpeed: 1
        }))
      ]
    },
    {
      id: "sec-6",
      type: "final_natural_pass",
      steps: [
        buildStep("s6-step-1", "narrator_en", "Now listen one more time at natural speed."),
        {
          ...buildStep("s6-step-2", "speaker_male_ja", "週末は映画を見たり、本を読んだりします。"),
          interaction: "listen",
          expectsLearnerResponse: false,
          pauseAfterMs: 0,
          synthesisSpeed: 1
        }
      ]
    }
  ];
}

function buildValidEpisode(overrides) {
  const baseData = Object.assign(
    {
      format: "podcast_drill",
      episode_type: "shadowing_marathon",
      title: "Shadowing Marathon",
      topic: "週末",
      sections: buildCanonicalSections(),
      generationWarnings: []
    },
    overrides || {}
  );

  // Update setup narration to include topic, matching real builder behavior
  if (baseData.sections && baseData.sections[0] && baseData.sections[0].steps && baseData.sections[0].steps[0]) {
    baseData.sections[0].steps[0].text = `Today's shadowing topic: ${baseData.topic}. Listen first, then repeat after each pause.`;
  }

  const episode = buildEpisodeV1(baseData);

  return episode;
}

function buildValidProgressiveEpisode(overrides) {
  return buildEpisodeV1(Object.assign({
    format: "podcast_drill",
    episode_type: "progressive_grammar_drill",
    title: "Progressive Grammar Drill",
    topic: "〜たり〜たりする",
    learnerBoundary: {
      boundaryText: "Level: genki_16",
      bannedConcepts: [],
      grammarFocus: "〜たり〜たりする"
    },
    speakerMap: {
      narrator_en: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      {
        id: "sec-1",
        type: "brief_setup",
        steps: [
          buildStep("bs-step-1", "narrator_en", "Today we will practise this grammar pattern."),
          {
            ...buildStep("bs-step-2", "speaker_female_ja", "〜たり〜たりする"),
            interaction: "listen",
            expectsLearnerResponse: false,
            pauseAfterMs: 0
          },
          buildStep("bs-step-3", "narrator_en", "You will hear each sentence twice. Repeat during the pauses.")
        ]
      },
      {
        id: "sec-2",
        type: "progressive_sentences",
        steps: [
          buildStep("ps-step-1-en", "narrator_en", "I do two actions on weekends."),
          {
            ...buildStep("ps-step-1-ja", "speaker_male_ja", "週末は映画を見たり、本を読んだりします。"),
            repeatCount: 2,
            pauseAfterMs: 3200,
            interaction: "repeat",
            expectsLearnerResponse: true
          }
        ]
      }
    ],
    generationWarnings: []
  }, overrides || {}));
}

test("supports only canonical episodeType", () => {
  assert.deepEqual(EPISODE_TYPES, ["podcast_drill"]);
  assert.equal(EPISODE_CANONICAL_FORMAT, "podcast_drill");
  assert.equal(EPISODE_CANONICAL_TYPE, "shadowing_marathon");
  assert.deepEqual(EPISODE_CANONICAL_TYPES, ["shadowing_marathon", "progressive_grammar_drill", "textbook_exercise_drill"]);
});

test("schema accepts textbook_exercise_drill with required six sections", () => {
  const episode = buildEpisodeV1({
    format: "podcast_drill",
    episode_type: "textbook_exercise_drill",
    title: "Textbook exercise drill",
    topic: "textbook",
    learnerBoundary: {
      boundaryText: null,
      bannedConcepts: [],
      grammarFocus: "form transformation"
    },
    speakerMap: {
      narrator_en: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      {
        id: "sec-1",
        type: "brief_setup",
        steps: [buildStep("s1", "narrator_en", "Setup")] 
      },
      {
        id: "sec-2",
        type: "guided_examples",
        steps: [
          buildStep("s2-1", "narrator_en", "Meaning."),
          { ...buildStep("s2-2", "speaker_male_ja", "食べます。"), interaction: "answer", pauseAfterMs: 1200 },
          buildStep("s2-3", "narrator_en", "Think."),
          { ...buildStep("s2-4", "speaker_male_ja", "食べる。"), interaction: "repeat", pauseAfterMs: 1200 },
          buildStep("s2-5", "narrator_en", "Repeat."),
          { ...buildStep("s2-6", "speaker_male_ja", "食べる。"), interaction: "shadow", pauseAfterMs: 1200 },
          buildStep("s2-7", "narrator_en", "Shadow.")
        ]
      },
      {
        id: "sec-3",
        type: "transformation_drill",
        steps: [
          buildStep("s3-1", "narrator_en", "Meaning."),
          { ...buildStep("s3-2", "speaker_female_ja", "見ます。"), interaction: "answer", pauseAfterMs: 1200 },
          buildStep("s3-3", "narrator_en", "Think."),
          { ...buildStep("s3-4", "speaker_female_ja", "見る。"), interaction: "repeat", pauseAfterMs: 1200 },
          buildStep("s3-5", "narrator_en", "Repeat."),
          { ...buildStep("s3-6", "speaker_female_ja", "見る。"), interaction: "shadow", pauseAfterMs: 1200 },
          buildStep("s3-7", "narrator_en", "Shadow.")
        ]
      },
      {
        id: "sec-4",
        type: "contrast_drill",
        steps: [
          { ...buildStep("s4-1", "speaker_male_ja", "飲みます。"), interaction: "listen", expectsLearnerResponse: false },
          { ...buildStep("s4-2", "speaker_male_ja", "飲む。"), interaction: "repeat", pauseAfterMs: 1000 }
        ]
      },
      {
        id: "sec-5",
        type: "active_challenge",
        steps: [
          buildStep("s5-1", "narrator_en", "Meaning."),
          { ...buildStep("s5-2", "speaker_male_ja", "行きます。"), interaction: "answer", pauseAfterMs: 1200 },
          buildStep("s5-3", "narrator_en", "Think."),
          { ...buildStep("s5-4", "speaker_male_ja", "行く。"), interaction: "repeat", pauseAfterMs: 1200 },
          buildStep("s5-5", "narrator_en", "Repeat."),
          { ...buildStep("s5-6", "speaker_male_ja", "行く。"), interaction: "shadow", pauseAfterMs: 1200 },
          buildStep("s5-7", "narrator_en", "Shadow.")
        ]
      },
      {
        id: "sec-6",
        type: "brief_outro",
        steps: [buildStep("s6", "narrator_en", "Outro")]
      }
    ],
    generationWarnings: []
  });

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, true, result.diagnostics.join(" | "));
  assert.deepEqual(episode.sections.map((section) => section.type), TEXTBOOK_EXERCISE_DRILL_SECTION_ORDER);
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

test("schema accepts progressive_grammar_drill with required two sections", () => {
  const episode = buildValidProgressiveEpisode();
  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, true);
  assert.equal(episode.episode_type, "progressive_grammar_drill");
  assert.deepEqual(episode.sections.map((section) => section.type), PROGRESSIVE_GRAMMAR_DRILL_SECTION_ORDER);
});

test("progressive_grammar_drill required section order is enforced", () => {
  const episode = buildValidProgressiveEpisode({
    sections: [
      buildValidProgressiveEpisode().sections[1],
      buildValidProgressiveEpisode().sections[0]
    ]
  });
  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/sections/0/type")));
});

test("progressive brief_setup enforces language separation", () => {
  const episode = buildValidProgressiveEpisode();
  episode.sections[0].steps[0].text = "Today we will practise this grammar pattern. 〜たり〜たりする";
  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("narrator_en steps must not contain Japanese text")));
});

test("progressive_sentences rejects generic instruction narrator phrases", () => {
  const episode = buildValidProgressiveEpisode();
  episode.sections[1].steps[0].text = "Let's start with a simple pattern sentence.";
  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("must be a direct meaning/translation")));
});

test("progressive_sentences rejects Japanese meta grammar-talk lines", () => {
  const episode = buildValidProgressiveEpisode();
  episode.sections[1].steps[1].text = "この文について、短く話します。";
  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("must not include Japanese grammar-meta term")));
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

  const episode = buildValidEpisode();
  episode.sections[2].steps[1] = inputStep;

  const step = episode.sections[2].steps[1];
  assert.equal(step.pauseAfterMs, 1400);
  assert.equal(step.repeatCount, 2);
  assert.equal(step.interaction, "shadow");
  assert.equal(step.expectsLearnerResponse, true);
  assert.equal(step.speechText, "きょうはえいがをみたりします。");

  const validation = validateEpisodeV1(episode);
  assert.equal(validation.valid, true);
});

test("controlled_variation must alternate Say prompt then Japanese answer", () => {
  const episode = buildValidEpisode();
  episode.sections[3].steps[0].text = "Prompt one: reuse the same pattern.";

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/sections/3/steps/0/text")));
});

test("Japanese learner response steps require pauseAfterMs > 0", () => {
  const episode = buildValidEpisode();
  episode.sections[3].steps[1].pauseAfterMs = 0;

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("pauseAfterMs")));
});

test("controlled_variation rejects listen-only Japanese answers after Say prompt", () => {
  const episode = buildValidEpisode();
  episode.sections[3].steps[1].interaction = "listen";
  episode.sections[3].steps[1].expectsLearnerResponse = false;
  episode.sections[3].steps[1].pauseAfterMs = 0;

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/sections/3/steps/1/interaction")));
  assert.ok(result.diagnostics.some((line) => line.includes("/sections/3/steps/1/expectsLearnerResponse")));
  assert.ok(result.diagnostics.some((line) => line.includes("/sections/3/steps/1/pauseAfterMs")));
});

test("English stage instruction under Japanese speaker role fails validation", () => {
  const episode = buildValidEpisode();
  episode.sections[4].steps[0].role = "speaker_male_ja";

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("Japanese speaker steps must contain Japanese characters")));
});

test("mini_dialogue requires three MVP stages", () => {
  const episode = buildValidEpisode();
  episode.sections[4].steps = episode.sections[4].steps.filter((step) => Number(step.synthesisSpeed) !== 1);

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("mini_dialogue")));
});

test("listen-only final_natural_pass rejects narrator action words", () => {
  const episode = buildValidEpisode();
  episode.sections[5].steps[0].text = "Now shadow and repeat one more time.";

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("final_natural_pass")));
});

test("setup includes the episode topic", () => {
  const episode = buildValidEpisode();
  const setupStep = episode.sections[0].steps[0];
  assert.ok(setupStep.text.includes(episode.topic), "setup narration must include the episode topic");
});

test("Japanese topic in setup narration does not break validation", () => {
  const episode = buildValidEpisode();
  episode.topic = "～たり～たりする";
  episode.sections[0].steps[0].text = `Today's shadowing topic: ${episode.topic}. Listen first, then repeat after each pause.`;

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, true, "Japanese topic in setup should be allowed");
});

test("English-only text under Japanese speaker role fails validation", () => {
  const episode = buildValidEpisode();
  episode.sections[2].steps[0].role = "speaker_male_ja";
  episode.sections[2].steps[0].text = "This is English only";

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("Japanese speaker steps must contain Japanese characters")));
});
