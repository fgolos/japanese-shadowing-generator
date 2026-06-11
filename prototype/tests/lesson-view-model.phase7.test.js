const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildTranscriptRenderModel,
  normalizeGeneratedResponse
} = require("../scripts/lesson-view-model.js");

function buildLessonFixture() {
  return {
    title: "週末の予定",
    topic: "週末",
    sections: [
      {
        type: "introduction",
        label: "Introduction",
        segments: [
          { id: "s1", text: "今日は週末の話です。", repeatCount: 2 },
          { id: "s2", text: "散歩したり、読書したりします。", repeatCount: 1 }
        ]
      },
      {
        type: "shadowing",
        label: "Shadowing",
        segments: ["s3"]
      }
    ],
    segments: [
      { id: "s1", text: "今日は週末の話です。", repeatCount: 2 },
      { id: "s2", text: "散歩したり、読書したりします。", repeatCount: 1 },
      { id: "s3", text: "明日は料理したり買い物したりします。", repeatCount: 3 }
    ]
  };
}

test("buildTranscriptRenderModel keeps section order and unique authoring lines", () => {
  const lesson = buildLessonFixture();
  const syncInstances = [
    { instanceId: "i1", sourceSegmentId: "s1" },
    { instanceId: "i2", sourceSegmentId: "s1" },
    { instanceId: "i3", sourceSegmentId: "s2" },
    { instanceId: "i4", sourceSegmentId: "s3" },
    { instanceId: "i5", sourceSegmentId: "s3" },
    { instanceId: "i6", sourceSegmentId: "s3" }
  ];

  const model = buildTranscriptRenderModel(lesson, syncInstances);

  assert.equal(model.sections.length, 2);
  assert.equal(model.sections[0].label, "Introduction");
  assert.equal(model.sections[1].label, "Shadowing");

  const lines = model.sections.flatMap((section) => section.transcriptLines).concat(model.trailingLines);
  assert.deepEqual(lines.map((line) => line.sourceSegmentId), ["s1", "s2", "s3"]);
});

test("repeat markers are shown for repeatCount and preserve Japanese text", () => {
  const lesson = buildLessonFixture();
  const model = buildTranscriptRenderModel(lesson, [
    { sourceSegmentId: "s1" },
    { sourceSegmentId: "s1" },
    { sourceSegmentId: "s3" },
    { sourceSegmentId: "s3" },
    { sourceSegmentId: "s3" }
  ]);

  const lines = model.sections.flatMap((section) => section.transcriptLines).concat(model.trailingLines);
  const s1 = lines.find((line) => line.sourceSegmentId === "s1");
  const s3 = lines.find((line) => line.sourceSegmentId === "s3");

  assert.equal(s1.text, "今日は週末の話です。");
  assert.equal(s1.repeatMarker, "x2");
  assert.equal(s3.text, "明日は料理したり買い物したりします。");
  assert.equal(s3.repeatMarker, "x3");
});

test("normalizeGeneratedResponse keeps lesson/audio/script/sync and diagnostics", () => {
  const payload = {
    status: "ok",
    requestId: "req-12345678",
    lesson: { title: "t", topic: "x", sections: [], segments: [] },
    validationMeta: {
      repairApplied: false,
      settings: {
        targetDurationSec: 300,
        learnerLevel: "genki_16",
        lessonFocus: "balanced",
        repetitionIntensity: "standard",
        pauseStyle: "standard"
      }
    },
    audio: { src: "/artifacts/req-12345678/lesson.mp3", downloadName: "lesson.mp3" },
    script: { src: "/artifacts/req-12345678/lesson.txt", downloadName: "lesson.txt" },
    sync: { sampleRate: 24000, durationMs: 1200, instances: [{ sourceSegmentId: "s1" }] },
    diagnostics: { speechMode: "mock" }
  };

  const normalized = normalizeGeneratedResponse(payload);

  assert.equal(normalized.lesson.title, "t");
  assert.equal(normalized.audio.src, "/artifacts/req-12345678/lesson.mp3");
  assert.equal(normalized.script.src, "/artifacts/req-12345678/lesson.txt");
  assert.equal(normalized.syncInstances.length, 1);
  assert.equal(normalized.diagnostics.speechMode, "mock");
  assert.equal(normalized.validationMeta.settings.targetDurationSec, 300);
  assert.equal(normalized.hasRequiredAudioAndSync, true);
});

test("normalizeGeneratedResponse flags missing audio/sync fields", () => {
  const normalized = normalizeGeneratedResponse({
    status: "ok",
    requestId: "r",
    lesson: { title: "t", topic: "x", sections: [], segments: [] },
    sync: {}
  });

  assert.equal(normalized.hasRequiredAudioAndSync, false);
  assert.ok(normalized.missingAudioFields.includes("audio.src"));
  assert.ok(normalized.missingSyncFields.includes("sync.instances"));
});

test("buildTranscriptRenderModel uses sync.instances for repeat markers", () => {
  const lesson = {
    title: "週末",
    topic: "週末",
    sections: [
      {
        type: "repeat_after",
        label: "Repeat",
        segments: [{ id: "s1", text: "明日は買い物に行きます。" }]
      }
    ],
    segments: [{ id: "s1", text: "明日は買い物に行きます。" }]
  };

  const model = buildTranscriptRenderModel(lesson, [
    { instanceId: "i1", sourceSegmentId: "s1" },
    { instanceId: "i2", sourceSegmentId: "s1" }
  ]);

  const line = model.sections[0].transcriptLines[0];
  assert.equal(line.sourceSegmentId, "s1");
  assert.equal(line.repeatMarker, "x2");
});
