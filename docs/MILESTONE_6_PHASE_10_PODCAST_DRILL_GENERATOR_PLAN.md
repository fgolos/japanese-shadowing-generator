# Milestone 6 Phase 10 Plan: Deterministic podcast_drill Episode Generator (Backend-Only)

Date: 2026-06-12

## 1. Phase Boundary

This phase is a bounded implementation slice for an internal deterministic podcast_drill generator behind the existing service gate.

In scope:

- Backend-only deterministic episode generation for episodeType podcast_drill.
- Service and generation-module integration only.
- Internal episode scaffolding path only via episodeMode: scaffolding.
- Deterministic, local, no network calls and no model usage.
- Testable structural output scaffold, not final pedagogical quality.

Out of scope:

- Public API behavior changes.
- Frontend controls, learning-app/player changes, or UI rendering changes.
- Library or persistence changes.
- Azure calls, audio synthesis, audio assembly, or artifact writes.
- Fake audio/script/sync URLs or fake library/artifact identifiers.
- Dual-pass LLM generation, real prompts, streaming, deployment, accounts.

## 2. Goal

Add a deterministic content builder that emits a structurally valid episode_v1 podcast_drill object with representative instructional flow across five required sections and role-balanced steps.

The builder is used only inside the existing internal scaffolding flow and is not exposed through POST /api/generate-lesson.

## 3. Generator Input Contract

The deterministic generator accepts this bounded input shape:

- topic: string, required
- grammarFocus: string, optional
- learnerBoundaryText: string, optional
- bannedConcepts: string array, optional

Normalization rules:

1. topic is trimmed and must be non-empty after trim.
2. grammarFocus is trimmed; empty string becomes null.
3. learnerBoundaryText is trimmed; empty string becomes null.
4. bannedConcepts is normalized to unique non-empty trimmed strings.
5. No other behavioral inputs are accepted in Phase 10.

Source mapping from existing episode input:

- topic comes from input.topic or input.requestedTopic (same normalization already used in service).
- grammarFocus maps into learnerBoundary.grammarFocus.
- learnerBoundaryText maps into learnerBoundary.boundaryText.
- bannedConcepts maps into learnerBoundary.bannedConcepts.

## 4. Generator Output Contract

The deterministic generator returns one valid episode_v1 payload with:

- formatVersion: episode_v1
- episodeType: podcast_drill
- language: ja
- title: deterministic title derived from topic
- topic: normalized topic
- learnerBoundary object populated from normalized optional inputs
- speakerMap containing narrator_en, speaker_male_ja, speaker_female_ja (null values allowed)
- sections array with exactly five required section types in fixed order
- generationWarnings array (empty by default in Phase 10 unless deterministic rule warnings are needed)

Contract validity requirement:

- Output must pass validateEpisodeV1 and schema at server/generation/schema/episode-v1.schema.json without special-casing.

## 5. Required Five-Section Enforcement

The deterministic builder must always emit exactly these section types in this order:

1. vocabulary_warmup
2. grammar_sandwich
3. flowing_dialogue
4. active_challenge
5. outro_challenge

Section policy:

1. Each section has at least one step.
2. Section ids are deterministic and stable, for example sec-1 through sec-5.
3. Step ids are deterministic and stable, for example s1-step-1, s2-step-1.
4. If optional grammarFocus is absent, grammar_sandwich still appears with generic grammar framing text.
5. If learner boundary inputs exist, they may influence text templates and generationWarnings, but never remove required sections.

## 6. Role Assignment Policy

Roles must be intentionally distributed across narrator_en, speaker_male_ja, and speaker_female_ja.

Minimum role expectations per episode:

1. narrator_en appears in instructional transitions and recap steps.
2. speaker_male_ja appears in at least one Japanese model/example step.
3. speaker_female_ja appears in at least one Japanese model/example step.
4. Both Japanese speakers appear in flowing_dialogue.

Recommended deterministic pattern:

