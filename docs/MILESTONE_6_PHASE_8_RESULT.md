# Milestone 6 Phase 8 Result: Runtime-Gated Backend Episode Scaffolding Integration

Date: 2026-06-12

## 1. Scope and Outcome

Phase 8 completed a backend/service-level integration slice for the existing `episode_v1` scaffolding chain.

Delivered outcome:

- Added an internal runtime gate in generation service to opt into episode scaffolding composition.
- Kept current legacy `shadowing_v1` generation as the default path.
- Kept public API behavior unchanged.
- Added focused service-level tests proving branch behavior and failure semantics.

Out of scope (still excluded):

- Frontend controls or rendering changes.
- Public API flags or response-shape changes.
- Library/persistence changes.
- Azure calls and runtime episode audio synthesis.
- Artifact writes from episode branch.
- Streaming/deployment/accounts.
- Dual-pass generation and real podcast drill prompt generation.

## 2. What Phase 8 Added

### 2.1 Internal Service Gate

In `createGenerateLessonService(env, options)`, an internal opt-in option is now supported:

- `episodeMode: "scaffolding"`

Behavior:

- Default (gate not set): existing legacy generation flow remains active.
- Opt-in (gate set to `"scaffolding"`): service calls `composeEpisodeScaffolding` and returns a bounded scaffolding payload for service-level/test use.

### 2.2 Episode Branch Success Payload

When the episode gate is enabled and composition succeeds, the service returns:

- `status`, `requestId`
- `episode`
- `playbackSteps`
- `playbackInstances`
- `synthesisPlan`
- `validationMeta.generationPath = "episode_scaffolding"`
- `validationMeta.repeatExpansionDeferred`

### 2.3 Episode Branch Failure Payload

When composition fails, the service returns a clear error payload:

- top-level error code from composer path (e.g. `EPISODE_SCAFFOLDING_COMPOSITION_INVALID`)
- `validationMeta.generationPath = "episode_scaffolding"`
- `validationMeta.episodeScaffoldingError.stage`
- `validationMeta.episodeScaffoldingError.causeCode` (when available)

## 3. Files Changed in Phase 8 Implementation

1. `server/generation/generateLessonService.js`
2. `tests/generation/service-flow.test.js`

No other implementation files were changed for Phase 8 runtime gating.

## 4. Legacy Default and API Stability Confirmations

### 4.1 Legacy `shadowing_v1` Remains Default

Confirmed:

- Without `episodeMode: "scaffolding"`, the service continues to use the existing legacy provider-backed path.
- Existing legacy behavior and response expectations remain intact.

### 4.2 `POST /api/generate-lesson` Remains Unchanged

Confirmed:

- No public request flag added.
- No API request-shape changes.
- No API response-shape changes.
- No changes to `server/index.js` were required for Phase 8.

## 5. Tests Added/Updated

Updated file:

- `tests/generation/service-flow.test.js`

Phase 8-focused service tests cover:

1. Internal gate off preserves existing legacy service behavior.
2. Internal gate on selects episode scaffolding branch.
3. Episode branch does not call the legacy provider adapter.
4. Episode branch returns `episode`, `playbackSteps`, `playbackInstances`, and `synthesisPlan`.
5. Role voice mapping is applied in synthesis planning.
6. `repeatCount` expands to expected playback instances.
7. Invalid episode contract fails clearly.
8. Missing role voice mapping fails clearly.

API regression coverage remains in existing tests (including `tests/generation/server-phase6-api.test.js`) and remains green.

## 6. npm Test Result

`npm test` was run for this result update.

Latest full-suite result:

- Tests: 370
- Passed: 358
- Failed: 0
- Skipped: 12

## 7. What Remains Deferred to Phase 9+

The following remain explicitly deferred beyond Phase 8:

1. Public API exposure of episode path selection.
2. Frontend controls and `episode_v1` rendering.
3. Library mixed-format support and persistence behavior changes.
4. Runtime episode audio synthesis and assembly.
5. Azure voice environment expansion for episode runtime.
6. Artifact write/read integration for episode outputs.
7. Real podcast drill LLM prompt generation.
8. Dual-pass generation.

## 8. Recommended Next Step

Proceed to a bounded Phase 9 service/API contract-shaping slice behind a feature gate, while still preserving legacy default behavior and without enabling frontend default exposure yet.
