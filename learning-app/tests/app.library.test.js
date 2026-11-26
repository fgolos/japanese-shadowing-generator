const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildBase64AudioDataUrl,
  buildScriptDataUrl,
  summarizeArtifactSource,
  buildTranscriptRoleBadge,
  buildTranscriptRepeatBadge,
  buildTranscriptDebugEntries,
  buildRepeatProgressBySource,
  resolveResponseKind,
  normalizeLibraryLessonResponse,
  resolveLibraryLessonIdForRequestId,
  resolveLibraryLessonDisplayName
} = require("../scripts/app.js");
const { normalizeGeneratedResponse, buildTranscriptRenderModel } = require("../scripts/lesson-view-model.js");

test("buildBase64AudioDataUrl returns audio data URL", () => {
  const url = buildBase64AudioDataUrl("AQID", "audio/mpeg");
  assert.equal(url, "data:audio/mpeg;base64,AQID");
});

test("buildScriptDataUrl returns UTF-8 text data URL", () => {
  const url = buildScriptDataUrl("こんにちは");
  assert.ok(url.startsWith("data:text/plain;charset=utf-8,"));
  assert.ok(url.includes("%E3%81%93%E3%82%93"));
});

test("summarizeArtifactSource describes embedded media without dumping full data URLs", () => {
  assert.equal(
    summarizeArtifactSource("data:audio/mpeg;base64,AQID", {
      sourceLabel: "MP3",
      byteLength: 3
    }),
    "MP3 встроен в data URL (audio/mpeg, base64, 3 байт)"
  );

  assert.equal(
    summarizeArtifactSource("/artifacts/request-1/lesson.mp3", {
      sourceLabel: "MP3"
    }),
    "/artifacts/request-1/lesson.mp3"
  );
});

test("buildTranscriptRoleBadge and debug entries split compact UI from drill-down metadata", () => {
  const roleBadge = buildTranscriptRoleBadge({
    role: "speaker_female_ja",
    interaction: "repeat",
    repeatCount: 2,
    pauseAfterMs: 5980
  });

  const repeatBadge = buildTranscriptRepeatBadge({
    role: "speaker_female_ja",
    interaction: "repeat",
    repeatCount: 2,
    pauseAfterMs: 5980
  });

  const debugEntries = buildTranscriptDebugEntries({
    role: "speaker_female_ja",
    interaction: "repeat",
    repeatCount: 2,
    pauseAfterMs: 5980,
    metaLabel: "role: speaker_female_ja | interaction: repeat | repeat: 2 | pause: 5980ms"
  });

  assert.deepEqual(roleBadge, {
    icon: "F",
    label: "Женский голос",
    roleClass: "speaker_female_ja"
  });
  assert.deepEqual(repeatBadge, {
    count: 2,
    visible: true
  });
  assert.deepEqual(debugEntries, [
    "Роль: speaker_female_ja (Женский голос)",
    "Тип реплики: repeat",
    "Повторов: x2",
    "Пауза: пауза 5980 мс",
    "Исходная метка: role: speaker_female_ja | interaction: repeat | repeat: 2 | pause: 5980ms"
  ]);
});

test("buildTranscriptRepeatBadge shows one circle for single learner-response pause", () => {
  const repeatBadge = buildTranscriptRepeatBadge({
    role: "speaker_female_ja",
    interaction: "answer",
    repeatCount: 1,
    pauseAfterMs: 2600
  });

  assert.deepEqual(repeatBadge, {
    count: 1,
    visible: true
  });
});

test("buildTranscriptRepeatBadge keeps repeatCount circles for repeated learner response", () => {
  const repeatBadge = buildTranscriptRepeatBadge({
    role: "speaker_female_ja",
    interaction: "repeat",
    repeatCount: 2,
    pauseAfterMs: 2300
  });

  assert.deepEqual(repeatBadge, {
    count: 2,
    visible: true
  });
});

test("buildTranscriptRepeatBadge supports merged interaction tags", () => {
  const repeatBadge = buildTranscriptRepeatBadge({
    role: "speaker_male_ja",
    interaction: "repeat/shadow",
    repeatCount: 2,
    pauseAfterMs: 3300
  });

  assert.deepEqual(repeatBadge, {
    count: 2,
    visible: true
  });
});

