# Milestone 3 Phase 4: Mock Audio Lesson Package Orchestration

## Scope

Phase 4 adds a server-side orchestration layer that takes a validated lesson JSON and returns a complete in-memory lesson audio package using the mock pipeline assembled in Phases 1вЂ“3.

No API routes, frontend changes, artifact downloads, Azure credentials, or persistent storage are added in this phase.

## Complete Pipeline

```
validated lesson JSON
  в†’ expandPlaybackInstances        (Phase 1)
  в†’ buildSynthesisPlan             (Phase 1)
  в†’ synthesize each unique request (mock by default; provider-injectable)
  в†’ assembleLosslessLessonWav      (Phase 2)
  в†’ encodeAndProbeLessonMp3        (Phase 3)
  в†’ buildTimingMap                 (Phase 4)
  в†’ exportLessonScript             (Phase 4)
  в†’ validateLessonAudioPackage     (Phase 4)
  в†’ return complete package object
```

The orchestrator `generateMockAudioLessonPackage(lesson, options)` accepts an optional `synthesize` callback, defaulting to `synthesizeMockSpeechWav`. This keeps the orchestration provider-independent so Azure TTS can replace the mock later without rewriting the pipeline.

## Package Object Shape

```js
{
  lesson,                        // original lesson reference (not mutated)
  playbackInstances,             // ordered array from expandPlaybackInstances
  synthesisPlan: {
    requestCount,                // unique synthesis requests (deduplication count)
    instanceCount                // total playback instances mapped
  },
  audio: {
    mp3Buffer,                   // Buffer вЂ” final MP3
    contentType,                 // "audio/mpeg"
    durationMs,                  // probed from ffprobe
    byteLength,                  // mp3Buffer.length
    format: {
      bitrate, codec, sampleRate, channels
    }
  },
  sync: {                        // API-ready timing map
    sampleRate,                  // 24000
    durationMs,                  // from assembler total
    instances: [ ... ]           // one entry per playback instance
  },
  script: {
    text,                        // UTF-8 plain text
    txtBuffer,                   // Buffer
    contentType,                 // "text/plain; charset=utf-8"
    byteLength
  },
  diagnostics: {
    playbackInstanceCount,
    uniqueSynthesisRequestCount,
    assembledWavDurationMs,
    mp3ProbedDurationMs,
    durationDeltaMs,
    mockProvider: true,
    encodingDiagnostics
  }
}
```

## Timing Map Semantics

The timing map is built by `buildTimingMap(lesson, playbackInstances, timingRecords, totalDurationMs)`.

Each instance entry carries:

```js
{
  instanceId,
  sourceSegmentId,
  sectionId,             // lifted from playbackInstances (not stored in timingRecords)
  sectionType,           // lifted from playbackInstances
  playbackIndex,         // global 0-based position in audio
  occurrence,            // 1-based repeat number within the source segment
  startMs,               // derived from startSample / sampleRate Г— 1000
  speechEndMs,           // end of voiced audio; distinct from endMs when pause > 0
  endMs,                 // end including trailing pause
  startSample,
  speechEndSample,
  endSample,
  requestedPauseAfterMs,
  actualPauseAfterMs,
  synthesisKey
}
```

Key rules:
- `startMs/speechEndMs/endMs` are derived from sample offsets, not from accumulated rounded milliseconds.
- `speechEndMs` is always distinct from `endMs` when a pause follows the voiced segment.
- The final pause is retained in the last entry (not trimmed).
- Entries are sorted by `playbackIndex` and sample offsets must be non-decreasing.

The builder rejects: missing records, duplicate records, unknown instanceIds, unsorted playbackIndex, overlapping or decreasing sample offsets.

## Script Export Format

`exportLessonScript(lesson)` produces a learner-facing plain text representation.

Format:

```
<title>

Topic: <topic>

[<section heading>]

<segment text> [Г—N if repeatCount > 1]
```

Rules:
- Each authoring segment appears exactly once.
- A `Г—N` marker is added when `repeatCount > 1`; no marker for `repeatCount = 1`.
- Section headings use readable English labels (Introduction, Short practice, etc.).
- Japanese text is written verbatim; no transliteration or translation.
- Output is deterministic for identical input.
- Content type is `text/plain; charset=utf-8`.

## Package Validation

`validateLessonAudioPackage(pkg)` is a lightweight internal guardrail.

It checks:
- `audio.mp3Buffer` is a non-empty Buffer
- `audio.byteLength` matches `mp3Buffer.length`
- `audio.durationMs` is a positive finite number
- `sync.instances.length` equals `playbackInstances.length`
- Every playback instance has a corresponding sync entry
- `sync.durationMs` is positive
- `script.text` is non-empty
- `diagnostics` is present

## Why This Phase Is Not Connected to Frontend/API

Phase 4 establishes the complete in-memory package shape. Exposing it requires:
- Adding an API route for package generation
- Deciding caching/request-scoping strategy
- Deciding artifact download format and response shape

These are deliberately left for Phase 5 to keep phases focused and testable in isolation.

## What Remains for Later Phases

- Phase 5: Expose the package through a new API route; design request/response shape; wire to frontend player.
- Future: Replace `synthesizeMockSpeechWav` with Azure TTS via the injected `synthesize` option; add SSML; add persistence/library features.
