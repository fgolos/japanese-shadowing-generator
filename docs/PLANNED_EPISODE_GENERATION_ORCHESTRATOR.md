# Planned Episode Generation Orchestrator (Phase 2B)

## Scope

Phase 2B adds a planner-aware orchestration pipeline that connects
the universal episode planner architecture to the existing finalized generation
service. As of Phase 5 it is wired **end to end** behind
`POST /api/generate-episode`, which is the only generation endpoint.

The orchestrator is **planner-agnostic**: it consumes any injected planner that
implements `{ planEpisode(normalizedRequest) }`. As of Phase 3 this may be the
deterministic mock planner (`mockEpisodePlanner.js`) **or** the real multimodal
AI planner (`aiEpisodePlanner.js`); the orchestrator code is unchanged and is
unaware of which planner it was given. The runtime selects the planner via
`EPISODE_PLANNER_MODE` and drives the orchestrator from
`POST /api/generate-episode`.

Two new modules plus the shared compatibility profile make up this phase:

- `server/generation/plannedGenerationExecutor.js` — the single boundary that
  deterministically translates a validated `planned_generation_input_v1` into the
  input shape the existing `generateLessonService` already accepts, then invokes
  that injected service.
- `server/generation/plannedEpisodeGenerationOrchestrator.js` — runs the full
  stage pipeline from a universal request to a generated episode.
- `server/generation/generatorCompatibilityProfiles.js` — the single source of
  truth for generator compatibility constants (currently the vocabulary
  per-duration term capacity), shared by the adapter and the
  `planned_generation_input_v1` contract.

Nothing in `server/index.js`, the source-category router
(`contentSourcePracticeRouter.js`), the provider adapter, the finalized format
generators, the prompt builders, the episode output contracts, audio generation,
artifact storage, or the UI is changed. The existing `generateLessonService` is
invoked through dependency injection; its implementation is untouched.

## Stage pipeline

```
universal request
  → input_validation        (normalizeEpisodeInputRequest)
  → planning                (planner.planEpisode — always awaited)
  → plan_validation         (validateEpisodePlan — independent re-check)
  → adaptation              (adaptEpisodePlanToGenerationInput)
  → planned_input_validation(validatePlannedGenerationInput — independent re-check)
  → execution               (executor.execute → generateLessonService.generateLesson)
```

Each stage is entered in order and the pipeline **stops on the first failure**.
The planner is **always awaited**, so a future asynchronous real planner is a
drop-in replacement. `planner.planEpisode` and `executor.execute` are each
invoked **at most once**; the orchestrator itself never retries a stage. (The AI
planner may ask its model again inside that single `planEpisode` call when an
answer fails validation; see `AI_EPISODE_PLANNER.md`.)

## Dependency injection

`createPlannedEpisodeGenerationOrchestrator(options)` accepts:

- `planner` — `{ planEpisode(normalizedRequest) }` (required). May be the mock
  planner or the real AI planner; the orchestrator does not distinguish.
- `executor` — `{ execute(plannedGenerationInput, runtimeOptions) }` (required).
- `normalizeRequest` — defaults to `normalizeEpisodeInputRequest`.
- `validatePlan` — defaults to `validateEpisodePlan`.
- `adaptPlan` — defaults to `adaptEpisodePlanToGenerationInput`.
- `validatePlannedInput` — defaults to `validatePlannedGenerationInput`.

`createPlannedGenerationExecutor(options)` accepts `generationService`
(`{ generateLesson(input, runtimeOptions) }`), injected so the executor never
instantiates `createGenerateLessonService` itself.

## Executor translation

The executor enforces validation, then deterministically translates the validated
planned input into the existing service input. The common fields are fixed:

```
{
  formatVersion: "episode_v1",
  episodeType: "podcast_drill",
  episodeGenerationMode: "real",
  canonicalEpisodeType,   // from the planned input
  targetDurationSec,
  settings
}
```

