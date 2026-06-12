# Milestone 4 Phase 5 Result

Date: 2026-06-11

## Scope implemented

Phase 5 adds lightweight Japanese naturalness review metadata as warning/review signals only.

Implemented items:

- Added backend naturalness review validator (`server/generation/validators/naturalnessValidator.js`).
- Added 6 new naturalness warning codes to `server/generation/constants.js`.
- Integrated naturalness review into `generateLessonService.js`; result appears in `validationMeta.naturalnessReview` on successful generation.
- Extended `buildDeveloperReviewModel` in `prototype/scripts/lesson-view-model.js` to include `naturalnessReviewSummary`.
- Extended `renderDeveloperReviewPanel` in `prototype/scripts/app.js` to surface naturalness findings in the existing review panel.
- Added backend unit tests for each heuristic (`tests/generation/naturalness-validator.test.js`).
- Added service-flow tests confirming naturalness review appears on success, does not fail generation, and does not trigger repair (`tests/generation/service-flow.test.js`).
- Added frontend model tests confirming the review panel model tolerates and summarizes `naturalnessReview` (`prototype/tests/lesson-view-model.phase7.test.js`).

## Heuristics added

| Warning code | Description |
|---|---|
| `NATURALNESS_REPEATED_MASU_ENDINGS` | гЃѕгЃ™ ending appears in more than 60% of segments, suggesting low variety in sentence endings |
| `NATURALNESS_LOW_ENDING_VARIATION` | Fewer than 3 distinct sentence-ending types detected across all segments |
| `NATURALNESS_MISSING_PUNCTUATION` | More than 50% of segments (>10 chars) lack Japanese punctuation (гЂЃгЂ‚etc.) |
| `NATURALNESS_OVERLY_LONG_SEGMENTS` | More than 2 segments exceed the speaking-length threshold (150 chars for introduction; 120 chars for all other sections) |
| `NATURALNESS_TEXTBOOK_MARKERS` | More than 2 segments contain textbook grammar notation markers such as пЅћгЃџг‚ЉпЅћгЃџг‚Љ, пЅћгЃ¦гЃ„г‚‹ notation |
| `NATURALNESS_ABRUPT_NATURAL_SPEED` | Natural speed section introduces more than 50% new vocabulary that was not seen in shadowing/repeat_after sections |

All checks are simple token-level or character-level heuristics. No model calls are made.

## Where metadata appears

- `validationMeta.naturalnessReview` in the `POST /api/generate-lesson` API response:
  ```json
  {
    "naturalnessReview": {
      "warningCodes": ["NATURALNESS_REPEATED_MASU_ENDINGS"],
      "findings": [
        {
          "code": "NATURALNESS_REPEATED_MASU_ENDINGS",
          "severity": "review",
          "message": "гЃѕгЃ™ ending found in 70% of segments (7/10). Consider varying sentence endings for more natural pacing."
        }
      ],
      "caveat": "Heuristic review only. Do not treat as authoritative Japanese correctness judgment."
    }
  }
  ```
- Surfaced in the Phase 4 developer review panel (read-only, collapsed by default) showing warning count, codes, and finding messages when present.
- When `naturalnessReview` is absent or has no findings, no naturalness rows appear in the panel.

## Tests run

`npm.cmd test` (Windows)

## Test result

- All tests pass.
- Frontend (test:m1): 34 pass, 0 fail, 0 skip.
- Backend (test:m2): 277 pass, 0 fail, 12 skip.

## New tests added

### Backend: `tests/generation/naturalness-validator.test.js` (new file, 9 tests)

- `reviewNaturalness returns object with warningCodes and findings`
- `reviewNaturalness with null or undefined lesson returns empty warnings`
- `repeated masu endings flag as NATURALNESS_REPEATED_MASU_ENDINGS`
- `low ending variation flags as NATURALNESS_LOW_ENDING_VARIATION`
- `missing punctuation in many segments flags as NATURALNESS_MISSING_PUNCTUATION`
- `overly long segments flag as NATURALNESS_OVERLY_LONG_SEGMENTS`
- `textbook markers flag as NATURALNESS_TEXTBOOK_MARKERS`
- `abrupt natural_speed with novel vocabulary flags as NATURALNESS_ABRUPT_NATURAL_SPEED`
- `coherent lesson with natural punctuation produces fewer warnings`

### Backend: `tests/generation/service-flow.test.js` (4 tests added)

- `naturalness review metadata appears in successful generation response`
- `naturalness warnings do not cause generation failure or trigger repair`
- `naturalness review does not affect existing validation error behavior`
- `naturalness review tolerates missing natural_speed section`

### Frontend: `prototype/tests/lesson-view-model.phase7.test.js` (4 tests added)

- `buildDeveloperReviewModel includes naturalness review summary when present`
- `buildDeveloperReviewModel returns null for naturalness review when no findings`
- `buildDeveloperReviewModel tolerates missing naturalness review field`
- `buildDeveloperReviewModel tolerates malformed naturalness review`

## Skipped tests

The following pre-existing tests remain skipped due to environment constraints (unchanged from prior phases):

- Optional Azure speech smoke test (`RUN_AZURE_SPEECH_SMOKE` not set)
- ffmpeg/ffprobe-dependent audio package integration tests (9 tests)
- ffmpeg/ffprobe-dependent MP3 encode/probe integration test
- Phase 3 encode/probe integration test

## Confirmation: warnings are non-authoritative and non-blocking

- Naturalness findings have `severity: "review"` only.
- The naturalness review result is stored in `validationMeta.naturalnessReview` and does not affect `validationMeta.errorCodes` or `validationMeta.warningCodes` (which continue to reflect structural/language/duration/pedagogical results only).
- Naturalness warnings are never passed to repair logic. The repair decision depends solely on structural error codes and duration hard errors.
- Generation status is always `"ok"` when structural/language/pedagogical/duration validation passes, regardless of naturalness findings.
- Service tests explicitly verify that naturalness warnings do not cause generation failure and do not trigger the repair adapter.

## Files changed

Backend:

- `server/generation/validators/naturalnessValidator.js` (new)
- `server/generation/constants.js` (6 new warning codes added)
- `server/generation/generateLessonService.js` (import + call `reviewNaturalness`; include result in `buildSuccessPayload`)

Frontend prototype:

- `prototype/scripts/lesson-view-model.js` (add `summarizeNaturalnessReview`; add `naturalnessReviewSummary` to `buildDeveloperReviewModel`)
- `prototype/scripts/app.js` (display naturalness warning count, codes, and findings in `renderDeveloperReviewPanel`)

Tests:

- `tests/generation/naturalness-validator.test.js` (new)
- `tests/generation/service-flow.test.js` (4 tests added)
- `prototype/tests/lesson-view-model.phase7.test.js` (4 tests added)

Documentation:

- `docs/MILESTONE_4_PHASE_5_RESULT.md` (this file)

## Out-of-scope confirmation

Not added in this phase:

- Model-assisted review вЂ” no LLM calls for naturalness review
- Lesson rewriting or repair based on naturalness findings
- Editing UI or manual review notes
- Persistence, database, lesson library, or saved review corpus
- Accounts, authentication, deployment, background jobs, or streaming
- Audio regeneration
- Lesson schema changes
- Phase 6 calibration work or any broadening beyond Phase 5 scope
