# Vocabulary Drill Format

## Scope

Vocabulary Drill generation is implemented for:

- `free_topic`
- `manual_vocabulary_list`

## Review Ownership

Topic relevance is reviewer-owned.

- `free_topic` requires `topicRelevant` in review checks.
- `manual_vocabulary_list` applies a per-item check based on the item's request
  mode: `exact_term` items require `exactTermPreserved`, and `requested_concept`
  items require `requestedConceptAligned`. The other mode's check is never
  required for a given item.

The generator does not fabricate missing checks.

## Metadata

Episode metadata is deterministic:

### free_topic

- title: `Vocabulary Drill: <topic>`
- intro EN: `Learn and practise useful vocabulary for <topic>.`
- intro JA: `このテーマに関する語彙を練習します。`

### manual_vocabulary_list

- title: `Vocabulary Drill`
- intro EN: `Review and practise your selected vocabulary items.`
- intro JA: `選んだ語彙を練習します。`

Provider-generated metadata fields are not used by this format.

## Text Policy

`wordJa` accepts:

- Japanese text
- explicitly supported Latin-script Japanese terms (for example `AI`, `SNS`, `Wi-Fi`)

Arbitrary English words are rejected.

`readingKana` must:

- contain kana
- contain no kanji
- contain no Latin letters

## Pronunciation Handling (Latin-script terms)

For Latin-script `wordJa` terms:

- displayed text remains unchanged
- isolated-word steps use `pronunciation_kana`
- collocation/example steps use `speechText` with exact term replacement by `readingKana`
- broad substring replacement is avoided

## Lexical Overlap Diagnostic

Lexical topic-token overlap is advisory only.
It can emit warning diagnostics but does not reject approved candidate sets.
