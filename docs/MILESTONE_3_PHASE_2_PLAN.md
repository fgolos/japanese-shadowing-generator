# Milestone 3 Phase 2: Deterministic Mock Audio and Lossless PCM/WAV Foundation

## Scope

Phase 2 introduces provider-independent audio primitives for local deterministic synthesis and sample-accurate lesson assembly.

This phase does not include Azure Speech integration, MP3 encoding, ffmpeg, public API response changes, or frontend/player integration.

## Why internal PCM/WAV is used

Lossless PCM WAV keeps sample boundaries exact and avoids timing ambiguity caused by lossy codec frame behavior. This allows deterministic local tests and precise timing metadata before any compressed export stage.

Fixed internal format:

- RIFF/WAV container
- PCM format
- mono
- 24,000 Hz
- 16-bit little-endian

## Why timing is sample-based

Sample count is the authoritative timeline unit.

All boundary records are stored as sample offsets first, and milliseconds are derived from sample offsets by sampleRate conversion. This prevents cumulative millisecond rounding drift.

Timing semantics:

- startSample: inclusive start of speech
- speechEndSample: first sample after speech
- endSample: first sample after following pause
- next startSample equals previous endSample
- final pause is retained

## Why pauses are generated locally

Pause audio is deterministic silence generated from requested milliseconds using a fixed ms-to-sample rounding rule.

This keeps pause boundaries exact in assembled WAV output and independent from provider behavior.

## Why mock speech is deterministic

Deterministic mock synthesis allows repeatable tests and local inspection without provider calls.

Given identical synthesis input, generated WAV bytes are identical. Different text/speed/identity usually changes tone and/or duration.

Mock duration is bounded for safety and exists only for tests/local mock mode. It is not used as a production speech duration estimate.

## Phase 2 output structures

- deterministic synthesized WAV per synthesisKey
- parsed WAV metadata and PCM extraction
- generated silence PCM with actual sample count
- assembled lesson WAV (lossless)
- per-instance timing records including speech and pause boundaries

## What remains for later phases

- provider integration (Azure Speech)
- synthesis artifact lifecycle and caching strategy
- compressed export path (MP3) and optional ffmpeg pipeline
- API/frontend integration for generated audio artifacts
- full end-to-end production deployment behavior