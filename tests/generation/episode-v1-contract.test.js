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
  const isNarrator = role === "narrator_en" || role === "narrator_ru";
  return {
    id,
    role,
    text,
    speechText: null,
    pronunciation_kana: isNarrator ? null : "てすと",
    chunkType: "sentence",
    repeatCount: 1,
    pauseAfterMs: isNarrator ? 0 : 1000,
    synthesisSpeed: isNarrator ? 0.98 : 0.95,
    interaction: isNarrator ? "listen" : "repeat",
    expectsLearnerResponse: !isNarrator,
    pausePromptLabel: isNarrator ? null : "repeat",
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
      narrator_ru: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      {
        id: "sec-1",
        type: "brief_intro",
        steps: [
          buildStep("bi-step-1-ru", "narrator_ru", "Слушай смысл по-русски, затем повторяй японское предложение.")
        ]
      },
      {
        id: "sec-2",
        type: "progressive_sentences",
        steps: [
          buildStep("ps-step-1-ru", "narrator_ru", "По выходным я смотрю фильмы и читаю книги."),
          buildStep("ps-step-1-ja-clear", "speaker_male_ja", "週末は映画を見たり、本を読んだりします。", {
            interaction: "repeat",
            expectsLearnerResponse: true,
            pauseAfterMs: 3200,
            synthesisSpeed: 0.9,
            grammarEvidenceSpansJa: ["たり"]
          }),
          buildStep("ps-step-1-ja-natural", "speaker_male_ja", "週末は映画を見たり、本を読んだりします。", {
            interaction: "shadow",
            expectsLearnerResponse: true,
            pauseAfterMs: 2800,
            synthesisSpeed: 1,
            grammarEvidenceSpansJa: ["たり"]
          })
        ]
      },
      {
        id: "sec-3",
        type: "brief_outro",
        steps: [
          buildStep("bo-step-1-ru", "narrator_ru", "На сегодня всё.")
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
      narrator_ru: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      {
        id: "sec-1",
        type: "brief_intro",
        steps: [
          buildStep("bi-ru", "narrator_ru", "Сначала послушай весь диалог.")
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
          buildStep("gd-stage-ru", "narrator_ru", "Теперь повторяй каждую реплику: сначала медленно, потом в обычном темпе.", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          }),
          buildStep("gd-1-ru", "narrator_ru", "У тебя есть планы на эти выходные?", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          }),
          buildStep("gd-1-clear", "speaker_female_ja", "今週末、何か予定ある？", {
            interaction: "repeat", expectsLearnerResponse: true, pauseAfterMs: 2200, synthesisSpeed: 0.9
          }),
          buildStep("gd-1-natural", "speaker_female_ja", "今週末、何か予定ある？", {
            interaction: "shadow", expectsLearnerResponse: true, pauseAfterMs: 2200, synthesisSpeed: 1
          }),
          buildStep("gd-2-ru", "narrator_ru", "Утром я встречаюсь с другом.", {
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
          buildStep("nd2-stage-ru", "narrator_ru", "А теперь послушай диалог ещё раз целиком.", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          }),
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
          buildStep("bo-ru", "narrator_ru", "На сегодня всё.")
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
    "vocabulary_drill",
    "guided_grammar_lesson",
    "active_production_drill",
    "own_text_memorization"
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

function buildTransformationItemSteps(prefix, meaningEn, sourceJa, answerJa) {
  return [
    buildStep(`${prefix}-en`, "narrator_en", meaningEn),
    buildStep(`${prefix}-source`, "speaker_male_ja", sourceJa, {
      interaction: "answer", pauseAfterMs: 1200, expectsLearnerResponse: true, synthesisSpeed: 0.98
    }),
    buildStep(`${prefix}-clear`, "speaker_male_ja", answerJa, {
      interaction: "repeat", pauseAfterMs: 1200, expectsLearnerResponse: true, synthesisSpeed: 0.9
    }),
    buildStep(`${prefix}-natural`, "speaker_male_ja", answerJa, {
      interaction: "shadow", pauseAfterMs: 1200, expectsLearnerResponse: true, synthesisSpeed: 1
    })
  ];
}

function buildMultiSectionTextbookEpisode() {
  const cue1 = buildStep("tp-section-1", "narrator_en", "Section 1.", {
    sourceSectionId: "section-1", sourceSectionObjective: "polite to plain", sourceIndex: 1
  });
  const cue2 = buildStep("tp-section-2", "narrator_en", "Section 2.", {
    sourceSectionId: "section-2", sourceSectionObjective: "affirmative to negative", sourceIndex: 2
  });
  return buildEpisodeV1({
    format: "podcast_drill",
    episode_type: "transformation_drill",
    title: "Textbook drill",
    topic: "textbook",
    learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: "form transformation" },
    speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
    sections: [
      {
        id: "sec-1",
        type: "brief_intro",
        steps: [
          buildStep("s1-1", "narrator_en", "Today we practise several transformations."),
          buildStep("s1-2", "speaker_female_ja", "いろいろな変換を練習します。", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          })
        ]
      },
      {
        id: "sec-2",
        type: "transformation_practice",
        steps: [
          cue1,
          ...withProvenance(buildTransformationItemSteps("tp-item-1", "I eat.", "食べます。", "食べる。"), "section-1", "polite to plain", 1),
          cue2,
          ...withProvenance(buildTransformationItemSteps("tp-item-2", "She reads.", "読みます。", "読む。"), "section-2", "affirmative to negative", 2)
        ]
      },
      {
        id: "sec-3",
        type: "brief_outro",
        steps: [
          buildStep("s3-1", "narrator_en", "Great work. Keep practising."),
          buildStep("s3-2", "speaker_male_ja", "おつかれさまでした。この調子で続けましょう。", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          })
        ]
      }
    ],
    generationWarnings: []
  });
}

test("transformation drill accepts deterministic multi-section cues at item boundaries", () => {
  const episode = buildMultiSectionTextbookEpisode();
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, true, result.diagnostics.join(" | "));
});

