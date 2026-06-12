# Milestone 6 Phase 12 Plan: Real Podcast Drill Generation (Bounded, Opt-In)

Date: 2026-06-12

## 1. Phase Objective

Introduce a practical, bounded implementation path from deterministic transcript-only podcast drill previews to real text generation for `episode_v1` `podcast_drill`, while preserving legacy behavior and keeping Azure/audio work deferred.

This document is planning-only.

## 2. Current State After Phase 11C

Phase 11C delivered a stable transcript-only preview baseline:

1. Public API supports opt-in episode preview requests (`formatVersion: "episode_v1"`, `episodeType: "podcast_drill"`) while default legacy requests remain unchanged.
2. Service scaffolding path is internally gated through `episodeMode: "scaffolding"`.
3. Deterministic podcast drill builder creates five-section `episode_v1` payloads when `podcast_drill` is requested without pre-shaped sections.
4. Episode scaffold responses return `generationResult` with episode, playback steps/instances, and synthesis plan diagnostics.
5. Episode preview path intentionally excludes top-level `audio`, `script`, and `sync` payloads.
6. Library save/load supports mixed legacy and episode entries; episode entries remain transcript-only scaffold records.
7. Frontend transcript rendering for episode previews works; saved episode previews load as transcript-only.

Practical implication:

- `episode_v1/podcast_drill` is now usable as deterministic preview scaffolding.
- Real model-generated podcast drill text does not exist yet.

## 3. Phase 12 Scope and Boundaries

### In Scope

1. Add opt-in real text generation mode for `episode_v1/podcast_drill` that returns a valid episode payload.
2. Keep deterministic/mock podcast drill preview mode available for low-cost and regression-safe use.
3. Enforce strict validation and safety gates for generated episode content.
4. Preserve legacy default behavior and legacy payload contracts.

### Out of Scope (Explicit Non-Goals)

1. No Azure episode audio generation.
2. No MP3/script/sync artifacts for `episode_v1`.
3. No streaming generation.
4. No accounts/auth/deployment work.
5. No broad frontend redesign.
6. No replacement of legacy `shadowing_v1`.
7. No implementation in this task.

## 4. Request Modes for Phase 12

Phase 12 should support three practical request modes at API/service level:

1. Legacy default (unchanged):
- Request omits episode opt-in.
- Existing lesson generation path remains as-is.

2. Deterministic podcast preview (keep current behavior):
- Opt-in: `formatVersion: "episode_v1"`, `episodeType: "podcast_drill"`.
- Explicit generation mode requests deterministic scaffold.
- Returns transcript-only `generationResult` episode payload.

3. Real podcast text generation (new opt-in path):
- Opt-in: `formatVersion: "episode_v1"`, `episodeType: "podcast_drill"`.
- Explicit generation mode requests real model text generation.
- Output still returns transcript-only `episode_v1` payload in Phase 12 (no audio/script/sync requirements).

Recommendation:

- Use an explicit request switch such as `episodeGenerationMode: "deterministic" | "real"`.
- If omitted for episode opt-in requests, default to deterministic during initial rollout for cost control and safety.

## 5. Service Architecture Fit

Phase 12 should layer onto existing architecture without replacing stable flows.

### 5.1 Existing Baseline to Reuse

1. `server/index.js` request validation and routing for episode opt-in.
2. `server/generation/generateLessonService.js` episode scaffolding branch.
3. `server/generation/podcastDrillEpisodeBuilder.js` deterministic fallback builder.
4. `server/generation/episodeV1Contract.js` and `schema/episode-v1.schema.json` for contract validation.
5. Existing library mixed storage/read behavior from Phase 11C.

### 5.2 Recommended Internal Flow

For `episode_v1/podcast_drill` requests:

1. Resolve request mode (`deterministic` or `real`).
2. Deterministic mode:
- Keep current deterministic builder composition path.

3. Real mode:
- Run Dual-Pass generation (Section 6).
- Build a full episode object.
- Validate contract + podcast-specific constraints.
- Compose scaffolding output (playback steps/instances/synthesis diagnostics) exactly as current preview architecture expects.

Critical compatibility rule:

- Keep returning `generationResult` for episode opt-in path.
- Do not add legacy media payload fields to episode path in Phase 12.

## 6. Dual-Pass Generation Strategy (Real Mode)

### Pass 1: Core Dialogue/Scenario

Purpose:

- Generate coherent Japanese core dialogue/scenario material centered on topic/grammar/boundary constraints.

Target output (internal):

1. Core dialogue lines for `flowing_dialogue` section.
2. Anchoring vocabulary and grammar usage list derived from generated dialogue.
3. Optional diagnostics about constraint pressure (for warnings, not immediate failure).

### Pass 2: Pedagogical Assembly Around Pass 1

Purpose:

- Build complete five-section podcast drill episode around Pass 1 output:
1. `vocabulary_warmup`
2. `grammar_sandwich`
3. `flowing_dialogue` (from Pass 1)
4. `active_challenge`
5. `outro_challenge`

Requirements:

1. Section order must remain fixed to the five-section blueprint.
2. Vocabulary and grammar in Sections 1/2/4/5 must reference Pass 1 content.
3. English narrator lines stay instructional; Japanese speaker lines stay learner-target content.
4. Keep transcript-only payload expectations in this phase.

Fallback recommendation:

- If Pass 2 fails hard after bounded retry, return explicit error without silently downgrading legacy path.
- Optionally allow deterministic fallback only when request explicitly allows fallback.

## 7. Validation Strategy for Real Episode Output

Validation should run after each real generation attempt before returning payload.

