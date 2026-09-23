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

- `titleRu`, `scopeRu` — Russian title and one short learner-facing scope
  sentence. `scopeRu` and the Russian target labels used by narration contain
  neither Latin nor Japanese script; Japanese forms live in `patternJa` and
  `variationsJa`. This prevents mixed text from reaching the wrong TTS voice.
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

The hands-free content generator may only compose the lesson from this allow
list:

`model`, `recognize`, `produce`, `transform`, `compare`, `classify`.

Screen-oriented completion and lettered-choice interactions, and correction
items that deliberately play an incorrect Japanese sentence, are intentionally
not part of this audio format.

Per-phase allow lists live in `PHASE_ALLOWED_PRIMITIVES`
(`guidedGrammarLessonContentContract.js`) and are enforced by both the schema
and the builder.

## Contract 2: `guided_grammar_lesson_content_v1`

- module: `server/generation/guidedGrammarLessonContentContract.js`
- schema: `server/generation/schema/guided-grammar-lesson-content-v1.schema.json`

Contains the validated profile, five drill phases (`warmup`, `recognition`,
`production`, `contrastOrVariation`, `quiz`) and one semantic `dialogue`.

Each drill carries: an allow-listed `type`, `targetIds`, `promptSegments` and
`answerSegments` (each segment declares its `language`, `ja` or `ru`). A phase
may also declare `sharedAnchor { ja, ru }`; the builder announces its two parts
with the corresponding voices. Both matrix phases must provide one for a
`contrast_set` profile.

The LLM never emits pauses, speeds, voice ids, repeated passes, or raw episode
sections. Validation rejects any such field.

Additional semantic validation:

- the warmup contains exactly one model row per target;
- every profile target is practised in *each* of `recognition`, `production`,
  `contrastOrVariation`, `quiz`, and in the dialogue;
- exercise language direction is an exact audible shape, not a minimum.
  Recognition and quiz items are Japanese-only prompts followed by one Russian
  reveal. Production is one Russian cue followed by one Japanese reveal.
  Transform is an explicit Russian instruction, then a Japanese source, then a
  Japanese answer. Compare is two or more Japanese alternatives followed by one
  Russian explanation. Additional or reordered segments are rejected;
- `contrast_set` profiles require a shared lexical or contextual anchor in the
  warmup and contrast phase. The contrast phase uses comparison drills and must
  cover every target, so the model cannot replace the matrix with unrelated
  examples;
- `contrastOrVariation` is never empty;
- no verbatim duplicate prompts inside a phase;
- Japanese speech contains Japanese script but no Cyrillic or Latin text;
  Russian speech contains Cyrillic but no Japanese or Latin text;
- underscores, visual blanks, arrows, slashes, and lettered options such as
  `A:` / `B:` are rejected before episode construction.

## Fixed section topology

Every guided grammar episode has exactly these 10 sections, in this order:

| # | sectionId | Purpose |
|---:|---|---|
| 0 | `brief_intro` | Russian introduction to the grammar and the activity. |
| 1 | `guided_warmup` | Model of the important forms, meanings and contrasts. |
| 2 | `recognition_drill` | Understand / classify / interpret Japanese. |
| 3 | `production_drill` | Produce Japanese from a Russian cue. |
| 4 | `contrast_or_variation_drill` | Contrast targets, or practise audible variations / transformations. |
| 5 | `dialogue_recognition` | One line at a time: JA -> comprehension pause -> RU. |
| 6 | `dialogue_repeat` | Same lines, same order: JA -> repetition pause. No Russian translations. |
| 7 | `dialogue_shadowing` | Same dialogue once, continuous, alternating Japanese voices. |
| 8 | `listening_quiz` | Japanese listening-only test with a short Russian reveal. |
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
- Spoken Russian fields and segments contain no Latin or Japanese script.
  Textbook names and level metadata remain available in non-spoken request and
  analytic fields. The format uses `narrator_ru`, forbids `narrator_en`, and
  rejects mixed-script segments before TTS planning.
- Supporting learner languages other than Russian or target languages other
  than Japanese is explicitly out of scope, per the issue non-goals.
