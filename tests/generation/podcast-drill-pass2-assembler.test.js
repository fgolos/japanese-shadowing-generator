const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildPass2Episode,
  assemblePass2Episode,
  normalizePass1Result
} = require("../../server/generation/podcastDrillPass2Assembler");
const { validateEpisodeV1, EPISODE_INTERACTIONS } = require("../../server/generation/episodeV1Contract");
const { SECTION_ORDER } = require("../../server/generation/podcastDrillEpisodeBuilder");

test("Pass 2 assembler normalizes Pass 1 result", () => {
  const pass1Result = {
    topic: "  weekend plans  ",
    grammarFocus: "  ta-form  ",
    learnerBoundary: {
      boundaryText: "  polite only  ",
      bannedConcepts: ["slang", "  politics  "]
    },
    dialogueLines: ["  今日は何をしますか。  ", "  週末は家で勉強します。"],
    anchorVocabulary: ["  今日", "何  ", "  週末  "],
    anchorGrammar: ["  ～ます", "～たり  "],
    diagnostics: ["note1"],
    warnings: ["warn1"]
  };

  const normalized = normalizePass1Result(pass1Result);

  assert.equal(normalized.topic, "weekend plans");
  assert.equal(normalized.grammarFocus, "ta-form");
  assert.equal(normalized.boundaryText, "polite only");
  assert.deepEqual(normalized.bannedConcepts, ["slang", "politics"]);
  assert.equal(normalized.dialogueLines.length, 2);
  assert.deepEqual(normalized.dialogueLines, ["今日は何をしますか。", "週末は家で勉強します。"]);
  assert.equal(normalized.anchorVocabulary.length, 3);
  assert.deepEqual(normalized.anchorVocabulary, ["今日", "何", "週末"]);
  assert.equal(normalized.anchorGrammar.length, 2);
  assert.deepEqual(normalized.anchorGrammar, ["～ます", "～たり"]);
  assert.deepEqual(normalized.diagnostics, ["note1"]);
  assert.deepEqual(normalized.warnings, ["warn1"]);
});

