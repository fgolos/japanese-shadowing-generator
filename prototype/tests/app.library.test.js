const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildBase64AudioDataUrl,
  buildScriptDataUrl,
  normalizeLibraryLessonResponse
} = require("../scripts/app.js");

test("buildBase64AudioDataUrl returns audio data URL", () => {
  const url = buildBase64AudioDataUrl("AQID", "audio/mpeg");
  assert.equal(url, "data:audio/mpeg;base64,AQID");
});

test("buildScriptDataUrl returns UTF-8 text data URL", () => {
  const url = buildScriptDataUrl("こんにちは");
  assert.ok(url.startsWith("data:text/plain;charset=utf-8,"));
  assert.ok(url.includes("%E3%81%93%E3%82%93"));
});

test("normalizeLibraryLessonResponse maps detail payload to generated-response shape", () => {
  const normalized = normalizeLibraryLessonResponse({
    lessonId: "11111111-1111-1111-1111-111111111111",
    lesson: {
      title: "Saved lesson",
      topic: "週末",
      language: "ja",
      sections: [],
      generationWarnings: []
    },
    sync: {
      sampleRate: 24000,
      durationMs: 60000,
      instances: []
    },
    scriptText: "script text",
    audio: {
      contentType: "audio/mpeg",
      byteLength: 3,
      base64: "AQID"
    },
    metadata: {
      generationRequestId: "request-1"
    },
    settings: {
      targetDurationSec: 300
    },
    diagnostics: {
      generationMode: "mock",
      speechMode: "mock",
      mp3DurationMs: 60000
    },
    validationMeta: {
      requestedTopic: "週末",
      repairApplied: false,
      errorCodes: []
    }
  });

  assert.equal(normalized.status, "ok");
  assert.equal(normalized.requestId, "request-1");
  assert.equal(normalized.lesson.title, "Saved lesson");
  assert.equal(normalized.audio.src, "data:audio/mpeg;base64,AQID");
  assert.equal(normalized.audio.byteLength, 3);
  assert.equal(normalized.audio.durationMs, 60000);
  assert.equal(normalized.script.contentType, "text/plain; charset=utf-8");
  assert.ok(normalized.script.src.startsWith("data:text/plain;charset=utf-8,"));
  assert.equal(normalized.validationMeta.settings.targetDurationSec, 300);
});