test("transformation drill rejects a duplicate section cue id", () => {
  const episode = buildMultiSectionTextbookEpisode();
  // Force the second cue to reuse the first cue id.
  const practice = episode.sections[1];
  const secondCueIndex = practice.steps.findIndex((step) => step.id === "tp-section-2");
  practice.steps[secondCueIndex].id = "tp-section-1";

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => /section cue id must be unique|ordinal must increase/.test(line)));
});

test("transformation drill rejects a section cue placed inside a transformation item", () => {
  const episode = buildMultiSectionTextbookEpisode();
  const practice = episode.sections[1];
  // Insert a stray cue between the source and clear steps of item 1.
  const clearIndex = practice.steps.findIndex((step) => step.id === "tp-item-1-clear");
  practice.steps.splice(clearIndex, 0, buildStep("tp-section-9", "narrator_en", "Section 9."));

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => /4-step transformation item|section cue must directly precede/.test(line)));
});

test("transformation drill rejects cues that do not precede the first item", () => {
  const episode = buildMultiSectionTextbookEpisode();
  const practice = episode.sections[1];
  // Drop the leading cue so the section opens with an item while cues exist.
  const firstCueIndex = practice.steps.findIndex((step) => step.id === "tp-section-1");
  practice.steps.splice(firstCueIndex, 1);

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => /a section cue must precede the first transformation item|ordinal must increase/.test(line)));
});

function withProvenance(steps, sectionId, objective, sourceIndex) {
  // Every step of a single item shares one identical sourceIndex (the item's
  // global 1-based position); the four steps must be byte-identical in provenance.
  return steps.map((step) => Object.assign({}, step, {
    sourceSectionId: sectionId,
    sourceSectionObjective: objective,
    sourceIndex
  }));
}

function buildProvenancedMultiSectionEpisode() {
  const cue1 = buildStep("tp-section-1", "narrator_en", "Section 1.", {
    sourceSectionId: "section-1", sourceSectionObjective: "polite to plain", sourceIndex: 1
  });
  const cue2 = buildStep("tp-section-2", "narrator_en", "Section 2.", {
    sourceSectionId: "section-2", sourceSectionObjective: "affirmative to negative", sourceIndex: 2
  });
  return buildEpisodeV1({
    format: "podcast_drill",
    episode_type: "transformation_drill",
    title: "Textbook drill",
    topic: "textbook",
    learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: "form transformation" },
    speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
    sections: [
      {
        id: "sec-1",
        type: "brief_intro",
        steps: [
          buildStep("s1-1", "narrator_en", "Today we practise several transformations."),
          buildStep("s1-2", "speaker_female_ja", "いろいろな変換を練習します。", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          })
        ]
      },
      {
        id: "sec-2",
        type: "transformation_practice",
        steps: [
          cue1,
          ...withProvenance(buildTransformationItemSteps("tp-item-1", "I eat.", "食べます。", "食べる。"), "section-1", "polite to plain", 1),
          cue2,
          ...withProvenance(buildTransformationItemSteps("tp-item-2", "She reads.", "読みます。", "読む。"), "section-2", "affirmative to negative", 2)
        ]
      },
      {
        id: "sec-3",
        type: "brief_outro",
        steps: [
          buildStep("s3-1", "narrator_en", "Great work. Keep practising."),
          buildStep("s3-2", "speaker_male_ja", "おつかれさまでした。この調子で続けましょう。", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          })
        ]
      }
    ],
    generationWarnings: []
  });
}