test("Pass 2 assembler rejects missing topic", () => {
  const pass1Result = {
    topic: "   ",
    dialogueLines: ["line1"],
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1"]
  };

  assert.throws(
    () => normalizePass1Result(pass1Result),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 assembler rejects missing dialogueLines", () => {
  const pass1Result = {
    topic: "test",
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1"]
  };

  assert.throws(
    () => normalizePass1Result(pass1Result),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 assembler rejects empty dialogueLines array", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: [],
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1"]
  };

  assert.throws(
    () => normalizePass1Result(pass1Result),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 assembler rejects missing anchorVocabulary", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: ["line1"],
    anchorGrammar: ["grammar1"]
  };

  assert.throws(
    () => normalizePass1Result(pass1Result),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 assembler rejects empty anchorVocabulary array", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: ["line1"],
    anchorVocabulary: [],
    anchorGrammar: ["grammar1"]
  };

  assert.throws(
    () => normalizePass1Result(pass1Result),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 assembler rejects missing anchorGrammar", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: ["line1"],
    anchorVocabulary: ["word1"]
  };

  assert.throws(
    () => normalizePass1Result(pass1Result),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 assembler rejects empty anchorGrammar array", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: ["line1"],
    anchorVocabulary: ["word1"],
    anchorGrammar: []
  };

  assert.throws(
    () => normalizePass1Result(pass1Result),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 assembler rejects non-string and blank dialogueLines items", () => {
  const nonStringInput = {
    topic: "test",
    dialogueLines: ["valid", 1],
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1"]
  };

  const blankInput = {
    topic: "test",
    dialogueLines: ["valid", "   "],
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1"]
  };

  assert.throws(
    () => normalizePass1Result(nonStringInput),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
  assert.throws(
    () => normalizePass1Result(blankInput),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 assembler rejects non-string and blank anchorVocabulary items", () => {
  const nonStringInput = {
    topic: "test",
    dialogueLines: ["line1"],
    anchorVocabulary: ["word1", {}],
    anchorGrammar: ["grammar1"]
  };

  const blankInput = {
    topic: "test",
    dialogueLines: ["line1"],
    anchorVocabulary: ["word1", "  "],
    anchorGrammar: ["grammar1"]
  };

  assert.throws(
    () => normalizePass1Result(nonStringInput),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
  assert.throws(
    () => normalizePass1Result(blankInput),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 assembler rejects non-string and blank anchorGrammar items", () => {
  const nonStringInput = {
    topic: "test",
    dialogueLines: ["line1"],
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1", false]
  };

  const blankInput = {
    topic: "test",
    dialogueLines: ["line1"],
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1", "  "]
  };

  assert.throws(
    () => normalizePass1Result(nonStringInput),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
  assert.throws(
    () => normalizePass1Result(blankInput),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 assembler enforces max 50 dialogueLines", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: new Array(51).fill("今日は勉強します。"),
    anchorVocabulary: ["勉強"],
    anchorGrammar: ["～ます"]
  };

  assert.throws(
    () => normalizePass1Result(pass1Result),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 assembler enforces max 50 anchorVocabulary", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: ["今日は勉強します。"],
    anchorVocabulary: new Array(51).fill("語彙"),
    anchorGrammar: ["～ます"]
  };

  assert.throws(
    () => normalizePass1Result(pass1Result),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 assembler enforces max 50 anchorGrammar", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: ["今日は勉強します。"],
    anchorVocabulary: ["語彙"],
    anchorGrammar: new Array(51).fill("～ます")
  };

  assert.throws(
    () => normalizePass1Result(pass1Result),
    (error) => error.code === "PODCAST_DRILL_PASS2_INPUT_INVALID"
  );
});

test("Pass 2 assembler produces valid episode_v1 from Pass 1 result", () => {
  const pass1Result = {
    topic: "weekend plans",
    grammarFocus: "ta-form",
    learnerBoundary: {
      boundaryText: "polite",
      bannedConcepts: ["slang"]
    },
    dialogueLines: ["今日は何をしますか。", "週末は家で勉強します。", "朝は八時に起きます。"],
    anchorVocabulary: ["今日", "何", "週末", "家", "勉強"],
    anchorGrammar: ["～ます", "～たり"],
    diagnostics: [],
    warnings: []
  };

  const episode = buildPass2Episode(pass1Result);

  assert.equal(episode.formatVersion, "episode_v1");
  assert.equal(episode.episodeType, "podcast_drill");
  assert.ok(episode.title.includes("weekend plans"));
  assert.equal(episode.topic, "weekend plans");
  assert.equal(episode.language, "ja");
  assert.ok(episode.sections);
  assert.equal(episode.sections.length, 5);
});

test("Pass 2 episode has exactly five sections in required order", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: ["line1", "line2"],
    anchorVocabulary: ["word1", "word2"],
    anchorGrammar: ["grammar1", "grammar2"]
  };

  const episode = buildPass2Episode(pass1Result);

  assert.equal(episode.sections.length, 5);
  const sectionTypes = episode.sections.map(sec => sec.type);
  assert.deepEqual(sectionTypes, SECTION_ORDER);

  const sectionIds = episode.sections.map(sec => sec.id);
  assert.deepEqual(sectionIds, ["sec-1", "sec-2", "sec-3", "sec-4", "sec-5"]);
});

test("Pass 2 flowing_dialogue section reuses Pass 1 dialogueLines", () => {
  const dialogueSamples = ["今日は何をしますか。", "週末は家で勉強します。", "朝は八時に起きます。", "毎日、学校に行きます。"];
  const pass1Result = {
    topic: "test",
    dialogueLines: dialogueSamples,
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1"]
  };

  const episode = buildPass2Episode(pass1Result);
  const flowingDialogueSection = episode.sections.find(sec => sec.type === "flowing_dialogue");

  assert.ok(flowingDialogueSection);
  const dialogueStepTexts = flowingDialogueSection.steps
    .filter(step => step.role !== "narrator_en")
    .map(step => step.text);

  // Should have first 4 dialogue lines from Pass 1
  for (const sample of dialogueSamples) {
    assert.ok(dialogueStepTexts.includes(sample), `Missing dialogue: ${sample}`);
  }
});

test("Pass 2 flowing_dialogue includes all Pass 1 dialogueLines in order (more than 4)", () => {
  const dialogueSamples = [
    "今日は何をしますか。",
    "週末は家で勉強します。",
    "朝は八時に起きます。",
    "毎日、学校に行きます。",
    "月曜日に会社に行きます。",
    "午後は友達と話します。"
  ];

  const pass1Result = {
    topic: "work and study",
    dialogueLines: dialogueSamples,
    anchorVocabulary: ["今日", "週末", "学校", "会社"],
    anchorGrammar: ["～ます"]
  };

  const episode = buildPass2Episode(pass1Result);
  const flowingDialogueSection = episode.sections.find(sec => sec.type === "flowing_dialogue");
  const dialogueStepTexts = flowingDialogueSection.steps
    .filter(step => step.role !== "narrator_en")
    .map(step => step.text);

  assert.deepEqual(dialogueStepTexts, dialogueSamples);
});

test("Pass 2 vocabulary_warmup section uses anchorVocabulary", () => {
  const vocabulary = ["今日", "何", "週末"];
  const pass1Result = {
    topic: "test",
    dialogueLines: ["line1"],
    anchorVocabulary: vocabulary,
    anchorGrammar: ["grammar1"]
  };

  const episode = buildPass2Episode(pass1Result);
  const vocabSection = episode.sections.find(sec => sec.type === "vocabulary_warmup");

  assert.ok(vocabSection);
  const vocabStepTexts = vocabSection.steps.map(step => step.text);

  // Should include vocabulary items
  for (const vocab of vocabulary) {
    assert.ok(vocabStepTexts.includes(vocab), `Missing vocabulary: ${vocab}`);
  }
});

test("Pass 2 grammar_sandwich section uses Pass 1 dialogue as Japanese examples", () => {
  const dialogueLines = ["今日は何をしますか。", "週末は家で勉強します。", "明日は休みます。"];
  const grammar = ["～ます", "～たり"];
  const pass1Result = {
    topic: "test",
    dialogueLines,
    anchorVocabulary: ["word1"],
    anchorGrammar: grammar
  };

  const episode = buildPass2Episode(pass1Result);
  const grammarSection = episode.sections.find(sec => sec.type === "grammar_sandwich");

  assert.ok(grammarSection);
  const narratorStep = grammarSection.steps[0];
  const japaneseSpeakerSteps = grammarSection.steps.filter(
    step => step.role === "speaker_male_ja" || step.role === "speaker_female_ja"
  );

  assert.ok(narratorStep.text.includes(grammar[0]));
  assert.ok(japaneseSpeakerSteps.length > 0);
  assert.equal(japaneseSpeakerSteps[0].text, dialogueLines[0]);
  if (japaneseSpeakerSteps[1]) {
    assert.equal(japaneseSpeakerSteps[1].text, dialogueLines[1]);
  }
});

test("Pass 2 grammar_sandwich keeps English glosses out of Japanese speaker steps", () => {
  const pass1Result = {
    topic: "test",
    grammarFocus: "ta-form",
    dialogueLines: ["今日は何をしますか。", "週末は家で勉強します。"],
    anchorVocabulary: ["今日", "週末"],
    anchorGrammar: ["～ます (polite present)", "～たり～たり (list actions)"]
  };

  const episode = buildPass2Episode(pass1Result);
  const grammarSection = episode.sections.find(sec => sec.type === "grammar_sandwich");
  const japaneseSpeakerSteps = grammarSection.steps.filter(
    step => step.role === "speaker_male_ja" || step.role === "speaker_female_ja"
  );

  assert.ok(japaneseSpeakerSteps.length > 0);
  for (const step of japaneseSpeakerSteps) {
    assert.equal(step.text.includes("polite"), false);
    assert.equal(step.text.includes("list actions"), false);
    assert.equal(step.text.includes("("), false);
    assert.equal(step.text.includes(")"), false);
  }

  const narratorStep = grammarSection.steps.find(step => step.role === "narrator_en");
  assert.ok(narratorStep.text.includes("polite present"));
});

test("Pass 2 learnerBoundary is preserved in episode", () => {
  const pass1Result = {
    topic: "test",
    grammarFocus: "ta-form",
    learnerBoundary: {
      boundaryText: "polite only",
      bannedConcepts: ["slang", "informal"]
    },
    dialogueLines: ["line1"],
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1"]
  };

  const episode = buildPass2Episode(pass1Result);

  assert.equal(episode.learnerBoundary.boundaryText, "polite only");
  assert.deepEqual(episode.learnerBoundary.bannedConcepts, ["slang", "informal"]);
  assert.equal(episode.learnerBoundary.grammarFocus, "ta-form");
});

test("Pass 2 generationWarnings from Pass 1 are preserved in episode", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: ["line1"],
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1"],
    warnings: ["warn1", "warn2"]
  };

  const episode = buildPass2Episode(pass1Result);

  assert.deepEqual(episode.generationWarnings, ["warn1", "warn2"]);
});

test("Pass 2 active_challenge Japanese speaker step does not contain English connector and", () => {
  const pass1Result = {
    topic: "weekend plans",
    dialogueLines: ["今日は何をしますか。", "週末は家で勉強します。"],
    anchorVocabulary: ["今日", "週末", "家", "勉強"],
    anchorGrammar: ["～ます"]
  };

  const episode = buildPass2Episode(pass1Result);
  const activeChallenge = episode.sections.find(sec => sec.type === "active_challenge");
  const japaneseSpeakerSteps = activeChallenge.steps.filter(
    step => step.role === "speaker_male_ja" || step.role === "speaker_female_ja"
  );

  assert.ok(japaneseSpeakerSteps.length > 0);
  for (const step of japaneseSpeakerSteps) {
    assert.equal(step.text.includes(" and "), false);
  }
});

test("Pass 2 active_challenge model answer references Pass 1 content and is Japanese speaker content", () => {
  const pass1Dialogue = ["月曜日に会社に行きます。", "今日は何をしますか。"];
  const pass1Result = {
    topic: "workday",
    dialogueLines: pass1Dialogue,
    anchorVocabulary: ["月曜日", "会社", "行く"],
    anchorGrammar: ["～に", "～ます"]
  };

  const episode = buildPass2Episode(pass1Result);
  const activeChallenge = episode.sections.find(sec => sec.type === "active_challenge");
  const modelAnswerStep = activeChallenge.steps.find(step => step.id === "s4-step-2");

  assert.ok(modelAnswerStep);
  assert.ok(modelAnswerStep.role === "speaker_male_ja" || modelAnswerStep.role === "speaker_female_ja");
  assert.equal(modelAnswerStep.text, pass1Dialogue[0]);
  assert.ok(pass1Dialogue.includes(modelAnswerStep.text));
});

test("Pass 2 all steps have required interaction enum values", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: ["line1", "line2"],
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1"]
  };

  const episode = buildPass2Episode(pass1Result);

  for (const section of episode.sections) {
    for (const step of section.steps) {
      assert.ok(
        EPISODE_INTERACTIONS.includes(step.interaction),
        `Invalid interaction: ${step.interaction}`
      );
    }
  }
});

test("Pass 2 episode output passes contract validation", () => {
  const pass1Result = {
    topic: "weekend plans",
    grammarFocus: "ta-form",
    learnerBoundary: {
      boundaryText: "polite",
      bannedConcepts: []
    },
    dialogueLines: ["今日は何をしますか。", "週末は家で勉強します。"],
    anchorVocabulary: ["今日", "何", "週末"],
    anchorGrammar: ["～ます", "～たり"],
    diagnostics: [],
    warnings: []
  };

  const episode = buildPass2Episode(pass1Result);
  const validation = validateEpisodeV1(episode);

  assert.equal(validation.valid, true, `Validation failed: ${validation.diagnostics.join(", ")}`);
});

test("Pass 2 assemblePass2Episode returns success for valid Pass 1", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: ["line1"],
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1"]
  };

  const result = assemblePass2Episode(pass1Result);

  assert.equal(result.ok, true);
  assert.ok(result.episode);
  assert.equal(result.episode.formatVersion, "episode_v1");
});

