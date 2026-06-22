# AGENTS

## Mission

Preserve repository genericity for lesson generation infrastructure while keeping runtime behavior unchanged unless explicitly requested.

## Mandatory policy

- Follow `docs/GENERICITY_POLICY.md` for generation, validation, and routing changes.
- Run and pass:
  - `npm test`
  - `npm run check:mojibake`
  - `npm run check:genericity`

## Required reasoning sequence

- Capture the reported example first.
- Define the abstract failure class before editing code.
- Define the structural invariant that must hold for all content.
- Implement an explicit generic mechanism that enforces the invariant.
- Add one exact regression test for the reported example.
- Add at least three unrelated validation examples.

## Prohibited workaround patterns

- No lexical registries in runtime decision logic.
- No post-review linguistic repair branches keyed to specific words/topics.
- If no generic mechanism can satisfy the invariant, stop and report the limitation.

## Genericity suppression rule

Exceptional structural logic may be suppressed only inline and only with a non-empty reason:

```js
// genericity-check: allow -- <architectural reason>
```

A suppression with an empty reason is a failure.

## Scope reminders

- This policy is about repository-level genericity enforcement.
- Do not modify lesson-generation behavior in genericity-only tasks.