test("transformation drill accepts structured source-section provenance on cues and items", () => {
  const episode = buildProvenancedMultiSectionEpisode();
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, true, result.diagnostics.join(" | "));
});

test("transformation drill rejects a section cue missing sourceSectionId provenance", () => {
  const episode = buildProvenancedMultiSectionEpisode();
  const practice = episode.sections[1];
  const cueIndex = practice.steps.findIndex((step) => step.id === "tp-section-2");
  delete practice.steps[cueIndex].sourceSectionId;

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => /section cue must carry complete provenance/.test(line)));
});

test("transformation drill rejects an item whose sourceSectionId disagrees with its preceding cue", () => {
  const episode = buildProvenancedMultiSectionEpisode();
  const practice = episode.sections[1];
  const itemHeadIndex = practice.steps.findIndex((step) => step.id === "tp-item-2-en");
  // The item under cue 2 (section-2) is mislabelled as section-1.
  practice.steps[itemHeadIndex].sourceSectionId = "section-1";

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => /item sourceSectionId must match its preceding section cue/.test(line)));
});

test("transformation drill rejects an item missing sourceSectionId provenance", () => {
  const episode = buildProvenancedMultiSectionEpisode();
  const practice = episode.sections[1];
  const itemHeadIndex = practice.steps.findIndex((step) => step.id === "tp-item-1-en");
  delete practice.steps[itemHeadIndex].sourceSectionId;

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => /transformation item step must carry complete provenance/.test(line)));
});

test("transformation drill rejects an item missing an integer sourceIndex", () => {
  const episode = buildProvenancedMultiSectionEpisode();
  const practice = episode.sections[1];
  const itemHeadIndex = practice.steps.findIndex((step) => step.id === "tp-item-1-en");
  delete practice.steps[itemHeadIndex].sourceIndex;

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => /transformation item step must carry complete provenance/.test(line)));
});

test("transformation drill rejects out-of-order sourceIndex within a section run", () => {
  const cue1 = buildStep("tp-section-1", "narrator_en", "Section 1.", {
    sourceSectionId: "section-1", sourceSectionObjective: "polite to plain", sourceIndex: 5
  });
  const episode = buildEpisodeV1({
    format: "podcast_drill",
    episode_type: "transformation_drill",
    title: "Textbook drill",
    topic: "textbook",
    learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: "form transformation" },
    speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
    sections: [
      {
        id: "sec-1",
        type: "brief_intro",
        steps: [
          buildStep("s1-1", "narrator_en", "Today we practise transformations."),
          buildStep("s1-2", "speaker_female_ja", "変換を練習します。", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          })
        ]
      },
      {
        id: "sec-2",
        type: "transformation_practice",
        steps: [
          cue1,
          // Second item carries a lower sourceIndex than the first within the run.
          ...withProvenance(buildTransformationItemSteps("tp-item-1", "I eat.", "食べます。", "食べる。"), "section-1", "polite to plain", 5),
          ...withProvenance(buildTransformationItemSteps("tp-item-2", "She reads.", "読みます。", "読む。"), "section-1", "polite to plain", 2)
        ]
      },
      {
        id: "sec-3",
        type: "brief_outro",
        steps: [
          buildStep("s3-1", "narrator_en", "Great work. Keep practising."),
          buildStep("s3-2", "speaker_male_ja", "おつかれさまでした。", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          })
        ]
      }
    ],
    generationWarnings: []
  });

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => /sourceIndex must increase globally in source order/.test(line)));
});

