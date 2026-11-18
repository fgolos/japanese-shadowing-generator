"use strict";

// Issue #11, the two P0 defects found in the first real guided lesson:
//
//   1. The Japanese voice predicted the grammatical answer (one voice always said
//      the conditional examples, the other always said the concessive ones).
//   2. The final quiz instruction asked for the meaning of a sentence, but several
//      reveals were bare grammar labels ("если или когда", "даже если").
//
// Every check here runs on the ASSEMBLED episode (the steps and the exported
// script), not only on the authored lesson JSON. Voices are deterministic, so
// nothing here depends on randomness.

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildGuidedGrammarLessonEpisode,
  NARRATION,
  DRILL_JAPANESE_ROLE,
  DIALOGUE_SPEAKER_ROLES
} = require("../../server/generation/guidedGrammarLessonEpisodeBuilder");
const { exportEpisodeScript } = require("../../server/generation/episodeScriptExporter");
const { validateGuidedGrammarLessonContent } = require("../../server/generation/guidedGrammarLessonContentContract");
const { createProviderAdapter } = require("../../server/generation/providerAdapter");
const { createGuidedGrammarLessonGenerator } = require("../../server/generation/guidedGrammarLessonGenerator");
const { buildGuidedGrammarContentPrompt } = require("../../server/generation/guidedGrammarContentGenerator");
const {
  REVIEW_CHECKS,
  buildGuidedGrammarReviewPrompt,
  createGuidedGrammarSemanticReviewer
} = require("../../server/generation/guidedGrammarSemanticReviewer");
const {
  GUIDED_GRAMMAR_LESSON_FIXTURES,
  MIXED_WORD_CLASS_FIXTURES,
  cloneFixtureContent,
  cloneMixedFixtureContent
} = require("./fixtures/guidedGrammarLessonFixtures");

const ALL_FIXTURES = GUIDED_GRAMMAR_LESSON_FIXTURES.concat(MIXED_WORD_CLASS_FIXTURES);
const LENGTHS = ["short", "normal", "long"];

// Sections whose Japanese is an exercise: the voice there must carry no information.
const EXERCISE_SECTIONS = [
  "guided_warmup",
  "recognition_drill",
  "production_drill",
  "contrast_or_variation_drill",
  "listening_quiz"
];
const DIALOGUE_SECTIONS = ["dialogue_recognition", "dialogue_repeat", "dialogue_shadowing"];

function isJapanese(step) {
  return step.role.endsWith("_ja");
}

function section(episode, id) {
  return episode.sections.find((entry) => entry.id === id);
}

// Which target does each Japanese line practise? Looked up by its text in the
// authored lesson, because assembled steps carry no target ids.
function targetByJapaneseText(content) {
  const map = new Map();
  const add = (text, targetIds) => {
    if (typeof text === "string" && !map.has(text)) {
      map.set(text.trim(), targetIds);
    }
  };
  for (const phase of Object.values(content.phases)) {
    for (const drill of phase.drills || []) {
      for (const segment of drill.promptSegments.concat(drill.answerSegments)) {
        if (segment.language === "ja") add(segment.text, drill.targetIds);
      }
    }
    for (const matrix of phase.matrices || []) {
      for (const row of matrix.rows) add(row.ja, [row.targetId]);
    }
  }
  return map;
}

// Would a learner who ignores the sentence and listens only to the voice be able
// to name the target? True when at least two voices are used, every target is
// spoken by exactly one voice, and different targets use different voices.
function voicePredictsTarget(steps, targetOf) {
  const voicesByTarget = new Map();
  for (const step of steps.filter(isJapanese)) {
    const targetIds = targetOf.get(step.text.trim());
    if (!targetIds) continue;
    for (const targetId of targetIds) {
      if (!voicesByTarget.has(targetId)) voicesByTarget.set(targetId, new Set());
      voicesByTarget.get(targetId).add(step.role);
    }
  }
  const everyTargetHasOneVoice = Array.from(voicesByTarget.values()).every((voices) => voices.size === 1);
  const distinctVoices = new Set(Array.from(voicesByTarget.values()).map((voices) => Array.from(voices)[0]));
  return voicesByTarget.size >= 2 && everyTargetHasOneVoice && distinctVoices.size >= 2;
}

// ---------------------------------------------------------------------------
// Fix 1: voice does not leak the answer.
// ---------------------------------------------------------------------------

