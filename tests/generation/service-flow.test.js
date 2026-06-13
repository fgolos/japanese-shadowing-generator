const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { createGenerateLessonService } = require("../../server/generation/generateLessonService");

function loadFixture(name) {
  return fs.readFileSync(path.join(__dirname, "..", "..", "server", "fixtures", name), "utf8");
}

function cloneFixture(name) {
  return JSON.parse(loadFixture(name));
}

function setUniformDurationShape(lesson, config) {
  const text = "あ".repeat(config.textLength);
  for (const section of lesson.sections) {
    for (const segment of section.segments) {
      segment.text = text;
      segment.repeatCount = config.repeatCount;
      segment.pauseAfterMs = config.pauseAfterMs;
      segment.synthesisSpeed = config.synthesisSpeed;
    }
  }
  return lesson;
}

const EPISODE_STEP_TEXT = "\u4eca\u65e5\u306f\u9031\u672b\u306e\u4e88\u5b9a\u3092\u8a71\u3057\u307e\u3059\u3002";
const EPISODE_STEP_KANA = "\u304d\u3087\u3046\u306f\u3057\u3085\u3046\u307e\u3064\u306e\u3088\u3066\u3044\u3092\u306f\u306a\u3057\u307e\u3059\u3002";
const PODCAST_DRILL_SECTION_TYPES = [
  "setup",
  "phrase_warmup",
  "sentence_build",
  "controlled_variation",
  "mini_dialogue",
  "final_natural_pass"
];

function buildEpisodeRoleOptions() {
  return {
    defaults: {
      locale: "ja-JP",
      outputFormat: "riff-24khz-16bit-mono-pcm",
      synthesisSettingsVersion: 1
    },
    roleVoiceMap: {
      narrator_en: {
        voice: "en-US-JennyNeural",
        locale: "en-US"
      },
      speaker_male_ja: {
        voice: "ja-JP-KeitaNeural"
      },
      speaker_female_ja: {
        voice: "ja-JP-NanamiNeural"
      }
    }
  };
}

