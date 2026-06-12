# Milestone 6 Phase 12C Result: Real Podcast-Drill Transcript Generation Slice

Date: 2026-06-12

## Scope Completed

Delivered a complete opt-in vertical transcript-generation path for `episode_v1` `podcast_drill` requests.

Implemented path now supports:

1. API opt-in mode selection through `episodeGenerationMode` for episode requests.
2. Real podcast-drill transcript generation flow:
	- Pass 1 generation using existing `podcastDrillPass1Generator`.
	- Pass 2 assembly using existing `podcastDrillPass2Assembler`.
	- Episode composition into shared playback/synthesis scaffolding output.
3. Contract validation and clear failure semantics when Pass 1 or Pass 2 fail.
4. Transcript-only episode response envelope suitable for preview/review.

Legacy lesson generation behavior remains unchanged.

## Request/Mode Behavior

`POST /api/generate-lesson` now behaves as follows:

1. Legacy request (no `formatVersion`/`episodeType`) routes to legacy generation and audio packaging as before.
2. Episode request (`formatVersion: "episode_v1"`, `episodeType: "podcast_drill"`) with:
	- `episodeGenerationMode: "deterministic"` or omitted: deterministic preview path.
	- `episodeGenerationMode: "real"`: real transcript-generation path (Pass 1 + Pass 2).

Library persistence boundary in this slice:

1. Deterministic episode preview persistence behavior remains unchanged.
2. Real podcast-drill transcript generation returns the response payload but is not auto-saved to the library in Phase 12.

No silent fallback from real mode to deterministic mode is performed.

## Real Mode Response Shape

Successful real podcast-drill response includes:

1. `formatVersion`, `episodeType`, `episodeGenerationMode`.
2. `generationResult` with:
	- `kind: "episode_v1_podcast_drill_real"`
	- `episode` object (`episode_v1`, `podcast_drill`, five sections)
	- `playbackSteps`, `playbackInstances`, `synthesisPlan`
	- diagnostics counts and composition stage details
3. `validationMeta` with generation path, warning codes, and mode metadata.

Error responses include clear stage/error context for:

1. Pass 1 generation failure.
2. Pass 2 assembly/validation failure.
3. Episode scaffolding/contract composition failure.

## Validation and Diagnostics

Real mode enforces:

1. Pass 1 structured output validity.
2. Pass 2 assembled episode validity.
3. `episode_v1` contract validation before composing final scaffolding payload.

Warnings from Pass 1 are carried into `validationMeta.warningCodes` where applicable.

## Tests Added/Updated

Updated API tests now cover:

1. Real mode success (transcript-only, no legacy media fields).
2. Pass 1 failure path.
3. Pass 2 validation/assembly failure path.
4. Existing deterministic episode mode behavior remains valid.
5. Invalid episode mode combinations still return clear `UNSUPPORTED_GENERATION_MODE` errors.

## Explicitly Deferred (Not Implemented in This Slice)

1. Audio generation for `episode_v1` podcast drills.
2. MP3/script/sync artifact generation for podcast-drill real mode.
3. Frontend redesign.
4. Persistence redesign, database work, accounts/auth.
5. Saved lesson library persistence for real podcast-drill generation.
6. Streaming/background generation and deployment concerns.
7. Phase 13 features.
