# Content Source + Practice Format Refactor (Phase 1)

## Why split the model

The current product-level selector (`generationFormat`) mixes two different concerns:

1. Content source: what the learner is studying from.
2. Practice format: how the learner wants to practise.

This coupling makes it hard to:

- express intent cleanly in requests;
- add new formats for existing sources;
- enable new sources without creating more legacy combined enum values;
- show users valid and invalid combinations in a clear way.

Phase 1 introduces a compatibility layer that keeps existing generation pipelines working while shifting API and UI semantics to these two dimensions.

## Canonical values

### Content sources

Implemented now:

- `textbook_screenshot`
- `manual_grammar_point`
- `free_topic`

Planned later (not implemented in this slice):

- `pasted_text`
- `multiple_screenshots`
- `pdf_page`
- `saved_study_material`

### Practice formats

In the product model:

- `auto`
- `transformation_drill`
- `progressive_sentence_drill`
- `dialogue_practice`
- `vocabulary_drill`
- `common_phrase_drill`
- `word_mastery_drill`
- `contrast_drill`

Implemented routes in Phase 1:

- `transformation_drill`
- `progressive_sentence_drill`
- `dialogue_practice`
- `vocabulary_drill`
- `auto` (deterministic routing to one of the above)

Not yet implemented in backend generation:

- `common_phrase_drill`
- `word_mastery_drill`
- `contrast_drill`

## Compatibility matrix (Phase 1)

| Content source | Practice format | Status | Backend route |
|---|---|---|---|
| `textbook_screenshot` | `auto` | enabled | resolves to `transformation_drill` |
| `textbook_screenshot` | `transformation_drill` | enabled (finalized format) | canonical `transformation_drill` flow |
| `manual_grammar_point` | `auto` | enabled | resolves to `progressive_sentence_drill` |
| `manual_grammar_point` | `progressive_sentence_drill` | enabled (finalized format) | canonical `progressive_grammar_drill` flow |
| `free_topic` | `auto` | enabled | resolves to `dialogue_practice` |
| `free_topic` | `dialogue_practice` | enabled (finalized format) | canonical `dialogue_practice` flow |
| `free_topic` | `vocabulary_drill` | enabled | canonical `vocabulary_drill` flow |
| `manual_vocabulary_list` | `vocabulary_drill` | enabled | canonical `vocabulary_drill` flow |
| any other source | `vocabulary_drill` | unsupported | validation error |
| any source | `common_phrase_drill` | disabled (coming later) | n/a |
| any source | `word_mastery_drill` | disabled (coming later) | n/a |
| any source | `contrast_drill` | disabled (coming later) | n/a |
| other combinations | any | unsupported in Phase 1 | validation error |

## Auto behavior

Auto is deterministic and explicit.

- `textbook_screenshot + auto` -> `transformation_drill`
  - recommendation reason example:
    - "Textbook screenshots currently support Transformation Drill."
- `manual_grammar_point + auto` -> `progressive_sentence_drill`
- `free_topic + auto` -> `dialogue_practice`

The response metadata must include:

- input model (`contentSource`, requested `practiceFormat`);
- resolved practice format when Auto is used;
- optional `requestedPracticeFormat: "auto"`;
- short deterministic recommendation reason.

## Request model and compatibility

### New canonical request fields

- `contentSource`
- `practiceFormat`
- optional `requestedPracticeFormat` (set when Auto is resolved)
- existing settings and duration fields remain supported

### Legacy compatibility (temporary)

Existing callers can still send legacy `generationFormat` values. A single backend adapter maps:

- `progressive_grammar_drill_real`
  -> `manual_grammar_point + progressive_sentence_drill`
- `podcast_drill_real`
  -> `free_topic + dialogue_practice`
- `textbook_exercise_drill_real`
  -> `textbook_screenshot + transformation_drill`

Legacy mapping is isolated in one compatibility module so legacy names are no longer the primary domain model.

## Current implementation limits

