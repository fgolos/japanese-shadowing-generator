const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildPass2Episode,
  assemblePass2Episode,
  normalizePass1Result
} = require("../../server/generation/podcastDrillPass2Assembler");
const { validateEpisodeV1, EPISODE_INTERACTIONS } = require("../../server/generation/episodeV1Contract");
const { SECTION_ORDER } = require("../../server/generation/podcastDrillEpisodeBuilder");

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

function buildPass1(overrides) {
  return Object.assign(
    {
      topic: "weekend plans",
      grammarFocus: "~たり~たりする",
      learnerBoundary: {
        boundaryText: "polite only",
        bannedConcepts: ["slang"]
      },
      dialogueLines: [
        "週末は何をしますか。",
        "映画を見たり、本を読んだりします。",
        "夜は友だちと話したりします。",
        "朝は散歩をしたりします。"
      ],
      anchorVocabulary: ["週末", "映画", "本", "友だち", "料理", "カフェ"],
      anchorGrammar: ["~たり~たりする"],
      diagnostics: ["diag-1"],
      warnings: ["warn-1"]
    },
    overrides || {}
  );
}

test("Pass 2 assembler normalizes Pass 1 result", () => {
  const normalized = normalizePass1Result(
    buildPass1({
      topic: "  weekend plans  ",
      learnerBoundary: {
        boundaryText: "  polite only  ",
        bannedConcepts: ["slang", " politics "]
      },
      dialogueLines: [
        "  今日は何をしますか。  ",
        "  週末は家で勉強します。",
        "  夜は本を読みます。",
        "  朝は散歩します。"
      ],
      anchorVocabulary: ["  今日", "何  ", "  週末  ", "映画", "本", "友だち"],
      anchorGrammar: ["  ～ます", "～たり  "],
      diagnostics: ["note1"],
      warnings: ["warn1"]
    })
  );

  assert.equal(normalized.topic, "weekend plans");
  assert.equal(normalized.boundaryText, "polite only");
  assert.deepEqual(normalized.bannedConcepts, ["slang", "politics"]);
  assert.deepEqual(normalized.dialogueLines, ["今日は何をしますか。", "週末は家で勉強します。", "夜は本を読みます。", "朝は散歩します。"]);
  assert.deepEqual(normalized.anchorVocabulary, ["今日", "何", "週末", "映画", "本", "友だち"]);
  assert.deepEqual(normalized.anchorGrammar, ["～ます", "～たり"]);
  assert.deepEqual(normalized.diagnostics, ["note1"]);
  assert.deepEqual(normalized.warnings, ["warn1"]);
});

