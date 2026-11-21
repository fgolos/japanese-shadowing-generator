# The private iPhone listener (`cloud-poc/`)

Issue #59 (phase C1 of #49). The static page in `cloud-poc/` is deployed separately (Vercel, one owner, Supabase Auth,
private Storage). Until this change it was a proof-of-concept page: a title and meta list, a «Слушать» button per
row and a native `<audio controls>`. It is now a small, mobile-first listener for the owner's real episodes. It is **sound
only**: no text, no furigana, no timings (that is a separate, separately authorised phase C2).

**Nothing here is deployed.** The production listener keeps serving the previous version until the owner approves a
deployment after reviewing this change.

## What was audited, and what must stay as it is

| Part | Behaviour that is preserved |
| --- | --- |
| `supabase-lite.js` | One tiny client over `fetch`. Holds the publishable key only and refuses `sb_secret_…` and `service_role` keys. HTTPS-only project URL (loopback allowed for tests). Catalog columns are an allow-list (no audio hash). The key is an `apikey` header, never a bearer token. |
| Session | E-mail and password, tab-scoped `sessionStorage` (`cloud-poc-session`), token refreshed shortly before it expires, `signOut` ends the server session. No persistent login. |
| Catalog | `GET /rest/v1/episodes` under row-level security: the owner sees the rows, anyone else sees an empty list. The page never writes. |
| Audio | A private bucket and a **signed URL** (10 minutes by default, at most one hour) for one object, kept only in the audio element, never stored, logged or shown. |
| Recovery | `reset-password.html` / `reset-password.js` unchanged in logic: the fragment is removed from the address first, the token is checked locally and by Supabase Auth, kept in memory only, and discarded after a global sign-out. The e-mail link can only lead back to the app's own reset page. |
| Headers | `vercel.json`: a strict CSP (`script-src 'self'`, `style-src 'self'`, `connect-src` and `media-src` only `https://*.supabase.co`, `frame-ancestors 'none'`), `nosniff`, `no-referrer`, `noindex`, `no-store`. Unchanged. |

The page still needs only `config.js` (the project URL and the **publishable** key; git-ignored) next to it.

## The deliberate changes

- **New:** `player.js` (the playback controller), a new `index.html`, `app.css` and `app.js`; the password page got the same frame
  (markup classes only, same ids, same script).
- **`supabase-lite.js`, one narrow fix:** a session refresh that gets **no answer at all** (the phone is offline) no longer
  signs the owner out. The refresh token is still good, so the next try with a connection uses it. A refusal from the
  server still ends the session, exactly as before. Without this, resuming a tab offline after an hour sent the owner to the
  login screen. No other auth behaviour changed.
- Nothing in Supabase changes: no table, policy, bucket, account or key. The Windows app, generation and publishing are untouched.

## The design

Warm paper background, navy accents and restrained red for the playback controls, the same tokens as the Windows Learning App
(copied into `app.css`, because this folder is deployed on its own). No web font, image, third-party script or analytics.

- **Sign-in:** the brand, one line saying what this is, the form (phone keyboard and password-manager friendly, 16 px+ fields so
  iOS does not zoom), «Забыли пароль?» (closed by default, announced with `aria-expanded`).
- **Library:** a card per episode: title, and what the catalog really holds (lesson, kind of practice, length). Raw topic ids are
  not shown. The chosen episode is marked (`aria-current`, navy edge, «Играет» / «Пауза · 2:05» / «Продолжить с 2:05» and a thin
  progress line). Loading skeleton, empty state, error state with «Повторить», «Обновить» and «Выйти» in the header.
- **Mini player:** a bar at the bottom while the library is shown: title, place, a red play/pause, tap to open.
- **Now playing:** a full-screen sheet: «К списку», the title and chips, the slider with the clock, −15 s, a large play/pause, +15 s,
  and one line of status. Closes with its button, Escape or the back swipe (`history`). On a phone on its side it becomes two columns.
- **States:** offline banner, session ended, link could not be renewed, recording gone, recording does not play, browser would not
  start without a tap. Each has its own Russian text; none of them loses the place.
- Standard media behaviour: one `<audio>` element, `playsinline`, real buttons with names, ≥ 44 px targets, visible focus ring,
  Media Session metadata and actions (lock screen / headset play, pause, ±15 s, seek) where the browser supports them.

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
| **Sign-out and ended sessions** | Signing out switches to the sign-in screen **immediately**: the private list, the mini player and the sheet are gone before the server's logout call answers (it is best effort and may hang). A catalog request started before sign-out or before the session ended is dropped when it answers (a session epoch), so private titles never reach the page afterwards. The lock-screen / system media card (title, state, position) is cleared whenever the library is not shown. |
| **What is kept** | In `sessionStorage` (`cloud-poc-progress`): an episode id, its revision and a number of seconds. Never a link, token, title or text. Signing out forgets it; losing the session keeps it for the next sign-in. |

Not included (and why): playback speed. It was left out because it could not be verified in iOS Safari here; adding it later is
small once an iPhone check says it behaves.

## Privacy and scope

Nothing new is sent or stored. The catalog request names only the columns it already did; the page makes no request to any
other origin; it writes nothing to the cloud. No transcript, furigana, Japanese text, timing, generation input or diagnostic is
published or read (tests assert the page and the player name none of these).

## Tests

- `tests/generation/cloud-poc-listener.test.js` (46): the controller against a fake audio element, and the page in jsdom against
  the local Supabase mock: sign-in, sign-out, the library, empty and offline states, playing, seeking, ±15 s, the expiry and
  renewal paths with the place kept, a long pause, a failed renewal and «Повторить», connection loss, a session ended mid-listening,
  reload, a removed and a replaced recording, quick taps (never two signing requests at once), a catalog answer that arrives after sign-out, the lock-screen card cleared on sign-out and session end, no autoplay, the modal sheet and keyboard, button names, no secret
  or link in the page, nothing leaving the page but the expected requests, no third-party origin.
- `tests/generation/cloud-poc-client.test.js` and `cloud-poc-recovery.test.js` (existing, adapted): the client, static security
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
6. Lock-screen and headset/Bluetooth buttons: play, pause (and ±15 s where the phone offers them). Note exactly what works.
7. Leave it paused for more than 10 minutes, then press play: it continues from the same place (a short «Обновляем ссылку»).
8. Airplane mode in the middle: a clear message, the place kept; turn it off, press «Повторить»: it continues.
9. Rotate the phone: both the library and the player look right in landscape.
10. «Выйти», then sign in again; «Забыли пароль?» (optional): the e-mail and the reset page work as before.

Record anything that differs on the real phone as a limitation, not as a pass.
