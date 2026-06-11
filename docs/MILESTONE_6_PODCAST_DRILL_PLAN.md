# Milestone 6 Plan: Episode Format Expansion with Podcast Drill First (Planning Only)

Date: 2026-06-11

## 1. Phase Boundary

This document is planning-only for a bounded Milestone 6 path.

In scope for this document:

- Define a generalized episode contract for future format expansion.
- Position podcast drill as the first new episode format.
- Preserve compatibility with existing generation, player, sync, and library behavior.

Out of scope for this document:

- Code implementation.
- Replacing current production generation flow in this step.
- Accounts/auth, deployment, streaming/background jobs, cloud sync, or complex persisted learner profiles.

## 2. Legacy-Stable Baseline: shadowing_v1

The current six-section Japanese-only schema should be reframed as a legacy-stable format: `shadowing_v1`.

`shadowing_v1` means:

- Stable and proven production contract.
- Known validator behavior and deterministic mock coverage.
- Existing compatibility with playback instance expansion, synthesis planning, SSML generation, sync timeline, frontend transcript highlighting, and library reopen flows.

Preserving `shadowing_v1` does not mean freezing product direction. It means preserving compatibility and regression safety while introducing new formats.

## 3. Generalized Contract: episode_v1

Instead of a one-off `podcast_drill_v1` architecture, Milestone 6 should introduce a generalized `episode_v1` envelope.

Candidate top-level shape:

```json
{
  "formatVersion": "episode_v1",
  "episodeType": "shadowing|podcast_drill|monologue|vocabulary_drill",
  "title": "string",
  "topic": "string",
  "language": "ja",
  "learnerBoundary": {
    "boundaryText": "string|null",
    "bannedConcepts": ["string"],
    "grammarFocus": "string|null"
  },
  "speakerMap": {
    "narrator_en": "voice-id|null",
    "speaker_male_ja": "voice-id|null",
    "speaker_female_ja": "voice-id|null"
  },
  "sections": [
    {
      "id": "string",
      "type": "string",
      "steps": [
        {
          "id": "string",
          "role": "narrator_en|speaker_male_ja|speaker_female_ja",
          "text": "string",
          "speechText": "string|null",
          "pronunciation_kana": "string|null",
          "chunkType": "phrase|sentence",
          "repeatCount": 1,
          "pauseAfterMs": 0,
          "synthesisSpeed": 1.0,
          "interaction": "listen|repeat|answer|shadow",
          "expectsLearnerResponse": false,
          "pausePromptLabel": "string|null"
        }
      ]
    }
  ],
  "generationWarnings": ["string"]
}
```

Episode type examples to support in planning:

- `shadowing`
- `podcast_drill`
- `monologue`
- `vocabulary_drill`

Podcast drill is the first new `episodeType`, not the only future format.

## 4. Podcast Drill: Required Five Sections

For `episodeType: podcast_drill`, enforce the five-section instructional blueprint from the functional spec:

1. `vocabulary_warmup` (~1 min)
- JP word -> pause -> EN translation -> JP word.
- Slower pacing target around 0.85.

2. `grammar_sandwich` (~2 min)
- EN prompt -> answer pause -> JP confirmation -> repeat pause.
- Slower pacing target around 0.85.

3. `flowing_dialogue` (~3 min)
- Continuous no-pause dialogue pass.
- Line-by-line repeat pass.
- EN summary.
- Pacing target around 0.95.

4. `active_challenge` (~2.5 min)
- EN scenario or JP question -> answer pause -> JP model answer -> repeat pause.
- Pacing target around 0.95.

5. `outro_challenge` (~30 sec)
- Fast recap with no translations and no learner pauses.
- Pacing target 1.0-1.1.

## 5. Dual-Pass Generation Design

Use a bounded two-pass orchestration for `episodeType: podcast_drill`:

Pass 1: Core dialogue generation

- Generate only the Section 3 narrative/dialogue skeleton.
- Apply learner boundary filters and topic/grammar mode logic.

Pass 2: Contextual assembly

- Generate Sections 1, 2, 4, and 5 around Pass 1 output.
- Enforce vocabulary and grammar coherence with Pass 1 content.

This preserves current service architecture patterns while introducing new format behavior behind a mode switch.

## 6. Learner Boundary Inputs and Input Modes

Initial bounded inputs (request-level, not persisted in this step):

- `topic` (existing)
- `grammarFocus` (optional)
- `learnerBoundaryText` (optional)
- `bannedConcepts` (optional list)