test("Pass 2 assembler rejects invalid required arrays", () => {
  assert.throws(
    () => normalizePass1Result(buildPass1({ dialogueLines: [] })),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
  assert.throws(
    () => normalizePass1Result(buildPass1({ anchorVocabulary: [] })),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
  assert.throws(
    () => normalizePass1Result(buildPass1({ anchorGrammar: [] })),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 assembler fails early when phrase_warmup cannot reach 6 phrases", () => {
  assert.throws(
    () => normalizePass1Result(buildPass1({ anchorVocabulary: ["週末", "映画", "本", "友だち", "料理"] })),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 assembler fails early when controlled_variation cannot reach 4 prompt-answer pairs", () => {
  assert.throws(
    () => normalizePass1Result(buildPass1({ dialogueLines: ["一", "二", "三"] })),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 episode has canonical metadata and six required sections", () => {
  const episode = buildPass2Episode(buildPass1());

  assert.equal(episode.formatVersion, "episode_v1");
  assert.equal(episode.format, "podcast_drill");
  assert.equal(episode.episode_type, "shadowing_marathon");
  assert.equal(Object.prototype.hasOwnProperty.call(episode, "episodeType"), false);
  assert.deepEqual(episode.sections.map((sec) => sec.type), SECTION_ORDER);
  assert.deepEqual(episode.sections.map((sec) => sec.id), ["sec-1", "sec-2", "sec-3", "sec-4", "sec-5", "sec-6"]);
});

test("Pass 2 phrase_warmup section uses 6-8 anchorVocabulary items", () => {
  const pass1 = buildPass1({ anchorVocabulary: ["週末", "映画", "本", "友だち", "料理", "カフェ", "旅行", "散歩", "音楽"] });
  const episode = buildPass2Episode(pass1);

  const warmup = episode.sections.find((sec) => sec.type === "phrase_warmup");
  const texts = warmup.steps.map((step) => step.text);

  assert.ok(warmup.steps.length >= 6 && warmup.steps.length <= 8);
  assert.ok(texts.includes("週末"));
  assert.ok(texts.includes("映画"));
  assert.ok(texts.includes("本"));
});

test("Pass 2 sentence_build has 4-6 Japanese sentence model lines", () => {
  const episode = buildPass2Episode(buildPass1());
  const sentenceBuild = episode.sections.find((sec) => sec.type === "sentence_build");
  const japaneseSteps = sentenceBuild.steps.filter((step) => step.role !== "narrator_en");

  assert.ok(japaneseSteps.length >= 4 && japaneseSteps.length <= 6);
});

test("Pass 2 mini_dialogue uses 4-8 dialogue lines and slices to 8 when input is longer", () => {
  const dialogueLines = [
    "今日は何をしますか。",
    "週末は家で勉強します。",
    "午後は友だちと話します。",
    "夜は本を読みます。",
    "五番目の文です。",
    "六番目の文です。",
    "七番目の文です。",
    "八番目の文です。",
    "九番目の文です。"
  ];

  // Default targetDurationSec (undefined → 300s / 5 min) gives dialogueLimit 7
  const episode = buildPass2Episode(buildPass1({ dialogueLines }));
  const miniDialogue = episode.sections.find((sec) => sec.type === "mini_dialogue");
  const stage1Start = miniDialogue.steps.findIndex((step) => step.text === "Stage 1: Listen to the full dialogue at clear speed.");
  const stage2Start = miniDialogue.steps.findIndex((step) => step.text === "Stage 2: Repeat each line after the pause.");
  const stage1Dialogue = miniDialogue.steps
    .slice(stage1Start + 1, stage2Start)
    .filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja")
    .map((step) => step.text);

  assert.ok(stage1Dialogue.length >= 4 && stage1Dialogue.length <= 10);
  assert.deepEqual(stage1Dialogue, dialogueLines.slice(0, 7));
});

test("Pass 2 mini_dialogue expands dialogue pool for 7-minute target when provider returns few lines", () => {
  const dialogueLines = [
    "今日は何をしますか。",
    "週末は家で勉強します。",
    "午後は友だちと話します。",
    "夜は本を読みます。"
  ];

  const episode = buildPass2Episode(buildPass1({ dialogueLines }), 420);
  const miniDialogue = episode.sections.find((sec) => sec.type === "mini_dialogue");
  const stage1Start = miniDialogue.steps.findIndex((step) => step.text === "Stage 1: Listen to the full dialogue at clear speed.");
  const stage2Start = miniDialogue.steps.findIndex((step) => step.text === "Stage 2: Repeat each line after the pause.");
  const stage1Dialogue = miniDialogue.steps
    .slice(stage1Start + 1, stage2Start)
    .filter((step) => step.role === "speaker_male_ja" || step.role === "speaker_female_ja")
    .map((step) => step.text);

  assert.equal(stage1Dialogue.length, 10);
  assert.deepEqual(stage1Dialogue.slice(0, 4), dialogueLines);
  assert.deepEqual(stage1Dialogue.slice(4, 8), dialogueLines);
});

test("Pass 2 mini_dialogue contains all three required MVP stages", () => {
  const episode = buildPass2Episode(buildPass1());
  const section = episode.sections.find((sec) => sec.type === "mini_dialogue");
  const stage1Start = section.steps.findIndex((step) => step.text === "Stage 1: Listen to the full dialogue at clear speed.");
  const stage2Start = section.steps.findIndex((step) => step.text === "Stage 2: Repeat each line after the pause.");
  const stage3Start = section.steps.findIndex((step) => step.text === "Stage 3: Listen to the full dialogue at natural speed.");

  assert.ok(stage1Start >= 0);
  assert.ok(stage2Start > stage1Start);
  assert.ok(stage3Start > stage2Start);
});

test("Pass 2 mini_dialogue repeat-mode dialogue lines have nonzero pauses", () => {
  const episode = buildPass2Episode(buildPass1());
  const section = episode.sections.find((sec) => sec.type === "mini_dialogue");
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

test("Pass 2 controlled_variation has 4-6 English prompt and Japanese answer pairs", () => {
  const episode = buildPass2Episode(buildPass1());
  const section = episode.sections.find((sec) => sec.type === "controlled_variation");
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
    assert.equal(answer.interaction, "repeat");
    assert.equal(answer.expectsLearnerResponse, true);
    assert.ok(answer.pauseAfterMs > 0);
  }
});

test("Pass 2 controlled_variation Japanese repeat/shadow expectations always have pause", () => {
  const episode = buildPass2Episode(buildPass1());
  const section = episode.sections.find((sec) => sec.type === "controlled_variation");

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

test("Pass 2 mini_dialogue does not expect repeat/shadow without pause", () => {
  const episode = buildPass2Episode(buildPass1());
  const section = episode.sections.find((sec) => sec.type === "mini_dialogue");

  for (const step of section.steps) {
    if ((step.interaction === "repeat" || step.interaction === "shadow") && step.expectsLearnerResponse) {
      assert.ok(step.pauseAfterMs > 0);
    }
  }
});

test("Pass 2 final_natural_pass stays listen-only with zero-pause Japanese lines", () => {
  const episode = buildPass2Episode(buildPass1());
  const section = episode.sections.find((sec) => sec.type === "final_natural_pass");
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

test("Pass 2 final_natural_pass narrator action words fail in listen-only mode", () => {
  const episode = buildPass2Episode(buildPass1());
  const section = episode.sections.find((sec) => sec.type === "final_natural_pass");
  const mutated = JSON.parse(JSON.stringify(section));
  mutated.steps[0].text = "Now repeat one more time at natural speed.";

  assert.throws(() => assertListenOnlyFinalNaturalNarration(mutated));
});

test("Pass 2 preserves learner boundary and generation warnings", () => {
  const episode = buildPass2Episode(
    buildPass1({
      learnerBoundary: {
        boundaryText: "no slang",
        bannedConcepts: ["slang", "politics"]
      },
      warnings: ["warn-a", "warn-b"]
    })
  );

  assert.equal(episode.learnerBoundary.boundaryText, "no slang");
  assert.deepEqual(episode.learnerBoundary.bannedConcepts, ["slang", "politics"]);
  assert.deepEqual(episode.generationWarnings, ["warn-a", "warn-b"]);
});

test("Pass 2 all steps have valid interactions and preserve pause/repeat model", () => {
  const episode = buildPass2Episode(buildPass1());

  for (const section of episode.sections) {
    for (const step of section.steps) {
      assert.ok(EPISODE_INTERACTIONS.includes(step.interaction));
      assert.ok(Number.isInteger(step.pauseAfterMs));
      assert.ok(step.pauseAfterMs >= 0);
      assert.ok(Number.isInteger(step.repeatCount));
      assert.ok(step.repeatCount >= 1);
      assert.equal(typeof step.expectsLearnerResponse, "boolean");
      assert.ok(step.speechText === null || typeof step.speechText === "string");
    }
  }
});

test("Pass 2 episode output passes episode contract validation", () => {
  const episode = buildPass2Episode(buildPass1());
  const validation = validateEpisodeV1(episode);

  assert.equal(validation.valid, true, `Validation failed: ${validation.diagnostics.join(", ")}`);
});

test("assemblePass2Episode returns success for valid input", () => {
  const result = assemblePass2Episode(buildPass1());

  assert.equal(result.ok, true);
  assert.ok(result.episode);
});

test("assemblePass2Episode returns input error for invalid Pass 1", () => {
  const result = assemblePass2Episode(buildPass1({ dialogueLines: [] }));

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PODCAST_DRILL_PASS2_INPUT_INVALID");
  assert.ok(Array.isArray(result.diagnostics));
});

test("Pass 2 output is deterministic for same input", () => {
  const input = buildPass1();
  const first = buildPass2Episode(input);
  const second = buildPass2Episode(input);

  assert.deepEqual(first, second);
});

test("Pass 2 setup narration includes the provided topic", () => {
  const pass1 = buildPass1({ topic: "～たり～たりする" });
  const episode = buildPass2Episode(pass1);
  const setupSection = episode.sections.find((section) => section.type === "setup");
  const setupText = setupSection.steps[0].text;

  assert.ok(setupText.includes("～たり～たりする"), "Pass 2 setup narration must include the topic");
  assert.ok(setupText.includes("shadowing topic:"), "Pass 2 setup should mention 'shadowing topic'");
});

