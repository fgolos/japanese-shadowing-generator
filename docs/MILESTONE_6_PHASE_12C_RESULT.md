# Milestone 6 Phase 12C Result

## Scope
Pass 2 podcast-drill assembler hardening for internal generation flow.

## Pass 2 assembler purpose
- Consume Pass 1 structured output.
- Assemble a valid `episode_v1` object with `episodeType: podcast_drill`.
- Keep Pass 2 internal-only (no public API integration in this phase).

## Expected Pass 1 input
- `topic`: non-empty string.
- `dialogueLines`: array of 1 to 50 non-blank strings.
- `anchorVocabulary`: array of 1 to 50 non-blank strings.
- `anchorGrammar`: array of 1 to 50 non-blank strings.
- Optional: `grammarFocus`, `learnerBoundary`, `diagnostics`, `warnings`.

## Generated episode structure
Pass 2 generates exactly five sections in order:
1. `vocabulary_warmup`
2. `grammar_sandwich`
3. `flowing_dialogue`
4. `active_challenge`
5. `outro_challenge`

## Role-language boundary
- `narrator_en` may include English instructional text and grammar labels.
- `speaker_male_ja` and `speaker_female_ja` steps must contain learner-facing Japanese target content.
- In `grammar_sandwich`, Japanese speaker examples are sourced from Pass 1 dialogue lines, not raw grammar gloss labels.

## Validation behavior
- Input normalization is strict: non-string, blank, missing, or oversized required arrays fail fast.
- Errors return `PODCAST_DRILL_PASS2_INPUT_INVALID`.
- Assembled episode is validated with `validateEpisodeV1` before success output.

## Boundary in this phase
- Transcript-only assembly output.
- No audio generation.
- No artifact route integration.
- No frontend integration.
- No Azure provider behavior changes.

## Current limitations
- Grammar pedagogy is template-based and deterministic.
- Japanese quality relies on Pass 1 dialogue quality.
- No adaptive difficulty logic in Pass 2 yet.

## Next likely phase
- Improve pedagogical variation inside section templates while preserving episode contract validity and role-language boundaries.