- Textbook analyzer supports transformation-style exercises (`form_transformation`) only.
- The system does not claim support for arbitrary textbook pages, full dialogue extraction, reading comprehension pages, or vocabulary list parsing in this slice.
- New format families are represented in configuration but remain disabled.

## Progressive Sentence Drill (finalized)

The `manual_grammar_point + progressive_sentence_drill` route is now finalized with this exact episode section structure:

1. `brief_intro`
  - English narrator explanation of grammar focus and learner action
  - Japanese explanation of the same
2. `progressive_sentences`
  - progression from shorter/simpler to longer/more complex sentence content
  - each item uses a fixed 3-step pattern:
    - English meaning cue (`narrator_en`)
    - Japanese clear/slower pass (`speaker_*_ja`)
    - same Japanese natural pass (`speaker_*_ja`), textually identical to clear pass
  - a learner-response pause follows each Japanese pass
3. `brief_outro`
  - English summary plus encouragement
  - Japanese summary plus encouragement

Canonical episode envelope remains unchanged:

- `formatVersion: episode_v1`
- `format: podcast_drill`
- `episode_type: progressive_grammar_drill`

## Transformation Drill (finalized)

The `textbook_screenshot + transformation_drill` route is now finalized with this exact episode section structure:

1. `brief_intro`
  - exactly two steps: English narrator then Japanese speaker
  - both steps explain the analyzed transformation objective and learner action
2. `transformation_practice`
  - exact 4-step per-item sequence:
    - English meaning (listen)
    - Japanese source prompt (answer + thinking pause)
    - Japanese answer clear pass (repeat + learner pause)
    - Japanese answer natural pass (shadow + learner pause)
  - clear and natural answer text must be identical
  - clear and natural passes use different synthesis speeds
3. `brief_outro`
  - exactly two steps: English narrator then Japanese speaker

Canonical episode envelope:

- `formatVersion: episode_v1`
- `format: podcast_drill`
- `episode_type: transformation_drill`

Legacy `textbook_exercise_drill_real` requests remain compatible and route to this canonical flow.

## Format status

- Progressive Sentence Drill: finalized.
- Dialogue Practice: finalized.
- Transformation Drill: finalized.
- Vocabulary Drill: implemented for `free_topic` and `manual_vocabulary_list`.
- Common Phrase Drill: not implemented.
- Word Mastery Drill: not implemented.
- Contrast Drill: not implemented.

## Shared episode design (documented now)

Future format implementations should converge on:

1. brief English introduction;
2. brief Japanese introduction;
3. format-specific core practice;
4. brief English summary/sign-off;
5. brief Japanese summary/sign-off.

Guided production default pattern:

1. English meaning/intention;
2. Japanese clear/slow;
3. pause;
4. same Japanese natural;
5. pause.

Japanese-only listening remains valid when listening is the direct objective.

### Dialogue Practice finalized contract

1. `brief_intro` (exactly two steps: EN narrator then JA speaker)
2. `natural_dialogue_first` (Japanese-only connected dialogue)
3. `guided_dialogue` (per line: EN meaning, JA clear/repeat, JA natural/shadow)
4. `natural_dialogue_final` (exact same Japanese lines/order/roles as first)
5. `brief_outro` (exactly two steps: EN narrator then JA speaker)

Canonical episode envelope:

- `formatVersion: episode_v1`
- `format: podcast_drill`
- `episode_type: dialogue_practice`

## Follow-up phases

1. Enable additional content sources (`pasted_text`, `multiple_screenshots`, `pdf_page`, `saved_study_material`) through the same compatibility/routing model.
2. Implement disabled formats (`vocabulary_drill`, `common_phrase_drill`, `word_mastery_drill`, `contrast_drill`) behind configuration switches.
3. Expand textbook analysis beyond pure form transformation with explicit objective typing and confidence guardrails.
4. Introduce richer source-specific UIs (multi-image workflows, material picker, pasted text normalizer) while reusing the same backend routing contract.
5. Gradually deprecate legacy `generationFormat` request paths once callers migrate.
