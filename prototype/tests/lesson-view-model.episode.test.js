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

test("buildDeveloperReviewModel derives duration review values from diagnostics when durationReview is missing", () => {
  const review = buildDeveloperReviewModel({
    requestId: "req-2b",
    validationMeta: {
      settings: { targetDurationSec: 300 }
    },
    diagnostics: {
      mp3DurationMs: 247542.625,
      syncDurationMs: 247542.625
    },
    audio: { durationMs: 247542.625 },
    sync: { durationMs: 247542.625 }
  });

  assert.equal(review.durationReview.targetDurationSec, 300);
  assert.equal(review.durationReview.targetMinSec, 270);
  assert.equal(review.durationReview.targetMaxSec, 330);
  assert.equal(review.durationReview.actualAudioDurationSec, 248);
  assert.equal(review.durationReview.syncDurationSec, 248);
  assert.equal(review.durationReview.actualDeltaSec, -52);
  assert.equal(review.durationReview.actualBand, "short");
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

function buildEpisodePreviewPayload() {
  return {
    status: "ok",
    requestId: "preview-req-1",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: {
      kind: "episode_v1_scaffolding",
      formatVersion: "episode_v1",
      episode: {
        format: "podcast_drill",
        episode_type: "shadowing_marathon",
        title: "Podcast Drill: weekend plans",
        topic: "weekend plans",
        language: "ja",
        sections: [
          {
            id: "sec-1",
            type: "setup",
            steps: [
              {
                id: "s1",
                role: "speaker_female_ja",
                text: "週末は映画を見ます。",
                interaction: "repeat",
                repeatCount: 2,
                pauseAfterMs: 600
              }
            ]
          },
          {
            id: "sec-2",
            type: "phrase_warmup",
            steps: [
              {
                id: "s2",
                role: "narrator_en",
                text: "Use たり〜たり for examples.",
                interaction: "listen",
                repeatCount: 1
              }
            ]
          },
          {
            id: "sec-3",
            type: "sentence_build",
            steps: [
              {
                id: "s3",
                role: "speaker_male_ja",
                text: "土曜日は散歩したり、本を読んだりします。",
                interaction: "listen",
                repeatCount: 1
              }
            ]
          },
          {
            id: "sec-4",
            type: "controlled_variation",
            steps: [
              {
                id: "s4",
                role: "speaker_female_ja",
                text: "あなたの週末の予定を言ってください。",
                interaction: "prompt",
                repeatCount: 1
              }
            ]
          },
          {
            id: "sec-5",
            type: "mini_dialogue",
            steps: [
              {
                id: "s5",
                role: "narrator_en",
                text: "Great job. Review and repeat once more.",
                interaction: "listen",
                repeatCount: 1
              }
            ]
          },
          {
            id: "sec-6",
            type: "final_natural_pass",
            steps: [
              {
                id: "s6",
                role: "speaker_female_ja",
                text: "日曜日は料理したり、友だちに会ったりします。",
                interaction: "shadow",
                repeatCount: 1,
                requestedPauseAfterMs: 800,
                actualPauseAfterMs: 780
              }
            ]
          }
        ],
        generationWarnings: []
      },
      playbackSteps: [],
      playbackInstances: [],
      synthesisPlan: {
        synthesisRequests: [],
        instanceToSynthesis: []
      },
      diagnostics: {
        playbackStepCount: 6,
        playbackInstanceCount: 7,
        uniqueSynthesisRequestCount: 6
      }
    }
  };
}

test("normalizeGeneratedResponse maps episode preview payload to transcript-only lesson model", () => {
  const normalized = normalizeGeneratedResponse(buildEpisodePreviewPayload());

  assert.equal(normalized.responseKind, "episode_preview");
  assert.equal(normalized.isEpisodePreview, true);
  assert.equal(normalized.formatVersion, "episode_v1");
  assert.equal(normalized.episodeType, "podcast_drill");
  assert.ok(normalized.lesson);
  assert.equal(normalized.lesson.sections.length, 6);
  assert.equal(normalized.lesson.formatVersion, "episode_v1");
  assert.equal(normalized.lesson.format, "podcast_drill");
  assert.equal(normalized.lesson.episodeType, "podcast_drill");
  assert.equal(normalized.lesson.episode_type, "shadowing_marathon");
  assert.equal(normalized.audio, null);
  assert.equal(normalized.script, null);
  assert.deepEqual(normalized.syncInstances, []);
  assert.equal(normalized.hasRequiredAudioAndSync, false);
  assert.equal(normalized.expectsLegacyAudioSync, false);
});

test("episode transcript lines preserve section and step order with metadata and repeat markers", () => {
  const normalized = normalizeGeneratedResponse(buildEpisodePreviewPayload());
  const model = buildTranscriptRenderModel(normalized.lesson, normalized.syncInstances);

  assert.deepEqual(
    model.sections.map((section) => section.type),
    [
      "setup",
      "phrase_warmup",
      "sentence_build",
      "controlled_variation",
      "mini_dialogue",
      "final_natural_pass"
    ]
  );

  assert.deepEqual(
    model.sections.map((section) => section.label),
    [
      "Подготовка",
      "Разминка по фразам",
      "Строим предложения",
      "Варианты",
      "Мини-диалог",
      "Финальное прослушивание"
    ]
  );

  const allLines = model.sections.flatMap((section) => section.transcriptLines);
  assert.deepEqual(allLines.map((line) => line.sourceSegmentId), ["s1", "s2", "s3", "s4", "s5", "s6"]);
  assert.ok(allLines[0].metaLabel.includes("role: speaker_female_ja"));
  assert.ok(allLines[0].metaLabel.includes("interaction: repeat"));
  assert.equal(allLines[0].repeatMarker, "x2");
  assert.ok(allLines[0].metaLabel.includes("pause: 600ms"));
  assert.ok(allLines[1].metaLabel.includes("role: narrator_en"));
  assert.ok(allLines[1].metaLabel.includes("interaction: listen"));
  assert.ok(allLines[5].metaLabel.includes("requested_pause: 800ms"));
  assert.ok(allLines[5].metaLabel.includes("actual_pause: 780ms"));
});

test("progressive transcript lines show repeat count and pause duration", () => {
  const payload = buildEpisodePreviewPayload();
  payload.generationResult.episode.episode_type = "progressive_grammar_drill";
  payload.generationResult.episode.sections = [
    {
      id: "sec-1",
      type: "brief_intro",
      steps: [
        {
          id: "bi-1-en",
          role: "narrator_en",
          text: "Today we will practise listing multiple actions naturally.",
          interaction: "listen",
          repeatCount: 1,
          pauseAfterMs: 0
        },
        {
          id: "bi-1-ja",
          role: "speaker_female_ja",
          text: "今日は〜たり〜たりするを使って練習します。",
          interaction: "listen",
          repeatCount: 1,
          pauseAfterMs: 0
        }
      ]
    },
    {
      id: "sec-2",
      type: "progressive_sentences",
      steps: [
        {
          id: "ps-1-en",
          role: "narrator_en",
          text: "I do two actions on weekends.",
          interaction: "listen",
          repeatCount: 1,
          pauseAfterMs: 0
        },
        {
          id: "ps-1-ja-clear",
          role: "speaker_male_ja",
          text: "週末は映画を見たり、本を読んだりします。",
          interaction: "repeat",
          repeatCount: 1,
          pauseAfterMs: 3300
        },
        {
          id: "ps-1-ja-natural",
          role: "speaker_male_ja",
          text: "週末は映画を見たり、本を読んだりします。",
          interaction: "shadow",
          repeatCount: 1,
          pauseAfterMs: 2900
        }
      ]
    },
    {
      id: "sec-3",
      type: "brief_outro",
      steps: [
        {
          id: "bo-1-en",
          role: "narrator_en",
          text: "Great work. You practised this target in progressively longer sentences.",
          interaction: "listen",
          repeatCount: 1,
          pauseAfterMs: 0
        },
        {
          id: "bo-1-ja",
          role: "speaker_male_ja",
          text: "短い文から長い文まで練習できました。おつかれさまでした。",
          interaction: "listen",
          repeatCount: 1,
          pauseAfterMs: 0
        }
      ]
    }
  ];

  const normalized = normalizeGeneratedResponse(payload);
  const model = buildTranscriptRenderModel(normalized.lesson, normalized.syncInstances);
  const allLines = model.sections.flatMap((section) => section.transcriptLines);
  const jpLine = allLines.find((line) => line.sourceSegmentId === "ps-1-ja-clear");

  assert.ok(jpLine);
  assert.deepEqual(jpLine.sourceSegmentIds, ["ps-1-ja-clear", "ps-1-ja-natural"]);
  assert.equal(jpLine.repeatMarker, "x2");
  assert.ok(jpLine.metaLabel.includes("interaction: repeat/shadow"));
  assert.ok(jpLine.metaLabel.includes("pause: 3300+2900ms"));
  assert.equal(allLines.filter((line) => line.text === "週末は映画を見たり、本を読んだりします。").length, 1);
});

test("transcript-only episode state omits audio/sync attachment assumptions", () => {
  const normalized = normalizeGeneratedResponse(buildEpisodePreviewPayload());

  assert.equal(normalized.responseKind, "episode_preview");
  assert.equal(normalized.isEpisodePreview, true);
  assert.equal(normalized.audio, null);
  assert.equal(normalized.script, null);
  assert.deepEqual(normalized.syncInstances, []);
  assert.equal(normalized.hasRequiredAudioAndSync, false);
  assert.equal(normalized.expectsLegacyAudioSync, false);
});

test("normalizeGeneratedResponse keeps audio and sync for episode real payloads", () => {
  const preview = buildEpisodePreviewPayload();
  const payload = {
    status: "ok",
    requestId: "episode-real-req-1",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    generationResult: {
      ...preview.generationResult,
      kind: "episode_v1_podcast_drill_real"
    },
    audio: {
      src: "/artifacts/episode-real-req-1/lesson.mp3",
      downloadName: "lesson.mp3"
    },
    script: {
      src: "/artifacts/episode-real-req-1/lesson.txt",
      downloadName: "lesson.txt"
    },
    sync: {
      sampleRate: 24000,
      durationMs: 1200,
      instances: [{ sourceSegmentId: "s1" }]
    }
  };

  const normalized = normalizeGeneratedResponse(payload);

  assert.equal(normalized.responseKind, "episode_real");
  assert.equal(normalized.isEpisodePreview, false);
  assert.ok(normalized.lesson);
  assert.equal(normalized.audio.src, "/artifacts/episode-real-req-1/lesson.mp3");
  assert.equal(normalized.script.src, "/artifacts/episode-real-req-1/lesson.txt");
  assert.equal(normalized.syncInstances.length, 1);
  assert.equal(normalized.hasRequiredAudioAndSync, true);
  assert.equal(normalized.expectsLegacyAudioSync, false);
});

test("episode real payload without media downgrades to transcript-only preview", () => {
  const preview = buildEpisodePreviewPayload();
  const payload = {
    status: "ok",
    requestId: "episode-real-transcript-only",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    generationResult: {
      ...preview.generationResult,
      kind: "episode_v1_podcast_drill_real"
    },
    diagnostics: {
      generationMode: "real"
    }
  };

  const normalized = normalizeGeneratedResponse(payload);

  assert.equal(normalized.responseKind, "episode_preview");
  assert.equal(normalized.isEpisodePreview, true);
  assert.equal(normalized.audio, null);
  assert.equal(normalized.script, null);
  assert.deepEqual(normalized.syncInstances, []);
  assert.equal(normalized.hasRequiredAudioAndSync, false);
  assert.equal(normalized.expectsLegacyAudioSync, false);
  assert.equal(normalized.diagnostics.speechMode, "transcript_only");
  assert.equal(normalized.diagnostics.provider, "transcript_only");
});

test("buildDeveloperReviewModel fills transcript-only episode metadata and duration target from settings", () => {
  const normalized = normalizeGeneratedResponse({
    ...buildEpisodePreviewPayload(),
    episodeGenerationMode: "real",
    validationMeta: {
      requestedTopic: "ordering food at a cafe",
      settings: {
        targetDurationSec: 300,
        learnerLevel: "genki_16",
        lessonFocus: "balanced",
        repetitionIntensity: "standard",
        pauseStyle: "standard"
      },
      warningCodes: [],
      errorCodes: []
    }
  });

  const review = buildDeveloperReviewModel(normalized);

  assert.equal(review.generationMode, "real");
  assert.equal(review.speechMode, "transcript_only");
  assert.equal(review.speechProvider, "transcript_only");
  assert.equal(review.requestedTopic, "ordering food at a cafe");
  assert.equal(review.durationReview.targetDurationSec, 300);
  assert.equal(review.durationReview.targetMinSec, 270);
  assert.equal(review.durationReview.targetMaxSec, 330);
  assert.equal(review.artifacts.audioSrc, null);
  assert.equal(review.artifacts.scriptSrc, null);
});

test("normalizeGeneratedResponse properly separates wrapper and canonical episode metadata without fallbacks", () => {
  // Regression test: verify that formatVersion/episodeType (wrapper) never fallback to format/episode_type (canonical)
  // and vice versa. Each metadata layer should be kept strictly separate with no cross-contamination.
  
  const payload = buildEpisodePreviewPayload();
  
  // Ensure the payload has the correct structure
  assert.equal(payload.formatVersion, "episode_v1", "Wrapper: top-level formatVersion");
  assert.equal(payload.episodeType, "podcast_drill", "Wrapper: top-level episodeType");
  assert.equal(payload.generationResult.episode.format, "podcast_drill", "Canonical: episode.format");
  assert.equal(payload.generationResult.episode.episode_type, "shadowing_marathon", "Canonical: episode.episode_type");
  
  const normalized = normalizeGeneratedResponse(payload);
  
  // Verify wrapper metadata is preserved as-is
  assert.equal(normalized.formatVersion, "episode_v1", "Response wrapper: formatVersion");
  assert.equal(normalized.episodeType, "podcast_drill", "Response wrapper: episodeType");
  
  // Verify lesson model has all four metadata fields with proper separation
  assert.equal(normalized.lesson.formatVersion, "episode_v1", "Lesson wrapper: formatVersion");
  assert.equal(normalized.lesson.episodeType, "podcast_drill", "Lesson wrapper: episodeType");
  assert.equal(normalized.lesson.format, "podcast_drill", "Lesson canonical: format");
  assert.equal(normalized.lesson.episode_type, "shadowing_marathon", "Lesson canonical: episode_type");
  
  // Verify no cross-copying happened (e.g., format !== formatVersion, episode_type !== episodeType)
  assert.notEqual(normalized.lesson.format, normalized.lesson.formatVersion, 
    "Canonical format should differ from wrapper formatVersion");
  assert.notEqual(normalized.lesson.episode_type, normalized.lesson.episodeType,
    "Canonical episode_type should differ from wrapper episodeType");
});

test("buildDeveloperReviewModel falls back to generationResult.episode for canonical metadata when lesson is absent", () => {
  // Prove that buildDeveloperReviewModel can extract canonical format and episode_type
  // from generationResult.episode as a fallback when response.lesson is missing or incomplete.
  // Wrapper metadata must still only come from response/lesson, never from generationResult.
  
  const payload = buildEpisodePreviewPayload();
  const normalized = normalizeGeneratedResponse(payload);
  
  // Create a review model from a response with no lesson but with generationResult.episode
  const reviewModel = buildDeveloperReviewModel({
    responseKind: "episode_preview",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: normalized.generationResult
    // Intentionally omit .lesson to test fallback to generationResult.episode
  });
  
  // Wrapper metadata must come from response level only
  assert.equal(reviewModel.formatVersion, "episode_v1", "Wrapper: formatVersion from response");
  assert.equal(reviewModel.episodeType, "podcast_drill", "Wrapper: episodeType from response");
  
  // Canonical metadata should fall back to generationResult.episode
  assert.equal(reviewModel.format, "podcast_drill", "Canonical: format from generationResult.episode fallback");
  assert.equal(reviewModel.episode_type, "shadowing_marathon", "Canonical: episode_type from generationResult.episode fallback");
});

test("buildDeveloperReviewModel surfaces measured calibration and estimate-to-actual fields", () => {
  const review = buildDeveloperReviewModel({
    requestId: "req-calib-1",
    validationMeta: {
      requestedTopic: "週末",
      settings: { targetDurationSec: 300 },
      durationReview: {
        targetDurationSec: 300,
        targetMinSec: 270,
        targetMaxSec: 330,
        estimatedDurationSec: 284,
        actualAudioDurationSec: 305,
        syncDurationSec: 304,
        actualDeltaSec: 5,
        actualBand: "valid",
        estimatedDeltaSec: -16,
        estimatedBand: "valid",
        estimateToActualDeltaSec: 21,
        estimateToActualRatio: 1.0739,
        syncToAudioDeltaSec: -1,
        calibrationApplied: true,
        calibrationStatus: "applied"
      }
    },
    diagnostics: { speechMode: "mock", provider: "mock" },
    audio: { durationMs: 305000 },
    sync: { durationMs: 304000 }
  });

  assert.equal(review.durationReview.estimatedDeltaSec, -16);
  assert.equal(review.durationReview.estimatedBand, "valid");
  assert.equal(review.durationReview.estimateToActualDeltaSec, 21);
  assert.equal(review.durationReview.estimateToActualRatio, 1.0739);
  assert.equal(review.durationReview.syncToAudioDeltaSec, -1);
  assert.equal(review.durationReview.calibrationApplied, true);
  assert.equal(review.durationReview.calibrationStatus, "applied");
});

test("buildDeveloperReviewModel defaults calibration fields safely for older responses", () => {
  // An episode saved before Stage B2 has a durationReview without calibration
  // fields. Normalization must not crash and must fill safe defaults.
  const review = buildDeveloperReviewModel({
    requestId: "req-legacy-1",
    validationMeta: {
      requestedTopic: "週末",
      settings: { targetDurationSec: 300 },
      durationReview: {
        targetDurationSec: 300,
        targetMinSec: 270,
        targetMaxSec: 330,
        estimatedDurationSec: 284,
        actualAudioDurationSec: 305,
        syncDurationSec: 304,
        actualDeltaSec: 5,
        actualBand: "valid"
      }
    },
    diagnostics: {},
    audio: {},
    sync: {}
  });

  assert.equal(review.durationReview.actualBand, "valid");
  assert.equal(review.durationReview.calibrationApplied, false, "calibration defaults to false");
  assert.equal(review.durationReview.calibrationStatus, "not_run", "calibration status defaults to not_run");
  assert.equal(review.durationReview.estimatedBand, null);
  assert.equal(review.durationReview.estimateToActualDeltaSec, null);
  assert.equal(review.durationReview.estimateToActualRatio, null);
  assert.equal(review.durationReview.syncToAudioDeltaSec, null);
  assert.equal(review.durationReview.estimatedDeltaSec, null);
});