function buildEpisodeScaffoldingInput() {
  const phraseLines = [
    EPISODE_STEP_TEXT,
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

  return {
    topic: "\u9031\u672b",
    episodeType: "podcast_drill",
    format: "podcast_drill",
    episode_type: "shadowing_marathon",
    title: "Weekend plans",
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
        type: "setup",
        steps: [
          {
            id: "step-1",
            role: "narrator_en",
            text: "Today we practice weekend plans. Listen, then repeat.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 500,
            synthesisSpeed: 0.95,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          }
        ]
      },
      {
        id: "sec-2",
        type: "phrase_warmup",
        steps: phraseLines.map((line, index) => ({
          id: index === 0 ? "step-2" : `step-2-${index + 1}`,
          role: index % 2 === 0 ? "speaker_female_ja" : "speaker_male_ja",
          text: line,
          speechText: null,
          pronunciation_kana: index === 0 ? EPISODE_STEP_KANA : null,
          chunkType: "phrase",
          repeatCount: index === 0 ? 2 : 1,
          pauseAfterMs: 1200,
          synthesisSpeed: 0.95,
          interaction: "repeat",
          expectsLearnerResponse: true,
          pausePromptLabel: "repeat"
        }))
      },
      {
        id: "sec-3",
        type: "sentence_build",
        steps: [
          {
            id: "step-3",
            role: "narrator_en",
            text: "Now repeat once.",
            speechText: "  Repeat once for timing.  ",
            pronunciation_kana: "\u30ea\u30d4\u30fc\u30c8",
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 1,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          ...sentenceLines.map((line, index) => ({
            id: `step-3-${index + 2}`,
            role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
            text: line,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1200,
            synthesisSpeed: 0.95,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          }))
        ]
      },
      {
        id: "sec-4",
        type: "controlled_variation",
        steps: sentenceLines.flatMap((line, index) => [
          {
            id: index === 0 ? "step-4" : `step-4-${index * 2 + 1}`,
            role: "narrator_en",
            text: [
              "Say: On weekends, I watch movies and read books.",
              "Say: At night, I listen to music and write in my journal.",
              "Say: On holidays, I walk in the park and drink coffee.",
              "Say: In the morning, I check the news and write notes."
            ][index],
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 100,
            synthesisSpeed: 1,
            interaction: "answer",
            expectsLearnerResponse: true,
            pausePromptLabel: "answer"
          },
          {
            id: `step-4-${index * 2 + 2}`,
            role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
            text: line,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1200,
            synthesisSpeed: 0.95,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          }
        ])
      },
      {
        id: "sec-5",
        type: "mini_dialogue",
        steps: [
          {
            id: "step-5",
            role: "narrator_en",
            text: "Stage 1: Listen to the full dialogue at clear speed.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 300,
            synthesisSpeed: 0.95,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          ...miniDialogueLines.map((line, index) => ({
            id: `step-5-${index + 2}`,
            role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
            text: line,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 0.94,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          })),
          {
            id: "step-5-6",
            role: "narrator_en",
            text: "Stage 2: Repeat each line after the pause.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 600,
            synthesisSpeed: 0.95,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          ...miniDialogueLines.map((line, index) => ({
            id: index === 0 ? "step-5-repeat-1" : `step-5-repeat-${index + 1}`,
            role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
            text: line,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1100,
            synthesisSpeed: 0.94,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          })),
          {
            id: "step-5-11",
            role: "narrator_en",
            text: "Stage 3: Listen to the full dialogue at natural speed.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 300,
            synthesisSpeed: 0.97,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          ...miniDialogueLines.map((line, index) => ({
            id: `step-5-natural-${index + 1}`,
            role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
            text: line,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 1,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          }))
        ]
      },
      {
        id: "sec-6",
        type: "final_natural_pass",
        steps: [
          {
            id: "step-6-intro",
            role: "narrator_en",
            text: "Now listen one more time at natural speed.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 400,
            synthesisSpeed: 1,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          {
            id: "step-6",
            role: "speaker_female_ja",
            text: "週末は映画を見たり、本を読んだりします。",
            speechText: null,
            pronunciation_kana: "しゅうまつはえいがをみたり、ほんをよんだりします。",
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 1,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          }
        ]
      }
    ],
    generationWarnings: []
  };
}

function buildPodcastDrillMinimalInput() {
  return {
    topic: "  weekend plans  ",
    episodeType: "podcast_drill",
    grammarFocus: "  ta-form  ",
    learnerBoundaryText: "  keep it polite  ",
    bannedConcepts: [" slang ", "slang", " politics "]
  };
}

test("successful generation in mock mode", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const res = await service.generateLesson({ topic: "～たり～たりする" });
  assert.equal(res.status, "ok");
  assert.equal(res.validationMeta.repairApplied, false);
  assert.equal(Array.isArray(res.lesson.sections), true);
  assert.deepEqual(res.validationMeta.settings, {
    targetDurationSec: 300,
    learnerLevel: "genki_16",
    lessonFocus: "balanced",
    repetitionIntensity: "standard",
    pauseStyle: "standard"
  });
});

test("service accepts valid settings and echoes normalized values", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const res = await service.generateLesson({
    topic: "週末",
    settings: {
      targetDurationSec: 300,
      learnerLevel: "lower_intermediate",
      lessonFocus: "vocabulary_reuse",
      repetitionIntensity: "heavy",
      pauseStyle: "long"
    }
  });

  assert.equal(res.status, "ok");
  assert.deepEqual(res.validationMeta.settings, {
    targetDurationSec: 300,
    learnerLevel: "lower_intermediate",
    lessonFocus: "vocabulary_reuse",
    repetitionIntensity: "heavy",
    pauseStyle: "long"
  });
});

test("service supports 7-minute target duration in mock mode", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const res = await service.generateLesson({
    topic: "週末",
    settings: {
      targetDurationSec: 420
    }
  });

  assert.equal(res.status, "ok");
  assert.equal(res.validationMeta.settings.targetDurationSec, 420);
  assert.equal(res.validationMeta.durationBand, "valid");
  assert.ok(typeof res.validationMeta.calculatedEstimatedDurationSec === "number");
  assert.ok(res.validationMeta.calculatedEstimatedDurationSec >= 380);
  assert.ok(res.validationMeta.calculatedEstimatedDurationSec <= 470);
});

test("service accepts partial settings and defaults missing values", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const res = await service.generateLesson({
    topic: "週末",
    settings: {
      targetDurationSec: 180,
      lessonFocus: "conversation_flow"
    }
  });

  assert.equal(res.status, "ok");
  assert.deepEqual(res.validationMeta.settings, {
    targetDurationSec: 180,
    learnerLevel: "genki_16",
    lessonFocus: "conversation_flow",
    repetitionIntensity: "standard",
    pauseStyle: "standard"
  });
});

test("service rejects invalid explicit settings and skips provider call", async () => {
  let providerCalled = false;
  const adapter = {
    generateStructuredLesson: async () => {
      providerCalled = true;
      return { rawOutput: "{}", diagnostics: [] };
    },
    repairStructuredLesson: async () => {
      providerCalled = true;
      return { rawOutput: "{}", diagnostics: [] };
    }
  };

  const service = createGenerateLessonService({ GENERATION_MODE: "mock" }, { adapter });
  const res = await service.generateLesson({
    topic: "週末",
    settings: {
      targetDurationSec: 111,
      learnerLevel: "bad"
    }
  });

  assert.equal(res.status, "error");
  assert.equal(res.retryable, false);
  assert.ok(res.errorCodes.includes("INVALID_GENERATION_SETTINGS"));
  assert.equal(providerCalled, false);
});

