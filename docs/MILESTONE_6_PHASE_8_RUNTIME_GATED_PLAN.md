# Milestone 6 Phase 8 Plan: Runtime-Gated Backend Episode Integration

Date: 2026-06-11

## 1. Phase Boundary

This phase is a small backend-only integration slice for the existing `episode_v1` scaffolding chain.

In scope for this phase:

- Add a service-level runtime gate that can select the `episode_v1` scaffolding path.
- Keep current `shadowing_v1` generation as the default path.
- Prove branch isolation and legacy stability through tests.

Out of scope for this phase:

- Public frontend controls.
- API response contract changes.
- Audio synthesis from `episode_v1`.
- Azure calls.
- Artifact writes.
- Library or persistence changes.
- Streaming/accounts/deployment work.
- Mixed-format frontend rendering.

## 2. Path Selection Strategy

### 2.1 Recommended Gate

This phase should use an internal service-level option or test seam, not a public request flag exposed through the current frontend.

Recommended shape:

- Add an internal option to `createGenerateLessonService(env, options)` such as:
  - `episodeRuntimeMode`
  - or `useEpisodeScaffolding`
  - or a narrow `pathSelector(input)` callback

Preferred behavior:

- Default: current legacy `shadowing_v1` path.
- Opt-in only: `episode_v1` scaffolding branch when the internal option explicitly selects it.

Recommended decision rule for Phase 8:

- Default branch: legacy path.
- Episode branch only when an injected option or test-only seam enables it.
- Do not infer the new path from ordinary user topic input.
- Do not make `episode_v1` the default generation path.

### 2.2 Why Not a Public Request Flag Yet

This phase should remain service-level/test-only.

Reasoning:

- `server/index.js` currently passes only `topic` and `settings` into `generateLessonService` for `POST /api/generate-lesson`.
- Publicly exposing a request flag now would create observable API behavior before the response contract, audio flow, and frontend support are ready.
- The current recommended boundary from Phase 7 was a backend feature gate without frontend/API exposure.

## 3. API Exposure Decision

Phase 8 should remain service-level/test-only.

Recommendation:

- Do not expose `episode_v1` path selection through `POST /api/generate-lesson` in this phase.
- Keep the API request shape unchanged.
- Keep the API response shape unchanged.
- Keep `server/index.js` behavior unchanged unless a minimal internal injection seam is absolutely required for tests.

Strong reason to avoid API exposure now:

- The episode chain currently ends at a scaffolding synthesis plan, not a runtime-compatible audio package or existing response payload.
- Exposing the branch through the public endpoint would create partial product behavior with no frontend, no audio assembly, and no mixed-format response contract.

## 4. Modules To Touch In Implementation

Recommended implementation touch set:

1. `server/generation/generateLessonService.js`
- Add the internal feature-gated branch.
- Keep the current legacy generation flow as the default branch.
- Inject or call `composeEpisodeScaffolding` only when the internal option selects the episode path.
- Return a test-oriented internal result or service result branch that can be asserted without changing public API behavior.

2. `server/generation/episodeScaffoldingComposer.js`
- Reuse as-is if possible.
- Only touch if a minimal interface adjustment is required for clean service integration.

3. New focused service-level tests under `tests/generation`
- Prefer extending `tests/generation/service-flow.test.js` or adding one adjacent dedicated service test file for Phase 8 branch behavior.

## 5. Modules That Must Remain Untouched

These modules should remain unchanged in Phase 8:

1. `server/index.js`
- No public request flag.
- No `POST /api/generate-lesson` contract change.

2. `server/generation/playbackInstanceExpander.js`
- Legacy `shadowing_v1` expander must remain untouched.

3. `server/generation/synthesisPlanner.js`
- Legacy synthesis planner must remain untouched.

4. `server/generation/speechSsmlBuilder.js`
- No SSML/runtime wiring for episodes yet.

5. Audio package generation modules
- No `episode_v1` audio assembly in this phase.

6. Frontend, prototype, and player files
- No UI controls or rendering changes.

