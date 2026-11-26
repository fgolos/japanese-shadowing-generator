# Milestone 6 Cleanup Result: Canonical Podcast-Drill API

Date: 2026-06-12
Status: Complete

## Summary

This cleanup removes the legacy generated-lesson API product path and makes `episode_v1` + `podcast_drill` the canonical behavior for `/api/generate-lesson`.

## What Changed

- Legacy API execution path removed from `/api/generate-lesson`.
- Topic-only requests now map to canonical podcast-drill mode (`episodeGenerationMode=real`).
- Invalid mixed mode requests now fail clearly with `UNSUPPORTED_GENERATION_MODE`.
- Legacy-preservation tests were removed where they only asserted old default legacy behavior.
- Frontend test expectations were updated toward podcast-drill canonical behavior.

## Preserved Reusable Infrastructure

The following reusable modules remain in place because podcast-drill real transcript/audio flow depends on them:

- Azure speech config and Azure speech synthesis
- Mock speech synthesis (for deterministic local tests)
- MP3 encoding and probing
- Artifact storage and artifact routes
- Sync/timing utilities
- Audio package validation
- Library save/list/read/delete behavior used by episode preview/real records

## Canonical Behavior After Cleanup

- Canonical request behavior:
  - `POST /api/generate-lesson` with topic only -> podcast-drill real mode.
- Explicit deterministic mode remains available only when intentionally requested.
- Unsupported request shapes return explicit `UNSUPPORTED_GENERATION_MODE` errors.
- Podcast-drill transcript-only fallback remains available in service-level scenarios where audio generator is not injected (useful for tests/debugging).

## Verification Snapshot

- Full test run passes after cleanup: 460 total, 459 passing, 0 failing, 1 skipped.
- The only skipped test is the optional Azure smoke test gated by `RUN_AZURE_SPEECH_SMOKE=1`.
- Legacy `test.skip` placeholders were removed from `tests/generation/server-api.test.js` and replaced with active canonical assertions.
- `learning-app/favicon.svg` was intentionally kept.

## Deferred Features (Still Deferred)

- New podcast formats beyond `podcast_drill`
- Accounts/auth
- Deployment automation
- Database migration/persistence redesign
- Streaming/background generation
- Word-level highlighting
- Pronunciation scoring
- Anki export
- Frontend redesign