Format-specific fields:

| Format                       | Added service-input fields                                        |
| ---------------------------- | ----------------------------------------------------------------- |
| `dialogue_practice`          | `topic`, `grammarFocus`, `learnerBoundaryText`, `bannedConcepts`  |
| `progressive_sentence_drill` | `topic`, `grammarTarget`, `learnerLevel`, `topicPreferences`      |
| `vocabulary_drill`           | `topic`, `learnerLevel`, `contentSource`, `vocabularyTerms`       |
| `transformation_drill`       | `topic`, `image` (single), `optionalInstruction`                  |

The executor **never** calls `contentSourcePracticeRouter` and never infers or
re-selects a format: the planned input already names the format and canonical
episode type. The vocabulary `contentSource` is a private compatibility
discriminator passed straight to the existing vocabulary generator path; it is
**not** a universal-request content source and is never reflected back into the
universal request.

## Transformation execution and images

Transformation execution accepts **any number of images**, like every other
practice format:

- **Zero images** routes to the service's instruction-only analysis path. The
  `textbookExerciseAnalyzer` derives a deterministic analysis from the required
  `optionalInstruction` (the generative, non-source-bound path), so the format is
  testable and usable without an uploaded worksheet.
- **One or more images** are forwarded, in order, as the `images` array and
  drive the source-bound path. The analyzer sends them to the provider in a
  single request and treats them as one worksheet. With several images every
  analyzed item must name the image it was read from (`sourceImageIndex`,
  1-based, never decreasing through the item list); the analyzer validates that
  and records it as `provenance.imageId` (`image-1`, `image-2`, ...). A missing,
  out-of-range, or out-of-order index fails closed with
  `TEXTBOOK_SOURCE_BINDING_VIOLATION`. No image is dropped.

A single image produces the same analysis prompt, provider request, and
provenance (`image-1`) as before multi-image support was added.

## Result shapes

### Success

```
{
  ok: true,
  generationResult,            // the existing service output, passed through
                               // unchanged (preserves the existing service
                               // contract and any service metadata it returns)
  orchestrationMeta: {
    schemaVersion: "planned_episode_orchestration_v1",
    requestedPracticeFormat,
    selectedPracticeFormat,
    canonicalEpisodeType,
    groundingMode,
    plannerConfidence,
    stages: [ ...completed stage names ]
  }
}
```

### Failure

```
{
  ok: false,
  stage,                       // the exact stage that failed
  errorCodes: [ orchestrationCode, ...safe underlying codes ],
  userMessage,
  diagnostics?                 // only when present and safe
}
```

## Leakage boundaries

The orchestrator distinguishes between data it **owns** and the successful
service result it **passes through**.

- **Orchestrator-owned metadata is sanitized.** `orchestrationMeta` carries only
  safe scalar provenance (format identifiers, grounding mode, planner
  confidence, schema version, and the list of completed stage names). It never
  exposes the normalized request, the episode plan, the planned generation
  input, raw input text, image data URLs, prompts, or raw provider output.

- **Failure results are sanitized.** On failure the orchestrator returns the
  failing stage, a generic `userMessage`, and an `errorCodes` array consisting of
  one orchestration code prefixed onto a sanitized set of underlying codes
  (uppercase letters, digits, and underscores only; everything else is
  discarded). Thrown stage dependencies — `normalizeRequest`, the planner,
  `validatePlan`, `adaptPlan`, `validatePlannedInput`, and the executor — are
  caught and reduced to a single stage-level orchestration code; their messages
  and stack traces are never surfaced. The executor likewise replaces a failed
  service result with a generic message and a sanitized failure summary, so no
  raw service failure metadata (user messages, prompt topic lines, diagnostics,
  nested provider output, or image data URLs) reaches the orchestrator result.

