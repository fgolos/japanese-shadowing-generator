# Milestone 6 Phase 1-5 Result: Episode Scaffolding Only

Date: 2026-06-11

## 1. Scope of This Result

This document summarizes Milestone 6 Phase 1 through Phase 5 scaffolding work only.

In scope for this result:

- Document existing episode scaffolding modules.
- Clarify what each module does.
- Confirm runtime wiring is not yet enabled.
- Record latest full-suite test evidence from the most recent run.
- Recommend the next implementation phase.

Out of scope for this result:

- New runtime integration.
- Frontend/player/library contract changes.
- Audio pipeline behavior changes.

## 2. Scaffolding Now Present

### 2.1 Episode Contract Scaffolding (Phase 1)

File: `server/generation/episodeV1Contract.js`

Provides:

- `episode_v1` envelope builders for sections/steps.
- Enumerations for episode types, roles, and interactions.
- AJV-backed schema validation for `episode_v1`.
- Structured invalid-contract diagnostics and stable error-code output.

### 2.2 Episode Playback-Step Adapter (Phase 2)

File: `server/generation/episodePlaybackStepAdapter.js`

Provides:

- Conversion from `episode_v1` sections/steps into normalized playback steps.
- Validation for required step fields and bounds:
  - step ids, role, interaction, repeat count, pause, synthesis speed, response flags.
- Preservation of episode step metadata needed for downstream scaffolding.
- Explicit deferral marker for repeat expansion (`repeatExpansionDeferred: true`).

### 2.3 Speakable Text Resolver (Phase 3)

File: `server/generation/episodeSpeakableTextResolver.js`

Provides:

- Standalone resolution of TTS source text per playback step.
- Rule order:
  1. non-empty trimmed `speechText`
  2. non-empty trimmed `pronunciation_kana` for Japanese speaker roles
  3. fallback to non-empty trimmed `text`
- Clear failure when no final speakable text can be resolved.

### 2.4 Episode Playback Instance Expander (Phase 4)

File: `server/generation/episodePlaybackInstanceExpander.js`

Provides:

- Expansion of normalized episode playback steps into playback instances.
- Stable instance-id pattern (`stepId__occurrence`).
- Global zero-based playback ordering.
- Preservation of source step/section metadata, role, display text, resolved speakable text, pause/speed, and interaction fields.
- Validation for duplicate step ids, invalid repeat counts, invalid timing/speed bounds, and empty speakable text.

### 2.5 Episode Synthesis Planner (Phase 5)

File: `server/generation/episodeSynthesisPlanner.js`

Provides:

- Episode-specific synthesis planning from playback instances.
- Uses `instance.speakableText` as synthesis text.
- Role-aware synthesis identity and mapping preservation.
- Role voice resolution from caller-provided `roleVoiceMap` + defaults object (no env expansion added).
- Deduplication by:
  - text
  - synthesis speed
  - role
  - voice
  - locale
  - output format
  - synthesis settings version
- Outputs:
  - `synthesisRequests`
  - `instanceToSynthesis`
- Validation for non-empty/unique instance ids, non-empty role/speakable text, missing role mapping, and speed bounds.

## 3. What Is Still Not Wired Into Runtime

The Phase 1-5 modules are scaffolding only and are not wired into runtime generation flow.

Not wired yet:

- No integration into current backend generation orchestration.
- No integration into current audio package generation flow.
- No replacement or routing through existing legacy `shadowing_v1` playback/synthesis modules.
- No API payload shape changes.
- No frontend/player rendering path changes.
- No library persistence/read behavior changes.

## 4. Compatibility and Stability Confirmations

### 4.1 Legacy Generation Stability

Current `shadowing_v1` generation path remains unchanged.

### 4.2 Frontend/Library/API/Audio Stability

No behavior changes were introduced for:

- Frontend/player UX and rendering.
- Library save/list/load/delete behavior.
- API response contracts.
- Audio synthesis/assembly runtime behavior.

## 5. Test Evidence (Latest Full Suite)

Latest recorded full-suite result (`npm test`):

- Passed: 346
- Skipped: 12
- Failed: 0

This evidence corresponds to the latest scaffolding state and indicates no regressions in existing behavior.

## 6. Recommended Next Implementation Phase

Recommended next step: Milestone 6 Phase 7 integration slice (backend wiring behind a feature-gated path).

Suggested scope for the next slice:

1. Compose the episode scaffold chain in backend only:
- `episodeV1Contract` -> `episodePlaybackStepAdapter` -> `episodePlaybackInstanceExpander` -> `episodeSynthesisPlanner`

2. Keep `shadowing_v1` path as default and untouched.

3. Add a minimal feature-gated execution branch for `episode_v1` scaffolding outputs only (no frontend/API contract switch in first integration pass).

4. Add targeted service-flow tests proving branch isolation and no regression to legacy flow.

## 7. Open Decisions (Carried Forward)

1. Exact API shape and coexistence strategy for legacy vs shared timeline payloads.
2. Final placement of compatibility adapters (service layer vs API layer vs dedicated contract bridge).
3. Timing for enabling mixed-format library inventory in UI by default.
4. Role-to-voice override policy (global defaults only vs per-request overrides).