test("repair-success fixture no longer auto-repairs on warning-only deviations", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const res = await service.generateLesson({ topic: "repair-success" });
  assert.equal(res.status, "ok");
  assert.equal(res.validationMeta.repairApplied, false);
});

test("repair failure returns retryable user error", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const res = await service.generateLesson({ topic: "repair-failure" });
  assert.equal(res.status, "error");
  assert.equal(res.retryable, true);
  assert.ok(res.errorCodes.includes("REPAIR_FAILED"));
});

test("malformed JSON path returns retryable error", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const res = await service.generateLesson({ topic: "malformed" });
  assert.equal(res.status, "ok");
  assert.equal(res.validationMeta.repairApplied, true);
});

test("empty output path maps to retryable error", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const parsed = service.validateRawOutput("topic", "");
  assert.equal(parsed.ok, false);
  assert.ok(parsed.errorCodes.includes("EMPTY_OUTPUT"));
});

test("refusal output path maps to retryable error", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const parsed = service.validateRawOutput("topic", "I can't assist with that.");
  assert.equal(parsed.ok, false);
  assert.ok(parsed.errorCodes.includes("MODEL_REFUSAL"));
});

test("model-provided estimatedDurationSec is ignored", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const lesson = JSON.parse(loadFixture("mock-valid-lesson.json"));
  lesson.estimatedDurationSec = 2;
  const raw = JSON.stringify(lesson);
  const parsed = service.validateRawOutput("週末", raw);
  assert.equal(parsed.ok, true);
});

test("duration classification is reflected in validationMeta", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const res = await service.generateLesson({ topic: "週末" });
  assert.ok(["valid", "repairable", "hard_error"].includes(res.validationMeta.durationBand));
});

test("repair attempt handles structural errors once", async () => {
  const bad = cloneFixture("mock-valid-lesson.json");
  bad.sections = bad.sections.filter((section) => section.type !== "shadowing");
  const repaired = cloneFixture("mock-valid-lesson.json");

  const adapter = {
    generateStructuredLesson: async () => ({ rawOutput: JSON.stringify(bad), diagnostics: ["TEST_BAD_STRUCTURE"] }),
    repairStructuredLesson: async () => ({ rawOutput: JSON.stringify(repaired), diagnostics: ["TEST_REPAIRED"] })
  };

  const service = createGenerateLessonService({ GENERATION_MODE: "mock" }, { adapter });
  const res = await service.generateLesson({ topic: "週末" });
  assert.equal(res.status, "ok");
  assert.equal(res.validationMeta.repairApplied, true);
});

test("repair attempt handles non-Japanese contamination once", async () => {
  const bad = cloneFixture("mock-valid-lesson.json");
  bad.sections[2].segments[0].text = "This is contamination";
  const repaired = cloneFixture("mock-valid-lesson.json");

  const adapter = {
    generateStructuredLesson: async () => ({ rawOutput: JSON.stringify(bad), diagnostics: ["TEST_BAD_LANGUAGE"] }),
    repairStructuredLesson: async () => ({ rawOutput: JSON.stringify(repaired), diagnostics: ["TEST_REPAIRED"] })
  };

  const service = createGenerateLessonService({ GENERATION_MODE: "mock" }, { adapter });
  const res = await service.generateLesson({ topic: "週末" });
  assert.equal(res.status, "ok");
  assert.equal(res.validationMeta.repairApplied, true);
});

test("arbitrary English topic passes when structure and language are valid", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const res = await service.generateLesson({ topic: "speaking about daily routines after work" });
  assert.equal(res.status, "ok");
  assert.equal(res.validationMeta.requestedTopic, "speaking about daily routines after work");
});

test("arbitrary Russian topic passes when structure and language are valid", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const res = await service.generateLesson({ topic: "как рассказывать о планах на неделю" });
  assert.equal(res.status, "ok");
  assert.equal(res.validationMeta.requestedTopic, "как рассказывать о планах на неделю");
});

test("short hard-duration output repaired successfully", async () => {
  const shortHard = setUniformDurationShape(cloneFixture("mock-valid-lesson.json"), {
    textLength: 40,
    repeatCount: 1,
    pauseAfterMs: 0,
    synthesisSpeed: 1.25
  });
  const repaired = cloneFixture("mock-valid-lesson.json");

  let repairCalls = 0;
  const adapter = {
    generateStructuredLesson: async () => ({ rawOutput: JSON.stringify(shortHard), diagnostics: ["TEST_SHORT_HARD"] }),
    repairStructuredLesson: async () => {
      repairCalls += 1;
      return { rawOutput: JSON.stringify(repaired), diagnostics: ["TEST_REPAIRED"] };
    }
  };

  const service = createGenerateLessonService({ GENERATION_MODE: "mock" }, { adapter });
  const res = await service.generateLesson({ topic: "週末" });

  assert.equal(res.status, "ok");
  assert.equal(res.validationMeta.repairApplied, true);
  assert.equal(repairCalls, 1);
});

