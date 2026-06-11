# Milestone 3 Phase 5: Azure Speech TTS Provider and SSML Integration

## Scope

Phase 5 adds an internal Azure Speech text-to-speech provider behind the existing synthesis seam used by the server-side package pipeline.

No public API response shape changes, frontend/player changes, artifact/download routes, persistence, or streaming behavior are introduced in this phase.

## Provider Selection

The synthesis seam now supports two internal modes:

- mock (default)
- azure

Provider-neutral speech synthesis is selected through internal options and/or environment:

- speech mode can be passed explicitly in package generation options
- fallback comes from `SPEECH_MODE`
- default remains `mock`

Tests should continue to run in mock mode unless a test intentionally targets Azure behavior.

## Internal Pipeline (unchanged shape)

```
validated lesson
  -> expandPlaybackInstances
  -> buildSynthesisPlan
  -> synthesize each unique request (mock or azure)
  -> assembleLosslessLessonWav
  -> encodeAndProbeLessonMp3
  -> buildTimingMap
  -> exportLessonScript
  -> validateLessonAudioPackage
```

Output package shape remains compatible with Phase 4, with provider diagnostics added under package diagnostics.

## Azure Environment Variables

Phase 5 adds internal Azure Speech configuration values:

- `SPEECH_MODE=mock|azure`
- `AZURE_SPEECH_KEY`
- `AZURE_SPEECH_REGION`
- `AZURE_SPEECH_ENDPOINT` (optional endpoint override)
- `AZURE_SPEECH_VOICE`
- `AZURE_SPEECH_LOCALE` (default `ja-JP`)
- `AZURE_SPEECH_OUTPUT_FORMAT` (default `riff-24khz-16bit-mono-pcm`)
- `AZURE_SPEECH_REQUEST_TIMEOUT_MS` (default `30000`)
- `AZURE_SPEECH_MAX_CONCURRENCY` (default `2`)
- `AZURE_SPEECH_RETRY_ATTEMPTS` (default `3` total attempts)

Configuration is resolved lazily. Missing Azure settings fail only when Azure synthesis is attempted.

## SSML Structure

A pure SSML builder constructs deterministic SSML with:

- `<speak version="1.0" xml:lang="...">`
- `<voice name="...">`
- `<prosody rate="...">escaped text</prosody>`

The builder:

- XML-escapes text
- validates non-empty text, voice, locale
- validates synthesis speed bounds
- preserves Japanese text content
- does not insert pause tags
- does not apply pronunciation transformations yet

## synthesisSpeed to prosody rate mapping

`synthesisSpeed` is converted to prosody percentage using `(speed - 1) * 100`:

- `0.75` -> `-25%`
- `0.90` -> `-10%`
- `1.00` -> `+0%`
- `1.10` -> `+10%`
- `1.25` -> `+25%`

## Azure REST Behavior

Azure Speech REST synthesis uses SSML request body and validates returned audio as RIFF/WAV PCM.

Endpoint selection:

- use `AZURE_SPEECH_ENDPOINT` if provided
- else construct `https://{region}.tts.speech.microsoft.com/cognitiveservices/v1`

Request headers include:

- `Content-Type: application/ssml+xml`
- `X-Microsoft-OutputFormat`
- `Ocp-Apim-Subscription-Key`
- `User-Agent`

Provider diagnostics include:

- provider
- voice
- locale
- outputFormat
- synthesisKey
- durationMs
- byteLength
- retryCount
- provider request id (if present)

Secrets are never included in diagnostics or error messages.

## Retry and Concurrency

Retry applies to transient failures only:

- timeout/abort
- network fetch failures
- HTTP 429
- HTTP 500/502/503/504

No retry for:

- missing config
- invalid SSML/input
- HTTP 400
- HTTP 401/403
- invalid/unsupported audio format after successful response

Backoff schedule is deterministic:

- first retry wait: 500ms
- second retry wait: 1500ms

Tests inject a sleep function so they do not wait in real time.

Concurrency utility synthesizes unique requests with a configurable limit and preserves deterministic output order. Azure defaults to concurrency 2.

## Why pauses remain PCM silence

Pause boundaries still come from local assembly (`pauseAfterMs` -> generated PCM silence) instead of SSML `<break>` tags.

Reason:

- keeps timing deterministic and sample-accurate in one place
- preserves existing timing-map behavior and compatibility with earlier phases
- avoids provider-specific pause rendering variability

## Optional Real Azure Smoke Test

Optional smoke test is available and is skipped by default.

Run only when explicitly enabled:

1. set valid Azure Speech credentials in local `.env`
2. set `RUN_AZURE_SPEECH_SMOKE=1`
3. run tests

Smoke test synthesizes one short Japanese phrase and validates WAV format. No generated audio files are committed.

## Out of Scope (still deferred)

- public API exposure of generated package
- frontend playback integration
- artifact download routes
- persistence/background processing
- multiple user-selectable voices
- pronunciation editor
- forced alignment
