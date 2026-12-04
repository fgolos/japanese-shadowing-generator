---
applyTo: "learning-app/**"
---

# Learning app (`learning-app/app/`) rules

- Plain DOM and plain scripts loaded from `index.html`; no framework, no build step, no new dependencies.
- All visible text is Russian. Japanese appears only as learning content. The Russian-copy scanner test
  (`learning-app.ui.test.js`) fails on stray English; the product name `iPhone` is allowed.
- Never write secrets, tokens or passwords to `localStorage`, `sessionStorage`, cookies or the address bar.
- No `setInterval` (a static test forbids it); poll with `setTimeout`.
- Desktop-only actions (create and Cloud Library account/consent controls) must be hidden when `isDesktop()` is false
  (< 900 px) and must not call local Cloud Library write endpoints on a phone-width layout.
- A few `learning-app/tests/app.*.test.js` regex-match `scripts/app.js` source (saved-input reuse, startup routing);
  update the regex together with that code, and prefer a jsdom behaviour test for new coverage.
- Interactive overlays: focus trap, Escape, `inert` on the page behind, focus returned to the opener (or to its
  replacement if the list was redrawn).
- Home must make no non-GET request on load.
- New UI behaviour needs a jsdom test in `learning-app/tests/` and, before the PR, a real-browser smoke run
  (`node scripts/smoke-harness.js`).
