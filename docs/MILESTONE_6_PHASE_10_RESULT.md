# Milestone 6 Phase 10 Result: Internal Deterministic podcast_drill Generator

Date: 2026-06-12

## 1. Phase Goal and Scope

Phase 10 delivered a bounded backend-only implementation for deterministic `podcast_drill` episode scaffolding.

Delivered scope:

- Added a local deterministic episode builder for `episodeType: podcast_drill`.
- Integrated builder usage only in internal service scaffolding mode (`episodeMode: "scaffolding"`).
- Preserved Phase 9 internal `generationResult` envelope shape.
- Added focused builder, service, and contract tests.

## 2. Files Changed in Implementation

Implementation files:

1. `server/generation/podcastDrillEpisodeBuilder.js` (new)
2. `server/generation/generateLessonService.js`

Test files:

3. `tests/generation/podcast-drill-episode-builder.test.js` (new)
4. `tests/generation/service-flow.test.js`
5. `tests/generation/episode-v1-contract.test.js`

## 3. Deterministic Builder Behavior

The Phase 10 builder is deterministic and local (no network/model/Azure dependencies).

Input contract:

- `topic` (required string)
- `grammarFocus` (optional string)
- `learnerBoundaryText` (optional string)
- `bannedConcepts` (optional string array)

Normalization behavior:

1. `topic` is trimmed and must be non-empty.
2. `grammarFocus` and `learnerBoundaryText` are trimmed; empty becomes `null`.
3. `bannedConcepts` becomes unique, non-empty, trimmed strings.

Output behavior:

- Returns valid `episode_v1` payload with `episodeType: "podcast_drill"`.
- Uses deterministic title (`Podcast Drill: <topic>`).
- Populates `learnerBoundary` from normalized input.
- Emits stable section IDs and step IDs.
- Emits exactly five section types in fixed order:
  - `vocabulary_warmup`
  - `grammar_sandwich`
  - `flowing_dialogue`
  - `active_challenge`
  - `outro_challenge`
- Sets explicit step behavior fields required by contract.
- Keeps narrator lines in English and Japanese-speaker learner-facing lines in Japanese script.
- Uses `pronunciation_kana` only when kana-like; avoids using raw English topic text as kana.

## 4. Internal Service Gate Behavior

`createGenerateLessonService` now resolves episode scaffolding input in the internal gate path only.

Behavior:

1. If `episodeMode` is `"scaffolding"`, `episodeType` is `"podcast_drill"`, and sections are absent/empty, service invokes deterministic builder before `composeEpisodeScaffolding`.
2. If pre-shaped `episode_v1` sections are provided, builder is bypassed and input is passed through unchanged.
3. Legacy path (gate off) remains unchanged and still uses legacy provider-backed flow.

## 5. Contract Boundaries Preserved

Preserved boundaries:

1. No content generation was embedded into `buildEpisodeV1`; contract module remains normalizer/validator-focused.
2. Internal Phase 9 `generationResult` success/failure envelope shape remains unchanged.
3. Existing composer stages and diagnostics semantics remain intact.

## 6. Explicit Out-of-Scope Items Avoided

Phase 10 avoided the following by design:

1. Frontend/learning-app/player changes.
2. Public API exposure or request/response contract changes for `POST /api/generate-lesson`.
3. Library/persistence changes.
4. Azure calls, audio synthesis/assembly, artifact writes, fake URLs, fake library/artifact identifiers.
5. Dual-pass LLM generation and real model prompt integration.
6. Deployment, accounts, and streaming changes.

## 7. Tests and Validation

Focused tests added/updated to lock behavior:

1. `tests/generation/podcast-drill-episode-builder.test.js`
   - normalization
   - deterministic stability
   - required five-section order
   - role coverage
   - Japanese-script assertions for JP speaker steps
   - kana-like assertions for non-null `pronunciation_kana`
   - contract validation pass
   - banned concepts propagation

2. `tests/generation/service-flow.test.js`
   - internal podcast drill scaffolding success
   - required section order in generated episode
   - gated builder invocation behavior
   - pass-through behavior for pre-shaped sections
   - legacy gate-off unchanged
   - no fake artifact/audio/script/sync leakage into `generationResult`

3. `tests/generation/episode-v1-contract.test.js`
   - `buildEpisodeV1` does not auto-generate podcast sections
   - pre-shaped sections remain normalization/validation-only path

Full validation:

- `npm test` passed after Phase 10 implementation updates.

## 8. Caveats and Follow-Ups

Known caveats:

1. Phase 10 content is deterministic scaffold content, not final pedagogical quality.
2. Real model-driven and richer pedagogical generation remains deferred.

Deferred follow-up areas (Phase 11+):

1. Public API exposure and frontend controls for episode mode.
2. Library persistence for mixed `episode_v1` content.
3. Runtime audio/artifact integration for episode outputs.
4. Model-driven podcast generation quality improvements.