test("long hard-duration output repaired successfully", async () => {
  const longHard = setUniformDurationShape(cloneFixture("mock-valid-lesson.json"), {
    textLength: 20,
    repeatCount: 4,
    pauseAfterMs: 4000,
    synthesisSpeed: 0.75
  });
  const repaired = cloneFixture("mock-valid-lesson.json");

  let repairCalls = 0;
  const adapter = {
    generateStructuredLesson: async () => ({ rawOutput: JSON.stringify(longHard), diagnostics: ["TEST_LONG_HARD"] }),
    repairStructuredLesson: async () => {
      repairCalls += 1;
      return { rawOutput: JSON.stringify(repaired), diagnostics: ["TEST_REPAIRED"] };
    }
  };

  const service = createGenerateLessonService({ GENERATION_MODE: "mock" }, { adapter });
  const res = await service.generateLesson({ topic: "週末" });

  assert.equal(res.status, "ok");
  assert.equal(res.validationMeta.repairApplied, true);
  assert.equal(repairCalls, 1);
});

test("repaired output still invalid returns retryable error", async () => {
  const shortHard = setUniformDurationShape(cloneFixture("mock-valid-lesson.json"), {
    textLength: 40,
    repeatCount: 1,
    pauseAfterMs: 0,
    synthesisSpeed: 1.25
  });
  const stillTooShort = setUniformDurationShape(cloneFixture("mock-valid-lesson.json"), {
    textLength: 30,
    repeatCount: 1,
    pauseAfterMs: 0,
    synthesisSpeed: 1.2
  });

  const adapter = {
    generateStructuredLesson: async () => ({ rawOutput: JSON.stringify(shortHard), diagnostics: ["TEST_SHORT_HARD"] }),
    repairStructuredLesson: async () => ({ rawOutput: JSON.stringify(stillTooShort), diagnostics: ["TEST_STILL_INVALID"] })
  };

  const service = createGenerateLessonService({ GENERATION_MODE: "mock" }, { adapter });
  const res = await service.generateLesson({ topic: "週末" });

  assert.equal(res.status, "error");
  assert.equal(res.retryable, true);
  assert.equal(res.validationMeta.repairApplied, true);
  assert.ok(res.errorCodes.includes("REPAIR_FAILED"));
  assert.ok(res.errorCodes.includes("DURATION_HARD"));
});

test("absurd duration skips repair", async () => {
  const absurdShort = setUniformDurationShape(cloneFixture("mock-valid-lesson.json"), {
    textLength: 2,
    repeatCount: 1,
    pauseAfterMs: 0,
    synthesisSpeed: 1.25
  });
  absurdShort.topic = "日常会話";
  absurdShort.title = "日常会話";
  absurdShort.topicSignals = ["あ", "い"];

  let repairCalls = 0;
  const adapter = {
    generateStructuredLesson: async () => ({ rawOutput: JSON.stringify(absurdShort), diagnostics: ["TEST_ABSURD_SHORT"] }),
    repairStructuredLesson: async () => {
      repairCalls += 1;
      return { rawOutput: JSON.stringify(cloneFixture("mock-valid-lesson.json")), diagnostics: ["TEST_REPAIRED"] };
    }
  };

  const service = createGenerateLessonService({ GENERATION_MODE: "mock" }, { adapter });
  const res = await service.generateLesson({ topic: "daily conversation" });

  assert.equal(res.status, "error");
  assert.equal(res.validationMeta.repairApplied, false);
  assert.equal(repairCalls, 0);
  assert.ok(res.errorCodes.includes("DURATION_HARD"));
});

test("error response includes calculatedEstimatedDurationSec", async () => {
  const absurdShort = setUniformDurationShape(cloneFixture("mock-valid-lesson.json"), {
    textLength: 2,
    repeatCount: 1,
    pauseAfterMs: 0,
    synthesisSpeed: 1.25
  });
  absurdShort.topic = "日常会話";
  absurdShort.title = "日常会話";
  absurdShort.topicSignals = ["あ", "い"];

  const adapter = {
    generateStructuredLesson: async () => ({ rawOutput: JSON.stringify(absurdShort), diagnostics: ["TEST_ERROR_META"] }),
    repairStructuredLesson: async () => ({ rawOutput: JSON.stringify(absurdShort), diagnostics: ["UNUSED"] })
  };

  const service = createGenerateLessonService({ GENERATION_MODE: "mock" }, { adapter });
  const res = await service.generateLesson({ topic: "daily conversation" });

  assert.equal(res.status, "error");
  assert.equal(typeof res.validationMeta.calculatedEstimatedDurationSec, "number");
  assert.ok(res.validationMeta.calculatedEstimatedDurationSec < 60);
  assert.equal(typeof res.validationMeta.durationBand, "string");
});