test("transformation drill rejects a source section that recurs in a separate cue group", () => {
  const cue1 = buildStep("tp-section-1", "narrator_en", "Section 1.", {
    sourceSectionId: "section-1", sourceSectionObjective: "polite to plain", sourceIndex: 1
  });
  const cue2 = buildStep("tp-section-2", "narrator_en", "Section 2.", {
    sourceSectionId: "section-2", sourceSectionObjective: "affirmative to negative", sourceIndex: 2
  });
  const cue3 = buildStep("tp-section-3", "narrator_en", "Section 3.", {
    sourceSectionId: "section-1", sourceSectionObjective: "polite to plain", sourceIndex: 3
  });
  const episode = buildEpisodeV1({
    format: "podcast_drill",
    episode_type: "transformation_drill",
    title: "Textbook drill",
    topic: "textbook",
    learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: "form transformation" },
    speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
    sections: [
      {
        id: "sec-1",
        type: "brief_intro",
        steps: [
          buildStep("s1-1", "narrator_en", "Today we practise transformations."),
          buildStep("s1-2", "speaker_female_ja", "変換を練習します。", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          })
        ]
      },
      {
        id: "sec-2",
        type: "transformation_practice",
        steps: [
          cue1,
          ...withProvenance(buildTransformationItemSteps("tp-item-1", "I eat.", "食べます。", "食べる。"), "section-1", "polite to plain", 1),
          cue2,
          ...withProvenance(buildTransformationItemSteps("tp-item-2", "She reads.", "読みます。", "読む。"), "section-2", "affirmative to negative", 2),
          cue3,
          ...withProvenance(buildTransformationItemSteps("tp-item-3", "I drink.", "飲みます。", "飲む。"), "section-1", "polite to plain", 3)
        ]
      },
      {
        id: "sec-3",
        type: "brief_outro",
        steps: [
          buildStep("s3-1", "narrator_en", "Great work. Keep practising."),
          buildStep("s3-2", "speaker_male_ja", "おつかれさまでした。", {
            interaction: "listen", expectsLearnerResponse: false, pauseAfterMs: 0, synthesisSpeed: 0.98
          })
        ]
      }
    ],
    generationWarnings: []
  });

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => /source section section-1 must not recur in a separate cue group/.test(line)));
});

test("transformation drill accepts identical provenance across all four item steps", () => {
  const episode = buildProvenancedMultiSectionEpisode();
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, true, result.diagnostics.join(" | "));
  // Every step of an item shares one identical provenance triple.
  const practice = episode.sections[1];
  const itemSteps = practice.steps.filter((step) => /^tp-item-1-/.test(String(step.id)));
  assert.equal(itemSteps.length, 4);
  const first = itemSteps[0];
  for (const step of itemSteps) {
    assert.equal(step.sourceSectionId, first.sourceSectionId);
    assert.equal(step.sourceSectionObjective, first.sourceSectionObjective);
    assert.equal(step.sourceIndex, first.sourceIndex);
  }
});

test("transformation drill rejects removing provenance from a non-head item step", () => {
  for (const suffix of ["source", "clear", "natural"]) {
    const episode = buildProvenancedMultiSectionEpisode();
    const practice = episode.sections[1];
    const idx = practice.steps.findIndex((step) => step.id === `tp-item-1-${suffix}`);
    delete practice.steps[idx].sourceSectionId;
    const result = validateEpisodeV1(episode);
    assert.equal(result.valid, false, `step ${suffix} should fail`);
    assert.ok(result.diagnostics.some((line) => /transformation item step must carry complete provenance/.test(line)));
  }
});

test("transformation drill rejects changing the objective on any one item step", () => {
  const episode = buildProvenancedMultiSectionEpisode();
  const practice = episode.sections[1];
  const idx = practice.steps.findIndex((step) => step.id === "tp-item-1-clear");
  practice.steps[idx].sourceSectionObjective = "something else entirely";
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => /item provenance must be identical across all four steps/.test(line)));
});

test("transformation drill rejects changing the sourceIndex on any one item step", () => {
  const episode = buildProvenancedMultiSectionEpisode();
  const practice = episode.sections[1];
  const idx = practice.steps.findIndex((step) => step.id === "tp-item-1-natural");
  practice.steps[idx].sourceIndex = 99;
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => /item provenance must be identical across all four steps/.test(line)));
});

test("transformation drill rejects a cue sourceIndex that differs from its first item", () => {
  const episode = buildProvenancedMultiSectionEpisode();
  const practice = episode.sections[1];
  const cueIndex = practice.steps.findIndex((step) => step.id === "tp-section-1");
  practice.steps[cueIndex].sourceIndex = 7;
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => /section cue sourceIndex must equal its first item/.test(line)));
});

test("transformation drill rejects globally reordered indexes across section boundaries", () => {
  const episode = buildProvenancedMultiSectionEpisode();
  const practice = episode.sections[1];
  // Section-2's item (and its cue) carry a lower global index than section-1's.
  for (const step of practice.steps) {
    if (step.sourceSectionId === "section-2") {
      step.sourceIndex = 1;
    }
  }
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => /sourceIndex must increase globally in source order/.test(line)));
});

