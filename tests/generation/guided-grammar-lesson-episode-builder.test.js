const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildGuidedGrammarLessonEpisode,
  SECTION_ORDER,
  DIALOGUE_SPEAKER_ROLES
} = require("../../server/generation/guidedGrammarLessonEpisodeBuilder");
const {
  validateEpisodeV1,
  GUIDED_GRAMMAR_LESSON_SECTION_ORDER
} = require("../../server/generation/episodeV1Contract");
const {
  DIALOGUE_RECOGNITION_PAUSE_MS,
  PRODUCTION_RESPONSE_MIN_MS,
  PRODUCTION_RESPONSE_MAX_MS,
  DIALOGUE_REPEAT_MIN_MS,
  DIALOGUE_REPEAT_MAX_MS,
  RECOGNITION_RESPONSE_MS,
  MAX_PAUSE_MS,
  SYNTHESIS_SPEEDS,
  resolveGuidedGrammarLessonBudget
} = require("../../server/generation/guidedGrammarLessonPolicy");
const { buildPlaybackStepsFromEpisode } = require("../../server/generation/episodePlaybackStepAdapter");
const { expandEpisodePlaybackInstances } = require("../../server/generation/episodePlaybackInstanceExpander");
const { buildEpisodeSynthesisPlan } = require("../../server/generation/episodeSynthesisPlanner");
const {
  GUIDED_GRAMMAR_LESSON_FIXTURES,
  getGuidedGrammarLessonFixture,
  cloneFixtureContent
} = require("./fixtures/guidedGrammarLessonFixtures");

function buildSynthesisOptions() {
  return {
    defaults: {
      locale: "ja-JP",
      outputFormat: "riff-24khz-16bit-mono-pcm",
      synthesisSettingsVersion: 1
    },
    roleVoiceMap: {
      narrator_en: { voice: "en-US-JennyNeural", locale: "en-US" },
      narrator_ru: { voice: "ru-RU-SvetlanaNeural", locale: "ru-RU" },
      speaker_male_ja: { voice: "ja-JP-KeitaNeural" },
      speaker_female_ja: { voice: "ja-JP-NanamiNeural" }
    }
  };
}

function allSteps(episode) {
  return episode.sections.flatMap((section) => section.steps);
}

function japaneseTexts(section) {
  return section.steps
    .filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja")
    .map((step) => step.text);
}

test("the same builder renders every golden fixture into a valid episode_v1", () => {
  for (const fixture of GUIDED_GRAMMAR_LESSON_FIXTURES) {
    const episode = buildGuidedGrammarLessonEpisode({ content: fixture.content });
    const result = validateEpisodeV1(episode);
    assert.equal(result.valid, true, `${fixture.id}: ${result.diagnostics.join("; ")}`);
    assert.equal(episode.episode_type, "guided_grammar_lesson");
  }
});

test("every lesson has exactly the ten canonical sections in order", () => {
  assert.deepEqual(SECTION_ORDER, GUIDED_GRAMMAR_LESSON_SECTION_ORDER);

  for (const fixture of GUIDED_GRAMMAR_LESSON_FIXTURES) {
    const episode = buildGuidedGrammarLessonEpisode({ content: fixture.content });
    assert.deepEqual(episode.sections.map((section) => section.type), SECTION_ORDER);
    assert.deepEqual(episode.sections.map((section) => section.id), SECTION_ORDER);
    for (const section of episode.sections) {
      assert.ok(section.steps.length > 0, `${fixture.id}/${section.id} must not be empty`);
    }
  }
});