Mode behavior:

1. Topic-only
- Scenario and vocabulary are topic-driven.

2. Grammar-only
- System invents a practical scenario to drill grammar within boundary.

3. Topic + Grammar
- Scenario remains topic-driven while forcing grammar practice opportunities.

Boundary rule:

- Learner boundary constraints override format ambitions if conflict occurs.

## 7. Mixed-Language Segment Handling

`episode_v1` should explicitly support mixed-language timelines:

- English narrator instructional steps.
- Japanese learner-target steps.
- Ordered in one shared playback timeline.

No requirement to force podcast drill back into six-section Japanese-only `shadowing_v1` structure.

Instead:

- Introduce a shared timeline/playback-step model used by both legacy and new episode types.
- Keep `shadowing_v1` supported through compatibility mapping into this shared timeline abstraction.

## 8. Speaker Roles and Azure Voice Mapping

Define provider-independent roles:

- `narrator_en`
- `speaker_male_ja`
- `speaker_female_ja`

Mapping responsibilities:

- Resolve role-to-voice via config.
- Validate locale/voice pairing.
- Provide deterministic test-mode fallbacks.

Potential env keys (future implementation):

- `AZURE_VOICE_NARRATOR_EN`
- `AZURE_VOICE_SPEAKER_MALE_JA`
- `AZURE_VOICE_SPEAKER_FEMALE_JA`

## 9. pronunciation_kana and speechText Strategy

For pronunciation safety in drills:

1. `text` remains learner-facing script text.
2. `speechText` is optional exact TTS source text.
3. `pronunciation_kana` is optional JP pronunciation hint.

Selection order for SSML text (future implementation):

- Use `speechText` when present.
- Else use `pronunciation_kana` for configured step types.
- Else use `text`.

## 10. Pause and Answer-Prompt Modeling

Model learner interaction directly in steps:

- `interaction`: `listen|repeat|answer|shadow`
- `expectsLearnerResponse`: boolean
- `pauseAfterMs`: explicit learner window
- `pausePromptLabel`: optional display/debug hint

This aligns with existing pause-aware assembly and sync interval semantics.

## 11. Frontend and Library Compatibility Strategy

Do not require backend to emit legacy-only lesson shape for new formats.

Proposed compatibility approach:

1. Shared timeline/playback-step model in API payload.
2. Frontend/player adapter that can render/load `episode_v1` directly.
3. Backward-compatible support for existing legacy `lesson` entries (`shadowing_v1`) in library and player.

Library compatibility:

- Existing saved items remain readable as `shadowing_v1`.
- New saved items include `formatVersion` and `episodeType` metadata.
- Library list/load should support mixed item types over time.

## 12. Tests Needed (Planned)

Contract and compatibility tests:

- Contract tests for `episode_v1`.
- Compatibility tests for existing `shadowing_v1` behavior.
- Mixed library list/load tests for legacy + new episode types.
- Podcast drill generation tests (section order, dual-pass coherence, interaction/pause semantics).

Additional integration/regression tests:

- Dual-pass service-flow tests for podcast drill mode.
- Speech text selection tests (`speechText`/`pronunciation_kana` fallback order).
- Existing Milestone 3/5 regression suite remains green.

## 13. Migration and Non-Breaking Strategy

Phased rollout:

Phase A: Introduce `episode_v1` contract scaffolding behind feature switch.

Phase B: Add `episodeType: podcast_drill` as first new type.

Phase C: Extend frontend player to consume `episode_v1` while keeping `shadowing_v1` support.

Phase D: Update library metadata for mixed format inventory (`formatVersion`, `episodeType`) while preserving old entries.

Non-breaking guarantees:

- Existing saved lessons remain usable as `shadowing_v1`.
- No forced migration rewrite required for old library files in first implementation slice.
- New format introduction does not remove existing generation path.

## 14. Explicit Non-Goals

This planning step explicitly excludes:

- Code implementation.
- Replacing current generation flow immediately.
- Accounts/auth.
- Deployment expansion.
- Streaming/background jobs.
- Cloud sync.
- Complex persisted learner profile management.

## 15. Open Decisions

1. Exact API shape for shared playback timeline and how much legacy payload should coexist during transition.
2. Where compatibility adapters live (service layer, API layer, or dedicated contract module).
3. Whether `episode_v1` becomes the long-term top-level response or is nested under a feature-gated branch first.
4. Role-to-voice override policy (global defaults only vs per-request overrides).
5. Minimum required use cases before enabling mixed library lists by default in UI.
