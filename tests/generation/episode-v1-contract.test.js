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
  TRANSFORMATION_DRILL_SECTION_ORDER
} = require("../../server/generation/episodeV1Contract");

function buildStep(id, role, text, overrides) {
  return {
    id,
    role,
    text,
    speechText: null,
    pronunciation_kana: role === "narrator_en" ? null : "てすと",
    chunkType: "sentence",
    repeatCount: 1,
    pauseAfterMs: role === "narrator_en" ? 0 : 1000,
    synthesisSpeed: role === "narrator_en" ? 0.98 : 0.95,
    interaction: role === "narrator_en" ? "listen" : "repeat",
    expectsLearnerResponse: role !== "narrator_en",
    pausePromptLabel: role === "narrator_en" ? null : "repeat",
    ...(overrides || {})
  };
}

function buildValidProgressiveEpisode(overrides) {
  return buildEpisodeV1(Object.assign({
    format: "podcast_drill",
    episode_type: "progressive_grammar_drill",
    title: "Progressive Sentence Drill",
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
        type: "brief_intro",
        steps: [
          buildStep("bi-step-1-en", "narrator_en", "Today we will practise listing multiple actions naturally."),
          buildStep("bi-step-1-ja", "speaker_female_ja", "今日は〜たり〜たりするを使って練習します。", {
            interaction: "listen",
            expectsLearnerResponse: false,
            pauseAfterMs: 0,
            synthesisSpeed: 0.98
          })
        ]
      },
      {
        id: "sec-2",
        type: "progressive_sentences",
        steps: [
          buildStep("ps-step-1-en", "narrator_en", "On weekends, I watch movies and read books."),
          buildStep("ps-step-1-ja-clear", "speaker_male_ja", "週末は映画を見たり、本を読んだりします。", {
            interaction: "repeat",
            expectsLearnerResponse: true,
            pauseAfterMs: 3200,
            synthesisSpeed: 0.9
          }),
          buildStep("ps-step-1-ja-natural", "speaker_male_ja", "週末は映画を見たり、本を読んだりします。", {
            interaction: "shadow",
            expectsLearnerResponse: true,
            pauseAfterMs: 2800,
            synthesisSpeed: 1
          })
        ]
      },
      {
        id: "sec-3",
        type: "brief_outro",
        steps: [
          buildStep("bo-step-1-en", "narrator_en", "Great work. You practised this target in progressively longer sentences."),
          buildStep("bo-step-1-ja", "speaker_male_ja", "短い文から長い文まで練習できました。おつかれさまでした。", {
            interaction: "listen",
            expectsLearnerResponse: false,
            pauseAfterMs: 0,
            synthesisSpeed: 0.98
          })
        ]
      }
    ],
    generationWarnings: []
  }, overrides || {}));
}

function buildValidTextbookEpisode() {
  return buildEpisodeV1({
    format: "podcast_drill",
    episode_type: "transformation_drill",
    title: "Textbook drill",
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
        type: "brief_intro",
        steps: [
          buildStep("s1-1", "narrator_en", "Today we practise polite to casual transformation."),
          buildStep("s1-2", "speaker_female_ja", "丁寧形から普通形への練習です。", {
            interaction: "listen",
            expectsLearnerResponse: false,
            pauseAfterMs: 0,
            synthesisSpeed: 0.98
          })
        ]
      },
      {
        id: "sec-2",
        type: "transformation_practice",
        steps: [
          buildStep("s2-1", "narrator_en", "Meaning."),
          buildStep("s2-2", "speaker_male_ja", "食べます。", {
            interaction: "answer",
            pauseAfterMs: 1200,
            expectsLearnerResponse: true
          }),
          buildStep("s2-3", "speaker_male_ja", "食べる。", {
            interaction: "repeat",
            repeatCount: 1,
            pauseAfterMs: 1200,
            expectsLearnerResponse: true,
            synthesisSpeed: 0.9
          }),
          buildStep("s2-4", "speaker_male_ja", "食べる。", {
            interaction: "shadow",
            repeatCount: 1,
            pauseAfterMs: 1200,
            expectsLearnerResponse: true,
            synthesisSpeed: 1
          })
        ]
      },
      {
        id: "sec-3",
        type: "brief_outro",
        steps: [
          buildStep("s3-1", "narrator_en", "Great work. You completed polite to casual transformation practice."),
          buildStep("s3-2", "speaker_male_ja", "おつかれさまでした。丁寧形から普通形への練習が終わりました。", {
            interaction: "listen",
            expectsLearnerResponse: false,
            pauseAfterMs: 0,
            synthesisSpeed: 0.98
          })
        ]
      }
    ],
    generationWarnings: []
  });
}

