# Milestone 6 Phase 9 Result: Internal Episode generationResult Contract

Date: 2026-06-12

## 1. Scope and Outcome

Phase 9 completed an internal service-level contract normalization for episode scaffolding responses.

Delivered outcome:

- Episode scaffolding branch responses are now normalized under a stable nested key: `generationResult`.
- Success and failure payloads use a consistent internal envelope shape for episode scaffolding mode.
- Existing legacy `shadowing_v1` behavior remains the default path when episode mode is not enabled.
- Public API behavior remains unchanged.

This phase is intentionally internal-only and backend service-level only.

## 2. Files Changed in the Implementation

Phase 9 implementation changes were limited to:

1. `server/generation/generateLessonService.js`
2. `tests/generation/service-flow.test.js`

No API route or frontend files were modified for this phase.

## 3. Internal Success Shape (Episode Branch)

When internal episode mode is enabled (`episodeMode: "scaffolding"`) and composition succeeds, the service returns:

- `status: "ok"`
- `requestId`
- `validationMeta`
	- `generationPath: "episode_scaffolding"`
	- `requestedTopic`
	- `settings`
	- `promptTopicLine`
	- `repeatExpansionDeferred`
	- `repairApplied: false`
	- `errorCodes: []`
	- `warningCodes: []`
- `generationResult`
	- `kind: "episode_v1_scaffolding"`
	- `formatVersion: "episode_v1"`
	- `episode`
	- `playbackSteps`
	- `playbackInstances`
	- `synthesisPlan`
	- `diagnostics`
		- `playbackStepCount`
		- `playbackInstanceCount`
		- `uniqueSynthesisRequestCount`
		- `compositionStages` including:
			- `episode_contract`
			- `playback_step_adapter`
			- `playback_instance_expander`
			- `episode_synthesis_planner`

## 4. Internal Failure Shape (Episode Branch)

When internal episode mode is enabled and scaffolding composition fails, the service returns:

- `status: "error"`
- `requestId`
- `retryable: false`
- `errorCodes`
- `userMessage`
- `validationMeta`
	- `generationPath: "episode_scaffolding"`
	- `episodeScaffoldingError.stage`
	- `episodeScaffoldingError.causeCode` (when available)
- `generationResult`
	- `kind: "episode_v1_scaffolding"`
	- `formatVersion: "episode_v1"`
	- `episode: null`
	- `playbackSteps: []`
	- `playbackInstances: []`
	- `synthesisPlan: null`
	- `diagnostics` with stage and error metadata

## 5. Legacy and API Stability Confirmations

Confirmed in implementation and tests:

1. Legacy `shadowing_v1` remains the default behavior when episode mode is not set.
2. Gate-off responses keep existing legacy service shape and do not include `generationResult`.
3. `POST /api/generate-lesson` remains unchanged.
4. No public request flags were added.
5. No episode mode exposure was added to public endpoint handling.

## 6. No Fake Runtime Artifact Data in Episode Contract

Confirmed by service-level tests:

1. No `audio`, `script`, or `sync` keys are present in `generationResult`.
2. Episode diagnostics do not include fake URLs.
3. Episode diagnostics do not include fake library or artifact record identifiers.

This keeps episode scaffolding outputs strictly composition-level and avoids misleading runtime artifact semantics.

## 7. Tests Added/Updated

Updated test file:

- `tests/generation/service-flow.test.js`

Phase 9-focused coverage includes:

1. Episode success response contains required `generationResult` stable shape.
2. Episode failure response contains `generationResult` with null/empty scaffolding fields and stage metadata.
3. `generationResult.diagnostics` counts match `playbackSteps`, `playbackInstances`, and `synthesisPlan` requests.
4. Episode branch still does not call legacy provider adapter.
5. Gate-off still returns existing legacy payload shape and does not add `generationResult`.
6. No `audio`/`script`/`sync` keys in episode `generationResult`.
7. No fake URLs or fake library/artifact identifiers in episode diagnostics.

Regression test file that remains green:

- `tests/generation/server-phase6-api.test.js`

## 8. npm Test Result

`npm test` was run.

Latest full-suite result:

- Tests: 372
- Passed: 360
- Failed: 0
- Skipped: 12

## 9. Explicitly Deferred to Phase 10+

Still deferred beyond Phase 9:

1. Public API exposure of episode mode selection.
2. Frontend/learning-app/player controls and episode rendering flows.
3. Library/persistence changes for mixed-format episode records.
4. Episode runtime audio synthesis and assembly.
5. Azure voice/runtime integration for episode generation.
6. Artifact writes/reads for episode outputs.
7. Real podcast prompt generation, dual-pass generation, streaming, deployment, and accounts.

