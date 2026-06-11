# Milestone 6 Phase 7 Result: Backend Episode Scaffolding Composer (Tests Only)

Date: 2026-06-11

## 1. Scope

Phase 7 delivered backend scaffolding composition only.

In scope:

- Compose existing episode scaffolding modules into one backend helper.
- Add tests for composition success and expected failure paths.
- Keep all behavior behind tests only (no runtime wiring).

Out of scope:

- Backend runtime integration into current generation flow.
- Frontend changes.
- API response changes.
- Lesson library/persistence changes.
- Streaming/accounts/deployment work.
- Azure calls or audio synthesis runtime.

## 2. What Phase 7 Added

### 2.1 Composition Helper

Added file: `server/generation/episodeScaffoldingComposer.js`

This helper composes the Phase 1-5 episode scaffolding chain and returns intermediate/final outputs in one place.

Composition chain:

1. `episode_v1` input
2. Contract build + contract validation
3. Playback-step adaptation
4. Playback-instance expansion
5. Episode synthesis-plan build

Returned structure:

- `episode`
- `playbackSteps`
- `repeatExpansionDeferred`
- `playbackInstances`
- `synthesisPlan`

Failure behavior:

- Stage-tagged composition error with code `EPISODE_SCAFFOLDING_COMPOSITION_INVALID`.
- Downstream cause code is preserved as metadata (`causeCode`) for debugging.

### 2.2 Phase 7 Tests

Added file: `tests/generation/episode-scaffolding-composer.test.js`

Tests cover:

- Valid `episode_v1` composes through all scaffolding stages.
- Synthesis plan uses role voice mapping.
- `repeatCount` creates expected playback instances.
- `speechText` / `pronunciation_kana` affect synthesis text selection.
- Invalid episode contract fails clearly.
- Missing role voice mapping fails clearly.

## 3. Files Added

1. `server/generation/episodeScaffoldingComposer.js`
2. `tests/generation/episode-scaffolding-composer.test.js`

## 4. What Remains Intentionally Unwired

Phase 7 remains scaffolding-only and is not wired into runtime behavior.

Still intentionally unwired:

- No integration into current `generateLessonService` path.
- No integration into current audio package generation flow.
- No changes to `POST /api/generate-lesson` behavior.
- No changes to legacy `shadowing_v1` runtime path.
- No frontend/player changes.
- No library save/load behavior changes.
- No Azure calls.
- No artifact writes.

## 5. npm Test Result

`npm test` was run during this Phase 7 result update.

Latest full-suite result:

- Tests: 364
- Passed: 352
- Failed: 0
- Skipped: 12

## 6. Recommended Next Phase

Recommended next implementation phase: Milestone 6 Phase 8 runtime-gated backend integration.

Suggested boundary for next phase:

1. Add a feature-gated backend branch to invoke the Phase 7 composer for `episode_v1` requests only.
2. Keep legacy `shadowing_v1` flow as default and unchanged.
3. Add service-flow regression tests proving branch isolation and no legacy regressions.
4. Keep API/frontend/library contracts unchanged in the first runtime-gated slice.
