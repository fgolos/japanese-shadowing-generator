# AGENTS

## Mission

Preserve repository genericity for lesson generation infrastructure while keeping runtime behavior unchanged unless explicitly requested.

## Mandatory policy

- Follow `docs/GENERICITY_POLICY.md` for generation, validation, and routing changes.
- Run and pass:
  - `npm test`
  - `npm run check:mojibake`
  - `npm run check:genericity`

## Genericity suppression rule

Exceptional structural logic may be suppressed only inline and only with a non-empty reason:

```js
// genericity-check: allow -- <architectural reason>
```

A suppression with an empty reason is a failure.

## Scope reminders

- This policy is about repository-level genericity enforcement.
- Do not modify lesson-generation behavior in genericity-only tasks.