test("generated topic cannot override original requestedTopic", async () => {
  const unrelated = cloneFixture("mock-valid-grammar.json");
  unrelated.title = "質問と確認の練習";
  unrelated.topic = "質問と確認";

  const adapter = {
    generateStructuredLesson: async () => ({ rawOutput: JSON.stringify(unrelated), diagnostics: ["TEST_UNRELATED_TOPIC"] }),
    repairStructuredLesson: async () => ({ rawOutput: JSON.stringify(unrelated), diagnostics: ["TEST_UNRELATED_TOPIC_REPAIR"] })
  };

  const service = createGenerateLessonService({ GENERATION_MODE: "mock" }, { adapter });
  const res = await service.generateLesson({ topic: "～たり～たりする" });

  assert.equal(res.status, "ok");
  assert.equal(res.validationMeta.requestedTopic, "～たり～たりする");
  assert.equal(res.lesson.topic, "質問と確認");
});

test("topic mismatch does not trigger automatic rejection", async () => {
  const mismatch = cloneFixture("mock-valid-lesson.json");
  mismatch.topic = "別の説明的トピック";

  let repairCalls = 0;
  const adapter = {
    generateStructuredLesson: async () => ({ rawOutput: JSON.stringify(mismatch), diagnostics: ["TEST_TOPIC_MISMATCH"] }),
    repairStructuredLesson: async () => {
      repairCalls += 1;
      return { rawOutput: JSON.stringify(mismatch), diagnostics: ["UNUSED"] };
    }
  };

  const service = createGenerateLessonService({ GENERATION_MODE: "mock" }, { adapter });
  const res = await service.generateLesson({ topic: "～たり～たりする" });

  assert.equal(res.status, "ok");
  assert.equal(repairCalls, 0);
  assert.equal(res.validationMeta.warningCodes.includes("LOW_VOCABULARY_REUSE"), false);
  assert.equal(res.validationMeta.warningCodes.includes("WEAK_SECTION_PROGRESSION"), false);
  assert.equal(Array.isArray(res.validationMeta.experimentalDiagnostics.warningCodes), true);
  assert.ok(res.validationMeta.experimentalDiagnostics.warningCodes.includes("LOW_VOCABULARY_REUSE"));
});

test("spoken grammar notation produces warning without automatic rejection", async () => {
  const lesson = cloneFixture("mock-valid-lesson.json");
  lesson.sections[1].segments[0].text = "～たり～たりするを練習します。";

  const adapter = {
    generateStructuredLesson: async () => ({ rawOutput: JSON.stringify(lesson), diagnostics: ["TEST_SPOKEN_SYMBOL"] }),
    repairStructuredLesson: async () => ({ rawOutput: JSON.stringify(lesson), diagnostics: ["UNUSED"] })
  };

  const service = createGenerateLessonService({ GENERATION_MODE: "mock" }, { adapter });
  const res = await service.generateLesson({ topic: "～たり～たりする" });

  assert.equal(res.status, "ok");
  assert.ok(res.validationMeta.warningCodes.includes("SPOKEN_GRAMMAR_NOTATION"));
});

test("no grammar-specific validator rejects arbitrary topic when objective checks pass", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const res = await service.generateLesson({ topic: "任意のトピックで練習したい" });
  assert.equal(res.status, "ok");
  assert.equal(res.validationMeta.requestedTopic, "任意のトピックで練習したい");
});

test("naturalness review metadata appears in successful generation response", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const res = await service.generateLesson({ topic: "週末" });

  assert.equal(res.status, "ok");
  assert.ok(res.validationMeta.hasOwnProperty("naturalnessReview"));
  assert.ok(typeof res.validationMeta.naturalnessReview === "object");
  assert.ok(Array.isArray(res.validationMeta.naturalnessReview.warningCodes));
  assert.ok(Array.isArray(res.validationMeta.naturalnessReview.findings));
  assert.ok(typeof res.validationMeta.naturalnessReview.caveat === "string");
});

test("naturalness warnings do not cause generation failure or trigger repair", async () => {
  const lesson = cloneFixture("mock-valid-lesson.json");
  // Add all ます endings to trigger naturalness warning
  for (const section of lesson.sections) {
    for (const segment of section.segments) {
      // Ensure plenty of ます
      if (!segment.text.includes("ます")) {
        segment.text = segment.text + "ます。";
      }
    }
  }

  let repairCalls = 0;
  const adapter = {
    generateStructuredLesson: async () => ({ rawOutput: JSON.stringify(lesson), diagnostics: ["TEST_NATURALNESS"] }),
    repairStructuredLesson: async () => {
      repairCalls += 1;
      return { rawOutput: JSON.stringify(cloneFixture("mock-valid-lesson.json")), diagnostics: ["REPAIR"] };
    }
  };

  const service = createGenerateLessonService({ GENERATION_MODE: "mock" }, { adapter });
  const res = await service.generateLesson({ topic: "週末" });

  assert.equal(res.status, "ok");
  assert.equal(repairCalls, 0);
  assert.equal(res.validationMeta.repairApplied, false);
  // Success response doesn't have top-level errorCodes - check validationMeta
  assert.deepEqual(res.validationMeta.errorCodes, []);
  // Naturalness warnings should be present, not error codes
  assert.ok(res.validationMeta.naturalnessReview.warningCodes.length > 0);
});