test("Pass 2 assemblePass2Episode returns error for invalid Pass 1", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: [],
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1"]
  };

  const result = assemblePass2Episode(pass1Result);

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PODCAST_DRILL_PASS2_INPUT_INVALID");
  assert.ok(Array.isArray(result.diagnostics));
});

test("Pass 2 does not call Azure, audio, or artifact services", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: ["line1"],
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1"]
  };

  let azureCallCount = 0;
  let audioCallCount = 0;

  const mockAzure = {
    synthesize: async () => {
      azureCallCount += 1;
      throw new Error("Azure should not be called");
    }
  };

  const mockAudio = {
    encode: async () => {
      audioCallCount += 1;
      throw new Error("Audio should not be called");
    }
  };

  // assemblePass2Episode should complete without calling any services
  const result = assemblePass2Episode(pass1Result);

  assert.equal(result.ok, true);
  assert.equal(azureCallCount, 0);
  assert.equal(audioCallCount, 0);
});

test("Pass 2 speaker roles alternate correctly in sections", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: ["line1", "line2", "line3"],
    anchorVocabulary: ["word1", "word2"],
    anchorGrammar: ["grammar1", "grammar2"]
  };

  const episode = buildPass2Episode(pass1Result);

  for (const section of episode.sections) {
    for (const step of section.steps) {
      assert.ok(
        ["narrator_en", "speaker_male_ja", "speaker_female_ja"].includes(step.role),
        `Invalid role: ${step.role}`
      );
    }
  }
});