test("the three dialogue passes are projections of one semantic dialogue", () => {
  for (const fixture of GUIDED_GRAMMAR_LESSON_FIXTURES) {
    const episode = buildGuidedGrammarLessonEpisode({ content: fixture.content });
    const [recognition, repeat, shadowing] = episode.sections.slice(5, 8);

    const lines = japaneseTexts(recognition);
    assert.ok(lines.length >= 2);
    assert.deepEqual(japaneseTexts(repeat), lines);
    assert.deepEqual(japaneseTexts(shadowing), lines);

    // Speaker alternation is deterministic and identical across the passes.
    const roles = recognition.steps
      .filter((step) => step.role !== "narrator_ru")
      .map((step) => step.role);
    assert.deepEqual(repeat.steps.filter((step) => step.role !== "narrator_ru").map((step) => step.role), roles);
    assert.deepEqual(shadowing.steps.filter((step) => step.role !== "narrator_ru").map((step) => step.role), roles);
    assert.ok(new Set(roles).size >= 1);
    for (const role of roles) {
      assert.ok(Object.values(DIALOGUE_SPEAKER_ROLES).includes(role));
    }

    // Only the repeat pass asks the learner to speak; shadowing runs continuously.
    assert.ok(repeat.steps.filter((step) => step.expectsLearnerResponse).length === lines.length);
    assert.equal(shadowing.steps.some((step) => step.expectsLearnerResponse), false);
    assert.equal(recognition.steps.some((step) => step.expectsLearnerResponse), false);
  }
});

test("pauses follow the deterministic policy and stay inside the episode contract", () => {
  for (const fixture of GUIDED_GRAMMAR_LESSON_FIXTURES) {
    const episode = buildGuidedGrammarLessonEpisode({ content: fixture.content });

    for (const step of allSteps(episode)) {
      assert.ok(Number.isInteger(step.pauseAfterMs));
      assert.ok(step.pauseAfterMs >= 0 && step.pauseAfterMs <= MAX_PAUSE_MS);
    }

    const recognitionSection = episode.sections[2];
    const recognitionWindows = recognitionSection.steps
      .filter((step) => step.expectsLearnerResponse)
      .map((step) => step.pauseAfterMs);
    assert.ok(recognitionWindows.length > 0);
    for (const window of recognitionWindows) {
      assert.equal(window, RECOGNITION_RESPONSE_MS);
    }

    const productionWindows = episode.sections[3].steps
      .filter((step) => step.expectsLearnerResponse)
      .map((step) => step.pauseAfterMs);
    assert.ok(productionWindows.length > 0);
    for (const window of productionWindows) {
      assert.ok(window >= PRODUCTION_RESPONSE_MIN_MS && window <= PRODUCTION_RESPONSE_MAX_MS);
    }

    for (const step of episode.sections[5].steps) {
      if (step.role !== "narrator_ru") {
        assert.equal(step.pauseAfterMs, DIALOGUE_RECOGNITION_PAUSE_MS);
      }
    }

    for (const step of episode.sections[6].steps) {
      if (step.role !== "narrator_ru") {
        assert.ok(step.pauseAfterMs >= DIALOGUE_REPEAT_MIN_MS && step.pauseAfterMs <= DIALOGUE_REPEAT_MAX_MS);
      }
    }
  }
});

test("spoken audio contains Russian and Japanese only", () => {
  for (const fixture of GUIDED_GRAMMAR_LESSON_FIXTURES) {
    const episode = buildGuidedGrammarLessonEpisode({ content: fixture.content });
    assert.equal(episode.speakerMap.narrator_en, null);
    assert.ok(Object.prototype.hasOwnProperty.call(episode.speakerMap, "narrator_ru"));

    for (const step of allSteps(episode)) {
      assert.notEqual(step.role, "narrator_en");
      if (step.role === "narrator_ru") {
        assert.equal(/[A-Za-z]/.test(step.text), false, `Latin letters in Russian narration: ${step.text}`);
        assert.ok(/[\u0400-\u04FF]/.test(step.text));
      } else {
        assert.ok(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(step.text));
        assert.equal(/[\u0400-\u04FF]/.test(step.text), false, `Cyrillic in Japanese speech: ${step.text}`);
        assert.equal(/[A-Za-z]/.test(step.text), false, `Latin letters in Japanese speech: ${step.text}`);
      }
    }
  }
});

