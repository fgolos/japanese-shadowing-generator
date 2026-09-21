# Guided Grammar Lesson Format

This document defines the canonical Guided Grammar Lesson contract: a fully
flexible, hands-free Russian-to-Japanese guided grammar practice format.

Any Japanese grammar focus can be requested at runtime. No new grammar pack,
builder branch, or application code change is required for a previously unseen
topic.

## Canonical envelope

- formatVersion: `episode_v1`
- format: `podcast_drill`
- episode_type: `guided_grammar_lesson`
- practice format id: `guided_grammar_lesson`
- learner/support language: Russian (`narrator_ru`)
- target language: Japanese

## Pipeline

```text
universal request (POST /api/generate-episode)
  -> episodePracticeFormatRegistry / episodePlanContract
  -> episodePlanToGenerationInputAdapter
  -> plannedGenerationInputContract / plannedGenerationExecutor
  -> generateLessonService
  -> guidedGrammarLessonGenerator
       -> guidedGrammarAnalyzer          => grammar_profile_v1
       -> guidedGrammarSemanticReviewer.reviewProfile
                                         => bounded re-analysis rounds
       -> guidedGrammarContentGenerator  => guided_grammar_lesson_content_v1
       -> guidedGrammarSemanticReviewer.review
                                         => bounded review/correction rounds
       -> guidedGrammarLessonEpisodeBuilder (deterministic) => episode_v1
  -> existing TTS planning, synthesis, audio assembly, script export, library
```

Every intermediate artifact is an independently validatable structured object
and can be used in tests without any LLM call.

Both review stages are request-aware: the original grammar focus, learner
boundary and source notes are rendered into the review prompt, and
`requestedFocusPreserved` is a mandatory check. The profile is reviewed
*before* content generation (`MAX_ANALYSIS_ROUNDS`), so a profile that silently
replaced the requested grammar is re-analyzed with explicit corrections instead
of wasting a content round, and a second rejection fails closed at stage
`guided_grammar_profile_review`.

## Contract 1: `grammar_profile_v1`

- module: `server/generation/guidedGrammarProfileContract.js`
- schema: `server/generation/schema/grammar-profile-v1.schema.json`

A semantic analysis of the requested grammar, not an audio script.

Key properties:

- `titleRu`, `scopeRu` — Russian scope statement. Russian fields must contain
  Cyrillic; Latin characters stay legal where they are natural inside Russian
  prose (`Genki II`, `N5`, a romanized citation). "Russian, not English" is
  enforced structurally through the `narrator_ru` role and the RU segment
  language, not orthographically.
- `focusKind` — bounded routing hint: `single_pattern`, `contrast_set`,
  `transformation_system`, `contextual_choice`, `mixed`.
- `targets[]` — dynamic list of opaque-id targets, each with `labelRu`,
  `patternJa`, `meaningRu`, `usageRu` plus optional `formationRu`,
  `variations`, `exceptionsRu`, `examples`.
- `relationships[]` — one canonical enum shared by the prompt, the schema, the
  validator and this document (`GRAMMAR_RELATIONSHIP_KINDS`): `contrast`,
  `variation`, `transformation`, `prerequisite`, `equivalence`, `related`.
- `commonErrors[]`, `prerequisitesRu`, `sourceReferences[]`.
- `recommendedDrillCapabilities[]` — subset of the exercise primitives.
- `warnings[]` — every narrowing decision is reported here.

A profile must fit one coherent episode: `MAX_PROFILE_TARGETS = 6`. When a
broader request is narrowed, the analyzer must emit a warning describing the
narrowing. It must never silently drop essential distinctions.

Target ids are opaque. Production code never branches on a target id, a Japanese
pattern string, or a grammar name.

## Exercise primitives

The content generator may only compose the lesson from this allow list:

`model`, `recognize`, `produce`, `transform`, `choose`, `compare`, `complete`,
`correct`, `classify`.

Per-phase allow lists live in `PHASE_ALLOWED_PRIMITIVES`
(`guidedGrammarLessonContentContract.js`) and are enforced by both the schema
and the builder.

## Contract 2: `guided_grammar_lesson_content_v1`

- module: `server/generation/guidedGrammarLessonContentContract.js`
- schema: `server/generation/schema/guided-grammar-lesson-content-v1.schema.json`

Contains the validated profile, five drill phases (`warmup`, `recognition`,
`production`, `contrastOrVariation`, `quiz`) and one semantic `dialogue`.

Each drill carries: an allow-listed `type`, `targetIds`, `promptSegments` and
`answerSegments` (each segment declares its `language`, `ja` or `ru`).

The LLM never emits pauses, speeds, voice ids, repeated passes, or raw episode
sections. Validation rejects any such field.

Additional semantic validation:

- every profile target is introduced in the warmup;
- every profile target is practised in *each* of `recognition`, `production`
  and `quiz` (`COVERED_PHASES`), not merely somewhere in their union, so no
  target can silently disappear from production or from the final test;
