# Milestone 3 Phase 3: MP3 Encoding + Probe Validation

## Scope

Phase 3 adds isolated server-side post-processing for already assembled lossless lesson WAV output:

1. encode final lesson WAV to one MP3 file
2. probe resulting MP3 metadata
3. validate MP3 duration against source WAV duration within tolerance

This phase intentionally does not change API responses, frontend behavior, artifact routes, or persistence.

## Why Encode After Full WAV Assembly

Encoding happens only after Phase 2 produces one complete deterministic WAV buffer.

Reasons:

- timing records and boundaries are already finalized in sample-accurate WAV space
- one encode operation avoids per-segment lossy artifacts
- Phase 3 remains a narrow post-assembly concern and is easy to test in isolation

## Safety of ffmpeg/ffprobe Invocation

Phase 3 uses `child_process.spawn` with explicit argument arrays.

Reasons:

- no shell-concatenated command strings
- no lesson/user text in filesystem paths
- explicit executable path control via environment variables (`FFMPEG_PATH`, `FFPROBE_PATH`)

Defaults:

- `FFMPEG_PATH=ffmpeg`
- `FFPROBE_PATH=ffprobe`
- MP3 bitrate default `96k`
- duration tolerance default `100ms`

Executables are not validated at module import time. Errors are raised only when encode/probe is attempted.

## Temp File Lifecycle

Each encode/probe operation uses a fresh unique OS temp work directory.

- input WAV and output MP3 are created under temp dir only
- temp cleanup runs on both success and failure
- optional debug keep-temp mode can preserve files for troubleshooting
- no generated audio is written to the repository

## Probe Validation Behavior

`ffprobe` JSON output is parsed and validated.

The probe stage rejects:

- non-zero process exits
- invalid JSON
- missing or non-positive duration
- missing/empty files

A compact metadata summary is returned (duration, format, codec, sample rate, channels, bitrate).

## Duration Tolerance

Validation computes:

- `deltaMs = abs(encodedDurationMs - sourceDurationMs)`

Rule:

- pass when `deltaMs <= toleranceMs`
- fail with `AUDIO_DURATION_MISMATCH` when outside tolerance

Small differences are expected because MP3 framing/container metadata can alter reported duration by a small margin.

## New Error Codes

- `FFMPEG_NOT_AVAILABLE`
- `FFPROBE_NOT_AVAILABLE`
- `MP3_ENCODING_FAILED`
- `MP3_PROBE_FAILED`
- `MP3_OUTPUT_EMPTY`
- `AUDIO_DURATION_MISMATCH`

Invalid source WAV remains `INVALID_WAV`.

## Testing Strategy

- always-on tests for pure duration validator and temp helper
- always-on unit/error tests for missing executable paths and mapping behavior
- integration encode/probe tests run only if `ffmpeg` and `ffprobe` are available in PATH

This keeps CI/dev environments without ffmpeg usable while still exercising real encode/probe paths when available.

## Out of Scope (Deferred)

- Azure Speech/TTS provider integration
- API response changes for generated audio
- frontend/player changes
- artifact publication/download routes
- generated lesson audio persistence
- SSML and browser playback integration
- Phase 4 features