test("in every exercise section one Japanese voice speaks all the Japanese, for every fixture and length", () => {
  for (const fixture of ALL_FIXTURES) {
    for (const practiceLength of LENGTHS) {
      const episode = buildGuidedGrammarLessonEpisode({ content: fixture.content, practiceLength });
      for (const id of EXERCISE_SECTIONS) {
        const roles = new Set(section(episode, id).steps.filter(isJapanese).map((step) => step.role));
        assert.ok(roles.size <= 1, `${fixture.id}/${practiceLength}/${id} uses ${Array.from(roles).join(", ")}`);
        for (const role of roles) {
          assert.equal(role, DRILL_JAPANESE_ROLE);
        }
      }
    }
  }
});

test("the voice does not predict the target in recognition, production, contrast, warm-up or quiz", () => {
  for (const fixture of ALL_FIXTURES) {
    const targetOf = targetByJapaneseText(fixture.content);
    const episode = buildGuidedGrammarLessonEpisode({ content: fixture.content, practiceLength: "long" });
    for (const id of EXERCISE_SECTIONS) {
      assert.equal(
        voicePredictsTarget(section(episode, id).steps, targetOf),
        false,
        `${fixture.id}/${id}: the Japanese voice identifies the target`
      );
    }
  }
});

test("the leak detector is not vacuous: it flags the old index-parity assignment", () => {
  // The first real lesson alternated the voice by item index while the targets
  // alternated in the same order. Re-create that on the assembled steps.
  const content = cloneMixedFixtureContent("word_class_targets");
  const targetOf = targetByJapaneseText(content);
  const episode = buildGuidedGrammarLessonEpisode({ content, practiceLength: "normal" });

  const recognition = section(episode, "recognition_drill").steps.map((step) => ({ ...step }));
  const japanese = recognition.filter(isJapanese);
  japanese.forEach((step, index) => {
    step.role = index % 2 === 0 ? "speaker_female_ja" : "speaker_male_ja";
  });
  // Each target's item sits at one parity, so each target gets exactly one voice.
  assert.equal(voicePredictsTarget(recognition, targetOf), true);

  // The same steps as built today are clean.
  assert.equal(voicePredictsTarget(section(episode, "recognition_drill").steps, targetOf), false);
});

test("both alternatives of every contrast matrix are spoken by the same voice as the core", () => {
  for (const fixture of ALL_FIXTURES) {
    const episode = buildGuidedGrammarLessonEpisode({ content: fixture.content, practiceLength: "long" });
    const steps = section(episode, "contrast_or_variation_drill").steps;
    const coreSteps = steps.filter((step) => step.id.endsWith("-core-ja"));
    const rowSteps = steps.filter((step) => /-row-\d+-ja$/.test(step.id));
    assert.ok(coreSteps.length >= 1 && rowSteps.length >= 1, fixture.id);
    for (const step of coreSteps.concat(rowSteps)) {
      assert.equal(step.role, DRILL_JAPANESE_ROLE, `${fixture.id}/${step.id}`);
    }
  }
});

test("the warm-up replay uses the same voice as the warm-up", () => {
  const episode = buildGuidedGrammarLessonEpisode({
    content: cloneMixedFixtureContent("word_class_targets"),
    practiceLength: "normal"
  });
  const replay = section(episode, "guided_warmup").steps.filter((step) => step.id.startsWith("ggl-warmup-replay-") && isJapanese(step));
  assert.ok(replay.length >= 2);
  assert.ok(replay.every((step) => step.role === DRILL_JAPANESE_ROLE));
});

test("dialogue voices still follow the speakers, in all three passes", () => {
  for (const fixture of ALL_FIXTURES) {
    const episode = buildGuidedGrammarLessonEpisode({ content: fixture.content, practiceLength: "long" });
    const speakers = fixture.content.dialogue.lines.map((line) => line.speaker);
    for (const id of DIALOGUE_SECTIONS) {
      const roles = section(episode, id).steps.filter(isJapanese).map((step) => step.role);
      assert.deepEqual(
        roles,
        speakers.slice(0, roles.length).map((speaker) => DIALOGUE_SPEAKER_ROLES[speaker]),
        `${fixture.id}/${id}`
      );
      assert.ok(new Set(roles).size === 2, `${fixture.id}/${id} keeps two distinct dialogue voices`);
    }
  }
});

