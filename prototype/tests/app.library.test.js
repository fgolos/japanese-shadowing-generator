const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildBase64AudioDataUrl,
  buildScriptDataUrl,
  resolveResponseKind,
  normalizeLibraryLessonResponse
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

test("resolveResponseKind defaults to legacy and preserves episode preview kind", () => {
  assert.equal(resolveResponseKind(null), "legacy_lesson");
  assert.equal(resolveResponseKind({}), "legacy_lesson");
  assert.equal(resolveResponseKind({ responseKind: "episode_preview" }), "episode_preview");
  assert.equal(resolveResponseKind({ responseKind: "legacy_lesson" }), "legacy_lesson");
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

test("normalizeLibraryLessonResponse preserves episode preview library payload as transcript-only response", () => {
  const normalized = normalizeLibraryLessonResponse({
    lessonId: "22222222-2222-2222-2222-222222222222",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: {
      kind: "episode_v1_scaffolding",
      formatVersion: "episode_v1",
      episode: {
        formatVersion: "episode_v1",
        episodeType: "podcast_drill",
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
        formatVersion: "episode_v1",
        episodeType: "podcast_drill",
        title: "Podcast Drill: Restaurant",
        topic: "restaurant",
        sections: [
          {
            id: "sec-1",
            type: "vocabulary_warmup",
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
  assert.equal(transcript.sections[0].transcriptLines[0].text, "レストラン");
  assert.equal(transcript.sections[0].transcriptLines[0].repeatMarker, "x2");
});