test("buildRepeatProgressBySource tracks pending, active, and done repetition states", () => {
  const syncInstances = [
    { sourceSegmentId: "seg-a", startMs: 0, speechEndMs: 800, endMs: 1100 },
    { sourceSegmentId: "seg-a", startMs: 1200, speechEndMs: 2000, endMs: 2300 },
    { sourceSegmentId: "seg-a", startMs: 2400, speechEndMs: 3200, endMs: 3500 }
  ];

  const duringSecond = buildRepeatProgressBySource(syncInstances, 1500).get("seg-a");
  assert.deepEqual(duringSecond, {
    total: 3,
    completed: 1,
    activeIndex: 1,
    activeInPause: false
  });

  const duringSecondPause = buildRepeatProgressBySource(syncInstances, 2100).get("seg-a");
  assert.deepEqual(duringSecondPause, {
    total: 3,
    completed: 1,
    activeIndex: 1,
    activeInPause: true
  });

  const afterAll = buildRepeatProgressBySource(syncInstances, 3400).get("seg-a");
  assert.deepEqual(afterAll, {
    total: 3,
    completed: 2,
    activeIndex: 2,
    activeInPause: true
  });

  const fullyDone = buildRepeatProgressBySource(syncInstances, 3600).get("seg-a");
  assert.deepEqual(fullyDone, {
    total: 3,
    completed: 3,
    activeIndex: -1,
    activeInPause: false
  });
});

test("resolveResponseKind defaults to canonical episode preview and preserves explicit kinds", () => {
  assert.equal(resolveResponseKind(null), "legacy_lesson");
  assert.equal(resolveResponseKind({}), "legacy_lesson");
  assert.equal(resolveResponseKind({ responseKind: "episode_preview" }), "episode_preview");
  assert.equal(resolveResponseKind({ responseKind: "episode_real" }), "episode_real");
});

test("normalizeLibraryLessonResponse preserves episode preview library payload as transcript-only response", () => {
  const normalized = normalizeLibraryLessonResponse({
    lessonId: "22222222-2222-2222-2222-222222222222",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: {
      kind: "episode_v1_scaffolding",
      formatVersion: "episode_v1",
      episode: {
        format: "podcast_drill",
        episode_type: "shadowing_marathon",
        title: "Podcast Drill: Weekend",
        topic: "weekend",
        sections: []
      }
    },
    metadata: {
      generationRequestId: "req-episode-7"
    },
    episodeGenerationMode: "deterministic",
    diagnostics: {
      generationMode: "mock"
    },
    validationMeta: {
      requestedTopic: "weekend",
      errorCodes: []
    }
  });

  assert.equal(normalized.status, "ok");
  assert.equal(normalized.requestId, "req-episode-7");
  assert.equal(normalized.formatVersion, "episode_v1");
  assert.equal(normalized.episodeType, "podcast_drill");
  assert.equal(normalized.episodeGenerationMode, "deterministic");
  assert.ok(normalized.generationResult);
  assert.equal(normalized.generationResult.episode.title, "Podcast Drill: Weekend");
  assert.equal(normalized.diagnostics.generationMode, "mock");
  assert.equal(normalized.diagnostics.speechMode, "transcript_only");
  assert.equal(normalized.diagnostics.provider, "transcript_only");
  assert.equal(normalized.audio, undefined);
  assert.equal(normalized.script, undefined);
  assert.equal(normalized.sync, undefined);
});

test("saved episode preview payload loads through normalization into transcript-only render path", () => {
  const libraryDetailPayload = {
    lessonId: "33333333-3333-3333-3333-333333333333",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: {
      kind: "episode_v1_scaffolding",
      formatVersion: "episode_v1",
      episode: {
        format: "podcast_drill",
        episode_type: "shadowing_marathon",
        title: "Podcast Drill: Restaurant",
        topic: "restaurant",
        sections: [
          {
            id: "sec-1",
            type: "setup",
            steps: [
              {
                id: "st-1",
                text: "レストラン",
                role: "speaker_female_ja",
                interaction: "repeat",
                repeatCount: 2
              }
            ]
          }
        ]
      }
    },
    metadata: {
      generationRequestId: "req-episode-9"
    }
  };

  const normalizedLibrary = normalizeLibraryLessonResponse(libraryDetailPayload);
  const normalizedResponse = normalizeGeneratedResponse(normalizedLibrary);
  const resolvedResponseKind = resolveResponseKind(normalizedResponse);
  const transcript = buildTranscriptRenderModel(normalizedResponse.lesson, normalizedResponse.syncInstances);

  assert.equal(resolvedResponseKind, "episode_preview");
  assert.equal(normalizedResponse.responseKind, "episode_preview");
  assert.equal(normalizedResponse.isEpisodePreview, true);
  assert.equal(normalizedResponse.audio, null);
  assert.equal(normalizedResponse.script, null);
  assert.equal(normalizedResponse.syncInstances.length, 0);
  assert.equal(transcript.sections.length, 1);
  assert.equal(transcript.sections[0].transcriptLines.length, 1);
  assert.equal(transcript.sections[0].label, "Подготовка");
  assert.equal(transcript.sections[0].transcriptLines[0].text, "レストラン");
  assert.equal(transcript.sections[0].transcriptLines[0].repeatMarker, "x2");
});

