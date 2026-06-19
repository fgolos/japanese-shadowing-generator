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

### 1) `brief_intro`

Exactly 2 steps:

1. English narrator step
   - `role = narrator_en`
   - English-only spoken text
2. Japanese explanation step
   - `role = speaker_male_ja` or `speaker_female_ja`
   - Japanese-only spoken text

Purpose:
- brief explanation of grammar target and learner action.

### 2) `progressive_sentences`

The section is composed of item triplets in this exact order:

1. English cue
   - `role = narrator_en`
   - direct meaning/intention cue in English
2. Japanese clear/slower pass
   - Japanese speaker role only
   - same target sentence text used again in step 3
   - slower than natural speed
   - includes learner-response pause
3. Japanese natural pass
   - Japanese speaker role only
   - textually identical to step 2
   - natural speed
   - includes learner-response pause

Required constraints:
- progression from short/simple to longer/more complex sentence content
- every Japanese sentence uses the requested grammar target
- no duplicate (English cue, Japanese sentence) pairs
- no Japanese grammar meta-talk in practice lines
- no romaji

### 3) `brief_outro`

Exactly 2 steps:

1. English narrator step
   - `role = narrator_en`
   - English-only spoken text
2. Japanese summary step
   - `role = speaker_male_ja` or `speaker_female_ja`
   - Japanese-only spoken text

Purpose:
- brief summary and encouragement.

## Timing and Voice Rules

- Guided production is English cue first.
- English must use `narrator_en`.
- Japanese passes must use Japanese speaker roles only.
- The first and second Japanese passes are text-identical.
- The first pass differs from second pass by speaking rate (and pause timing), not by sentence text.
- The second pass is natural speed.
- Pause durations scale with sentence length.

## Duration Targets

Generation uses expected item counts by target duration:

- 3 min (180s): 8 sentence items
- 5 min (300s): 12 sentence items
- 7 min (420s): 17 sentence items

## Compatibility

The API-facing practice format is `progressive_sentence_drill`.
Legacy compatibility continues to map this to canonical `episode_type = progressive_grammar_drill`.