test("targets are covered and the contrast or variation phase is never empty", () => {
  for (const fixture of GUIDED_GRAMMAR_LESSON_FIXTURES) {
    const episode = buildGuidedGrammarLessonEpisode({ content: fixture.content });
    const profile = fixture.content.grammarProfile;

    const warmupText = episode.sections[1].steps.map((step) => step.text).join(" ");
    for (const target of profile.targets) {
      assert.ok(warmupText.includes(target.labelRu), `${fixture.id}: ${target.id} missing from warmup`);
    }

    for (const index of [2, 3, 4, 8]) {
      const section = episode.sections[index];
      assert.ok(section.steps.length > 1, `${fixture.id}/${section.id} must contain drills`);
    }
  }
});

test("contrast matrices are rendered row by row with the correct voices", () => {
  const content = getGuidedGrammarLessonFixture("contrast_set_reference").content;
  const episode = buildGuidedGrammarLessonEpisode({ content, practiceLength: "normal" });
  const section = episode.sections[4];
  const budget = resolveGuidedGrammarLessonBudget({
    practiceLength: "normal",
    targetCount: content.grammarProfile.targets.length
  });
  const matrices = content.phases.contrastOrVariation.matrices.slice(0, budget.contrastMatrices);
  assert.equal(matrices.length, 2);

  for (const matrix of matrices) {
    const core = section.steps.find((step) => step.text === matrix.lexicalCore.ja);
    assert.ok(core && core.role.endsWith("_ja"));
    assert.ok(section.steps.some((step) => step.role === "narrator_ru" && step.text === `${matrix.lexicalCore.ru}.`));

    for (const row of matrix.rows) {
      const japanese = section.steps.find((step) => step.text === row.ja);
      assert.ok(japanese, `matrix row ${row.targetId} must be spoken`);
      assert.ok(japanese.role.endsWith("_ja"));
      assert.equal(japanese.interaction, "repeat");
      assert.equal(japanese.expectsLearnerResponse, true);
      assert.ok(japanese.pauseAfterMs > 0);
      assert.ok(section.steps.some((step) => step.role === "narrator_ru" && step.text === row.ru));
    }
  }
});

test("the warmup replay is emitted by code from the same modelled Japanese", () => {
  const content = getGuidedGrammarLessonFixture("contrast_set_reference").content;
  const short = buildGuidedGrammarLessonEpisode({ content, practiceLength: "short" });
  const normal = buildGuidedGrammarLessonEpisode({ content, practiceLength: "normal" });

  const replaySteps = (episode) => episode.sections[1].steps.filter(
    (step) => step.synthesisSpeed === SYNTHESIS_SPEEDS.japaneseWarmupReplay
  );

  assert.equal(replaySteps(short).length, 0);

  const firstPass = short.sections[1].steps
    .filter((step) => step.role.endsWith("_ja"))
    .map((step) => step.text);
  const replay = replaySteps(normal).map((step) => step.text);
  assert.deepEqual(replay, firstPass, "the replay repeats exactly the modelled forms");

  // The replay must not require any additional generated material.
  const modelled = new Set(
    content.phases.warmup.drills.flatMap(
      (drill) => drill.promptSegments.filter((segment) => segment.language === "ja").map((segment) => segment.text)
    )
  );
  for (const text of replay) {
    assert.ok(modelled.has(text), "the replay may only reuse modelled warmup Japanese");
  }
});

test("no accidental verbatim duplicates inside a drill phase", () => {
  for (const fixture of GUIDED_GRAMMAR_LESSON_FIXTURES) {
    const episode = buildGuidedGrammarLessonEpisode({ content: fixture.content });
    for (const index of [2, 3, 4, 8]) {
      const section = episode.sections[index];
      // Russian instruction cues may legitimately recur inside a phase; the
      // Japanese material must never be repeated verbatim.
      const texts = section.steps
        .filter((step) => step.role !== "narrator_ru")
        .map((step) => step.text);
      assert.equal(new Set(texts).size, texts.length, `${fixture.id}/${section.id} repeats a Japanese line`);
    }
  }
});