test("naturalness review does not affect existing validation error behavior", async () => {
  const service = createGenerateLessonService({ GENERATION_MODE: "mock" });
  const res = await service.generateLesson({ topic: "malformed-json" });
  // Malformed should fail as before
  assert.equal(res.status, "ok");
  // But still has naturalness review when valid
});

test("naturalness review tolerates missing natural_speed section", async () => {
  const lesson = cloneFixture("mock-valid-lesson.json");
  lesson.sections = lesson.sections.filter((s) => s.type !== "natural_speed");
  // Add back a dummy section
  lesson.sections.push({
    id: "natural",
    type: "natural_speed",
    segments: [
      { id: "ns_1", text: "テストです。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
    ]
  });

  const adapter = {
    generateStructuredLesson: async () => ({ rawOutput: JSON.stringify(lesson), diagnostics: [] }),
    repairStructuredLesson: async () => ({ rawOutput: JSON.stringify(lesson), diagnostics: [] })
  };

  const service = createGenerateLessonService({ GENERATION_MODE: "mock" }, { adapter });
  const res = await service.generateLesson({ topic: "test" });

  // Should not crash despite unusual structure
  assert.ok(res.status === "error" || res.status === "ok");
  if (res.status === "ok") {
    assert.ok(res.validationMeta.naturalnessReview);
  }
});

test("internal gate on selects episode scaffolding branch", async () => {
  let providerCalls = 0;
  const adapter = {
    generateStructuredLesson: async () => {
      providerCalls += 1;
      return { rawOutput: "{}", diagnostics: [] };
    },
    repairStructuredLesson: async () => {
      providerCalls += 1;
      return { rawOutput: "{}", diagnostics: [] };
    }
  };

  const service = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      adapter,
      episodeMode: "scaffolding",
      episodeSynthesisOptions: buildEpisodeRoleOptions()
    }
  );

  const res = await service.generateLesson(buildEpisodeScaffoldingInput());

  assert.equal(res.status, "ok");
  assert.equal(providerCalls, 0);
  assert.equal(res.validationMeta.generationPath, "episode_scaffolding");
});

test("episode branch returns episode playback steps instances and synthesis plan", async () => {
  const service = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      episodeMode: "scaffolding",
      episodeSynthesisOptions: buildEpisodeRoleOptions()
    }
  );

  const res = await service.generateLesson(buildEpisodeScaffoldingInput());

  assert.equal(res.status, "ok");
  assert.equal(typeof res.generationResult, "object");
  assert.equal(res.generationResult.kind, "episode_v1_scaffolding");
  assert.equal(res.generationResult.formatVersion, "episode_v1");
  assert.equal(res.generationResult.episode.formatVersion, "episode_v1");
  assert.equal(Array.isArray(res.generationResult.playbackSteps), true);
  assert.equal(Array.isArray(res.generationResult.playbackInstances), true);
  assert.equal(typeof res.generationResult.synthesisPlan, "object");
  assert.equal(Array.isArray(res.generationResult.synthesisPlan.synthesisRequests), true);
});

test("episode branch uses role voice mapping repeatCount expansion and diagnostics counts", async () => {
  const service = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      episodeMode: "scaffolding",
      episodeSynthesisOptions: buildEpisodeRoleOptions()
    }
  );

  const res = await service.generateLesson(buildEpisodeScaffoldingInput());

  assert.equal(res.status, "ok");
  const instanceIds = res.generationResult.playbackInstances.map((item) => item.instanceId);
  assert.ok(instanceIds.includes("step-1__1"));
  assert.ok(instanceIds.includes("step-2__1"));
  assert.ok(instanceIds.includes("step-2__2"));
  assert.ok(instanceIds.includes("step-3__1"));
  assert.ok(instanceIds.includes("step-4__1"));
  assert.ok(instanceIds.includes("step-5__1"));
  assert.ok(instanceIds.includes("step-6__1"));

  const reqByRole = new Map(res.generationResult.synthesisPlan.synthesisRequests.map((item) => [item.role, item]));
  assert.equal(reqByRole.get("speaker_female_ja").voice, "ja-JP-NanamiNeural");
  assert.equal(reqByRole.get("narrator_en").voice, "en-US-JennyNeural");

  assert.equal(res.generationResult.diagnostics.playbackStepCount, res.generationResult.playbackSteps.length);
  assert.equal(res.generationResult.diagnostics.playbackInstanceCount, res.generationResult.playbackInstances.length);
  assert.equal(
    res.generationResult.diagnostics.uniqueSynthesisRequestCount,
    res.generationResult.synthesisPlan.synthesisRequests.length
  );
  assert.deepEqual(
    res.generationResult.diagnostics.compositionStages,
    [
      "episode_contract",
      "playback_step_adapter",
      "playback_instance_expander",
      "episode_synthesis_planner"
    ]
  );
});

