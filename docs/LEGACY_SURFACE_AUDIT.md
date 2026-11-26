# Legacy surface audit

Issue #107, 26 November 2026. This is a current inventory, not a rewrite of the dated milestone records.

## Decisions

| Surface | Evidence | Decision |
| --- | --- | --- |
| `/` and `/app/` | `server/index.js` serves the Learning App at `/` and also serves its document from `/app/`; the app has one player in `learning-app/app/index.html`. | Keep both entry paths; there is one application and one player, not two playback implementations in the live UI. |
| `/create` and `/library` | Both are in the shared desktop navigation and serve the active generator form and saved-episode table (`learning-app/index.html`). Generation results and table links hand off to the Learning App player. | Keep; these remain distinct, used parts of the current workflow. |
| `/episodes/:id` | `serveStatic()` returns 404 before the extensionless-path fallback; `desktop-shell.ui.test.js` checks this route. | Keep the explicit 404 guard; do not redirect to another player. It prevents the retired URL from being mistaken for a served page. |
| `POST /api/generate-lesson` | `server/index.js` returns 410 without parsing the body or invoking generation; retirement tests assert no generation or library side effects. Current browser requests use `/api/generate-episode`. | Keep the small rejection response. It does not alias or execute the retired API and directs a stale caller to the current endpoint. |
| `/ux-preview/` | The README and `PRODUCT_UX_VISION.md` identify it as a labelled, isolated demo; `ux-preview.ui.test.js` and `ux-preview.logic.test.js` cover it. | Keep as an intentional prototype, not a duplicate production screen. |
| Retired standalone-player styling in `learning-app/styles/main.css` | `learning-app/index.html` has no retired player markup; navigation tests verify that it hands playback to the unified app. The stylesheet's retired route, player, action and developer-panel selectors had no current view. | Removed the retired route and player styles. A focused regression test now guards against their return. |
| Dormant player handlers in `learning-app/scripts/app.js` | The old player view is not routable; `pathToRoute()` only returns `library` or `create`. This script also owns the live creation page and its `reuseFrom` handoff. | Separate focused call-site review before deletion; not needed to remove a visible screen or route, and should not be removed without checking the active creation/handoff behavior in the same file. |
| Sample audio and transcript build inputs | `learning-app/data/lesson.mock.json` references `assets/audio/lesson-sample.mp3`; `scripts/rebuild-sample-audio.ps1` consumes the source transcript and `assets/audio/build/`. | Keep; these are inputs to the documented UX preview/build process, not orphaned production episodes. |
| Milestone plans and results describing older flows | They record what was implemented and tested at the time; current entry-point guidance is in the README and current UI docs. | Preserve as historical evidence. Update current docs when behavior changes; do not rewrite dated results. |

## Scope and verification boundary

The audit covers tracked routes, page markup, styles, local assets, tests and current documentation. It does not inspect or alter the owner's runtime library or private environment configuration. Issue #107 records the owner's successful Windows and iPhone UAT for the completed #100–#103 changes; this cleanup removes only selectors for a page that is already unreachable and makes no route, storage, audio or publication changes.
