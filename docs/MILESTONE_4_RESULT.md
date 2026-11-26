# Milestone 4 Result

Date: 2026-06-11

## Milestone goal

Improve lesson quality and controllability for generated Japanese shadowing lessons while preserving the Milestone 3 runtime architecture.

## Final outcome summary

Milestone 4 is complete and delivered the planned quality/control surface without changing the core generation and playback architecture.

Delivered outcome areas:

1. Backend settings contract and prompt control
- Added normalized generation settings with server defaults and strict validation.
- Added backward-compatible request handling for topic-only and topic-plus-settings payloads.
- Applied settings to generation prompt and repair prompt behavior.
- Updated estimated-duration validation and repair decisions to use target-specific duration bands.
- Echoed normalized settings in response metadata (`validationMeta.settings`).

2. Frontend generation controls
- Added primary controls for target duration, learner level, and lesson focus.
- Added optional advanced controls for repetition intensity and pause style.
- Kept Milestone 1 static mode behavior unchanged.
- Kept generated playback UX unchanged (playback/sync/seek/auto-scroll/downloads).

3. Actual duration review
- Added post-audio review metadata in `validationMeta.durationReview`.
- Classified actual audio duration against target bands (`valid`, `short`, `long`).
- Kept this review measurement-only (non-blocking) and separate from generation-time repair logic.

4. Developer review/debug panel
- Added a read-only, collapsible review panel in the Learning App UI.
- Surfaced generation metadata, validation metadata, duration review values, diagnostics, and artifact metadata.
- Kept panel hidden for Milestone 1 mode and collapsed by default.

5. Japanese naturalness review
- Added lightweight heuristic naturalness review metadata at `validationMeta.naturalnessReview`.
- Added naturalness findings to the developer review panel.
- Kept naturalness findings warning/review-only and non-authoritative.

6. Calibration workflow
- Added a documented calibration workflow based on observed estimate-vs-actual duration metadata.
- Defined sample collection guidance, comparison metrics, and decision gates for future constant tuning.
- Kept duration constants unchanged in this milestone pending larger sample evidence.

## Milestone 3 architecture preserved

Milestone 4 explicitly preserved all Milestone 3 architectural decisions:

- Request-scoped stateless orchestration remains intact.
- Mode-driven text and speech providers remain intact.
- Mock path remains deterministic for fast local and test workflows.
- Audio package pipeline remains intact (instance expansion, synthesis dedupe, pause insertion, WAV assembly, MP3 encode/probe, timing-map export, package validation).
- Artifact serving remains ephemeral/runtime-file based with runtime lifecycle cleanup.
- Existing frontend playback behavior remains intact.

## Response metadata now available

Milestone 4 expanded response/review metadata with:

- `validationMeta.settings`
- `validationMeta.durationReview`
- `validationMeta.naturalnessReview`

Additionally, developer-facing review now surfaces:

- diagnostics (mode/provider/playback/audio-sync metrics)
- artifact metadata (artifact URLs and byte lengths)

## Test summary

Milestone 4 phases used both `npm test` and `npm.cmd test` and consistently reported passing suites.

Environment-dependent optional tests may be skipped when prerequisites are not available, including:

- optional Azure speech smoke coverage
- ffmpeg/ffprobe-dependent encode/probe and audio-package integration coverage

These optional skips are expected and were documented in phase results.

## Manual checks completed

Manual verification reported as completed in milestone phase results:

- Phase 2 controls smoke-tested
- Phase 3 duration review manually confirmed in API response metadata
- Phase 4 review/debug panel smoke-tested
- Phase 5 smoke-tested after implementation commit

## Known limitations

Milestone 4 intentionally leaves these limitations in place:

- Naturalness heuristics are non-authoritative and warning/review-only.
- Actual duration review is measurement-only and does not gate success.
- No automatic regeneration/retry loop based on duration or naturalness review.
- No persistent lesson history/library.
- No accounts/authentication, deployment/infrastructure rollout, or streaming generation.
- Calibration constants remain unchanged pending larger real sample sets.

## Recommended next milestone direction

Most grounded next steps from current state:

1. Persistent lesson library and metadata index
- Persist generated lesson artifacts and review metadata for retrieval, comparison, and iterative tuning.

2. Async/background generation workflow
- Introduce job-based generation for provider-backed long runs, with progress/error states and completion retrieval.

These two milestones build directly on Milestone 4 controls/review metadata while preserving existing generation and playback behavior.
