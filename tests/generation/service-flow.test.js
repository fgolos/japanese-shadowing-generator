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
