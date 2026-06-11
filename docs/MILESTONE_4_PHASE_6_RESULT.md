# Milestone 4 Phase 6 Result

Date: 2026-06-11

## Scope implemented

Phase 6 is completed as a conservative duration calibration pass focused on process and evidence quality.

Implemented items:

- Documented a repeatable calibration workflow using existing response metadata.
- Defined a sample collection matrix across topic types, target durations, and generation settings.
- Defined the exact fields to record from `validationMeta.durationReview` and related diagnostics.
- Defined how to compare estimated duration versus actual audio duration using ratio and delta metrics.
- Defined decision gates for when to adjust `BASE_MS_PER_CHAR` versus when to add provider/voice-specific calibration constants.
- Confirmed no automatic regeneration is introduced in this phase.

No generation behavior, prompt behavior, provider behavior, audio generation behavior, frontend controls, or schema behavior was changed in Phase 6.

## Calibration goal

Use observed `estimatedDurationSec` and `actualAudioDurationSec` from generated responses to determine whether duration estimation is consistently biased and whether any constant tuning is justified.

This phase is intentionally evidence-first:

- measure
- review
- decide

It does not implement automatic correction loops.

## Current duration signals available

The system already exposes the needed review fields in `validationMeta.durationReview`:

- `targetDurationSec`
- `targetMinSec`
- `targetMaxSec`
- `estimatedDurationSec`
- `actualAudioDurationSec`
- `syncDurationSec`
- `actualDeltaSec`
- `actualBand`

The pre-audio estimate path and post-audio review path remain separate by design:

- estimated duration is used for generation-time validation and repair decisions
- actual audio duration is used for post-generation review and calibration evidence

## Calibration sample collection workflow

1. Use generated lesson mode (`POST /api/generate-lesson`) with review panel visible.
2. Run controlled batches with fixed settings for each target duration bucket:
   - `180`
   - `300`
   - `420`
3. For each target duration, sample at least the following topic types:
   - everyday broad topic
   - grammar-pattern topic
   - situation topic
   - vocabulary-constrained topic
   - narrow operational topic
4. Keep `learnerLevel`, `lessonFocus`, `repetitionIntensity`, and `pauseStyle` fixed per batch so duration drift can be attributed more cleanly.
5. Record one row per successful generation in a calibration sheet (CSV or markdown table).
6. Include speech/generation mode and provider context from diagnostics to avoid mixing incomparable samples.
7. Review by slices:
   - per target duration
   - per speech mode/provider
   - per voice (if applicable in diagnostics)

Recommended minimum sample size before any tuning proposal:

- at least 30 successful rows total
- at least 10 rows for each target duration bucket
- at least 10 rows for each provider/voice slice under consideration

## Suggested sample topics/settings

Use this baseline topic set for each duration bucket:

- talking about weekend plans
- tari tari suru
- ordering at a cafe
- health and sleep habits
- asking a coworker to reschedule a meeting

Run each with stable baseline settings first:

- `learnerLevel: genki_16`
- `lessonFocus: balanced`
- `repetitionIntensity: standard`
- `pauseStyle: standard`

Optional second pass (only after baseline pass completes):

- repeat with `repetitionIntensity: light` and `heavy`
- repeat with `pauseStyle: short` and `long`

This isolates whether estimate bias is mostly text-density related, pause-policy related, or provider/voice related.

## Fields to record per sample

Record these fields directly from API response metadata.

From `validationMeta.durationReview`:

- `targetDurationSec`
- `targetMinSec`
- `targetMaxSec`
- `estimatedDurationSec`
- `actualAudioDurationSec`
- `syncDurationSec`
- `actualDeltaSec`
- `actualBand`

From `validationMeta`:

- `settings`
- `calculatedEstimatedDurationSec` (if present, should align with duration review estimate)

From `diagnostics`:

- `speechMode`
- `provider`
- `speechProvider` (if present)
- `playbackInstanceCount`
- `uniqueSynthesisRequestCount`
- `audioDurationMs`
- `syncDurationMs`
- `durationDeltaMs`

Run context (manual columns):

- timestamp
- topic
- generation mode
- notes (unexpected behavior, obvious outlier reason)

## Estimate-vs-actual comparison method

For each row with both estimate and actual available:

- `estimateDeltaSec = estimatedDurationSec - actualAudioDurationSec`
- `estimateActualRatio = estimatedDurationSec / actualAudioDurationSec`

Interpretation:

- ratio near `1.00` and small absolute delta indicates good calibration
- ratio above `1.00` means estimate tends high (predicts longer than real audio)
- ratio below `1.00` means estimate tends low (predicts shorter than real audio)

Recommended review bands for calibration triage:

- `close`: ratio in `[0.95, 1.05]`
- `estimate_high`: ratio `> 1.05`
- `estimate_low`: ratio `< 0.95`
- `unavailable`: estimate or actual missing/non-finite

Use median ratio and median absolute delta as primary decision metrics. Keep mean as secondary due to outlier sensitivity.

## Decision gates for tuning constants

Keep `BASE_MS_PER_CHAR` unchanged unless evidence is stable and directional.

Adjust global `BASE_MS_PER_CHAR` only if all are true:

- enough samples collected (minimums above)
- dominant provider/voice slice shows consistent ratio drift
- drift is directionally stable across all three target durations
- median ratio falls outside `[0.95, 1.05]`
- no obvious confound from changed pause/repetition settings

Introduce provider/voice-specific calibration constants only if all are true:

- global constant is acceptable for one provider/voice slice but not another
- each affected slice has enough independent samples
- slice-level drift remains stable after removing outliers
- diagnostics clearly separate provider/voice identity

When neither gate is met:

- keep constants unchanged
- continue gathering samples

## Observations from currently available evidence

Current repository evidence is not a production-like calibration set.

Available examples in tests and fixtures are deterministic and limited, for example:

- estimate `292` vs actual `305` in test wiring
- boundary classification checks for short/long/valid bands

These are useful for behavior verification, but insufficient for reliable constant tuning.

Phase 6 therefore leaves `BASE_MS_PER_CHAR` unchanged and does not add provider-specific constants.

## Why no automatic regeneration in Phase 6

Automatic post-audio regeneration is intentionally excluded in this phase because:

- calibration quality is currently data-limited
- regeneration would add cost and latency
- regeneration introduces additional control complexity and acceptance ambiguity
- it should be designed only after clear miss-frequency evidence exists

Phase 6 is deliberately a measurement-and-decision phase, not a regeneration phase.

## Tests run

- `npm.cmd test`

## Test result

- Pass.

## Skipped tests

Environment-dependent optional tests remain skipped when prerequisites are not available (for example optional Azure smoke and ffmpeg/ffprobe-dependent cases).

## Files changed

- `docs/MILESTONE_4_PHASE_6_RESULT.md` (new)

## Constants changed

- None.
- `BASE_MS_PER_CHAR` remains unchanged.

## Out-of-scope confirmation

Not added in this phase:

- automatic regeneration
- post-audio retry
- prompt rewrite/prompt behavior changes
- provider behavior changes
- audio generation changes
- frontend control changes
- persistence/database/lesson library/accounts/deployment
- background jobs/streaming
- analytics storage
- lesson schema changes
- broader future-milestone work