test("voice assignment is deterministic: the same lesson assembles to the same roles", () => {
  const content = cloneMixedFixtureContent("word_class_targets");
  const rolesOf = (episode) => episode.sections.flatMap((entry) => entry.steps.map((step) => `${step.id}:${step.role}`));
  assert.deepEqual(
    rolesOf(buildGuidedGrammarLessonEpisode({ content, practiceLength: "normal" })),
    rolesOf(buildGuidedGrammarLessonEpisode({ content, practiceLength: "normal" }))
  );
});

// ---------------------------------------------------------------------------
// Fix 2: the quiz instruction, the learner's action and the reveal agree.
// ---------------------------------------------------------------------------

function quizItems(episode) {
  // Each item is the steps between one Japanese prompt and the next.
  const steps = section(episode, "listening_quiz").steps.slice(1);
  const items = [];
  for (const step of steps) {
    if (isJapanese(step)) {
      items.push({ prompts: [step], reveals: [] });
    } else {
      items[items.length - 1].reveals.push(step);
    }
  }
  return items;
}

function wordCount(text) {
  return text.replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean).length;
}

test("the assembled quiz asks for the meaning, and every item is Japanese, a pause, one Russian meaning", () => {
  for (const fixture of ALL_FIXTURES) {
    const episode = buildGuidedGrammarLessonEpisode({ content: fixture.content, practiceLength: "normal" });
    const quiz = section(episode, "listening_quiz");
    assert.equal(quiz.steps[0].text, NARRATION.quizIntro);
    assert.match(quiz.steps[0].text, /смысл/);

    const items = quizItems(episode);
    assert.ok(items.length >= 2, fixture.id);
    for (const item of items) {
      const [prompt] = item.prompts;
      // The learner is asked to answer right after the Japanese...
      assert.equal(prompt.expectsLearnerResponse, true);
      assert.ok(prompt.pauseAfterMs > 0);
      // ...and the reveal is exactly one Russian narration: no second Japanese
      // alternative to compare, no Japanese answer.
      assert.equal(item.prompts.length, 1, `${fixture.id}: one Japanese prompt per item`);
      assert.equal(item.reveals.length, 1, `${fixture.id}: one reveal per item`);
      assert.equal(item.reveals[0].role, "narrator_ru");
      assert.ok(wordCount(item.reveals[0].text) >= 3, `${fixture.id}: "${item.reveals[0].text}" is a sentence, not a label`);
    }
  }
});

test("no quiz reveal in the assembled lesson is a target label or a target meaning", () => {
  const normalize = (text) => text.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  for (const fixture of ALL_FIXTURES) {
    const episode = buildGuidedGrammarLessonEpisode({ content: fixture.content, practiceLength: "normal" });
    const labels = new Set();
    for (const target of fixture.content.grammarProfile.targets) {
      labels.add(normalize(target.labelRu));
      labels.add(normalize(target.meaningRu));
    }
    for (const item of quizItems(episode)) {
      assert.equal(labels.has(normalize(item.reveals[0].text)), false, `${fixture.id}: "${item.reveals[0].text}"`);
    }
  }
});

test("the exported script of a lesson shows a meaning after every quiz sentence", () => {
  const episode = buildGuidedGrammarLessonEpisode({
    content: cloneMixedFixtureContent("word_class_targets"),
    practiceLength: "normal"
  });
  const script = exportEpisodeScript(episode).text;
  const lines = script.split(/\r?\n/).filter(Boolean);
  const start = lines.findIndex((line) => line.includes(NARRATION.quizIntro));
  const end = lines.findIndex((line, index) => index > start && line.startsWith("[Завершение]"));
  const quizLines = lines.slice(start + 1, end);

  // Alternating Japanese line, Russian line; the Russian line has no leading
  // lowercase label fragment like "даже если." on its own.
  assert.ok(quizLines.length >= 4 && quizLines.length % 2 === 0);
  quizLines.forEach((line, index) => {
    if (index % 2 === 0) {
      assert.match(line, /^\[ЯП, женский голос\]/);
    } else {
      assert.match(line, /^\[РУ\]/);
      assert.ok(wordCount(line.replace(/^\[РУ\]\s*/, "")) >= 3, line);
    }
  });
});

