# Progressive Sentence Drill Format

## Scope

This document defines the finalized episode structure and constraints for:

- content source: `manual_grammar_point`
- practice format: `progressive_sentence_drill`
- canonical episode type: `progressive_grammar_drill`

## Canonical Envelope

- `formatVersion`: `episode_v1`
- `format`: `podcast_drill`
- `episode_type`: `progressive_grammar_drill`

## Required Section Order

1. `brief_intro`
2. `progressive_sentences`
3. `brief_outro`

No additional sections are allowed.

## Section Contracts

The spoken language of the format is Russian (meaning cues and boundaries) and
Japanese (the practice sentences). No English is spoken. The Russian narrator
uses the existing `narrator_ru` role, which the synthesis plan routes to
`ru-RU-SvetlanaNeural` with locale `ru-RU`.

### 1) `brief_intro`

Exactly 1 step:

- `role = narrator_ru`
- one Russian sentence saying what to do: hear the meaning, then repeat the
  Japanese slowly and at natural speed
- Russian-only text: no English, no Japanese, no Latin letters
- the text never names the grammar target

There is no Japanese or English introduction and no second copy of the same
instruction in another language.

### 2) `progressive_sentences`

The section is composed of item triplets in this exact order:

1. Russian meaning cue
   - `role = narrator_ru`
   - the direct, natural Russian translation of the Japanese sentence
   - Cyrillic text, no Japanese characters, not narration or instructions
2. Japanese clear/slower pass (`repeat`)
   - Japanese speaker role only
   - same target sentence text used again in step 3
   - slower than natural speed
   - includes the learner-response pause
3. Japanese natural pass (`shadow`)
   - Japanese speaker role only
   - textually identical to step 2
   - natural speed
   - includes the learner-response pause

The learner activity is unchanged: hear the meaning, repeat, shadow. It is
not an active-production drill and there is no answer-before-model step.

Required constraints:
- progression from short/simple to longer/more complex sentence content
- every Japanese sentence uses the requested grammar target
- no duplicate (Russian cue, Japanese sentence) pairs
- no Japanese grammar meta-talk in practice lines
- no romaji

### 3) `brief_outro`

Exactly 1 step:

- `role = narrator_ru`
- a few Russian words ("На сегодня всё."), Russian-only text

No summary or encouragement speech.

## Generated content

The generator returns `sentencePairs`, each with `russianMeaning`,
`japaneseSentence` and `targetEvidenceSpansJa`. `russianMeaning` is validated
structurally (Cyrillic, no Japanese characters, not instruction text; error
`PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_MEANING`). The independent linguistic
reviewer judges the grammar and, through `russianMeaningAligned`, whether the
Russian is a natural, accurate translation of the Japanese. The old
`englishMeaning` field is not read anywhere.

The boundary rules above live in a progressive-specific validator in
`episodeV1Contract.js`. The shared English-narrator boundary validator used by the
other formats is unchanged.

## Timing and Voice Rules

- Each item starts with the Russian cue.
- Russian must use `narrator_ru`; `narrator_en` is rejected in this format.
- Japanese passes must use Japanese speaker roles only.
- The first and second Japanese passes are text-identical.
- The first pass differs from second pass by speaking rate (and pause timing), not by sentence text.
- The second pass is natural speed.
- Pause durations scale with sentence length.

### Pause calculation

The base pause is `max(2500, min(10000, 1.6 x estimated sentence speech ms))`,
or `1800 + 220 x Japanese characters` when no estimate is available.

| Pass | Pause | Cap |
| --- | --- | --- |
| Repeat (slower) | base x 1.32 | 12000 ms |
| Shadow (natural) | base x 0.95, floor 2500 ms | 10000 ms |

The repeat factor was 1.1; 1.32 is that plus 20%, an initial hypothesis from
listening feedback rather than a validated optimum. The cap rises by the same
20%. The shadow pause is deliberately unchanged. The constants are
`REPEAT_PAUSE_SCALE` and `MAX_REPEAT_PAUSE_MS` in
`progressiveGrammarDrillEpisodeBuilder.js`. Guided Grammar Lesson, Transformation,
Vocabulary and Dialogue use their own pause rules and are not affected.
## Duration Targets

Generation uses expected item counts by target duration:

- 3 min (180s): 8 sentence items
- 5 min (300s): 12 sentence items
- 7 min (420s): 17 sentence items

## Compatibility

The API-facing practice format is `progressive_sentence_drill`.
Legacy compatibility continues to map this to canonical `episode_type = progressive_grammar_drill`.
