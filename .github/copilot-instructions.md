# Copilot Instructions

## Repository Genericity Guardrail

When editing generation, validation, and routing code, keep logic generic and avoid topic- or vocabulary-specific branches.

### Required local checks before proposing changes

- `npm test`
- `npm run check:mojibake`
- `npm run check:genericity`

### Genericity constraints enforced by tooling

Do not introduce the following in runtime generation, validation, or routing code:

- String literals in lexical equality comparisons.
- Literal arguments to `includes`, `startsWith`, or `endsWith`.
- Lexical `switch` `case` literals.
- Hard-coded lexical `Set`, `Map`, array, or lookup object entries.
- Topic- or vocabulary-specific regex branches.

### Exemptions

The checker ignores:

- Test files.
- Documentation.
- Provider prompt examples.
- UI copy.
- Error messages.
- Explicit structural enums and protocol constants.

### Exceptional structural cases

Use an inline suppression comment only when architecturally necessary:

```js
// genericity-check: allow -- <architectural reason>
```

A suppression without a non-empty reason is invalid and will fail `check:genericity`.
