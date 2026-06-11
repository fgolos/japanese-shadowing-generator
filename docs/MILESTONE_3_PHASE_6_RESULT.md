# Milestone 3 Phase 6 Result

Date: 2026-06-11

## Scope implemented

Phase 6 integrates public backend lesson generation with the existing Milestone 3 audio package pipeline.

Implemented backend behavior:

- `POST /api/generate-lesson` now keeps Milestone 2 lesson generation/validation behavior and, on success, also generates an audio package.
- Generated artifacts are written to ephemeral local storage under `runtime/artifacts/{requestId}/`:
  - `lesson.mp3`
  - `lesson.txt`
- Response now includes:
  - `audio` metadata (artifact URL, download name, duration, byte length, content type)
  - `script` metadata (artifact URL, download name, byte length, content type)
  - `sync` timing map
  - `diagnostics` summary (generation mode, speech mode/provider, synthesis counts, duration checks)
- Artifact routes are available:
  - `GET /artifacts/:requestId/lesson.mp3`
  - `GET /artifacts/:requestId/lesson.txt`

## Artifact serving details

MP3 route:

- Returns `audio/mpeg`
- Supports HTTP byte ranges
- Returns `206` with `Content-Range`, `Accept-Ranges`, and `Content-Length` for valid ranges
- Returns `416` for invalid ranges
- Returns `200` full response when no `Range` header is provided

TXT route:

- Returns `text/plain; charset=utf-8`
- Served as full response
- Includes safe attachment content disposition filename

Both routes:

- Allow only known filenames (`lesson.mp3`, `lesson.txt`)
- Reject unknown request IDs with `404`
- Do not list directories
- Do not expose filesystem paths

## Configuration

- `SPEECH_MODE=mock|azure` controls speech synthesis mode.
- Default speech mode remains `mock` for local/test safety.
- Azure mode requires:
  - `AZURE_SPEECH_KEY`
  - `AZURE_SPEECH_REGION` or `AZURE_SPEECH_ENDPOINT`
  - `AZURE_SPEECH_VOICE`

Artifact storage config:

- `ARTIFACT_ROOT` default: `runtime/artifacts`
- `ARTIFACT_TTL_MS` default: `86400000` (24h)

## Cleanup policy

- Artifact cleanup is opportunistic (startup and generation flow).
- Directories older than TTL are removed.
- Cleanup failures are non-fatal for request flow unless current request storage is impacted.

## Error handling additions

Phase 6 includes artifact/audio integration error handling for:

- `AUDIO_PACKAGE_GENERATION_FAILED`
- `ARTIFACT_WRITE_FAILED`
- `ARTIFACT_NOT_FOUND`
- `ARTIFACT_CLEANUP_FAILED`
- `ARTIFACT_INVALID_RANGE`

Existing speech/encoding/probe error codes are preserved and surfaced where applicable.

## Frontend status

No frontend/player/transcript UI integration was added in Phase 6 by design.

## Remaining work after Phase 6

Future phases still needed:

- Frontend consumption of generated artifact URLs
- Browser playback integration and UX controls
- Any non-ephemeral storage/library features
- Any job queue/background generation model