function buildValidDialoguePracticeEpisode() {
  return buildEpisodeV1({
    format: "podcast_drill",
    episode_type: "dialogue_practice",
    title: "Dialogue Practice",
    topic: "週末",
    learnerBoundary: {
      boundaryText: null,
      bannedConcepts: [],
      grammarFocus: null
    },
    speakerMap: {
      narrator_en: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      {
        id: "sec-1",
        type: "brief_intro",
        steps: [
          buildStep("bi-en", "narrator_en", "First listen, then practise each line, then listen again.", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          }),
          buildStep("bi-ja", "speaker_female_ja", "最初に全体を聞いて、そのあと一行ずつ練習し、最後にもう一度聞きます。", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          })
        ]
      },
      {
        id: "sec-2",
        type: "natural_dialogue_first",
        steps: [
          buildStep("nd1-1", "speaker_female_ja", "今週末、何か予定ある？", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 1
          }),
          buildStep("nd1-2", "speaker_male_ja", "朝は友だちに会う予定だよ。", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 1
          })
        ]
      },
      {
        id: "sec-3",
        type: "guided_dialogue",
        steps: [
          buildStep("gd-1-en", "narrator_en", "Do you have plans for this weekend?", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          }),
          buildStep("gd-1-clear", "speaker_female_ja", "今週末、何か予定ある？", {
            interaction: "repeat", expectsLearnerResponse: true, pauseAfterMs: 2200, synthesisSpeed: 0.9
          }),
          buildStep("gd-1-natural", "speaker_female_ja", "今週末、何か予定ある？", {
            interaction: "shadow", expectsLearnerResponse: true, pauseAfterMs: 2200, synthesisSpeed: 1
          }),
          buildStep("gd-2-en", "narrator_en", "I am meeting a friend in the morning.", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          }),
          buildStep("gd-2-clear", "speaker_male_ja", "朝は友だちに会う予定だよ。", {
            interaction: "repeat", expectsLearnerResponse: true, pauseAfterMs: 2200, synthesisSpeed: 0.9
          }),
          buildStep("gd-2-natural", "speaker_male_ja", "朝は友だちに会う予定だよ。", {
            interaction: "shadow", expectsLearnerResponse: true, pauseAfterMs: 2200, synthesisSpeed: 1
          })
        ]
      },
      {
        id: "sec-4",
        type: "natural_dialogue_final",
        steps: [
          buildStep("nd2-1", "speaker_female_ja", "今週末、何か予定ある？", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 1
          }),
          buildStep("nd2-2", "speaker_male_ja", "朝は友だちに会う予定だよ。", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 1
          })
        ]
      },
      {
        id: "sec-5",
        type: "brief_outro",
        steps: [
          buildStep("bo-en", "narrator_en", "Great work today. Keep practising.", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          }),
          buildStep("bo-ja", "speaker_male_ja", "おつかれさまでした。この調子で続けましょう。", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          })
        ]
      }
    ],
    generationWarnings: []
  });
}

test("supports canonical episode metadata", () => {
  assert.deepEqual(EPISODE_TYPES, ["podcast_drill"]);
  assert.equal(EPISODE_CANONICAL_FORMAT, "podcast_drill");
  assert.equal(EPISODE_CANONICAL_TYPE, "dialogue_practice");
  assert.deepEqual(EPISODE_CANONICAL_TYPES, [
    "dialogue_practice",
    "shadowing_marathon",
    "progressive_grammar_drill",
    "transformation_drill",
    "textbook_exercise_drill",
    "vocabulary_drill"
  ]);
});

test("schema accepts transformation_drill with finalized Intro/Practice/Outro sections", () => {
  const episode = buildValidTextbookEpisode();
  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, true, result.diagnostics.join(" | "));
  assert.deepEqual(episode.sections.map((section) => section.type), TRANSFORMATION_DRILL_SECTION_ORDER);
});

test("transformation drill intro/outro boundary steps must be listen-only with zero pause", () => {
  const episode = buildValidTextbookEpisode();
  episode.sections[0].steps[0].interaction = "answer";
  episode.sections[0].steps[0].expectsLearnerResponse = true;
  episode.sections[0].steps[0].pauseAfterMs = 1200;

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/sections/0/steps/0 must be listen-only with zero pause and no learner response")));
});

