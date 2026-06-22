## Summary

-

## Genericity Analysis

- Reported example:
- Abstract failure class:
- Structural invariant:
- Generic mechanism:
- Why it does not recognize the reported content:
- Three unrelated validation cases:
- New lexical literals added to runtime decisions:
- Suppressions added and justification:

## Validation

- [ ] `npm test`
- [ ] `npm run check:mojibake`
- [ ] `npm run check:genericity`

## Genericity Policy

- [ ] I did not introduce topic- or vocabulary-specific branching into runtime generation, validation, or routing code.
- [ ] Any `genericity-check: allow` suppression includes a non-empty architectural reason.
- [ ] I reviewed `docs/GENERICITY_POLICY.md` for this change.

## Behavior Safety

- [ ] No unintended lesson-generation behavior changes were introduced.