test("the documented script check passes a corrected lesson and flags the old defects", () => {
  const { report } = require("../../scripts/check-script-voices");
  const episode = buildGuidedGrammarLessonEpisode({
    content: cloneMixedFixtureContent("word_class_targets"),
    practiceLength: "normal"
  });
  const script = exportEpisodeScript(episode).text;
  const corrected = report(script);
  assert.equal(corrected.failed, false, corrected.text);

  // The same script with the male voice swapped into the recognition drill and a
  // label as the first quiz reveal: what the first real lesson sounded like.
  const leaking = script
    .replace(/\[ЯП, женский голос\]/, "[ЯП, мужской голос]")
    .replace(/(Финальная проверка на слух\]\s*[\s\S]*?\[ЯП[^\n]*\n\[РУ\]) [^\n]*/, "$1 если или когда.");
  const defective = report(leaking);
  assert.equal(defective.failed, true);
  assert.match(defective.text, /LEAK RISK|looks like a label/);
});

// A lesson whose quiz mixes real translations with the labels the first real lesson
// revealed: the target's own meaning and a two-word label.
function lessonWithQuizLabels() {
  const content = cloneMixedFixtureContent("word_class_targets");
  const [first, , third] = content.phases.quiz.drills;
  const firstTarget = content.grammarProfile.targets.find((target) => target.id === first.targetIds[0]);
  first.answerSegments = [{ language: "ru", text: firstTarget.meaningRu }];
  third.answerSegments = [{ language: "ru", text: "даже если" }];
  return content;
}

test("a reveal that is only a fragment of the target meaning is rejected too", () => {
  const content = cloneMixedFixtureContent("word_class_targets");
  const drill = content.phases.quiz.drills[0];
  const target = content.grammarProfile.targets.find((entry) => entry.id === drill.targetIds[0]);
  // meaningRu is "если или когда сделать"; the real lesson revealed "если или когда".
  assert.equal(target.meaningRu, "если или когда сделать");
  drill.answerSegments = [{ language: "ru", text: "если или когда" }];
  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.startsWith("/phases/quiz/drills/0/answerSegments must reveal the full Russian meaning")));
});

test("a quiz that reveals bare labels, as in the real lesson, is rejected item by item", () => {
  const result = validateGuidedGrammarLessonContent(lessonWithQuizLabels());
  assert.equal(result.valid, false);
  const flagged = result.diagnostics.filter((line) => line.startsWith("/phases/quiz/drills/"));
  assert.ok(flagged.some((line) => line.startsWith("/phases/quiz/drills/0/answerSegments must reveal the full Russian meaning")));
  assert.ok(flagged.some((line) => line.startsWith("/phases/quiz/drills/2/answerSegments must reveal the full Russian meaning")));
  // The items that are real translations are not blamed.
  assert.equal(flagged.some((line) => line.startsWith("/phases/quiz/drills/1/")), false);
});

test("a label that restates the target's own wording is rejected even when it is long enough", () => {
  const content = cloneMixedFixtureContent("word_class_targets");
  const target = content.grammarProfile.targets.find((entry) => entry.id === content.phases.quiz.drills[3].targetIds[0]);
  content.phases.quiz.drills[3].answerSegments = [{ language: "ru", text: `Это ${target.labelRu}.` }];
  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.startsWith("/phases/quiz/drills/3/answerSegments must reveal the full Russian meaning")));
});

test("the classification and comparison primitives are no longer allowed in the quiz", () => {
  const classify = cloneFixtureContent("contrast_set_reference");
  classify.phases.quiz.drills[0].type = "classify";
  const classifyResult = validateGuidedGrammarLessonContent(classify);
  assert.equal(classifyResult.valid, false);
  assert.ok(classifyResult.diagnostics.some((line) => line.includes("classify is not an allowed primitive for phase quiz")));

  const compare = cloneFixtureContent("contrast_set_reference");
  compare.phases.quiz.drills[0] = {
    type: "compare",
    targetIds: compare.phases.quiz.drills[0].targetIds,
    promptSegments: [
      { language: "ja", text: "\u884c\u3063\u305f\u3089\u3001\u96fb\u8a71\u3057\u307e\u3059\u3002" },
      { language: "ja", text: "\u884c\u3063\u3066\u3082\u3001\u96fb\u8a71\u3057\u307e\u305b\u3093\u3002" }
    ],
    answerSegments: [{ language: "ru", text: "\u0443\u0441\u043b\u043e\u0432\u0438\u0435 \u0438 \u0443\u0441\u0442\u0443\u043f\u043a\u0430" }]
  };
  const compareResult = validateGuidedGrammarLessonContent(compare);
  assert.equal(compareResult.valid, false);
  assert.ok(compareResult.diagnostics.some((line) => line.includes("compare is not an allowed primitive for phase quiz")));
});