7. Library/persistence modules
- No mixed-format persistence or list/load changes.

8. Azure/env voice configuration
- No new env keys or runtime provider wiring.

## 6. Recommended Implementation Shape

Phase 8 should add a narrow internal branch inside `generateLessonService`.

Recommended flow:

1. Legacy path remains current default behavior.
2. Internal option selects episode scaffolding branch.
3. Episode branch runs the existing composer:
- `composeEpisodeScaffolding(input, options)`
4. Episode branch returns a bounded internal/testable payload containing:
- `status`
- `requestId`
- composed episode scaffolding outputs
- minimal metadata needed for assertions
5. No handoff to current audio package generation.
6. No artifact or library work.

A practical pattern is:

- `createGenerateLessonService(env, { adapter, episodeMode, episodeComposer, roleVoiceMap, ... })`
- when `episodeMode === "scaffolding"`, use the episode branch
- otherwise execute the current legacy branch unchanged

## 7. Tests To Add

Phase 8 should add service-level tests only.

Recommended new tests:

1. Internal gate off keeps legacy generation path unchanged.
- Service created without episode gate still uses current provider-backed legacy path.
- Existing success payload shape remains unchanged.

2. Internal gate on selects episode scaffolding branch.
- Service uses `composeEpisodeScaffolding` path instead of legacy adapter flow.
- No provider lesson generation call is made on the episode branch.

3. Episode branch returns composed scaffolding result at service level.
- Assert episode, playback steps, playback instances, and synthesis plan are present.

4. Episode branch uses provided role voice mapping.
- Assert synthesized planning output reflects injected role mapping.

5. Episode branch preserves repeat expansion behavior.
- Assert repeat count becomes expected playback instance count.

6. Invalid episode contract fails clearly through the service branch.
- Assert composition-stage failure is surfaced clearly.

7. Missing role mapping fails clearly through the service branch.
- Assert synthesis-planner stage failure is surfaced clearly.

8. API regression test proving endpoint remains legacy-only.
- `POST /api/generate-lesson` still behaves exactly as before when using current server wiring.
- No new request field is required or observed.

## 8. Legacy Stability Proof Requirements

Phase 8 is acceptable only if tests prove the following legacy behaviors remain unchanged:

1. `createGenerateLessonService()` without the episode gate still returns the current legacy success/error payloads.
2. Existing `service-flow.test.js` legacy cases continue to pass unchanged.
3. Existing `server-phase6-api.test.js` endpoint behavior continues to pass unchanged.
4. `POST /api/generate-lesson` continues to accept the current request shape only.
5. `POST /api/generate-lesson` continues to produce the current lesson/audio/script/sync/diagnostics contract on the legacy path.
6. Legacy repair behavior remains unchanged.
7. Legacy audio packaging path remains unchanged.
8. No Azure/audio/provider calls occur for the episode scaffolding service branch unless a later phase explicitly adds them.

## 9. Explicit Deferrals To Later Phases

The following items are explicitly deferred beyond Phase 8:

1. Real podcast drill LLM prompt generation.
2. Dual-pass generation.
3. Frontend rendering for `episode_v1`.
4. Library mixed-format support.
5. Azure voice environment expansion.
6. Audio assembly from `episode_v1`.
7. Public API request flags or frontend controls for selecting the episode path.
8. Artifact persistence for `episode_v1` outputs.

## 10. Recommended Acceptance Criteria

Phase 8 should be considered complete when:

1. A service-level internal gate can select the episode scaffolding composer branch.
2. The legacy generation path remains the default.
3. The public API remains unchanged.
4. No audio synthesis or artifact generation is attempted on the episode branch.
5. Service-level tests prove branch behavior and failure handling.
6. Existing legacy service and API tests remain green.

## 11. Suggested Follow-On Phase

Recommended next implementation step after Phase 8:

- Phase 9: define a bounded runtime-compatible backend response shape for episode scaffolding outputs, still behind a feature gate and still without frontend default exposure.