test("transformation drill rejects sourceIndex 0 at the schema layer", () => {
  const episode = buildProvenancedMultiSectionEpisode();
  const practice = episode.sections[1];
  for (const step of practice.steps) {
    if (step.sourceSectionId === "section-1") {
      step.sourceIndex = 0;
    }
  }
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  // The schema enforces sourceIndex >= 1 directly.
  assert.ok(result.diagnostics.some((line) => /sourceIndex/.test(line)));
});

test("transformation drill cannot be bypassed by stripping every provenance field", () => {
  const episode = buildProvenancedMultiSectionEpisode();
  const practice = episode.sections[1];
  // Strip every provenance field from every step but keep the cue steps: the
  // cues still mark the episode as sectioned, so the check must fail closed.
  for (const step of practice.steps) {
    delete step.sourceSectionId;
    delete step.sourceSectionObjective;
    delete step.sourceIndex;
  }
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => /section cue must carry complete provenance/.test(line)));
});

test("schema accepts dialogue_practice with finalized five sections", () => {
  const episode = buildValidDialoguePracticeEpisode();
  const result = validateEpisodeV1(episode);

  assert.equal(result.valid, true, result.diagnostics.join(" | "));
});

test("dialogue_practice boundaries are one Russian-only narrator step", () => {
  const bilingual = buildValidDialoguePracticeEpisode();
  bilingual.sections[0].steps.push(buildStep("bi-ja", "speaker_female_ja", "今日は練習します。"));
  assert.ok(validateEpisodeV1(bilingual).diagnostics.some((line) => line.includes("/sections/0/steps must contain exactly 1 Russian narrator step")));

  const english = buildValidDialoguePracticeEpisode();
  english.sections[0].steps[0] = buildStep("bi-en", "narrator_en", "First listen, then practise each line.");
  const englishDiagnostics = validateEpisodeV1(english).diagnostics;
  assert.ok(englishDiagnostics.some((line) => line.includes("/sections/0/steps/0/role must be narrator_ru")));

  const englishOutro = buildValidDialoguePracticeEpisode();
  englishOutro.sections[4].steps[0].text = "Great work today.";
  assert.ok(validateEpisodeV1(englishOutro).diagnostics.some((line) => line.includes("/sections/4/steps/0/text must be Russian narrator text only")));
});

test("dialogue_practice guided cues must be Russian translations, short replies included", () => {
  const english = buildValidDialoguePracticeEpisode();
  english.sections[2].steps[1].text = "Do you have plans for this weekend?";
  assert.ok(validateEpisodeV1(english).diagnostics.some((line) => line.includes("/sections/2/steps/1/text must be Russian-only meaning text")));

  const englishRole = buildValidDialoguePracticeEpisode();
  englishRole.sections[2].steps[1].role = "narrator_en";
  assert.ok(validateEpisodeV1(englishRole).diagnostics.some((line) => line.includes("/sections/2/steps/1/role must be narrator_ru")));

  const withJapanese = buildValidDialoguePracticeEpisode();
  withJapanese.sections[2].steps[1].text = "У тебя есть 予定?";
  assert.ok(validateEpisodeV1(withJapanese).diagnostics.some((line) => line.includes("must be Russian-only meaning text")));

  const mixed = buildValidDialoguePracticeEpisode();
  mixed.sections[2].steps[1].text = "Да, I'll come tomorrow.";
  assert.ok(validateEpisodeV1(mixed).diagnostics.some((line) => line.includes("must be Russian-only meaning text")));

  const name = buildValidDialoguePracticeEpisode();
  name.sections[2].steps[1].text = "Здесь есть Wi-Fi?";
  assert.equal(validateEpisodeV1(name).valid, true);

  const instruction = buildValidDialoguePracticeEpisode();
  instruction.sections[2].steps[1].text = "Повторяй за мной.";
  assert.ok(validateEpisodeV1(instruction).diagnostics.some((line) => line.includes("not instruction text")));

  for (const reply of ["Да.", "Нет.", "Конечно."]) {
    const short = buildValidDialoguePracticeEpisode();
    short.sections[2].steps[1].text = reply;
    assert.equal(validateEpisodeV1(short).valid, true, reply);
  }

  const spokenInGuided = buildValidDialoguePracticeEpisode();
  spokenInGuided.sections[2].steps[1].pauseAfterMs = 500;
  assert.ok(validateEpisodeV1(spokenInGuided).diagnostics.some((line) => line.includes("must be listen-only with zero pause")));
});