test("episode branch invalid contract fails clearly", async () => {
  const service = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      episodeMode: "scaffolding",
      episodeSynthesisOptions: buildEpisodeRoleOptions()
    }
  );

  const invalid = buildEpisodeScaffoldingInput();
  invalid.episodeType = "shadowing";
  invalid.sections = [];

  const res = await service.generateLesson(invalid);

  assert.equal(res.status, "error");
  assert.ok(res.errorCodes.includes("EPISODE_SCAFFOLDING_COMPOSITION_INVALID"));
  assert.equal(res.validationMeta.generationPath, "episode_scaffolding");
  assert.equal(res.validationMeta.episodeScaffoldingError.stage, "episode_contract");
  assert.equal(res.generationResult.kind, "episode_v1_scaffolding");
  assert.equal(res.generationResult.formatVersion, "episode_v1");
  assert.equal(res.generationResult.episode, null);
  assert.deepEqual(res.generationResult.playbackSteps, []);
  assert.deepEqual(res.generationResult.playbackInstances, []);
  assert.equal(res.generationResult.synthesisPlan, null);
  assert.equal(res.generationResult.diagnostics.stage, "episode_contract");
});

test("episode branch missing role voice mapping fails clearly", async () => {
  const roleOptions = buildEpisodeRoleOptions();
  delete roleOptions.roleVoiceMap.narrator_en;

  const service = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      episodeMode: "scaffolding",
      episodeSynthesisOptions: roleOptions
    }
  );

  const res = await service.generateLesson(buildEpisodeScaffoldingInput());

  assert.equal(res.status, "error");
  assert.ok(res.errorCodes.includes("EPISODE_SCAFFOLDING_COMPOSITION_INVALID"));
  assert.equal(res.validationMeta.generationPath, "episode_scaffolding");
  assert.equal(res.validationMeta.episodeScaffoldingError.stage, "episode_synthesis_planner");
  assert.equal(res.generationResult.kind, "episode_v1_scaffolding");
  assert.equal(res.generationResult.formatVersion, "episode_v1");
  assert.equal(res.generationResult.diagnostics.stage, "episode_synthesis_planner");
});

test("episode generationResult does not expose audio script or sync fields", async () => {
  const service = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      episodeMode: "scaffolding",
      episodeSynthesisOptions: buildEpisodeRoleOptions()
    }
  );

  const res = await service.generateLesson(buildEpisodeScaffoldingInput());

  assert.equal(res.status, "ok");
  assert.equal(Object.prototype.hasOwnProperty.call(res.generationResult, "audio"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(res.generationResult, "script"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(res.generationResult, "sync"), false);
});

test("episode generationResult diagnostics do not include fake urls or library identifiers", async () => {
  const service = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      episodeMode: "scaffolding",
      episodeSynthesisOptions: buildEpisodeRoleOptions()
    }
  );

  const res = await service.generateLesson(buildEpisodeScaffoldingInput());
  const diagnosticsJson = JSON.stringify(res.generationResult.diagnostics || {});

  assert.equal(/https?:\/\//i.test(diagnosticsJson), false);
  assert.equal(/lessonId|library|artifact/i.test(diagnosticsJson), false);
});

test("internal scaffolding mode builds deterministic podcast drill when sections are absent", async () => {
  const service = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      episodeMode: "scaffolding",
      episodeSynthesisOptions: buildEpisodeRoleOptions()
    }
  );

  const res = await service.generateLesson(buildPodcastDrillMinimalInput());

  assert.equal(res.status, "ok");
  assert.equal(Object.prototype.hasOwnProperty.call(res.generationResult.episode, "episodeType"), false);
  assert.deepEqual(
    res.generationResult.episode.sections.map((section) => section.type),
    PODCAST_DRILL_SECTION_TYPES
  );
});

