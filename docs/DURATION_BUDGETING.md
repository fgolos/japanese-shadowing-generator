# Duration Budgeting (Estimated + Measured)

This document describes how episode playback duration is budgeted toward the
requested `targetDurationSec`. Budgeting operates entirely on **playback
artefacts** (playback steps, instances, pauses, and practice passes). It never
changes the canonical episode's unique teaching content, and it never alters
source-bound answers, vocabulary, grounding decisions, or the dialogue/ruby
gates.

Budgeting runs in two phases:

1. **Estimated (pre-synthesis) budgeting** — deterministic, before any speech is
   synthesized.
2. **Measured (post-synthesis) recalibration** — uses the durations of speech
   that was **already synthesized for the episode**. It performs **no additional
   speech-provider call**.

## Composition stage order

The generation service reports the canonical composition stages in execution
order (`generationResult.diagnostics.compositionStages`):

```
episode_contract
playback_step_adapter
episode_duration_budget      <-- estimated (pre-synthesis) budgeting
playback_instance_expander
episode_synthesis_planner
```

`episode_duration_budget` sits after the playback-step adapter and before
instance expansion: the estimated budget decides how many practice passes,
repeats, and pauses the playback steps carry, and expansion/synthesis planning
then build the concrete instances and (deduplicated) synthesis requests.

### Progress lifecycle

The progress log surfaces the duration-budget lifecycle deterministically:

- `episode_composed` is immediately followed by `duration_budgeted` (the
  estimated budget is finalised as part of composition).
- `audio_generated` is immediately followed by `duration_calibrated` (the
  measured recalibration is finalised as part of audio generation).

Transcript-only generation never emits `audio_generated`, so it never emits
`duration_calibrated`.

## Estimated budgeting

`server/generation/episodeDurationBudgeter.js` — `budgetPlaybackSteps(steps, options)`.

- The deterministic estimator (`char_rate_v1`) predicts per-step speech length
  from text. A custom estimator can be injected via `options.estimateSpeechMs`;
  invalid/non-finite values fall back to the deterministic estimate per step.
- The budgeter scales playback toward the target by replaying the whole practice
  set in additional passes and by scaling bounded pauses. It never invents,
  drops, or rewrites unique content, and it never pads with silence beyond the
  bounded pause maximum.
- `options.basis` selects `"estimated"` (default) or `"measured_synthesis"`.

## Measured recalibration

`server/generation/measuredDurationCalibration.js` —
`calibrateEpisodeDurationFromSynthesis(input)`.

After synthesis, the audio package recalibrates the playback plan using the
**measured** duration of each already-synthesized request:

- `measuredSpeechMs(result)` reads the measured duration from a synthesis result
  in priority order: top-level `durationMs` (mock) -> `diagnostics.durationMs`
  (azure) -> a PCM WAV-buffer parse -> `NaN`. A missing measurement triggers the
  deterministic per-step fallback and increments `missingMeasurementCount`.
- Recalibration re-budgets from the pre-budget **source** playback steps with a
  measured estimator (`basis: "measured_synthesis"`), then rebuilds instances and
  the synthesis plan.
- **No second synthesis call.** The rebuilt synthesis plan reuses the initial
  synthesis keys. If any source step lacks an initial synthesis key, recalibration
  **fails closed** with `EPISODE_DURATION_CALIBRATION_INVALID` rather than
  inventing a new synthesis identity.

## Public diagnostics

All three objects are whitelisted for persistence and contain **no** raw text,
synthesis keys, voices, provider endpoints, keys, or exception messages.

### `durationBudget` (estimated)

```
schemaVersion: "duration_budget_v1"
basis: "estimated"
status: "skipped" | "unchanged" | "applied" | "limited"
estimatorVersion: "char_rate_v1"
targetDurationSec, targetMinSec, targetMaxSec
estimatedBeforeSec, estimatedAfterSec
appliedStrategy, passCount, ratio, warnings
```

### `measuredDurationBudget` (measured)

```
schemaVersion: "duration_budget_v1"
basis: "measured_synthesis"
status: "applied" | "unchanged" | "limited" | "unavailable"
estimatorVersion: "char_rate_v1"
targetDurationSec, targetMinSec, targetMaxSec
projectedBeforeSec, projectedAfterSec
appliedStrategy, passCount, ratio
replanApplied
measuredSpeechItemCount, missingMeasurementCount
estimatedToMeasuredSpeechRatio
warnings
```

When recalibration does not run (transcript-only, or missing budget/target), the
measured budget is reported with `status: "unavailable"`.

### `durationReview` (derived)

`server/generation/durationReview.js` — `buildDurationReview(input)`. Compares
the target band against the estimate, the actual audio, and the sync duration:

```
targetDurationSec, targetMinSec, targetMaxSec
estimatedDurationSec, actualAudioDurationSec, syncDurationSec
actualDeltaSec, actualBand
estimatedDeltaSec, estimatedBand
estimateToActualDeltaSec, estimateToActualRatio
syncToAudioDeltaSec
calibrationApplied, calibrationStatus   ("not_run" when no recalibration ran)
```

## Warnings, `limited`, and `unreachable`

- `DURATION_MANDATORY_CONTENT_EXCEEDS_TARGET` — the mandatory (non-practice)
  content alone already exceeds the target. Status becomes `limited`.
- `DURATION_TARGET_UNREACHABLE_WITHIN_LIMITS` — even the maximum number of whole
  practice passes with bounded pauses cannot reach the band. Status becomes
  `limited`; the target is **not** padded with silence.
- `DURATION_MEASURED_DATA_INCOMPLETE` — one or more requests lacked a measured
  duration (`missingMeasurementCount > 0`); the deterministic per-step estimate
  was used for those.

`limited` always succeeds (it never fails generation) and never introduces silence
filler or new content — it simply reports that the band could not be reached
within the allowed levers.