test("dialogue_practice later stages open with a Russian-only stage announcement", () => {
  // The canonical fixture with both announcements is valid.
  assert.equal(validateEpisodeV1(buildValidDialoguePracticeEpisode()).valid, true);

  // A missing guided announcement leaves a cue in its place and breaks the triplets.
  const missingGuided = buildValidDialoguePracticeEpisode();
  missingGuided.sections[2].steps.shift();
  assert.ok(validateEpisodeV1(missingGuided).diagnostics.some((line) =>
    line.includes("/sections/2/steps must contain exactly 3 guided steps per dialogue line after the stage announcement")));

  // A missing final announcement puts a Japanese line where the announcement belongs.
  const missingFinal = buildValidDialoguePracticeEpisode();
  missingFinal.sections[3].steps.shift();
  assert.ok(validateEpisodeV1(missingFinal).diagnostics.some((line) =>
    line.includes("/sections/3/steps/0/role must be narrator_ru stage announcement")));

  // English announcements are rejected: the transitions must be spoken in Russian.
  const englishAnnouncement = buildValidDialoguePracticeEpisode();
  englishAnnouncement.sections[2].steps[0].text = "Now repeat each line.";
  assert.ok(validateEpisodeV1(englishAnnouncement).diagnostics.some((line) =>
    line.includes("/sections/2/steps/0/text must be a Russian-only stage announcement")));

  // An announcement must not open a learner pause.
  const pausedAnnouncement = buildValidDialoguePracticeEpisode();
  pausedAnnouncement.sections[3].steps[0].pauseAfterMs = 700;
  assert.ok(validateEpisodeV1(pausedAnnouncement).diagnostics.some((line) =>
    line.includes("/sections/3/steps/0 must be listen-only with zero pause")));
});

test("dialogue_practice requires first/final dialogue text and roles to match", () => {  const episode = buildValidDialoguePracticeEpisode();
  episode.sections[3].steps[2].text = "朝は仕事に行く予定だよ。";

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

test("progressive intro and outro must be a single Russian-only narrator step", () => {
  const episode = buildValidProgressiveEpisode();
  episode.sections[0].steps[0].text = "Слушай и повторяй. 〜たり〜たりする";
  episode.sections[2].steps[0].text = "Great job";

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/sections/0/steps/0/text must be Russian narrator text only")));
  assert.ok(result.diagnostics.some((line) => line.includes("/sections/2/steps/0/text must be Russian narrator text only")));

  const bilingual = buildValidProgressiveEpisode();
  bilingual.sections[0].steps.push(buildStep("bi-step-1-ja", "speaker_female_ja", "今日は練習します。"));
  assert.ok(validateEpisodeV1(bilingual).diagnostics.some((line) => line.includes("exactly 1 Russian narrator step")));
});

test("other formats still require their English-narrator boundaries", () => {
  const transformation = buildValidTextbookEpisode();
  transformation.sections[0].steps[0].role = "narrator_ru";
  transformation.sections[0].steps[0].text = "Сегодня мы тренируем преобразование.";
  const result = validateEpisodeV1(transformation);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("English narrator text only")), result.diagnostics.join(" | "));
});

test("progressive practice enforces RU cue + JA clear + JA natural", () => {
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
  assert.ok(result.diagnostics.some((line) => line.includes("must contain the approved grammar evidence span")));
});

test("progressive practice rejects duplicate Russian-Japanese sentence pairs", () => {
  const episode = buildValidProgressiveEpisode({
    sections: [
      buildValidProgressiveEpisode().sections[0],
      {
        id: "sec-2",
        type: "progressive_sentences",
        steps: [
          buildStep("ps-1-ru", "narrator_ru", "По выходным я смотрю фильмы и читаю книги."),
          buildStep("ps-1-ja-clear", "speaker_male_ja", "週末は映画を見たり、本を読んだりします。", {
            interaction: "repeat", expectsLearnerResponse: true, pauseAfterMs: 2000, synthesisSpeed: 0.9
          }),
          buildStep("ps-1-ja-natural", "speaker_male_ja", "週末は映画を見たり、本を読んだりします。", {
            interaction: "shadow", expectsLearnerResponse: true, pauseAfterMs: 1800, synthesisSpeed: 1
          }),
          buildStep("ps-2-ru", "narrator_ru", "По выходным я смотрю фильмы и читаю книги."),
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