test("lessons adapt their volume to the requested practice length", () => {
  const content = getGuidedGrammarLessonFixture("contrast_set_reference").content;
  const short = buildGuidedGrammarLessonEpisode({ content, practiceLength: "short" });
  const normal = buildGuidedGrammarLessonEpisode({ content, practiceLength: "normal" });
  const long = buildGuidedGrammarLessonEpisode({ content, practiceLength: "long" });

  // The builder never invents material: it renders as much of the supplied
  // content as the budget allows, so a fixture smaller than the long budget
  // simply renders in full.
  const countSteps = (episode) => allSteps(episode).length;
  assert.ok(countSteps(short) < countSteps(normal), "a normal lesson must be longer than a short one");
  assert.ok(countSteps(normal) <= countSteps(long));
  assert.equal(validateEpisodeV1(short).valid, true);
  assert.equal(validateEpisodeV1(normal).valid, true);
  assert.equal(validateEpisodeV1(long).valid, true);
});

test("lesson metadata is derived from the validated profile and request", () => {
  const content = getGuidedGrammarLessonFixture("single_pattern").content;
  const episode = buildGuidedGrammarLessonEpisode({
    content,
    topic: "English planner topic that must not be exported",
    grammarFocus: content.grammarProfile.titleRu,
    learnerBoundaryText: "\u0423\u0440\u043e\u0432\u0435\u043d\u044c \u043d\u0430\u0447\u0430\u043b\u044c\u043d\u044b\u0439",
    bannedConcepts: ["\u043a\u044d\u0439\u0433\u043e"]
  });

  assert.equal(episode.title, content.grammarProfile.titleRu);
  assert.equal(episode.topic, content.grammarProfile.titleRu);
  assert.equal(episode.learnerBoundary.grammarFocus, content.grammarProfile.titleRu);
  assert.deepEqual(episode.learnerBoundary.bannedConcepts, ["\u043a\u044d\u0439\u0433\u043e"]);
});

test("invalid lesson content is rejected before any audio topology is built", () => {
  const broken = cloneFixtureContent("single_pattern");
  broken.phases.production.drills = [];
  assert.throws(
    () => buildGuidedGrammarLessonEpisode({ content: broken }),
    (error) => error.code === "GUIDED_GRAMMAR_LESSON_CONTENT_INVALID"
  );
});

test("guided grammar lessons flow through playback adaptation and synthesis planning", () => {
  for (const fixture of GUIDED_GRAMMAR_LESSON_FIXTURES) {
    const episode = buildGuidedGrammarLessonEpisode({ content: fixture.content });
    const { playbackSteps } = buildPlaybackStepsFromEpisode(episode);
    assert.ok(playbackSteps.length > 0);

    const instances = expandEpisodePlaybackInstances(playbackSteps);
    assert.ok(instances.length >= playbackSteps.length);

    const plan = buildEpisodeSynthesisPlan(instances, buildSynthesisOptions());
    assert.ok(plan.synthesisRequests.length > 0);

    const russianRequests = plan.synthesisRequests.filter((request) => request.role === "narrator_ru");
    assert.ok(russianRequests.length > 0, "Russian narration must be synthesized through narrator_ru");
    for (const request of russianRequests) {
      assert.equal(request.locale, "ru-RU");
      assert.equal(request.voice, "ru-RU-SvetlanaNeural");
    }

    const japaneseVoices = new Set(
      plan.synthesisRequests
        .filter((request) => request.role.endsWith("_ja"))
        .map((request) => request.voice)
    );
    assert.equal(japaneseVoices.size, 2, "dialogue speakers must use distinct Japanese voices");
    assert.equal(plan.synthesisRequests.some((request) => request.role === "narrator_en"), false);
  }
});
