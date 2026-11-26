# Milestone 6 Phase 9 Plan: Runtime-Compatible Episode Contract Shape (Feature-Gated)

Date: 2026-06-12

## 1. Phase Boundary

This phase defines a bounded contract-shaping slice only for episode_v1 scaffolding outputs behind a feature gate.

In scope for this phase:

- Define a stable internal service payload contract for episode_v1 scaffolding outputs.
- Normalize episode branch success and failure payloads into one explicit internal contract envelope.
- Keep legacy shadowing_v1 default behavior unchanged.
- Keep public API behavior unchanged in this phase.
- Add tests that lock the internal contract shape and legacy stability.

Out of scope for this phase:

- Public API feature flags.
- Frontend controls.
- Library or persistence changes.
- Azure calls.
- Audio synthesis from episode_v1.
- Artifact writes.
- Dual-pass generation.
- Real podcast drill prompt generation.
- Streaming/deployment/accounts.

## 2. Stable Internal Service Payload Shape

### 2.1 Contract Decision

Phase 9 should standardize episode scaffolding output under a new nested key:

- generationResult

Reasoning:

- It avoids polluting the top-level legacy response surface.
- It allows episode and legacy branches to coexist in service code with explicit branch semantics.
- It enables later API-shaping decisions without committing early to frontend-visible contract changes.

### 2.2 Recommended Internal Success Shape (Episode Branch)

For internal/test-only episode mode, service returns:

- status: ok
- requestId
- validationMeta
  - generationPath: episode_scaffolding
  - requestedTopic
  - settings
  - promptTopicLine
  - repeatExpansionDeferred
  - repairApplied: false
  - errorCodes: []
  - warningCodes: []
- generationResult
  - kind: episode_v1_scaffolding
  - formatVersion: episode_v1
  - episode
  - playbackSteps
  - playbackInstances
  - synthesisPlan
  - diagnostics
    - playbackStepCount
    - playbackInstanceCount
    - uniqueSynthesisRequestCount
    - compositionStages
      - episode_contract
      - playback_step_adapter
      - playback_instance_expander
      - episode_synthesis_planner

Notes:

- diagnostics should describe scaffolding-only composition facts.
- diagnostics must not pretend audio/script/sync artifacts exist.

### 2.3 Recommended Internal Failure Shape (Episode Branch)

For internal/test-only episode failures, return:

- status: error
- requestId
- retryable: false
- errorCodes
- userMessage
- validationMeta
  - generationPath: episode_scaffolding
  - requestedTopic
  - settings
  - promptTopicLine
  - repairApplied: false
  - errorCodes
  - diagnostics
  - episodeScaffoldingError
    - stage
    - causeCode
- generationResult
  - kind: episode_v1_scaffolding
  - formatVersion: episode_v1
  - episode: null
  - playbackSteps: []
  - playbackInstances: []
  - synthesisPlan: null
  - diagnostics

## 3. Naming Decision: episodePackage vs episodeResult vs generationResult

Recommended name: generationResult

Decision rationale:

- episodePackage implies persistence or deployable artifact semantics not present in Phase 9.
- episodeResult is narrowly episode-specific and less reusable for later branch types.
- generationResult is branch-agnostic and fits both future legacy and episode normalizers.

Backward-compatibility rule:

- Keep existing top-level legacy fields unchanged.
- In Phase 9, generationResult is used only on internal feature-gated episode path.

## 4. Legacy shadowing_v1 Compatibility Rules

Phase 9 must preserve:

1. Legacy default path without episode mode selected.
2. Existing service payload shape for legacy success/error flows.
3. Existing API endpoint behavior in POST /api/generate-lesson.
4. Existing Milestone 3/5 playback and library behavior.
5. Existing audio/script/sync artifact flow for legacy path only.

## 5. API Exposure Decision for Phase 9

Recommendation: keep POST /api/generate-lesson unchanged in Phase 9.

Implementation boundary:

- Do not add public request flags.
- Do not expose episode branch through frontend controls.
- Optionally allow server-injected/test-only service construction path for episode mode in tests.
- Keep server index endpoint handling and response contract unchanged.

Strong reason to keep API unchanged:

- episode_v1 branch still has no runtime audio/script/sync artifacts.
- exposing it publicly would create partial product behavior that conflicts with current client expectations in learning-app/scripts/app.js.

## 6. Tests To Add in Eventual Phase 9 Implementation

Service-level contract tests:

1. Episode mode success response contains generationResult with stable shape and required fields.
2. Episode mode failure response contains generationResult with null/empty scaffolding fields and stage metadata.
3. Episode diagnostics reflect counts from playbackSteps/playbackInstances/synthesisPlan.
4. Episode branch still does not call legacy provider adapter.
5. Gate off still returns legacy payload shape exactly as before.

Regression tests:

6. Existing service-flow legacy tests remain green.
7. Existing server-phase6-api tests remain green.
8. API still rejects/accepts the same request payloads and returns unchanged response shape for legacy mode.

Negative contract tests:

9. No audio/script/sync keys appear in episode generationResult payload.
10. No fake URLs or fake library record identifiers appear in episode diagnostics.

## 7. Files To Touch in Eventual Phase 9 Implementation

Recommended touched files:

1. server/generation/generateLessonService.js
- introduce an internal normalizer/helper usage for episode branch payload shaping.

2. server/generation/episodeScaffoldingComposer.js
- leave logic unchanged unless minimal diagnostics hooks are required.

3. tests/generation/service-flow.test.js
- add/adjust internal gate-on contract-shape assertions.

Optional (only if needed for helper separation):

4. server/generation/episodeScaffoldingResultNormalizer.js (new)
- construct stable generationResult envelope for episode branch.

## 8. Files That Must Remain Untouched

1. server/index.js (no public API behavior changes)
2. learning-app/scripts/app.js (no client behavior changes)
3. frontend/prototype player and styles
4. server/generation/playbackInstanceExpander.js (legacy)
5. server/generation/synthesisPlanner.js (legacy)
6. server/generation/speechSsmlBuilder.js (legacy)
7. server/generation/generateMockAudioLessonPackage.js and audio packaging flow
8. library/persistence modules and saved lesson formats
9. Azure configuration and provider wiring

## 9. Explicit Deferrals to Later Phases

Deferred beyond Phase 9:

1. Public endpoint support for episode mode selection.
2. Frontend rendering and controls for episode_v1.
3. Mixed-format library inventory and persistence/read behavior.
4. Runtime episode audio synthesis and assembly.
5. Azure voice env expansion for episode runtime.
6. Real podcast drill LLM prompts.
7. Dual-pass generation.
8. Artifact writes for episode outputs.

## 10. Acceptance Criteria for Phase 9

Phase 9 is complete when:

1. Episode internal branch emits a stable generationResult envelope.
2. Envelope includes episode, playbackSteps, playbackInstances, synthesisPlan, diagnostics, and validation metadata.
3. Envelope does not include fake audio/script/sync artifacts.
4. Legacy default behavior and public API behavior remain unchanged.
5. Existing regression suites for service and API pass unchanged.

## 11. Suggested Follow-On Step

After Phase 9 contract stabilization:

- Phase 10 should evaluate a bounded server-injected path for internal consumers to request episode contract outputs in non-public environments, while still preserving public endpoint and frontend defaults.