- **The successful `generationResult` is passed through unchanged.** It is the
  existing service output and preserves the existing service contract, including
  whatever metadata that contract already returns. This phase does not strip,
  rewrite, or make any claim about the contents of a successful service result;
  it only guarantees that orchestrator-owned metadata and failure results are
  sanitized.

## Progress events

When `runtimeOptions.onProgress` is provided, the orchestrator emits
orchestration-scope events as it enters each stage:

```
{ scope: "orchestration", stage }
```

and forwards the downstream `generateLessonService` progress as generation-scope
events:

```
{ scope: "generation", stage, elapsedMs }
```

A throwing progress consumer **never** fails generation; every callback
invocation is wrapped defensively.

## Error taxonomy

Orchestrator codes (`PLANNED_ORCHESTRATION_ERROR_CODES`), each prefixed onto the
safe underlying codes from the failing stage:

- `PLANNED_ORCHESTRATION_INPUT_INVALID` — request normalization failed.
- `PLANNED_ORCHESTRATION_PLANNER_FAILED` — planner returned a failure (or is
  unavailable).
- `PLANNED_ORCHESTRATION_PLANNER_THROWN` — planner threw (sanitized).
- `PLANNED_ORCHESTRATION_PLAN_INVALID` — the returned plan failed independent
  validation.
- `PLANNED_ORCHESTRATION_ADAPTATION_FAILED` — adaptation failed.
- `PLANNED_ORCHESTRATION_PLANNED_INPUT_INVALID` — the planned input failed
  independent re-validation.
- `PLANNED_ORCHESTRATION_EXECUTION_FAILED` — the executor returned a failure (or
  is unavailable).
- `PLANNED_ORCHESTRATION_EXECUTOR_THROWN` — the executor threw (sanitized).

Executor codes (`PLANNED_EXECUTION_ERROR_CODES`): `PLANNED_EXECUTION_INPUT_INVALID`,
`PLANNED_EXECUTION_SERVICE_UNAVAILABLE`,
`PLANNED_EXECUTION_SERVICE_THROWN`, `PLANNED_EXECUTION_GENERATION_FAILED`.

## What this phase is not

- It is **not** wired into `/api/generate-lesson` or any UI.
- It does **not** implement the real AI planner. Phase 3 will implement a real
  planner provider behind the same `planEpisode(normalizedRequest)` interface;
  the orchestrator consumes it as a drop-in replacement for the mock planner.
- It does **not** change any finalized generator, prompt builder, episode output
  contract, audio/artifact path, or the source-category router.

## Phase 4 runtime composition and HTTP wiring

As of Phase 4 the orchestrator is composed and served at runtime by
`server/generation/plannedEpisodeRuntime.js`. That module:

- resolves the planner from `EPISODE_PLANNER_MODE` (`mock` | `ai`), never from
  `GENERATION_MODE`, and surfaces an invalid value instead of falling back;
- builds the default `plannedGenerationExecutor` (which requires a generation
  service) unless an executor or a complete orchestrator is injected;
- builds the `plannedEpisodeGenerationOrchestrator` from the planner and
  executor, or uses an injected one.

The HTTP server wires the resulting orchestrator into the universal
`POST /api/generate-episode` endpoint. The endpoint maps orchestration failures
to HTTP status by stage: `input_validation` → 400 (non-retryable);
`planning` → 504 when the error codes include `EPISODE_PLANNER_PROVIDER_TIMEOUT`,
otherwise 502 (both retryable); `plan_validation`, `adaptation`,
`planned_input_validation`, and `execution` → 422 (non-retryable); any unmapped
stage → a generic 500. On success the endpoint finalizes the result, generates
real audio/artifacts, and saves to the library. With `?streamProgress=1` it
forwards orchestration milestones as NDJSON before the final result event.

The orchestrator, executor, and their contracts were **not** modified in Phase 4;
only composition and HTTP/UI wiring were added. Legacy `POST /api/generate-lesson`
remains operational and unchanged. See `docs/PHASE_4_REAL_END_TO_END_TEST.md`.