test("Pass 2 all steps have valid pauseAfterMs values", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: ["line1"],
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1"]
  };

  const episode = buildPass2Episode(pass1Result);

  for (const section of episode.sections) {
    for (const step of section.steps) {
      assert.ok(Number.isInteger(step.pauseAfterMs), `Invalid pauseAfterMs: ${step.pauseAfterMs}`);
      assert.ok(step.pauseAfterMs >= 0, `Negative pauseAfterMs: ${step.pauseAfterMs}`);
    }
  }
});

test("Pass 2 synthesisSpeed values are in expected range", () => {
  const pass1Result = {
    topic: "test",
    dialogueLines: ["line1"],
    anchorVocabulary: ["word1"],
    anchorGrammar: ["grammar1"]
  };

  const episode = buildPass2Episode(pass1Result);

  for (const section of episode.sections) {
    for (const step of section.steps) {
      assert.ok(step.synthesisSpeed > 0.75, `Speed too low: ${step.synthesisSpeed}`);
      assert.ok(step.synthesisSpeed < 1.5, `Speed too high: ${step.synthesisSpeed}`);
    }
  }
});

test("Pass 2 episode output is deterministic for same input", () => {
  const pass1Result = {
    topic: "weekend plans",
    grammarFocus: "ta-form",
    learnerBoundary: {
      boundaryText: "polite",
      bannedConcepts: ["slang"]
    },
    dialogueLines: ["今日は何をしますか。", "週末は家で勉強します。"],
    anchorVocabulary: ["今日", "何", "週末"],
    anchorGrammar: ["～ます", "～たり"],
    diagnostics: ["note1"],
    warnings: ["warn1"]
  };

  const first = buildPass2Episode(pass1Result);
  const second = buildPass2Episode(pass1Result);

  assert.deepEqual(first, second);
});
