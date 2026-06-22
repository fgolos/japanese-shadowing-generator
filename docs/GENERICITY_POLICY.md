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

Implementation notes:

1. The checker uses AST analysis via `acorn` and `acorn-walk`.
2. JavaScript parsing uses `ecmaVersion: "latest"` with `sourceType: "script"` and fallback to `"module"`.
3. Suppression comments are collected from parser comments and validated structurally.

Default scan scope:

1. `server`

Only explicitly non-runtime paths are excluded.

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

1. The suppression must be on the violating line or immediately preceding it.
2. The reason must contain at least 10 non-whitespace characters.
3. Each suppression may silence exactly one violation.
4. Unused suppressions fail the check.
5. Empty or short suppression reasons fail the check.

## Fixtures and regression coverage

The checker includes fixtures proving:

1. Topic-specific condition fails.
2. Vocabulary-specific map fails.
3. Generic Unicode/token rule passes.
4. Source/format enum comparison passes.
5. Prompt example does not fail.
6. Test fixture does not fail.

It also proves suppression and formatting invariants:

1. Formatting and line breaks do not alter detection.
2. CamelCase, uppercase, digits, and punctuation do not bypass detection.
3. Valid suppression works.
4. Empty, short, detached, and unused suppressions fail.

## Pipeline

`check:genericity` is part of the standard repository test pipeline via `npm test`.

## CI and branch protection

GitHub Actions workflow `.github/workflows/ci.yml` runs:

1. `npm ci`
2. `npm test`
3. `npm run check:mojibake`

The required status check name must be `CI / test` on pull requests to `master`.

Branch protection ruleset for `master` must enforce:

1. Pull requests are required before merge.
2. Code-owner review is required for genericity enforcement files.
3. Required status check `CI / test` must pass before merge.
4. Force pushes are blocked.
5. Automated-agent bypass is disabled.
6. Bypass is disallowed for everyone except explicitly named administrators.
