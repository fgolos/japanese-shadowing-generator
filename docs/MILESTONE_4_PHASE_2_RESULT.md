# Milestone 4 Phase 2 Result

Date: 2026-06-11

## Scope implemented

Phase 2 frontend controls were implemented for prototype lesson generation requests.

Implemented items:

- Added generation controls to the Learning App UI for:
  - target duration
  - learner level
  - lesson focus
- Added compact advanced controls under a disclosure section for:
  - repetition intensity
  - pause style
- Wired frontend request payload to send the backend settings contract in `settings`.
- Kept Milestone 1 static regression mode behavior unchanged.
- Kept generated lesson mode behavior unchanged for playback, transcript sync, click-to-seek, auto-scroll, downloads, and error handling.
- Added deterministic frontend tests for settings payload defaults and selected values.
- Extended view-model tests to explicitly cover generated response settings metadata passthrough and `sync.instances` repeat-marker behavior.

## Controls added

Primary controls:

- Target duration:
  - 3 minutes (`180`)
  - 5 minutes (`300`) default
  - 7 minutes (`420`)
- Learner level:
  - `beginner_review`
  - `genki_16` default
  - `lower_intermediate`
  - `intermediate`
- Lesson focus:
  - `balanced` default
  - `grammar_pattern`
  - `conversation_flow`
  - `vocabulary_reuse`
  - `natural_recap`

Advanced (optional) controls:

- Repetition intensity:
  - `light`
  - `standard` default
  - `heavy`
- Pause style:
  - `short`
  - `standard` default
  - `long`

All control values are limited to values supported by backend generation settings.

## Settings payload shape

Generated lesson requests now send:

```json
{
  "topic": "...",
  "settings": {
    "targetDurationSec": 300,
    "learnerLevel": "genki_16",
    "lessonFocus": "balanced",
    "repetitionIntensity": "standard",
    "pauseStyle": "standard"
  }
}
```

Frontend normalizes to supported values and backend defaults before sending, so unsupported values are not sent.

## Files changed

Frontend prototype:

- `learning-app/index.html`
- `learning-app/styles/main.css`
- `learning-app/scripts/app.js`

Frontend tests:

- `learning-app/tests/app.settings.test.js` (new)
- `learning-app/tests/lesson-view-model.phase7.test.js`

Documentation:

- `docs/MILESTONE_4_PHASE_2_RESULT.md` (new)

## Tests run

- `npm.cmd test`

## Test result

- Pass.

## Out-of-scope confirmation

Only Milestone 4 Phase 2 frontend controls were implemented.

Not implemented in this phase:

- Persistence/database
- Streaming generation
- Lesson library/history
- Saved preferences
- Accounts/authentication
- Deployment/infrastructure changes
- Debug/review panel
- Actual MP3-duration review as acceptance gate
- Lesson schema changes
- Audio package generation changes
- Phase 3 work
