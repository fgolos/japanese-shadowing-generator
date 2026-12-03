# The private iPhone listener (`listener/`)

Issue #59 (phase C1 of #49) made the static page in `listener/` a small, mobile-first, **sound-only** listener; issue #62 (phase
C2) adds the **Japanese text with furigana, following the recording** (see [The text view](#the-text-view-c2-issue-62)). The page is
deployed separately (Vercel, one owner, Supabase Auth, private Storage). Before C1 it was a proof-of-concept page: a title and meta
list, a «Слушать» button per row and a native `<audio controls>`.

## Folder layout

The folder is deployed as it is (static files, no build step), so it holds everything the page needs:

```text
listener/
  index.html, reset-password.html    the two pages
  config.example.js, config.js       project URL and publishable key (config.js is git-ignored; it sets window.LISTENER_CONFIG)
  vercel.json, .vercelignore         security headers and the deploy filter
  css/app.css                        the one stylesheet
  js/                                app.js, player.js, transcript.js, supabase-lite.js, reset-password.js,
                                     and the shared copies episode-cover.js, sync.js and transcript-core.js
```

Browser storage keys are `listener-session` and `listener-progress` (`sessionStorage`) and `listener-view` and `listener-furigana`
(`localStorage`). They were called `cloud-poc-*` before the folder was renamed, so the first visit after the rename deploy ends
an open session and forgets the two display choices once.

**Nothing here is deployed by this document.** The production listener keeps serving the previous version until the owner's
release (see [the release steps](#release-and-live-check-c2)).

## What was audited, and what must stay as it is

| Part | Behaviour that is preserved |
| --- | --- |
| `js/supabase-lite.js` | One tiny client over `fetch`. Holds the publishable key only and refuses `sb_secret_…` and `service_role` keys. HTTPS-only project URL (loopback allowed for tests). Catalog columns are an allow-list (no audio hash). The key is an `apikey` header, never a bearer token. |
| Session | E-mail and password, tab-scoped `sessionStorage` (`listener-session`), token refreshed shortly before it expires, `signOut` ends the server session. No persistent login. |
| Catalog | `GET /rest/v1/episodes` under row-level security: the owner sees the rows, anyone else sees an empty list. The page never writes. |
| Audio | A private bucket and a **signed URL** (10 minutes by default, at most one hour) for one object, kept only in the audio element, never stored, logged or shown. |
| Recovery | `reset-password.html` / `js/reset-password.js` unchanged in logic: the fragment is removed from the address first, the token is checked locally and by Supabase Auth, kept in memory only, and discarded after a global sign-out. The e-mail link can only lead back to the app's own reset page. |
| Headers | `vercel.json`: a strict CSP (`script-src 'self'`, `style-src 'self'`, `connect-src` and `media-src` only `https://*.supabase.co`, `frame-ancestors 'none'`), `nosniff`, `no-referrer`, `noindex`, `no-store`. Unchanged. |

The page still needs only `config.js` (the project URL and the **publishable** key; git-ignored) next to it.

## The deliberate changes

- **New:** `player.js` (the playback controller), a new `index.html`, `app.css` and `app.js`; the password page got the same frame
  (markup classes only, same ids, same script).
- **`supabase-lite.js`, one narrow fix:** a session refresh that gets **no answer at all** (the phone is offline) no longer
  signs the owner out. The refresh token is still good, so the next try with a connection uses it. A refusal from the
  server still ends the session, exactly as before. Without this, resuming a tab offline after an hour sent the owner to the
  login screen. No other auth behaviour changed.
- Nothing in Supabase changes **in C1**: no table, policy, bucket, account or key. (C2 adds one table, `episode_transcripts`; see
  [The text view](#the-text-view-c2-issue-62).) The Windows app, generation and publishing were untouched by C1.

## The design

Warm paper background, navy accents and restrained red for the playback controls, the same tokens as the Windows Learning App
(copied into `app.css`, because this folder is deployed on its own). No web font, fetched image, third-party script or analytics.

- **Sign-in:** compact and top-aligned (issue #79): the brand, one short line, the form (phone keyboard and password-manager
  friendly, 16 px+ fields so iOS does not zoom), «Забыли пароль?» (closed by default, announced with `aria-expanded`). The screen
  never claims the viewport height or centers itself vertically, so with the iPhone keyboard open «Войти» stays reachable and a
  short screen simply scrolls.
- **Library:** a square, locally rendered cover and a card per episode: title, and what the catalog really holds (lesson, kind of practice, length). Raw topic ids are
  not shown. The chosen episode is marked (`aria-current`, navy edge, «Играет» / «Пауза · 2:05» / «Продолжить с 2:05» and a thin
  progress line). Loading skeleton, empty state, error state with «Повторить», «Обновить» and «Выйти» in the header.
- **Mini player:** a bar at the bottom while the library is shown: title, place, a red play/pause, tap to open.
- **Now playing:** a full-screen sheet: «К списку», the title and chips, the slider with the clock, −15 s, a large play/pause, +15 s,
  and one line of status. Closes with its button, Escape or the back swipe (`history`). On a phone on its side it becomes two columns.
- **States:** offline banner, session ended, link could not be renewed, recording gone, recording does not play, browser would not
  start without a tap. Each has its own Russian text; none of them loses the place.
- Standard media behaviour: one `<audio>` element, `playsinline`, real buttons with names, ≥ 44 px targets, visible focus ring,
  Media Session metadata (including the episode's SVG cover rasterized locally as a 480×480 PNG) and actions (lock screen /
  headset play, pause, ±15 s, seek) where the browser supports them. Rasterization is asynchronous and never gates audio; if it
  fails, playback continues without system artwork and the page reports the failure without replacing an active status message.
  Artwork visibility on the iPhone Lock Screen and CarPlay remains device-dependent and requires real-device verification;
  sending metadata does not guarantee that either surface displays it.

## Playback rules (`player.js`)

| Rule | How |
| --- | --- |
| **No autoplay** | Choosing or restoring an episode loads nothing and plays nothing. Sound starts only from a tap (`play`, `toggle`, `retry`). If the browser refuses a start, the page asks for a tap instead of showing an error. |
| **The place is kept when a link is renewed** | The old retry signed a new URL and assigned it to the element, which starts the file over (reproduced in a real browser: 120 s → 1.4 s). Now the **same recording** is signed again, and the element goes back to the same second; it plays again only if it was playing. An iOS quirk (a place ignored before data arrives) is corrected once the element can play. |
| **Renewal before use** | A link within 30 s of its end (a long pause, a pocketed phone) is renewed *before* play or a seek, not after an error. |
| **One request at a time** | One audio element and **one signing request in flight in total**. The same recording reuses the request on its way; a different one waits for it and is signed only if it is still the newest choice, so quick taps on three episodes cost two requests (first and last), never a parallel pair. An answer for an episode that was overtaken is dropped. |
| **A bounded retry** | One automatic renewal in a row; real playback re-arms it. If the new link fails too, the page says so and waits for «Повторить» (a deliberate tap). No loop, no silent skip to another episode. A renewal that fails while the old recording is still sounding **pauses it**, so the sound always matches the buttons; the place is kept. |
| **Failures are told apart** | no connection · the link could not be signed · the recording is gone (removed or replaced) · the file will not decode / play. The session ending sends the owner to sign-in with the place saved. |
| **Changed or removed episodes** | A refreshed list never swaps the recording under the learner. A new revision is offered («Открыть новую версию»; it starts from the beginning: another revision is another recording); a removed one is said so, and its link cannot be renewed. |
| **Sign-out and ended sessions** | Signing out switches to the sign-in screen **immediately**: the private list, the mini player and the sheet are gone before the server's logout call answers. Local credentials are cleared at once; a short-lived marker coordinates tabs without storing another token. An in-flight remembered-session refresh revokes its rotated session before releasing the shared lock. If remote revocation fails, the page reports that rather than claiming success. A catalog request started before sign-out or before the session ended is dropped when it answers (a session epoch), so private titles never reach the page afterwards. The lock-screen / system media card (title, artwork, state, position) is cleared whenever the library is not shown. |
| **What is kept** | In `sessionStorage` (`listener-progress`): an episode id, its revision and a number of seconds. Never a link, token, title or text. Signing out forgets it; losing the session keeps it for the next sign-in. |

Not included (and why): playback speed. It was left out because it could not be verified in iOS Safari here; adding it later is
small once an iPhone check says it behaves.

## Privacy and scope

The square cover and player artwork are generated locally from the episode id, title and practice format by the shared
`episode-cover.js`; a limited set of title clues selects fixed scenes such as a kitchen, station or park. When no clue applies,
speaking and dialogue episodes use conversation art, with a format-based illustration for other goals. This is not script analysis:
an unrecognized situation cannot be inferred without reading the private episode text. It is deterministic, so the same published
episode keeps the same art across the list, player and reloads. The SVG is fixed local artwork: the title is never inserted into it,
sent to an image provider or uploaded to Supabase. No cover request or extra catalog field is needed. If an image cannot be drawn,
the styled tile remains as a placeholder and playback is unaffected.

The listening view asks for nothing new: the catalog request names only the columns it already did, the page makes no request to any
other origin and writes nothing to the cloud. The text view makes **one more kind of read**, only while it is open (below).

## The text view (C2, issue #62)

«Слушать» and «Слушать с текстом» are two views of the same sheet (the choice is remembered in `localStorage` as
`listener-view`). The text view shows the Japanese lines of the episode on screen with furigana, marks the line that is sounding,
and a tap on a line jumps to it (and plays, if the recording was paused). Play, pause, ±15 s, the slider and resuming the place are
the same player as before: the text never owns the audio or the position.

The reading is compact (issue #80), so the screen fits as many Japanese lines as it honestly can: the lines are flat text
(no card, border or white box per line), a small cover and title stay visible while the chips are hidden, and the
playback buttons shrink but stay ≥ 44 px. In landscape the cover and transcript occupy separate areas. The kanji size (1.3 rem) and the line height
that keeps furigana above the text are untouched, and so are the active-line highlight and the tap-to-jump behaviour.

| Part | How |
| --- | --- |
| **Where the text comes from** | The publisher (`npm run cloud-publish` or the desktop screen) stores one row per episode and **audio revision** in `public.episode_transcripts` ([data model and access](../supabase/README.md#episode-text-issue-62)). |
| **When it is read** | Only when the text view is open, for the episode on screen: `GET /rest/v1/episode_transcripts?episode_id=eq.<id>&revision=eq.<revision of the loaded recording>`, with the owner's session. Never in advance, never for the list, never through a signed URL. A stranger's session reads no row; no session reads nothing. |
| **Which text** | Exactly the revision of the recording that is loaded. A body that names another revision is never drawn or followed («Текст относится к другой версии записи…»). |
| **Safe drawing** | `transcript-core.js` (shared with the Learning App; see below): only `<ruby>`, `<rt>`, `<rp>` ever become elements, everything else is text; limits on lines and sizes. The page never uses `innerHTML` itself. |
| **Furigana** | «Фуригана: вкл./выкл.» hides the `<rt>` readings with a stylesheet rule; the choice is remembered in `localStorage` (`listener-furigana`, `1`/`0`). |
| **Following** | `computeActive` over the verified timings and the player's position. The current line is `aria-current` and is scrolled into view, unless you have just scrolled by hand (no automatic scrolling for five seconds). |
| **Honest states (all in Russian, the audio never stops for them)** | loading · no text published for this recording (also a project without the table) · no connection, with «Повторить» · another revision's text · text damaged or empty · **no verified timings** (text without highlighting; lines cannot be pressed) · timings damaged · timings that do not fit the length of this recording (checked again against the real duration once it is known). In every one of these there is **no false highlight** and no jump. |
| **After sign-out** | The text is removed from the page (not merely hidden), the pending request's answer is dropped, and the furigana button and notice are cleared. |
| **What is stored in the browser** | The two display choices above (`listener-view`, `listener-furigana`) in `localStorage`; a remembered session with its fixed 30-day deadline is also stored there. A temporary session and `listener-progress` stay in `sessionStorage`. The short-lived sign-out marker contains no token. Never text or episode titles. |

**The shared scripts.** `listener/` is deployed as a folder of its own, so `js/sync.js` and `js/transcript-core.js` are **copies** of
`learning-app/scripts/`. `tests/generation/listener-shared.test.js` fails if a copy differs from its original; after editing an original
run `node scripts/sync-listener-shared.js`.

### Release and live check (C2)

The order matters and each step is the owner's (or a separate release run's) after the pull request has been reviewed and merged:

1. Apply `supabase/migrations/20261121000100_episode_transcripts.sql` in the Supabase SQL editor (nothing existing changes).
2. Deploy the updated `listener/` to the **existing** Vercel project. Merging to `master` does this by itself (the GitHub Action
   [deploy-listener.yml](../.github/workflows/deploy-listener.yml); setup, rollback and the manual `cd listener; vercel deploy --prod`
   fallback are in [supabase/README.md](../supabase/README.md#deploy-the-static-page)). The previous listener keeps working with the
   new table: it simply never asks for text.
3. Publish an already approved episode through the normal screen or `npm run cloud-publish` and `verify` it; read the plan: it says
   when text leaves the PC.
4. Open it on the iPhone in Safari: read the text, switch furigana, watch the current line, tap a line.

"Deployed" is not "works live": the last step is only confirmed by looking at the real published episode on the phone.

## Tests

- `tests/generation/listener-page.test.js` (the controller against a fake audio element, and the page in jsdom against
  the local Supabase mock; since C2 also **the text view**: nothing is asked while only listening, the request names the loaded
  revision, furigana on and off, the current line follows the position, a tap jumps and plays, hostile markup, no text / another
  revision / no timings / damaged timings / timings that do not fit / no connection with a retry, text removed from the page on
  sign-out and a late answer dropped, what is stored in the browser): sign-in, sign-out, the library, empty and offline states, playing, seeking, ±15 s, the expiry and
  renewal paths with the place kept, a long pause, a failed renewal and «Повторить», connection loss, a session ended mid-listening,
  reload, a removed and a replaced recording, quick taps (never two signing requests at once), a catalog answer that arrives after sign-out, the lock-screen card's actual 480×480 PNG,
  episode changes, late artwork success and failure, conversion failure without audio interruption, status preservation, and clearing on sign-out and session end, no autoplay, the modal sheet and keyboard, button names, no secret
  or link in the page, nothing leaving the page but the expected requests, no third-party origin.
- `tests/generation/listener-client.test.js` and `listener-recovery.test.js`: the client, static security
  rules for every file (no keys, no `innerHTML`, no `console`, no inline code, strict CSP), password recovery end to end.
- A **real-browser** run (headless Edge with mobile emulation, the mock behind a same-origin proxy, a real silent MP3): the same
  pass at 375×667, 390×844, 430×932, 667×375 and 844×390 (overflow, 44 px targets, fit, real playback, seeking), and real
  recovery scenarios (a real expired-link range request, a long pause, a lost session, offline, a removed episode, reload, an empty
  catalog, the keyboard, the CSP).

**This is emulation, not an iPhone.** It cannot show how Safari handles autoplay, the lock screen, headsets, backgrounding, the
safe areas or its media pipeline. The checklist below is for a real phone.

## Manual acceptance on a real iPhone (owner, Safari)

Only after reviewing this change, and only against a listener build that you deploy yourself.

1. Open the listener and sign in. The screen is warm and calm; no «проверка доступа», no «синтетические».
2. The list shows your real episodes with lesson, kind and length. Tap one: the player opens and the sound starts from your tap.
3. Play, pause, drag the slider, −15 s and +15 s work; the clock follows. The red button changes between ▶ and ⏸.
4. Back to the list: a bar with the title and the place; the episode is marked. Tap it to return.
5. Lock the screen and unlock; switch to another app and come back: the place is where you left it, nothing starts by itself.
6. Lock the screen during «Покажи мне Вильнюс»: confirm the **whole square cover** is recognizable, not a small fragment or white tile. Switch to another episode and confirm its cover replaces the first. Check lock-screen and headset/Bluetooth buttons: play, pause (and ±15 s where the phone offers them); note exactly what works.
7. Leave it paused for more than 10 minutes, then press play: it continues from the same place (a short «Обновляем ссылку»).
8. Airplane mode in the middle: a clear message, the place kept; turn it off, press «Повторить»: it continues.
9. Rotate the phone: both the library and the player look right in landscape.
10. «Выйти»: confirm the private title and cover are cleared from the system card, then sign in again; «Забыли пароль?» (optional): the e-mail and the reset page work as before. Repeat the card check after a session expires.

For C2 (the text view), on an episode published **with** its text:

11. Open the player and tap «Слушать с текстом»: the full Japanese text appears; «Фуригана» hides and shows the readings.
12. While it plays, the current line is highlighted and stays in view; scroll by hand and it stops following for a few seconds.
13. Tap another line: the sound jumps there (and plays if it was paused). Play, pause, ±15 s and the slider still work.
14. Lock and unlock, go to another app and back: the place and the text are still right.
15. On an episode published without text, or without timings: a clear Russian message, no highlight, and the sound plays normally.
16. «Выйти»: the text is gone from the page (sign in again to see it).

Record anything that differs on the real phone as a limitation, not as a pass.
