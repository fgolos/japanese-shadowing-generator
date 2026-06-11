# Milestone 3 Result

Date: 2026-06-11

## Milestone goal

Deliver end-to-end generated Japanese lesson playback:

- Generate structured lessons from topic input.
- Produce synchronized audio package artifacts (MP3 + timing map + script).
- Serve artifacts to frontend.
- Integrate generated playback UX in prototype frontend.

## Implemented pipeline

1. Validate and generate structured lesson JSON (mock or Azure OpenAI).
2. Expand authoring segments into playback instances using `repeatCount`.
3. Build synthesis plan and deduplicate repeated synthesis requests.
4. Synthesize speech (mock or Azure Speech REST) from SSML.
5. Insert pauses as local PCM silence.
6. Assemble one lossless WAV timeline for the full lesson.
7. Encode WAV to MP3 and probe duration.
8. Build timing map per playback instance.
9. Persist artifacts under request-scoped runtime directory.
10. Return API payload with lesson/audio/script/sync/diagnostics.

## Final architecture

Backend orchestration remains request-scoped and stateless.

- Generation path and speech path are mode-driven (`GENERATION_MODE`, `SPEECH_MODE`).
- Audio timing is sample-first internally, exported as millisecond ranges for frontend sync.
- Artifact serving is file-based under runtime storage with TTL cleanup.

## Backend modules

Primary Milestone 3 module groups in `server/generation/`:

- Lesson/provider flow: `generateLessonService`, `providerAdapter`, prompt builders.
- Playback planning: `playbackInstanceExpander`, `synthesisPlanner`.
- Speech synthesis: `mockSpeechSynthesizer`, `azureSpeechSynthesizer`, `speechSsmlBuilder`, `azureSpeechConfig`.
- Assembly/encoding: `losslessAudioAssembler`, `mp3Encoder`, `audioProbe`, `encodeAndProbeLessonMp3`.
- Sync/artifacts: `timingMapBuilder`, `artifactStore`, package validation helpers.

## Frontend integration

Prototype frontend consumes generated response and supports:

- Playback of generated MP3.
- Transcript highlighting by active speech interval.
- Click-to-seek from transcript to first instance of source segment.
- Auto-scroll to active transcript line.
- MP3 and TXT download links from artifact metadata.

## Mock mode behavior

- `GENERATION_MODE=mock` uses deterministic fixture-like lesson generation path.
- `SPEECH_MODE=mock` synthesizes deterministic local WAV content.
- Useful for fast local testing and stable automated test assertions.

## Azure Speech behavior

- `SPEECH_MODE=azure` calls Azure Speech REST with SSML.
- Voice/locale/output format come from Azure speech config.
- Retry/backoff and timeout behavior are enforced.
- Azure provider diagnostics are surfaced in response diagnostics.

## Artifact serving behavior

- `POST /api/generate-lesson` returns artifact URLs.
- `GET /artifacts/:requestId/lesson.mp3` supports full and byte-range responses.
- `GET /artifacts/:requestId/lesson.txt` serves downloadable transcript script.
- Runtime artifacts are cleaned by TTL policy.

## Timing-map semantics

- One timing record per playback instance (not per unique source segment).
- `startMs` to `speechEndMs` is speech-active interval.
- `speechEndMs` to `endMs` is post-speech pause interval.
- Repeated playback instances map to the same source segment id and re-highlight the same transcript line.

## Manual test summary

Manual verification completed and passed in both:

- `SPEECH_MODE=mock`
- `SPEECH_MODE=azure`

Validated behaviors include generation, playback, highlighting, click-to-seek, auto-scroll, MP3 download, TXT download, and second-generation state reset.

## Known limitations

- Artifacts are local runtime files, not durable persistence.
- No background jobs or streaming generation.
- No lesson history/library management.
- Azure end-to-end tests require external credentials and network availability.

## Recommended next milestone ideas

- Add persistent lesson library with metadata index.
- Add async job mode for long-running generation.
- Add richer progress and error telemetry for production diagnostics.
- Add optional word/phrase-level sync granularity.
