# Genericity Policy

## Purpose

Generation, validation, and routing logic must stay architecture-driven and content-agnostic. The repository must not encode topic- or vocabulary-specific branching in core runtime code.

## Enforced checks

`npm run check:genericity` statically scans runtime generation, validation, and routing code and fails when it detects:

1. String literals used in lexical equality comparisons.
2. Literal arguments passed to `includes`, `startsWith`, or `endsWith`.
3. Lexical literals in `switch` `case` labels.
4. Hard-coded lexical `Set`, `Map`, array, or lookup object literals.
5. Topic- or vocabulary-specific regex branches.

## Exemptions

The checker intentionally excludes:

1. Tests.
2. Documentation.
3. Provider prompt examples.
4. UI copy.
5. Error messages.
6. Explicit structural enums and protocol constants.

## Exceptional structural suppression

If an exceptional structural case must use a literal pattern, annotate it inline:

```js
// genericity-check: allow -- <architectural reason>
```

Rules:

1. The suppression must be inline with the exceptional line.
2. The reason must be non-empty and architecture-specific.
3. Empty suppression reasons fail the check.

## Fixtures and regression coverage

The checker includes fixtures proving:

1. Topic-specific condition fails.
2. Vocabulary-specific map fails.
3. Generic Unicode/token rule passes.
4. Source/format enum comparison passes.
5. Prompt example does not fail.
6. Test fixture does not fail.

## Pipeline

`check:genericity` is part of the standard repository test pipeline via `npm test`.