test("normalizeLibraryLessonResponse properly separates wrapper and canonical episode metadata", () => {
  const normalized = normalizeLibraryLessonResponse({
    lessonId: "55555555-5555-5555-5555-555555555555",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: {
      kind: "episode_v1_scaffolding",
      formatVersion: "episode_v1",
      episode: {
        format: "podcast_drill",
        episode_type: "shadowing_marathon",
        title: "Podcast Drill: Errands",
        topic: "errands",
        sections: []
      }
    },
    metadata: {
      generationRequestId: "req-episode-canonical"
    }
  });

  assert.equal(normalized.status, "ok");
  assert.equal(normalized.formatVersion, "episode_v1");
  assert.equal(normalized.episodeType, "podcast_drill");
});

test("normalizeLibraryLessonResponse keeps media for episode real library detail payload", () => {
  const normalized = normalizeLibraryLessonResponse({
    lessonId: "44444444-4444-4444-4444-444444444444",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    generationResult: {
      kind: "episode_v1_podcast_drill_real",
      formatVersion: "episode_v1",
      episode: {
        format: "podcast_drill",
        episode_type: "shadowing_marathon",
        title: "Podcast Drill: Travel",
        topic: "travel",
        sections: []
      }
    },
    sync: {
      sampleRate: 24000,
      durationMs: 1200,
      instances: [{
        sourceStepId: "step-1",
        startMs: 0,
        speechEndMs: 900,
        endMs: 1200,
        requestedPauseAfterMs: 300,
        actualPauseAfterMs: 300
      }]
    },
    scriptText: "speaker_female_ja: 旅行",
    audio: {
      contentType: "audio/mpeg",
      byteLength: 3,
      base64: "AQID"
    },
    metadata: {
      generationRequestId: "req-episode-real-1"
    },
    diagnostics: {
      generationMode: "real",
      speechMode: "mock",
      provider: "mock",
      mp3DurationMs: 1200
    },
    validationMeta: {
      requestedTopic: "travel",
      errorCodes: []
    }
  });

  assert.equal(normalized.status, "ok");
  assert.equal(normalized.requestId, "req-episode-real-1");
  assert.equal(normalized.episodeGenerationMode, "real");
  assert.ok(normalized.generationResult);
  assert.ok(normalized.audio);
  assert.ok(normalized.script);
  assert.ok(normalized.sync);
  assert.equal(normalized.audio.src, "data:audio/mpeg;base64,AQID");
  assert.equal(Array.isArray(normalized.sync.instances), true);
  assert.equal(normalized.sync.instances.length, 1);
  assert.equal(normalized.sync.instances[0].requestedPauseAfterMs, 300);
  assert.equal(normalized.sync.instances[0].actualPauseAfterMs, 300);
});

test("resolveLibraryLessonIdForRequestId matches by generationRequestId or requestId", () => {
  const lessons = [
    {
      lessonId: "lesson-1",
      generationRequestId: "req-1"
    },
    {
      lessonId: "lesson-2",
      requestId: "req-2"
    },
    {
      lessonId: "lesson-3",
      generationRequestId: "req-3"
    }
  ];

  assert.equal(resolveLibraryLessonIdForRequestId(lessons, "req-1"), "lesson-1");
  assert.equal(resolveLibraryLessonIdForRequestId(lessons, "req-2"), "lesson-2");
  assert.equal(resolveLibraryLessonIdForRequestId(lessons, "missing"), null);
  assert.equal(resolveLibraryLessonIdForRequestId([], "req-1"), null);
  assert.equal(resolveLibraryLessonIdForRequestId(null, "req-1"), null);
});

test("library title display prefers generated episode title over requested topic", () => {
  const lesson = {
    title: "Form Transformation: polite -> casual (丁寧形 -> 普通形)",
    topic: "Form Transformation: polite -> casual (丁寧形 -> 普通形)",
    requestedTopic: "Textbook exercise"
  };

  assert.equal(
    resolveLibraryLessonDisplayName(lesson),
    "Form Transformation: polite -> casual (丁寧形 -> 普通形)"
  );
});