- vocabulary_warmup: narrator_en instruction, Japanese term by speaker_female_ja, optional repeat prompt by narrator_en.
- grammar_sandwich: narrator_en prompt, Japanese answer by speaker_male_ja, repeat cue by narrator_en.
- flowing_dialogue: alternating speaker_male_ja and speaker_female_ja dialogue lines, narrator_en summary line.
- active_challenge: narrator_en challenge, learner pause step, Japanese model answer by one JP speaker.
- outro_challenge: narrator_en fast instruction and short JP recap lines.

## 7. Step Field Usage Policy

Each generated step must explicitly set all contract-required behavior fields with deterministic defaults.

repeatCount:

1. listen lines generally use 1.
2. repeat practice lines use 2 when reinforcement is needed.
3. outro_challenge lines use 1 for pace.

pauseAfterMs:

1. answer and repeat interactions include explicit pauses, such as 1200 to 2500.
2. flowing_dialogue continuous pass lines use 0 or near-0.
3. outro_challenge uses 0 for fast recap feel.

interaction:

- Must be one of listen, repeat, answer, shadow and match pedagogical intent per step.

expectsLearnerResponse:

1. true for answer and most repeat prompts.
2. false for pure narration and model lines.

synthesisSpeed:

1. warmup and grammar_sandwich target slower range around 0.85 to 0.95.
2. flowing_dialogue target around 0.95.
3. outro_challenge target faster range around 1.0 to 1.1.

speechText:

1. optional text normalization for TTS readability.
2. when omitted, set null explicitly.

pronunciation_kana:

1. used for Japanese steps when helpful for pronunciation guidance.
2. set null for English narration unless intentionally needed.

## 8. Integration With Existing Internal Service Path

Phase 10 integration must stay inside the existing internal path:

- createGenerateLessonService with episodeMode: scaffolding
- composeEpisodeScaffolding
- buildEpisodeV1 and downstream adapters/planners

Recommended integration strategy:

1. Add a deterministic builder module, for example server/generation/podcastDrillEpisodeBuilder.js.
2. Add a tiny internal service-level resolver (or equivalent inline service logic) used only by episodeMode: scaffolding path.
3. Resolver behavior: when episodeType is podcast_drill and sections are absent or empty, call the deterministic builder and pass the built episode input into composeEpisodeScaffolding.
4. Resolver behavior: when explicit pre-shaped episode_v1 sections are present, pass input through unchanged to composeEpisodeScaffolding.
5. Keep episodeV1Contract focused on contract building, normalization, and validation. Do not embed deterministic content generation in buildEpisodeV1.
6. Keep service generationResult envelope from Phase 9 unchanged.
7. Keep POST /api/generate-lesson behavior unchanged and not publicly episode-enabled.

## 9. Fixture-Backed vs Pure Deterministic Approach

Recommended decision for Phase 10: both, with deterministic builder as primary.

1. Primary runtime path: pure deterministic builder function based on normalized inputs and template rules.
2. Optional fixture support: fixture snapshots only for tests and golden-shape assertions, not as runtime generation dependency.

Rationale:

- Pure deterministic builder keeps logic explicit and evolvable.
- Fixture snapshots keep tests readable and stable.
- Avoids mock-only behavior that hides real builder regressions.

## 10. Planned Tests

Service-level tests in tests/generation/service-flow.test.js:

1. Episode scaffolding mode with minimal podcast_drill input returns status ok and generationResult.episode.episodeType podcast_drill.
2. generationResult.episode.sections has exactly five required section types in correct order.
3. Role distribution test confirms narrator_en and both JP speaker roles appear in expected sections.
4. Step fields test confirms repeatCount, pauseAfterMs, interaction, expectsLearnerResponse, synthesisSpeed, speechText, pronunciation_kana are present and within schema bounds.
5. Gated invocation test: deterministic builder is called only when episodeMode is scaffolding, episodeType is podcast_drill, and sections are absent or empty.
6. Pass-through test: explicit pre-shaped episode_v1 with sections bypasses deterministic builder and composes unchanged.
7. Diagnostics counts still match playbackSteps, playbackInstances, and synthesis plan counts.
8. Legacy gate-off behavior remains unchanged and has no generationResult.
9. Episode branch still does not call legacy provider adapter.
10. No audio/script/sync keys in generationResult.
11. No fake URL/library/artifact identifiers in generationResult diagnostics.