test("any natural translation is accepted, not one exact wording", () => {
  const content = cloneMixedFixtureContent("word_class_targets");
  // The same sentences, translated differently from the fixture.
  content.phases.quiz.drills[0].answerSegments = [{ language: "ru", text: "Приедешь на станцию, позвони мне." }];
  content.phases.quiz.drills[3].answerSegments = [{ language: "ru", text: "Хоть я и спрошу учителя, всё равно не пойму." }];
  assert.equal(validateGuidedGrammarLessonContent(content).valid, true);
});

test("the quiz meaning rule holds for every golden fixture", () => {
  for (const fixture of ALL_FIXTURES) {
    for (const drill of fixture.content.phases.quiz.drills) {
      assert.equal(drill.type, "recognize", fixture.id);
      assert.equal(drill.promptSegments.length, 1);
      assert.equal(drill.answerSegments.length, 1);
    }
  }
});

// ---------------------------------------------------------------------------
// Prompt, reviewer and pipeline agree with the builder.
// ---------------------------------------------------------------------------

test("the content prompt asks for meanings in the quiz and no longer allows labels there", () => {
  const profile = cloneMixedFixtureContent("word_class_targets").grammarProfile;
  const prompt = buildGuidedGrammarContentPrompt({ profile, budget: {} });
  assert.match(prompt, /quiz: .*same action as recognition.*FULL Russian meaning/);
  assert.match(prompt, /quiz: .*Allowed primitives: recognize\./);
  assert.match(prompt, /In recognition and in the final quiz, the reveal is the complete contextual Russian meaning/);
  assert.equal(prompt.includes("Short category labels belong to the quiz phase only"), false);
  assert.equal(/quiz\/classify|quiz\/compare/.test(prompt), false);
  assert.match(prompt, /quiz\/recognize: promptSegments are exactly ja; answerSegments are exactly ru\./);
});

test("the reviewer is asked, as its own check, whether the quiz reveals meanings", async () => {
  assert.ok(REVIEW_CHECKS.includes("quizRevealsFullMeaning"));
  const prompt = buildGuidedGrammarReviewPrompt({ request: { grammarFocus: "x" }, content: cloneMixedFixtureContent("word_class_targets") });
  assert.match(prompt, /quizRevealsFullMeaning: the spoken instruction of the final quiz asks the learner to say the meaning/);
  assert.match(prompt, /quiz is Japanese-to-Russian meaning, the same action as recognition/);
  assert.match(prompt, /no item may ask for a different task such as naming the\s+form or comparing forms/);

  const checks = Object.fromEntries(REVIEW_CHECKS.map((check) => [check, true]));
  checks.quizRevealsFullMeaning = false;
  const reviewer = createGuidedGrammarSemanticReviewer({
    adapter: {
      async reviewGuidedGrammarLesson() {
        return {
          rawOutput: JSON.stringify({
            valid: true,
            checks,
            issues: [{ check: "quizRevealsFullMeaning", pointer: "/phases/quiz/drills/0", problemRu: "Раскрытие называет форму, а не переводит предложение." }]
          })
        };
      }
    }
  });
  const result = await reviewer.review({ content: {} });
  assert.equal(result.valid, false);
  assert.deepEqual(result.failedChecks, ["quizRevealsFullMeaning"]);
  assert.ok(result.corrections[0].startsWith("[quizRevealsFullMeaning] /phases/quiz/drills/0:"));
});

test("a lesson the mock pipeline generates has a meaning quiz and one drill voice in its assembled episode", async () => {
  const generator = createGuidedGrammarLessonGenerator({ GENERATION_MODE: "mock" }, {
    adapter: createProviderAdapter({ GENERATION_MODE: "mock" })
  });
  const result = await generator.generate({ grammarFocus: "x", practiceLength: "normal" });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));

  for (const id of EXERCISE_SECTIONS) {
    const roles = new Set(section(result.episode, id).steps.filter(isJapanese).map((step) => step.role));
    assert.equal(roles.size, 1, id);
  }
  const items = quizItems(result.episode);
  assert.ok(items.length >= 2);
  for (const item of items) {
    assert.equal(item.reveals.length, 1);
    assert.ok(wordCount(item.reveals[0].text) >= 3);
  }
});
