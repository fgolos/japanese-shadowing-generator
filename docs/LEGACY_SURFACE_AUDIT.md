# Legacy surface audit

Issue #107, 26 November 2026. This is a bounded, evidence-backed inventory, not a claim that every owner's usage has been established.

**Cloud Library update:** the audit's references to the `publication` and `cloud-publish` scripts and desktop publishing UI are
historical. The Cloud Library changes in review #151 retire those workflows in favor of consent-gated Cloud Library. Keep the dated audit findings below as
evidence of the earlier review; use the current [README](../README.md) and [Supabase runbook](../supabase/README.md) for today's behavior.

**Superseded route decision:** issue #146 removed the separate `/library` page on 2 December 2026.
Saved episodes now have one user-facing section at `/app/#/lessons`; `/library` returns 404. The
historical rows below record the audit's original findings and are not current route guidance.

## Decisions

| Surface | Evidence checked | Decision |
| --- | --- | --- |
| `/` and `/app/` | `server/index.js` maps `/` to `app/index.html`; `/app/` also serves that document. The README, `docs/DESKTOP_UI.md`, `scripts/smoke-harness.js`, and UI tests reference `/app/`. The shared brand and in-app navigation link to `/#/home`. | Keep `/` as the main entry point and `/app/` as a directly addressable URL for the active Learning App, as confirmed by the owner on 26 November 2026. Do not add aliases or redirects. |
| `/create` and `/library` | Both appear in `learning-app/scripts/app-shell.js` desktop navigation and serve the active generator form and saved-episode table (`learning-app/index.html`). Generation results and table links hand off to the unified Learning App player. | Keep as current workflow routes. |
| `/episodes/:id` and redirects | `server/index.js` returns 404 for `/episodes/*` before the extensionless SPA fallback. `desktop-shell.ui.test.js` covers the retired route. Checked server and app navigation for redirect handlers: no redirect preserves this route; active `location.assign` calls are creation/playback handoffs. | Keep the explicit 404; do not redirect the retired route to a different player. |
| `POST /api/generate-lesson` | `server/index.js` returns 410 without parsing the body or invoking generation; retirement tests assert no generation or library side effects. Current browser requests use `/api/generate-episode`. | Keep the small stale-client rejection; it does not alias or execute the retired API. |
| `/ux-preview/` | `README.md` documents the page as a demo. `ux-preview.ui.test.js` checks it is served, the production page does not link to it, and its isolated fixtures make no API calls. | Keep it as an isolated UX demo, not a live user-facing screen, as confirmed by the owner on 26 November 2026. It is not in the current user navigation. |
| Runtime modes and experimental switches | Checked `server/config/runtimeMode.js`, `learning-app/scripts/app.js`, `learning-app/app/app.js` and `.env.example`. `APP_MODE` is the active mock/live safety setting; `ALLOW_MODE_OVERRIDES` is an explicit developer-only mixed-mode gate. The three older per-service mode variables are compatibility inputs guarded against contradiction. `experimentalDiagnostics` is generation review metadata, not a UI feature flag. No switch for the retired standalone player was found. | Keep the active safety gate and its documented compatibility behavior. No obsolete player feature flag was identified for removal. |
| Helper and maintenance scripts | Checked `package.json`, `scripts/`, the current README/runbooks and test references. `library:reset`, `publication`, and `cloud-publish` are documented owner workflows; listener sync/config, smoke and trace helpers are in current runbooks, package commands or tests. The sample-audio rebuild helper is listed in its milestone record. | Keep the documented workflows. Issue #116 is closed: PR #118 removed the unreferenced `scripts/migrate-library-v1-to-v2.js`; a temporary-library test confirms the active `libraryStore` preserves title, favorite and playback metadata when reading old index entries. |
| Retired standalone-player styling in `learning-app/styles/main.css` | `learning-app/index.html` has no retired player markup; navigation tests verify that it hands playback to the unified app. The retired route, player, action and developer-panel selectors had no current view. | Removed the retired route and player styles. A focused regression test now guards against their return. |
| Dormant player handlers in `learning-app/scripts/app.js` (#112) | The old player view is not routable; `pathToRoute()` only returns `library` or `create`. The inventory found old library-detail loading, rename, favorite, delete, restore, transport, transcript preferences, playback state, developer-review rendering, and keyboard handlers tied to DOM IDs absent from `learning-app/index.html`; reuse inputs remain live through `/create?reuseFrom=`. | PR #113 closed issue #112 after removing the proven-unreachable player/detail and episode-action code while preserving create, library, bulk actions, saved-input reuse, and unified-player handoff. |
| Local sample assets | The tracked asset inventory contains `learning-app/assets/audio/lesson-sample.mp3` and `learning-app/assets/downloads/lesson-script.txt`. `learning-app/data/lesson.mock.json` references the audio; `learning-app/scripts/rebuild-sample-audio.ps1` consumes the source transcript and build inputs for the UX preview. | Keep; these are documented demo/build inputs, not orphaned production episodes. |
| Historical milestone documentation | Older plans and results describe their behavior at the time; current entry-point guidance is in the README and current UI docs. | Preserve as historical evidence. Update current docs when behavior changes; do not rewrite dated results. |

## Scope and verification boundary

The review checked tracked app routes and navigation, server fallbacks/redirects, runtime-mode switches, current helper-script references, local app assets, player markup and handlers, tests, and current documentation. The earlier inventory treated the need for `/app/` and `/ux-preview/` as a separate owner decision; the owner resolved it on 26 November 2026: `/app/` remains the active Learning App URL, `/ux-preview/` remains an isolated demo, and `/` remains the main entry point. Issue #112 is closed after PR #113 removed the proven-unreachable old player handlers. Issue #116 is closed after PR #118 removed the one-off v1-to-v2 migration utility and verified ordinary library reads preserve the needed metadata. The review does not inspect or alter the owner's runtime library or private environment configuration.

## Issue #107 closeout (26 November 2026)

The owner reported a passing final UAT after PR #118: on Windows, the home, create, and library screens opened and a saved lesson played; on iPhone, published lessons were available and played. This records the owner's reported checks, not a new test run or a fresh verification of generation, publication, unpublishing, or real data changes.

This final closeout PR updates documentation only. It makes no code, route, test, library, audio, publication, or cloud changes. The earlier mock browser smoke showed Create and Library and confirmed the `/episodes/:id` 404, but synthetic audio did not load, so that smoke does not verify playback.
