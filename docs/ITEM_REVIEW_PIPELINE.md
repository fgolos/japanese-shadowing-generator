# Item Review Pipeline

## Purpose

`server/generation/itemReviewPipeline.js` provides a shared contract for provider-backed item review.

## Strict Review Object Contract

Each review item must contain only these top-level fields:

- `id`
- `valid`
- `checks`
- `reason`

Unexpected fields are rejected.

Forbidden content fields (for example `wordJa`, `answerJa`, `exampleJa`) are rejected before any normalization.

## Reason Semantics

- `reason` must be `null` or `string`
- `valid=true` requires `reason=null`
- `valid=false` requires non-empty reason string

## Dynamic Required Checks

`requiredChecks` can be configured as:

- static array
- function: `(context) => string[]`

The runner resolves required checks from context before response validation.

## Validation Order

1. Parse raw reviewer JSON.
2. Validate raw response strictly (shape, IDs, allowed fields, reasons, required checks).
3. Run optional `responseValidator` (if configured).
4. Re-validate normalized response.
5. Return success only when all reviewed items are valid.

## Mock Mode

Mock fixtures are validated through the same strict path as real reviewer output.
Malformed mock fixtures fail predictably.

## Preserved Guarantees

- exact ID binding to generated items
- normalized review ordering to generated item order
- malformed reviewer response retries
- transport failures fail immediately
- content rejection reports item verdicts without modifying generated content

## Semantic Ruby Review

`server/generation/episodeRubySemanticReviewer.js` adds a second gate for furigana,
built on this pipeline. The deterministic `rubyMarkupValidator` is the first gate
(structure and character-preserving display text). The semantic gate runs **after**
`buildRubyAnnotationPlan` succeeds and **before** any ruby is applied.

- One item per canonical candidate: `{ id, sentence, rubyText, rubyElements, pronunciationKana }`.
  Each entry in `rubyElements` is a positioned `{ base, reading, startIndex, endIndex }`
  range derived from the validated token stream (not a regex scrape), so
  `sentence.slice(startIndex, endIndex) === base`; repeated identical bases get
  distinct positions. Derived playback instances inherit the canonical approval;
  duplicates are never reviewed separately.
- Closed check set enforced per item (`perItemStrictChecks`): `readingCorrectInContext`,
  `okuriganaBoundaryCorrect`, `kanjiGroupingCorrect`, `coverageAppropriate`,
  `compatibleWithPronunciationKana`. A response with a missing, extra, or non-boolean
  check is treated as malformed (review-invalid), never silently tolerated.
- Forbidden fields include `rubyText`, `base`, `reading`; the reviewer may not
  rewrite readings. No app-side dictionary.
- Ruby is optional. Any failure (rejection, reviewer unavailable, transport error,
  malformed after retries) fails closed: apply **no** ruby, keep byte-identical plain
  text, never fail the lesson.
- The scaffolding result carries a bounded `rubyAnnotation` summary
  `{ candidateCount, structurallyValidCount, semanticallyApprovedCount, appliedCount,
  status, errorCode }` for observability. The `status` is one of `skipped_mock`
  (mock generation mode: ruby is deterministically skipped and the annotator is never
  invoked), `no_candidates`, `annotation_provider_unavailable` (reported with the true
  `candidateCount`, since candidate collection runs before the provider-availability
  check), `annotation_provider_transport_error`, `annotation_provider_parse_error`,
  `structural_rejected`, `semantic_reviewer_unavailable`, `semantic_review_invalid`
  (malformed reviewer response, kept separate from content rejection),
  `semantic_rejected` (reviewer judged a reading wrong), `annotation_internal_error`
  (an unexpected annotator fault — the lesson still succeeds with plain text and no
  fault prose leaks into the summary), or `applied`. Error codes:
  `RUBY_SEMANTIC_REVIEW_REJECTED`, `RUBY_SEMANTIC_REVIEW_INVALID`,
  `RUBY_SEMANTIC_REVIEWER_UNAVAILABLE`, `RUBY_ANNOTATION_PROVIDER_UNAVAILABLE`,
  `RUBY_ANNOTATION_PROVIDER_TRANSPORT_ERROR`, `RUBY_ANNOTATION_PROVIDER_PARSE_ERROR`,
  `RUBY_ANNOTATION_INTERNAL_ERROR`. The summary carries only counts, a stable status,
  and a stable error code — never Japanese text, ruby markup, readings, provider
  output, or reviewer prose.

## Whole-Conversation Dialogue Review

`server/generation/dialoguePracticeConversationReviewer.js` reviews a dialogue as a
single artifact rather than a list of items, so it uses a dedicated single-verdict
runner instead of the array runner. It reuses `parseReviewJson` and the same
fail-closed policy, but distinguishes three outcomes explicitly:

- **reviewer unavailable / transport error** → fail closed with
  `DIALOGUE_CONVERSATION_REVIEWER_UNAVAILABLE`;
- **malformed after bounded retries** (unparseable, wrong check set, or a
  `reasonCode` outside the allowlist) → fail closed with
  `DIALOGUE_CONVERSATION_REVIEW_INVALID`; a malformed verdict is never treated as
  a content verdict, so it does not trigger dialogue regeneration;
- **content rejection** → bounded regeneration that echoes only the stable
  `reasonCode` (never reviewer prose), then `DIALOGUE_CONVERSATION_REVIEW_REJECTED`.

The verdict object carries the closed arc-level check set plus `reasonCode`
(`null` when valid; otherwise exactly one allowlisted code). See
`docs/DIALOGUE_PRACTICE_FORMAT.md` for the check set, the reason-code allowlist,
and gate ordering.
