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
