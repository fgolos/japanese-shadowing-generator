const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildTranscriptRenderModel,
  normalizeGeneratedResponse,
  buildDeveloperReviewModel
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
      requestedTopic: "週末",
      calculatedEstimatedDurationSec: 292,
      durationBand: "valid",
      warningCodes: ["DURATION_WARNING"],
      errorCodes: [],
      durationReview: {
        targetDurationSec: 300,
        targetMinSec: 270,
        targetMaxSec: 330,
        estimatedDurationSec: 292,
        actualAudioDurationSec: 305,
        syncDurationSec: 304,
        actualDeltaSec: 5,
        actualBand: "valid"
      },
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
    diagnostics: {
      generationMode: "mock",
      speechMode: "mock",
      provider: "mock",
      playbackInstanceCount: 42,
      uniqueSynthesisRequestCount: 20,
      mp3DurationMs: 305000,
      syncDurationMs: 304000,
      durationDeltaMs: 1000
    }
  };

  const normalized = normalizeGeneratedResponse(payload);

  assert.equal(normalized.lesson.title, "t");
  assert.equal(normalized.audio.src, "/artifacts/req-12345678/lesson.mp3");
  assert.equal(normalized.script.src, "/artifacts/req-12345678/lesson.txt");
  assert.equal(normalized.syncInstances.length, 1);
  assert.equal(normalized.diagnostics.speechMode, "mock");
  assert.equal(normalized.validationMeta.settings.targetDurationSec, 300);
  assert.equal(normalized.validationMeta.durationReview.actualBand, "valid");
  assert.equal(normalized.diagnostics.playbackInstanceCount, 42);
  assert.equal(normalized.hasRequiredAudioAndSync, true);
});

test("buildDeveloperReviewModel tolerates missing optional fields", () => {
  const review = buildDeveloperReviewModel({
    requestId: "req-1",
    validationMeta: {},
    diagnostics: {},
    audio: {},
    script: {},
    sync: {}
  });

  assert.equal(review.requestId, "req-1");
  assert.equal(review.generationMode, null);
  assert.equal(review.requestedTopic, null);
  assert.equal(review.durationReview.actualBand, null);
  assert.equal(review.audioDurationMs, null);
  assert.equal(review.syncDurationMs, null);
  assert.deepEqual(review.warningCodes, []);
  assert.deepEqual(review.errorCodes, []);
  assert.equal(review.artifacts.audioSrc, null);
  assert.equal(review.artifacts.scriptSrc, null);
});

test("buildDeveloperReviewModel includes key duration review fields", () => {
  const review = buildDeveloperReviewModel({
    requestId: "req-2",
    validationMeta: {
      requestedTopic: "週末",
      settings: { targetDurationSec: 300 },
      repairApplied: true,
      calculatedEstimatedDurationSec: 292,
      durationBand: "valid",
      warningCodes: ["DURATION_WARNING"],
      durationReview: {
        targetDurationSec: 300,
        targetMinSec: 270,
        targetMaxSec: 330,
        estimatedDurationSec: 292,
        actualAudioDurationSec: 305,
        syncDurationSec: 304,
        actualDeltaSec: 5,
        actualBand: "valid"
      }
    },
    diagnostics: {
      speechMode: "mock",
      provider: "mock",
      playbackInstanceCount: 40,
      uniqueSynthesisRequestCount: 18,
      mp3DurationMs: 305000,
      syncDurationMs: 304000,
      durationDeltaMs: 1000
    },
    audio: { src: "/artifacts/req-2/lesson.mp3", byteLength: 1234 },
    script: { src: "/artifacts/req-2/lesson.txt", byteLength: 4321 },
    sync: { durationMs: 304000 }
  });

  assert.equal(review.durationReview.targetDurationSec, 300);
  assert.equal(review.durationReview.targetMinSec, 270);
  assert.equal(review.durationReview.targetMaxSec, 330);
  assert.equal(review.durationReview.actualAudioDurationSec, 305);
  assert.equal(review.durationReview.actualBand, "valid");
  assert.equal(review.playbackInstanceCount, 40);
  assert.equal(review.uniqueSynthesisRequestCount, 18);
  assert.equal(review.audioDurationMs, 305000);
  assert.equal(review.syncDurationMs, 304000);
  assert.equal(review.audioSyncDurationDeltaMs, 1000);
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

test("buildDeveloperReviewModel includes naturalness review summary when present", () => {
  const review = buildDeveloperReviewModel({
    requestId: "req-3",
    validationMeta: {
      requestedTopic: "週末",
      naturalnessReview: {
        warningCodes: ["NATURALNESS_REPEATED_MASU_ENDINGS", "NATURALNESS_LOW_ENDING_VARIATION"],
        findings: [
          {
            code: "NATURALNESS_REPEATED_MASU_ENDINGS",
            severity: "review",
            message: "ます ending found in 70% of segments."
          },
          {
            code: "NATURALNESS_LOW_ENDING_VARIATION",
            severity: "review",
            message: "Only 1 distinct sentence ending type."
          }
        ],
        caveat: "Heuristic review only."
      }
    },
    diagnostics: {},
    audio: {},
    script: {},
    sync: {}
  });

  assert.ok(review.naturalnessReviewSummary);
  assert.equal(review.naturalnessReviewSummary.warningCodeCount, 2);
  assert.deepEqual(review.naturalnessReviewSummary.warningCodes, [
    "NATURALNESS_REPEATED_MASU_ENDINGS",
    "NATURALNESS_LOW_ENDING_VARIATION"
  ]);
  assert.equal(review.naturalnessReviewSummary.findings.length, 2);
  assert.equal(review.naturalnessReviewSummary.caveat, "Heuristic review only.");
});

test("buildDeveloperReviewModel returns null for naturalness review when no findings", () => {
  const review = buildDeveloperReviewModel({
    requestId: "req-4",
    validationMeta: {
      requestedTopic: "週末",
      naturalnessReview: {
        warningCodes: [],
        findings: [],
        caveat: "Heuristic review only."
      }
    },
    diagnostics: {},
    audio: {},
    script: {},
    sync: {}
  });

  assert.equal(review.naturalnessReviewSummary, null);
});

test("buildDeveloperReviewModel tolerates missing naturalness review field", () => {
  const review = buildDeveloperReviewModel({
    requestId: "req-5",
    validationMeta: {
      requestedTopic: "週末"
      // No naturalnessReview field
    },
    diagnostics: {},
    audio: {},
    script: {},
    sync: {}
  });

  assert.equal(review.naturalnessReviewSummary, null);
});

test("buildDeveloperReviewModel tolerates malformed naturalness review", () => {
  const review = buildDeveloperReviewModel({
    requestId: "req-6",
    validationMeta: {
      requestedTopic: "週末",
      naturalnessReview: {
        warningCodes: "not-an-array",  // Invalid
        findings: null,  // Invalid
        caveat: 123  // Invalid
      }
    },
    diagnostics: {},
    audio: {},
    script: {},
    sync: {}
  });

  // Should not crash, should return null
  assert.equal(review.naturalnessReviewSummary, null);
});