Generation module tests:

1. New tests for deterministic builder module validate input normalization and deterministic output stability.
2. Contract validation test confirms builder output passes validateEpisodeV1.
3. bannedConcepts handling test ensures normalized concepts are propagated to learnerBoundary and warning hooks as designed.

Contract module tests:

1. buildEpisodeV1 no-secret-generation test: buildEpisodeV1 does not generate podcast_drill content when sections are absent; it remains a contract normalizer/builder.
2. buildEpisodeV1 pass-through normalization test: pre-shaped sections are normalized/validated without content synthesis side effects.

Regression tests:

1. Existing tests/generation/server-phase6-api.test.js remains green without any expected shape changes.
2. Existing episode contract and composer tests remain green.

## 11. Files To Touch in Eventual Phase 10 Implementation

Recommended touched files:

1. server/generation/podcastDrillEpisodeBuilder.js (new)
2. server/generation/generateLessonService.js (internal resolver/gated builder invocation only)
3. tests/generation/service-flow.test.js
4. tests/generation/episode-v1-contract.test.js
5. tests/generation/episode-scaffolding-composer.test.js
6. tests/generation/podcast-drill-episode-builder.test.js (new)

Conditionally touched only if a narrow validation-only adjustment is required:

7. server/generation/episodeV1Contract.js

Optional if needed for test fixtures only:

8. server/fixtures/episode-podcast-drill-deterministic.json (new)

## 12. Files That Must Remain Untouched

Must not change in Phase 10:

1. server/index.js
2. learning-app/scripts/app.js
3. learning-app/styles and player-related frontend files
4. library and persistence modules
5. Azure and speech runtime modules
6. audio assembly and artifact store modules
7. POST /api/generate-lesson request/response contract behavior

## 13. Acceptance Criteria

Phase 10 is complete when:

1. Internal scaffolding mode can generate a structurally valid deterministic podcast_drill episode without network/model calls.
2. Generated episode always contains the five required sections in fixed order.
3. Role and interaction fields are populated consistently and remain schema-valid.
4. Explicit pre-shaped episode_v1 inputs with sections pass through unchanged to composeEpisodeScaffolding.
5. Service still returns Phase 9 generationResult envelope unchanged.
6. Legacy shadowing path remains default when episode mode is not enabled.
7. Existing API and regression tests remain green.

## 14. Explicit Deferrals to Phase 11+

Still deferred after Phase 10:

1. Public API exposure of episode mode selection.
2. Frontend controls and rendering for podcast_drill.
3. Library persistence for episode_v1 podcast_drill items.
4. Runtime audio synthesis and artifact generation for podcast_drill outputs.
5. Azure voice configuration/runtime expansion for episode production.
6. Real pedagogical optimization and model-driven content generation.
7. Streaming, deployment, accounts, and multi-user workflow concerns.

## 15. Suggested Implementation Prompt

Implement Milestone 6 Phase 10 deterministic podcast_drill generator as a backend-only internal scaffolding enhancement. Add server/generation/podcastDrillEpisodeBuilder.js and integrate it only through generateLessonService internal episodeMode scaffolding resolution (or a tiny internal resolver used by that path): call the builder only when episodeType is podcast_drill and sections are absent/empty, and preserve pass-through behavior for explicit pre-shaped episode_v1 sections. Keep episodeV1Contract focused on contract normalization/validation (no embedded content generation), keep generateLessonService generationResult envelope unchanged, keep POST /api/generate-lesson unchanged, add focused builder/contract/service tests (including gated invocation and no-secret-generation assertions), and run npm test.