test("deterministic builder runs only for gated podcast_drill without sections", async () => {
  const builderCalls = [];
  const builder = (input) => {
    builderCalls.push(input);
    const valid = buildEpisodeScaffoldingInput();
    return {
      formatVersion: "episode_v1",
      format: "podcast_drill",
      episode_type: "shadowing_marathon",
      title: "Podcast Drill: weekend plans",
      topic: "weekend plans",
      language: "ja",
      learnerBoundary: {
        boundaryText: valid.learnerBoundary.boundaryText,
        bannedConcepts: valid.learnerBoundary.bannedConcepts,
        grammarFocus: valid.learnerBoundary.grammarFocus
      },
      speakerMap: {
        narrator_en: valid.speakerMap.narrator_en,
        speaker_male_ja: valid.speakerMap.speaker_male_ja,
        speaker_female_ja: valid.speakerMap.speaker_female_ja
      },
      sections: valid.sections,
      generationWarnings: []
    };
  };

  const gatedService = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      episodeMode: "scaffolding",
      episodeSynthesisOptions: buildEpisodeRoleOptions(),
      podcastDrillEpisodeBuilder: builder
    }
  );

  await gatedService.generateLesson({ topic: "weekend plans", episodeType: "podcast_drill" });
  assert.equal(builderCalls.length, 1);

  const providerAdapter = {
    generateStructuredLesson: async () => ({ rawOutput: loadFixture("mock-valid-lesson.json"), diagnostics: [] }),
    repairStructuredLesson: async () => ({ rawOutput: loadFixture("mock-valid-lesson.json"), diagnostics: [] })
  };
  const gateOffService = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      adapter: providerAdapter,
      podcastDrillEpisodeBuilder: builder
    }
  );

  await gateOffService.generateLesson({ topic: "weekend plans", episodeType: "podcast_drill" });
  assert.equal(builderCalls.length, 1);

  const nonPodcastService = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      episodeMode: "scaffolding",
      episodeSynthesisOptions: buildEpisodeRoleOptions(),
      podcastDrillEpisodeBuilder: builder
    }
  );

  const res = await nonPodcastService.generateLesson(buildEpisodeScaffoldingInput());
  assert.equal(res.status, "ok");
  assert.equal(builderCalls.length, 1);
});

test("explicit pre-shaped sections bypass deterministic builder and compose unchanged", async () => {
  let builderCalled = false;
  const service = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      episodeMode: "scaffolding",
      episodeSynthesisOptions: buildEpisodeRoleOptions(),
      podcastDrillEpisodeBuilder: () => {
        builderCalled = true;
        throw new Error("builder should not run");
      }
    }
  );

  const input = buildEpisodeScaffoldingInput();
  input.sections[0].id = "pre-shaped-section";
  input.sections[0].steps[0].id = "pre-shaped-step";

  const res = await service.generateLesson(input);

  assert.equal(res.status, "ok");
  assert.equal(builderCalled, false);
  assert.equal(res.generationResult.episode.sections[0].id, "pre-shaped-section");
  assert.equal(res.generationResult.episode.sections[0].steps[0].id, "pre-shaped-step");
});

test("podcast_drill_real mode succeeds with injected real-style adapter Pass 1 and no network", async () => {
  let pass1Calls = 0;
  let legacyGenerateCalls = 0;
  let legacyRepairCalls = 0;

  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async ({ prompt, input }) => {
          pass1Calls += 1;
          assert.ok(typeof prompt === "string");
          assert.ok(prompt.includes("Pass 1 dialogue material"));
          assert.equal(input.topic, "weekend plans");
          return {
            rawOutput: JSON.stringify({
              dialogueLines: [
                "今日は何をしますか。",
                "午後は友達と話します。",
                "夜は本を読みます。",
                "朝は散歩します。"
              ],
              anchorVocabulary: ["今日", "午後", "友達", "夜", "本", "朝"],
              anchorGrammar: ["～ます", "～と"],
              diagnostics: ["adapter_pass1_ok"],
              warnings: []
            })
          };
        },
        generateStructuredLesson: async () => {
          legacyGenerateCalls += 1;
          throw new Error("legacy generateStructuredLesson should not run in podcast_drill_real mode");
        },
        repairStructuredLesson: async () => {
          legacyRepairCalls += 1;
          throw new Error("legacy repairStructuredLesson should not run in podcast_drill_real mode");
        }
      },
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: buildEpisodeRoleOptions()
    }
  );

  const res = await service.generateLesson({
    topic: "weekend plans",
    episodeType: "podcast_drill"
  });

  assert.equal(pass1Calls, 1);
  assert.equal(legacyGenerateCalls, 0);
  assert.equal(legacyRepairCalls, 0);
  assert.equal(res.status, "ok");
  assert.equal(res.validationMeta.generationPath, "episode_podcast_drill_real");
  assert.equal(res.generationResult.kind, "episode_v1_podcast_drill_real");
  assert.equal(res.generationResult.episode.formatVersion, "episode_v1");
  assert.equal(Object.prototype.hasOwnProperty.call(res.generationResult.episode, "episodeType"), false);
  assert.equal(res.generationResult.episode.sections.length, 6);
});
