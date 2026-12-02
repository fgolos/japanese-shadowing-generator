# Desktop app and generator

The desktop learning app and the local episode generator share the sidebar, design tokens and controls.
The app is the single place to browse, play and manage saved lessons; the generator remains a separate
page because it has its own form and progress state.

## Routes

| Route | Purpose |
| --- | --- |
| `/` and `/app/` | Learning App: Home, Practice, My lessons and Player |
| `/create` | Episode generator |
| `/app/#/lessons` | Canonical saved-lesson section, with list and expanded-table views |
| `/library` | Retired; returns 404 |
| `/episodes/:id` | Retired; returns 404 |

Navigation does not redirect retired routes. Episode links and completed generation use the unified
Learning App player.

## My lessons

The list and expanded-table views are modes of one section, not separate routes or data sources. They
share the same search, filters, ordering and lesson actions. The table keeps the useful dense view for
sorting, selecting, bulk MP3 downloads and confirmed bulk deletion. Opening a lesson from either mode
uses the same player.

## Generator

The generator is available from the shared sidebar. Its in-progress state is preserved while switching
between the app and generator. Generator results open in the unified player, and saved-lesson reuse
continues to use the existing `/create?reuseFrom=...` handoff.

## Implementation and checks

- `learning-app/app/` owns the Learning App, including both lesson views.
- `learning-app/scripts/app-shell.js` provides the shared sidebar and controls.
- `learning-app/scripts/app.js` owns the generator page.
- `learning-app/styles/main.css` styles the generator page; the app has its own styles in
  `learning-app/app/app.css`.
- `learning-app/tests/desktop-shell.ui.test.js` checks shared navigation and retired route behavior.
- `learning-app/tests/learning-app.ui.test.js` and `learning-app/tests/unified-player.ui.test.js`
  cover the canonical lesson views and player handoff.