1. Contract validation:
- Validate against `episode_v1` schema (`episode-v1.schema.json`).
- Reject invalid episode contract.

2. Podcast drill shape validation:
- Enforce exactly five sections with required types and order.
- Ensure each section contains at least one step.

3. Learner-boundary checks:
- Enforce `learnerBoundaryText`, `grammarFocus`, and `bannedConcepts` constraints where possible.
- If constraints cannot be perfectly satisfied, return warning codes and diagnostics; fail on explicit banned-concept violations.

4. Japanese/English role checks:
- `narrator_en` steps should be English instructional text.
- Japanese speaker roles should be Japanese script text.
- Reject obvious role-language inversion.

5. Phase 12 explicit exclusions:
- No validation requirements for audio/script/sync artifacts.
- No Azure synthesis dependency for episode success.

## 8. Cost-Control Strategy

Phase 12 should remain inexpensive and predictable:

1. Local library reuse:
- Prefer loading existing matching episode previews when practical and explicitly requested by user flow.

2. Deterministic preview mode retained:
- Keep deterministic mode as default-safe path for development/testing/manual checks.

3. Future cache-ready design:
- Design real-mode request fingerprinting now (topic + grammarFocus + boundary + settings + version) so a generation cache can be added in a later phase.

4. When not to call real model/Azure:
- Do not call real model for legacy default requests.
- Do not call real model for deterministic episode requests.
- Do not call Azure for episode generation in Phase 12.
- Do not call Azure/audio pipeline for saved or loaded transcript-only episode previews.

## 9. API Strategy (Compatibility First)

1. Preserve legacy default behavior for all existing callers.
2. Keep episode path opt-in with `formatVersion=episode_v1` and `episodeType=podcast_drill`.
3. Add explicit episode generation mode switch for deterministic vs real behavior.
4. Avoid changing public legacy payload shapes.
5. Keep episode response envelope aligned with current preview flow (`generationResult`) to minimize frontend/library churn.

## 10. Frontend and Library Impact (Phase 12)

1. Existing transcript-only episode rendering should continue to work unchanged.
2. Saved generated episode previews should remain transcript-only in library UX.
3. Do not add large new frontend controls in Phase 12.
4. If a mode toggle is exposed, keep it minimal and bounded (existing generation controls style).
5. Preserve legacy lesson playback/download experience unchanged.

## 11. Tests Needed for Future Implementation Phases

### 11.1 Service and Generator Tests

1. Real mode uses dual-pass orchestration for `episode_v1/podcast_drill`.
2. Deterministic mode keeps current builder behavior and output stability.
3. Legacy path never routes into episode real-generation mode by accident.

### 11.2 Validation and Contract Tests

1. Real output passes `episode_v1` schema validation.
2. Five-section podcast shape/order validation catches missing/reordered sections.
3. Role-language checks catch narrator/speaker language inversions.
4. Learner-boundary checks enforce banned concepts and boundary diagnostics.

### 11.3 API Tests

1. Legacy request/response contract remains unchanged.
2. Episode deterministic and episode real modes both return episode envelope without legacy media fields.
3. Invalid mode combinations return clear 4xx errors.

### 11.4 Library and Frontend Tests

1. Saved real-generated episode previews load via existing transcript-only path.
2. Mixed inventory (legacy + episode deterministic + episode real) remains stable.
3. No accidental player/audio controls shown for episode transcript-only entries.

### 11.5 Cost and Guardrail Tests

1. Deterministic mode does not call provider model.
2. Episode real mode does not trigger Azure audio artifacts.
3. Optional future cache seams have deterministic keying tests.

## 12. Recommended Small Implementation Phases After This Plan

1. Phase 12A: Request Contract and Routing
- Add explicit episode generation mode field and strict validation.
- Keep deterministic as default for episode opt-in initially.

2. Phase 12B: Pass 1 Core Generator
- Implement model prompt/adapter path producing core `flowing_dialogue` scaffold.
- Add bounded retries and diagnostics.

3. Phase 12C: Pass 2 Pedagogical Assembler
- Build Sections 1/2/4/5 around Pass 1 output.
- Enforce section order and role constraints.

4. Phase 12D: Validation Hardening
- Add schema + five-section + learner-boundary + role-language validators for real mode.
- Define warning vs error boundaries clearly.

5. Phase 12E: API and Library Integration
- Return validated real episode payload via existing episode envelope.
- Persist as transcript-only episode previews using existing mixed-library model.

6. Phase 12F: Regression and Cost Guardrails
- Expand service/API/library/frontend tests for deterministic vs real mode.
- Add safeguards that prevent unintended provider/Azure calls.

## 13. Acceptance Criteria for Phase 12 Completion (Implementation Target)

1. Legacy generation behavior and payloads are unchanged by default.
2. Episode deterministic preview still works exactly as current baseline.
3. Episode real mode can produce valid `episode_v1/podcast_drill` transcript-only payloads.
4. Real-generated episodes pass schema + podcast shape + role-language + learner-boundary checks.
5. No audio/script/sync artifacts are required or produced for episode path.
6. Mixed library save/load and transcript rendering remain stable.
7. Test suite additions cover routing, validation, compatibility, and cost guardrails.

## 14. Open Decisions to Resolve Before Coding

1. Exact request field name and allowed values for episode generation mode.
2. Whether episode real mode defaults to hard-fail or deterministic fallback on model failure.
3. Exact learner-boundary failure policy for soft violations vs hard banned-concept violations.
4. Whether cache seam lands in Phase 12 or remains design-only for Phase 13.
5. Whether mode toggle is internal-only or minimally user-exposed in this phase.