- exercise language direction is deterministic. `PRIMITIVE_LANGUAGE_DIRECTION`
  fixes the minimum prompt/answer languages per primitive (`recognize`,
  `classify`, `compare` and `model` expose Japanese and reveal Russian;
  `produce` prompts from Russian and reveals Japanese; `transform`, `complete`
  and `correct` work Japanese to Japanese; `choose` reveals Japanese).
  `PHASE_LANGUAGE_DIRECTION` layers the phase contract on top: the recognition
  phase always exposes Japanese and reveals Russian, and the production phase
  always prompts from Russian and reveals Japanese. The final quiz has no phase
  rule, so each quiz item must simply match its own declared learner action;
- `contrastOrVariation` is never empty;
- no verbatim duplicate prompts inside a phase;
- Japanese segments contain Japanese script and Russian segments contain
  Cyrillic.

## Fixed section topology

Every guided grammar episode has exactly these 10 sections, in this order:

| # | sectionId | Purpose |
|---:|---|---|
| 0 | `brief_intro` | Russian introduction to the grammar and the activity. |
| 1 | `guided_warmup` | Model of the important forms, meanings and contrasts. |
| 2 | `recognition_drill` | Understand / classify / interpret Japanese. |
| 3 | `production_drill` | Produce Japanese from a Russian cue. |
| 4 | `contrast_or_variation_drill` | Contrast targets, or practise variations / correction. |
| 5 | `dialogue_recognition` | One line at a time: JA -> comprehension pause -> RU. |
| 6 | `dialogue_repeat` | Same lines, same order: JA -> repetition pause. No Russian translations. |
| 7 | `dialogue_shadowing` | Same dialogue once, continuous, alternating Japanese voices. |
| 8 | `listening_quiz` | Mixed final test with a short answer reveal. |
| 9 | `brief_outro` | Russian recap and closing. |

The three dialogue passes are deterministic projections of one semantic
dialogue selected once by the builder. They are never generated independently.

Section order and membership are enforced by
`validateGuidedGrammarLessonSections` in `episodeV1Contract.js` and by the
`episode-v1` JSON Schema.

## Deterministic policy

`server/generation/guidedGrammarLessonPolicy.js` owns all timings and counts:

| Constant | Value |
|---|---|
| `RECOGNITION_RESPONSE_MS` | 3000 |
| `QUIZ_RESPONSE_MS` | 3000 |
| `PRODUCTION_RESPONSE_MIN_MS` / `MAX_MS` | 4000 / 8000 (+120 ms per Japanese character beyond 8) |
| `DIALOGUE_RECOGNITION_PAUSE_MS` | 2000 |
| `DIALOGUE_REPEAT_MIN_MS` / `MAX_MS` | 4000 / 8000 (length scaled) |
| `EXPLANATORY_GAP_MS` | 600 |
| `SHADOWING_GAP_MS` | 250 |
| `MAX_PAUSE_MS` | 10000 (episode schema limit) |

Drill counts per phase are derived from the requested target duration, the
number of targets in the validated profile, and `MAX_DRILLS_PER_PHASE`. They are
never hardcoded per grammar topic.

`expectsLearnerResponse` is set on exactly the steps that open a learner
response window, so the existing global response cue behaviour is unchanged.

## Voices

- Russian narration uses the new `narrator_ru` role
  (`ru-RU-SvetlanaNeural`, locale `ru-RU`). Russian is never routed through
  `narrator_en`.
- Dialogue speakers A and B use two distinct Japanese voices
  (`speaker_female_ja` / `speaker_male_ja`); drill Japanese uses a
  deterministic Japanese voice.
- No spoken segment in this format uses English text or `narrator_en`.
- `narrator_ru` is optional in `speakerMap` for all existing episode types, so
  previously stored episodes remain valid.

## Golden fixtures

`tests/generation/fixtures/guidedGrammarLessonFixtures.js` provides four
architecture fixtures that all build valid episodes through the same generic
builder with no LLM call:

1. `contrast_set` — the six modal-construction reference lesson.
2. `single_pattern` — `～たことがある` / `～たことがない`.
3. `contextual_choice` — `は` vs `が`.
4. `transformation_system` — `い`/`な` adjective conjugation.

The production builder contains no literal reference to these grammar names,
Japanese strings, or target ids.

## Request

The universal endpoint is unchanged:

```json
{
  "input": { "text": "Хочу потренировать частицы は и が" },
  "practiceFormat": "guided_grammar_lesson",
  "practiceLength": "normal"
}
```

The planner brief (`guided_grammar_lesson_brief_v1`) requires `grammarFocus`
and `lessonScopeSummary`; `sourceMaterialNotes` is optional. Grounding is
`topic_inspired` only.

## Documented assumptions

- `dialogue_repeat` and `dialogue_shadowing` each open with one short Russian
  narrator instruction step. "No Russian" in the repeat pass is implemented as
  "no Russian translations of the dialogue lines"; the section validator
  enforces that no narration appears between dialogue lines.
- Russian text in structured contracts must contain Cyrillic, but may also
  contain Latin characters, so natural labels such as `Genki II`, `N5` or `LLM`
  remain legal. The "Russian, not English" guarantee is carried by the
  structured constraints instead: the format uses `narrator_ru` and forbids
  `narrator_en`, and every RU segment declares `language: "ru"`.
- Supporting learner languages other than Russian or target languages other
  than Japanese is explicitly out of scope, per the issue non-goals.
