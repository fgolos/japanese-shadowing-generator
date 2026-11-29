# Duration Budgeting (Observational, Estimated + Measured)

Episode runtime is no longer a controlled target. The exact-minute-duration
target model and the whole-practice **replay-pass product model** have both been
**removed**. How much unique content an episode contains is chosen up front by
`practiceLength` (`short` | `normal` | `long`); the resulting runtime is a
best-effort, **observational** consequence of that content volume. Since
issue #82 the creation form offers no length choice: a request without an
explicit `practiceLength` creates a **long** episode.

Duration budgeting therefore only ever *observes* (estimates/measures) the
playback duration of the already-built canonical episode. It never duplicates
playback steps into additional practice passes, never scales pauses to hit a
runtime, never pads with silence, and never invents, drops, rewrites, or reorders
content. It also never alters source-bound answers, vocabulary, grounding
decisions, or the dialogue/ruby gates.

Observation runs in two phases:

1. **Estimated (pre-synthesis) observation** — deterministic, before any speech
   is synthesized.
2. **Measured (post-synthesis) observation** — uses the durations of speech that
   was **already synthesized for the episode**. It performs **no additional
   speech-provider call**.

## Content volume vs. runtime

`practiceLength` selects the number of UNIQUE generated items per drill format
(`server/generation/drillCoreProfiles.js`):

| drill format        | short | normal | long |
| ------------------- | ----- | ------ | ---- |
| progressive pairs   | 5     | 8      | 12   |
| vocabulary items    | 5     | 7      | 10   |
| transformation items| 5     | 8      | 12   |
| dialogue lines      | 6     | 8      | 12   |

`normal` preserves the historical baseline; **`long` is the default** for any
request that does not name a length (issue #82). `short` and `normal` remain
valid explicit API inputs. A legacy `targetDurationSec` is still
accepted purely for backward compatibility and mapped to a `practiceLength`
(`180 -> short`, `300 -> normal`, `420 -> long`); an explicit valid
`practiceLength` always wins. The legacy mapping never activates replay passes,
silence filling, or exact-duration budgeting.

## Composition stage order

The generation service reports the canonical composition stages in execution
order (`generationResult.diagnostics.compositionStages`):

```
episode_contract
playback_step_adapter
episode_duration_budget      <-- estimated (pre-synthesis) observation
playback_instance_expander
episode_synthesis_planner
```

`episode_duration_budget` sits after the playback-step adapter and before
instance expansion. Because observation never mutates the playback steps, the
budgeted plan is identical to the plan the instances are expanded from.

### Progress lifecycle

- `episode_composed` is immediately followed by `duration_budgeted` (the
  estimated observation is finalised as part of composition).
- `audio_generated` is immediately followed by `duration_calibrated` (the
  measured observation is finalised as part of audio generation).

Transcript-only generation never emits `audio_generated`, so it never emits
`duration_calibrated`.

## Estimated observation

`server/generation/episodeDurationBudgeter.js` — `budgetPlaybackSteps(steps, options)`.

- The deterministic estimator (`char_rate_v1`) predicts per-step speech length
  from text. A custom estimator can be injected via `options.estimateSpeechMs`;
  invalid/non-finite values fall back to the deterministic estimate per step.
- The returned playback steps are the input steps **unchanged** (only re-sequenced
  for dense playback order). There is exactly **one** pass over the unique content
  (`passCount: 1`) and no budgeting lever is ever applied (`appliedStrategy: []`).
- `options.basis` selects `"estimated"` (default) or `"measured_synthesis"`.

## Measured observation

`server/generation/measuredDurationCalibration.js` —
`calibrateEpisodeDurationFromSynthesis(input)`.

After synthesis, the audio package re-estimates the playback plan using the
**measured** duration of each already-synthesized request:

- This observational pass also runs for own-text episodes, including legacy
  fixed-pause plans. Adaptive own-text pause windows are calibrated separately
  from the trimmed PCM speech samples; for those episodes, this pass supplies
  diagnostics without replacing the adaptive calibrated playback plan.
- Own-text policy v2 measures each immutable Japanese reference after trailing
  PCM silence is trimmed. Paragraph recall uses the following full paragraph;
  full performance aggregates the title (if any) and each paragraph once. Its
  response window has no cue, while the other four window types retain the
  56 ms cue outside useful silence. The final assembler and timing-map validator
  enforce the measured windows and the existing PCM assembly limit.
- `measuredSpeechMs(result)` reads the measured duration from a synthesis result
  in priority order: top-level `durationMs` (mock) -> `diagnostics.durationMs`
  (azure) -> a PCM WAV-buffer parse -> `NaN`. A missing measurement triggers the
  deterministic per-step fallback and increments `missingMeasurementCount`.
- Re-estimation runs over the pre-budget **source** playback steps with a measured
  estimator (`basis: "measured_synthesis"`), then rebuilds instances and the
  synthesis plan. The steps are never duplicated or reordered, so the plan is
  unchanged apart from benign re-sequencing.
- **No second synthesis call.** The rebuilt synthesis plan reuses the initial
  synthesis keys. If any source step lacks an initial synthesis key, re-estimation
  **fails closed** with `EPISODE_DURATION_CALIBRATION_INVALID` rather than
  inventing a new synthesis identity.

## Public diagnostics

All three objects are whitelisted for persistence and contain **no** raw text,
synthesis keys, voices, provider endpoints, keys, or exception messages. None of
them carry a runtime target, target band, or acceptance ratio.

### `durationBudget` (estimated)

```
schemaVersion: "duration_budget_v1"
basis: "estimated"
status: "observational"
estimatorVersion: "char_rate_v1"
estimatedDurationSec, estimatedAfterSec
passCount (always 1), appliedStrategy (always []), warnings (always [])
```

### `measuredDurationBudget` (measured)

```
schemaVersion: "duration_budget_v1"
basis: "measured_synthesis"
status: "observational" | "unavailable"
estimatorVersion: "char_rate_v1"
estimatedDurationSec, projectedAfterSec
passCount (always 1), appliedStrategy (always [])
replanApplied
measuredSpeechItemCount, missingMeasurementCount
estimatedToMeasuredSpeechRatio
warnings
```

When re-estimation does not run (transcript-only, or no pre-budget source), the
measured budget is reported with `status: "unavailable"`.

### `durationReview` (derived)

`server/generation/durationReview.js` — `buildDurationReview(input)`. Reports the
observed durations and their relationships for transparency, plus the selected
`practiceLength`. It never compares runtime to a target band and never classifies
a run as short/long/over/under.

```
basis: "observational"
practiceLength
estimatedDurationSec, actualAudioDurationSec, syncDurationSec
estimateToActualDeltaSec, estimateToActualRatio
syncToAudioDeltaSec
calibrationApplied, calibrationStatus   ("not_run" when no recalibration ran)
```

## Warnings

- `DURATION_MEASURED_DATA_INCOMPLETE` — one or more requests lacked a measured
  duration (`missingMeasurementCount > 0`); the deterministic per-step estimate
  was used for those.

There are no `limited` / `unreachable` / `mandatory-content-exceeds-target`
warnings: with no runtime target there is nothing to be unreachable, and content
volume is fixed by `practiceLength` before any observation runs.