test("schema accepts dialogue_practice with finalized five sections", () => {
  const episode = buildValidDialoguePracticeEpisode();
  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, true, result.diagnostics.join(" | "));
});

test("dialogue_practice requires first/final dialogue text and roles to match", () => {
  const episode = buildValidDialoguePracticeEpisode();
  episode.sections[3].steps[1].text = "朝は仕事に行く予定だよ。";

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("must match /sections/1/steps/1/text")));
});

test("schema accepts progressive_grammar_drill with finalized three sections", () => {
  const episode = buildValidProgressiveEpisode();
  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, true, result.diagnostics.join(" | "));
  assert.equal(episode.episode_type, "progressive_grammar_drill");
  assert.deepEqual(episode.sections.map((section) => section.type), PROGRESSIVE_GRAMMAR_DRILL_SECTION_ORDER);
});

test("progressive_grammar_drill required section order is enforced", () => {
  const base = buildValidProgressiveEpisode();
  const episode = buildValidProgressiveEpisode({
    sections: [base.sections[1], base.sections[0], base.sections[2]]
  });

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/sections/0/type")));
});

test("progressive intro and outro must be bilingual and role-separated", () => {
  const episode = buildValidProgressiveEpisode();
  episode.sections[0].steps[0].text = "Today we practise. 〜たり〜たりする";
  episode.sections[2].steps[1].text = "Great job";

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/sections/0/steps/0")));
  assert.ok(result.diagnostics.some((line) => line.includes("/sections/2/steps/1")));
});

test("progressive practice enforces EN cue + JA clear + JA natural", () => {
  const episode = buildValidProgressiveEpisode();
  episode.sections[1].steps[1].text = "週末は映画を見ます。";

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("must match")));
});

test("progressive practice requires clear/slower first pass and natural second pass", () => {
  const episode = buildValidProgressiveEpisode();
  episode.sections[1].steps[1].synthesisSpeed = 1;
  episode.sections[1].steps[2].synthesisSpeed = 0.95;

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("clear/slower")));
  assert.ok(result.diagnostics.some((line) => line.includes("natural speed")));
});

test("progressive practice requires pauses after both Japanese passes", () => {
  const episode = buildValidProgressiveEpisode();
  episode.sections[1].steps[1].pauseAfterMs = 0;
  episode.sections[1].steps[2].pauseAfterMs = 0;

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/sections/1/steps/1/pauseAfterMs")));
  assert.ok(result.diagnostics.some((line) => line.includes("/sections/1/steps/2/pauseAfterMs")));
});

test("progressive practice requires grammar target in every Japanese sentence", () => {
  const episode = buildValidProgressiveEpisode();
  episode.sections[1].steps[1].text = "週末は映画を見ます。";
  episode.sections[1].steps[2].text = "週末は映画を見ます。";

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("must include requested grammar target")));
});

test("progressive practice rejects duplicate English-Japanese sentence pairs", () => {
  const episode = buildValidProgressiveEpisode({
    sections: [
      buildValidProgressiveEpisode().sections[0],
      {
        id: "sec-2",
        type: "progressive_sentences",
        steps: [
          buildStep("ps-1-en", "narrator_en", "On weekends, I watch movies and read books."),
          buildStep("ps-1-ja-clear", "speaker_male_ja", "週末は映画を見たり、本を読んだりします。", {
            interaction: "repeat", expectsLearnerResponse: true, pauseAfterMs: 2000, synthesisSpeed: 0.9
          }),
          buildStep("ps-1-ja-natural", "speaker_male_ja", "週末は映画を見たり、本を読んだりします。", {
            interaction: "shadow", expectsLearnerResponse: true, pauseAfterMs: 1800, synthesisSpeed: 1
          }),
          buildStep("ps-2-en", "narrator_en", "On weekends, I watch movies and read books."),
          buildStep("ps-2-ja-clear", "speaker_female_ja", "週末は映画を見たり、本を読んだりします。", {
            interaction: "repeat", expectsLearnerResponse: true, pauseAfterMs: 2200, synthesisSpeed: 0.9
          }),
          buildStep("ps-2-ja-natural", "speaker_female_ja", "週末は映画を見たり、本を読んだりします。", {
            interaction: "shadow", expectsLearnerResponse: true, pauseAfterMs: 2000, synthesisSpeed: 1
          })
        ]
      },
      buildValidProgressiveEpisode().sections[2]
    ]
  });

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("must be unique")));
});
