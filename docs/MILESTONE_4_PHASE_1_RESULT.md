# Milestone 4 Phase 1 Result

Date: 2026-06-11

## Scope implemented

Phase 1 backend work for Settings Contract and Prompt Control is implemented.

Implemented items:

- Added backend settings normalization with server-side defaults.
- Added backward-compatible request support for both payload shapes:
  - `{ "topic": "..." }`
  - `{ "topic": "...", "settings": { ... } }`
- Refactored generation prompt construction to use normalized settings.
- Refactored repair prompt construction to include normalized settings and dynamic duration bands.
- Updated estimated-duration validation and repair decision logic to use target-specific duration bands.
- Echoed normalized settings in `validationMeta.settings` on success and error responses.
- Added focused automated tests for settings normalization, prompt content, repair prompt content, duration classification, API payload handling, and service metadata echo.

## Settings defaults and supported values

Server-side defaults:

- `targetDurationSec: 300`
- `learnerLevel: "genki_16"`
- `lessonFocus: "balanced"`
- `repetitionIntensity: "standard"`
- `pauseStyle: "standard"`

Supported target durations:

- `180`
- `300`
- `420`

Duration validity bands used by estimated pre-audio validation:

- target `180`: valid `160..210`
- target `300`: valid `270..330`
- target `420`: valid `380..470`

Missing settings and partial settings are normalized with defaults, but explicit invalid values are rejected with `INVALID_GENERATION_SETTINGS`.

## Files changed

Backend:

- `server/generation/generationSettings.js` (new)
- `server/generation/generateLessonService.js`
- `server/generation/constants.js`
- `server/generation/errorMapper.js`
- `server/generation/promptBuilder.js`
- `server/generation/repairPromptBuilder.js`
- `server/generation/providerAdapter.js`
- `server/generation/durationEstimator.js`
- `server/index.js`

Tests:

- `tests/generation/generation-settings.test.js` (new)
- `tests/generation/repair-prompt.test.js` (new)
- `tests/generation/prompt-builder.test.js`
- `tests/generation/validators.test.js`
- `tests/generation/service-flow.test.js`
- `tests/generation/server-api.test.js`

Documentation:

- `docs/MILESTONE_4_PHASE_1_RESULT.md` (new)

## Tests run

- `npm test`

## Test result

- Pass.
- `npm test` completed successfully.
- Summary from run:
  - Milestone 1 tests: 22 passed, 0 failed.
  - Generation/backend tests: 256 passed, 0 failed, 12 skipped (optional ffmpeg/ffprobe and optional smoke tests).

## Backward compatibility

Backward compatibility is preserved:

- Topic-only requests continue to work with no frontend changes.
- Optional settings payload is accepted when present.
- Missing settings use defaults.
- Partial settings are accepted and default missing fields.
- Explicit invalid settings are rejected with `INVALID_GENERATION_SETTINGS`.

## Deferred and out-of-scope confirmation

Only Phase 1 backend settings/prompt/duration work was implemented.

Not implemented in this phase:

- Frontend controls
- Persistence/database
- Streaming generation
- Lesson library/history
- Accounts/authentication
- Deployment/infrastructure changes
- Phase 2+ milestone work
- Actual MP3-duration review as a generation acceptance gate
