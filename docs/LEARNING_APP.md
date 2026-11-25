# Learning app (`/app/`): Home, Practice, My lessons and a real player

Issue #34. The approved Russian UX direction (see [PRODUCT_UX_VISION.md](PRODUCT_UX_VISION.md))
now runs on **real local data**: the saved episodes, the Minna catalog, the Study Context and a
real `<audio>` element. The demo at `/ux-preview/` and the generator page stay as they were.

Open it with `npm run dev`, then <http://localhost:3000/> (since issue #36 the app is the front door;
`/app/` still works). The creation page lives at `/create`; My lessons has a compact list and an expanded table,
and the existing `/library` route continues to serve the standalone table. The
episode player with its synchronized text at `/episodes/:id`. Since issue #49 (phase B) all of them share the
app's sidebar, design tokens and controls: see [DESKTOP_UI.md](DESKTOP_UI.md).
The app shows the one resolved `APP_MODE` (Home and the side panel) and, in demo mode, warns that new
recordings are test audio. See [RUSSIAN_CREATION_UX.md](RUSSIAN_CREATION_UX.md).

## What is real, and what is browser-local

| Real (server / files) | Browser-local only (this browser, no sync) |
| --- | --- |
| Episodes, titles, tags, durations, favourites (`GET /api/library/episodes`, `PATCH /api/library/lessons/:id`) | Where you stopped in each episode |
| Minna topics (`GET /api/minna-catalog`) and your current lesson (`GET /api/study-context`) | The queue and its order |
| The MP3 bytes (`GET /api/library/lessons/:id/audio`, with Range) | "Listened" marks and the playback speed |
| Exact/partial matches, computed and validated by the server | Practice selection while the page is open |
| | Whether you have hidden the mini player |

Browser storage key: `learningApp.v1` (localStorage). Clearing site data forgets it; nothing is
lost on the server. The position is **not** shared between desktop and phone. That needs the later
cloud step.

## Study-ready versus test audio

`playable` only means an MP3 exists. A mock run produces a synthetic tone and canned text, so the
server marks every lean record with:

- `audioKind`: `real_speech`, `test_audio` or `none`
- `studyReady`: `true` only for `real_speech`

An episode is `real_speech` when its **recorded** speech mode is `azure`/`real` **and** its
generation mode is not `mock` (both are stored at generation time; nothing is guessed). Everything
else with an MP3 is `test_audio`; a text-only scaffold is `none`.

In the app, study-ready episodes are the only ones in Home, Practice and My lessons by default and
the only ones that can be queued. "Показать тестовые записи" in My lessons is a developer view: tone
recordings are labelled "Тест: не озвучка", can be played on their own, cannot be queued, and text-only
scaffolds have nothing to play.

## Screens

- **Главная**: the episode to continue (from the saved position), the current lesson with its chosen topics,
  **«Что создать дальше»** (below), more to listen to and the queue. It does not repeat the sidebar: there are no
  navigation tiles, and on a computer no second link to the creation page (the sidebar has «Создать занятие»; a phone,
  which has none, is told that creating happens on the computer). With no study-ready episode it says so and points to
  the generator. No fictional cards.
- **Практика**: *По уроку* (a lesson and its catalog topics, current lesson preselected) and
  *Повторение* (Mixed Review from the Study Context's current and earlier topics). Results come from
  `GET /api/library/episodes?topics=...&ready=true` or `?current=...&review=...&ready=true`, grouped
  into exact and partial matches, with "Покрыто N из M. Нет: ..." and the extra targets. The wording
  stays honest: matches are by the topics chosen **when the episode was created**, not proof that every
  construction was heard; a Mixed Review may not contain all selected earlier topics.
- **Мои занятия**: search (title, topic labels, lesson), goal, status and favourite filters. The compact card
  list is the default; «Расширенная таблица» shows the same saved episodes with sortable columns, explicit row
  selection, bulk MP3 download and confirmed deletion. Both views keep the cloud status and per-episode actions.
  Selection is cleared when filters change; bulk requests use only the selected episode IDs. A playing episode
  cannot be selected, while a paused loaded episode is safely unloaded after deletion is confirmed. Before deleting
  an audio lesson that may have a cloud copy (including one no longer playable), the app requires a fresh signed-in
  cloud check confirming it is not published. Known published/different states and incomplete verification block the
  entire batch, even when a fresh catalog check says the episode is unpublished; use the per-episode cloud action or
  leftovers check to resolve it. Cloud copies are never removed automatically. The standalone `/library` table
  remains available for saved links.
- **Плеер**: two modes on a desktop-width window, **«Слушать»** (audio only) and **«Слушать с текстом»** (the
  synchronized Japanese text; see "Listening with the text" below), over one audio element. Play/pause, ±15 s
  (±5 s while reading along), seek, speed, previous/next, favourite and the queue (add, reorder,
  remove, clear). A mini player shows on the other screens and can be hidden with its «Скрыть плеер» button
  (see "Hiding the mini player" below). Media Session metadata and controls are
  set where the browser supports them; this is **not verified on iPhone**. «Страница занятия» opens the older
  episode page at the same position, which stays as a fallback ([DESKTOP_UI.md](DESKTOP_UI.md)). A phone-width
  window has only «Слушать».

The sidebar's brand (the logo tile and «Мой японский») is one link to Home. The sidebar and the icons are shared
with the local pages (`prototype/scripts/app-shell.js`). Icons drawn only with lines (the plus
of «Создать занятие» and «Подготовить запрос», the cross of «Скрыть плеер») are marked as such there
(`LINE_ICONS`) and stroked wherever they are used; a button that only fills its icons would show them as a blank.

## Home: ideas for the next podcast («Что создать дальше»)

Two or three ideas for what to create next, shown on a desktop-width window (creating is a desktop
action, so a phone does not show them). They are computed in the browser by `prototype/app/next-ideas.js`
from three things the app already has: the saved **Study Context** (current lesson, chosen topics, chosen
review topics), the verified **catalog**, and the lean metadata of the **study-ready** episodes. No model
call, no new endpoint, no stored state.

| Idea | Built from | Opens |
| --- | --- | --- |
| **Текущий урок**: «Практика урока 25» | the grammar targets chosen for the current lesson, least-recorded first | `/create?lesson=…&topics=…&from=home` |
| **Повторение**: «Повторение уроков 23–25» (a Mixed Review) or «Повторение урока 24» (one earlier lesson) | the review topics you chose; with none chosen, the nearest earlier lesson with grammar topics, **labelled as a fallback** | `/create?current=…&review=…&from=home` or `/create?lesson=…&topics=…&from=home` |
| **Разговор**: «Диалог по уроку 25» | the same current topics (or the reviewed lesson when no current topic is chosen) | `/create?lesson=…&topics=…&format=dialogue_practice&from=home` |

How they are shown:

- A **title is short and names lessons**, never grammar patterns. Consecutive lessons are a range («уроков 23–25»);
  lessons with a gap are listed («уроков 23 и 25»), so a range never implies a lesson that is not in the request.
- **Every topic of the request is listed under the title** as chips (for a Mixed Review in two groups: «Прошлые темы»
  and «Урок N»). Shortening the heading hides nothing.
- This is presentation only: the selection of topics, the ranking, the link and the prepared request are unchanged.

How they are chosen:

- A topic is a **gap** when no study-ready episode was *created with* it (a dialogue idea checks dialogues only). Ideas
  that fill a gap come first; with equal gaps the order is current lesson, review, conversation. At most three ideas.
- Only **study-ready** episodes count. A mock tone or a text-only scaffold is never coverage.
- Wording is honest: «занятий, созданных по теме, ещё нет» means the topic was never *chosen at creation*. The server
  stores what was requested, not what was proven to be spoken; the folded note «Как выбираются предложения» under the
  cards says "это не проверка, что она прозвучала". Nothing is called learned, mastered or covered.
- Nothing is invented. Topics come from your Study Context or, for the review fallback, from the catalog; a lesson the
  catalog has no verified topics for gets one explanation instead of an idea, a missing Study Context gets one "укажите,
  на каком вы уроке" step, a focus of only supporting words or usage rules asks for a grammar topic, and a starter
  (never saved) Study Context is flagged.
- An empty library works: every topic is a gap, and the empty-library message stays.

Each idea has a short Russian title, its topics, one or two sentences on why, the format, and «Подготовить запрос». The link opens the **existing**
`/create` page with the request text, format and library tags prepared **and editable**; the status line there says it was
prepared from a Home suggestion. **Nothing is generated and nothing is paid until you press «Создать занятие» on that page**
(this sentence stays visible under the cards).
The link's `format` is honoured only if it is one of the four offered formats (never `auto`, a retired format or any other
text), and a Mixed Review is always the drill. Opening an idea does not change the saved Study Context.

## Listening with the text (issue #57)

The player's two modes share **one** `<audio>` element, one position, one speed, one queue and one saved listening
progress: `learning-player.js` stays the only owner of all of them. Switching mode only re-draws the screen: the
sound is not restarted, paused or doubled, the queue and the resume point are untouched, and the choice is
remembered in this browser (`learningApp.playerMode`, nothing else about the episode). The mini player behaves as
before, including hiding it.

What «Слушать с текстом» shows is the logic of the episode page, taken out of its script into
`prototype/scripts/transcript-core.js` (used by both pages, and by the server to check the data it sends) and drawn by
`prototype/app/transcript-player.js` from the player's own state:

- Japanese with **furigana** over the kanji (`<ruby>/<rt>/<rp>` only; every other tag becomes plain text), by section,
  with who speaks (F / M / RU / EN / 日).
- The line being spoken is **highlighted**; in the pause after a line the learner repeats, it turns into an amber
  **call to repeat**; one **dot per repetition** shows pending, speaking, your turn and done.
- **Click (or Enter/Space on) a line**: the audio jumps to its first repetition, and plays if it was paused.
- **«Следить за текстом»** (off by default, remembered in this browser under the same key as the episode page,
  `jsg.playback.followTranscript`): each line scrolls into view as it starts, without animation if the system asks
  for reduced motion. Scrolling by hand suspends it and shows **«К текущей фразе»**, which resumes it.
- While reading along, the player is a compact band that stays at the top; ±5 s replaces ±15 s (as on the episode
  page), and Space, ← and → work when no control has the focus. Speeds are the app player's (0.75 / 1 / 1.25 / 1.5),
  not the episode page's (0.8 / 1 / 1.2 / 1.5).
- If the text cannot be shown, the sound goes on and a Russian notice says why: the text is missing or damaged,
  the episode has no timings (text without highlight), the timings do not fit this audio (more than 5 s off the end of
  the recording; highlight and seeking are switched off), they cannot be proven to belong to this recording (see
  "Text and audio are the same version" below), or the request failed (with «Повторить»).
  A text-only episode shows its text and nothing to play.

### Text and audio are the same version

An episode can be made again, or an earlier version restored, in another tab while this one is still playing the old
recording, and two versions can have the same length, so a duration check proves nothing. The two are therefore tied
by the stored version's id (its *revision*), not by guesswork:

- The lean list (`GET /api/library/episodes`) gives each playable episode an `audioRevision`: the id of its active
  stored version, read from the small version pointers (never the MP3s).
- The player asks for its audio as `/audio?rev=<revision>` and reads the revision back **from the URL it gave the audio
  element**, not from the list, which may be newer. A later catalog never rewrites it.
- The transcript is asked for as `/transcript?rev=<that revision>` and its answer must name the same revision.
  A version that is active meanwhile cannot answer for it.
- The server keeps the active and the previous version. Asking for either gives exactly that version (so a tab that
  was playing the previous one keeps correct text and timings, and a restore brings the same revision, with the same
  bytes, back). Asking for any other valid revision gives `410` («Эта версия занятия уже заменена другой.»), a malformed
  one `400`; no path is ever built from it. With no `?rev=` both endpoints answer with the active version, as before
  (the episode page uses that).
- If the proof is missing the text may be shown but **never as cues**: no highlight and a press on a line does not seek.
  A revision that is gone shows only the explanation «Эта запись занятия уже заменена другой версией…» with «Обновить
  страницу» (a reload plays the active version). If the revision the player holds changes under the same episode, or an
  answer arrives for a recording that has been replaced, the view asks again for the loaded one and drops the stale answer.
- The MP3 is not downloaded or hashed in the browser for any of this.
- Not covered: the episode page (`/episodes/:id`) reads the active version for both audio and text, and the hand-over
  of a position between the two pages is a second count, not a revision check.

### The transcript endpoint

`GET /api/library/lessons/:lessonId/transcript[?rev=<revision>]` returns only the title, the `revision` of the stored
version, the lines of the episode (sections, roles,
text with furigana) and the timings (`instanceId`, `sourceStepId`, `startMs`, `speechEndMs`, `endMs`). It is a
whitelist (`server/generation/transcriptView.js`): no audio (not even as base64), no saved generation inputs, settings,
diagnostics or study metadata. It is read-only and, like the publication endpoints, accepted only from this computer
(loopback peer, the server's own `Host`, same-origin `Origin`/`Sec-Fetch-Site`, no proxy headers; otherwise `403`). A
malformed id gives `400`, an unknown episode `404`. Nothing about it is uploaded: the cloud and iPhone code never read
it, and the browser keeps neither text nor timings (only the choices above).

### Handing over to the episode page, and back

«Страница занятия» pauses the app's audio and opens the episode page at the same second; that page's **«Открыть в
новом плеере»** does the same the other way (`/?play=<id>&t=<seconds>&mode=text#/player`, cleaned from the address
at once; an unknown id is ignored). Starting playback in either page, or in another tab of it, pauses the others (one
voice at a time; `prototype/scripts/playback-lock.js`, which only exchanges an episode id and a time).

## How the player works

`prototype/app/learning-player.js` drives the page's one `<audio>` element and reacts to its real
events: `loadedmetadata`, `timeupdate`, `ended`, `error`. There is no timer. It never plays on its
own: only a tap starts playback. After a reload the resume episode is loaded paused, and shown in the mini
player unless you had hidden it.

- Position is saved at most every 2 seconds and on pause/seek.
- The queue advances on the genuine `ended` event. A recording that fails to load is reported in
  Russian and skipped inside a queue.
- On start, queue and resume entries that were deleted or are not study-ready are dropped.
- Only a **study-ready** episode becomes the resume candidate Home offers. A test recording played from
  the developer view keeps its own position but never replaces your last real lesson.
- If a recording fails to load, it is skipped inside a queue (and never retried automatically, so there
  is no loop). Pressing Play on it again is a deliberate retry: one new load attempt.

### Hiding the mini player

The mini player's last control is «Скрыть плеер» (a round button with a cross, reachable with Tab, activated with
Enter or Space, also on a phone).

- **What it does:** pauses the audio if it is playing, saves the position and removes the bar at once. Keyboard focus
  moves to the page content and a status message says the place is kept.
- **What it does not do:** it deletes nothing, does not mark the episode as listened, and changes neither the resume
  episode nor the queue. Home still offers «Продолжить с mm:ss», and the full player (`#/player`) still shows the
  episode, paused.
- **How long it lasts:** it stays hidden in this browser, **across reloads too**, until you start playback again or
  switch to another episode. Loading the resume episode after a reload is not a start, so a bar you dismissed does not
  come back by itself.
- **What brings it back:** «Продолжить» on Home, «Слушать» on any card (the same episode or another one), the queue,
  play in the full player, next/previous to another episode, and any play that reaches the audio element from outside
  the page (a headset or lock-screen button). The last one is deliberate: whatever is playing always has a visible
  control, so sound never continues unseen.
- The flag is `miniDismissed` in the same browser storage entry as the positions and the queue (`learningApp.v1`).
  A store written before this feature has no such key and behaves as before.

## The audio endpoint

`GET|HEAD /api/library/lessons/:lessonId/audio[?rev=<revision>]` streams an MP3 as `audio/mpeg`
with `Accept-Ranges: bytes`: the active version's, or with `?rev=` exactly that stored version (the response names it
in `X-Episode-Revision`; a revision no longer stored gives `410`, a malformed one `400`). Single ranges return `206` with `Content-Range`; an unsatisfiable or
malformed range returns `416`; a malformed id returns `400`; an unknown episode or one without audio
returns `404`. Only the episode UUID is read from the request. No filesystem path is exposed. It
streams from the file instead of base64 inside JSON, so seeking works.

## Handoff to the generator

"Создать занятие" opens the existing generator with the chosen topics:

- `/create?lesson=25&topics=mn-25-tara,mn-25-temo` for an ordinary request
- `/create?current=...&review=...` for a Mixed Review
- an optional `format=dialogue_practice` (or another of the four offered formats) and `from=home` (the request comes from a Home idea)

The generator validates the ids against the catalog, prepares its usual editable request and its
library tags (the same flow as the Study Context shortcut), and says so. It **does not change the saved
Study Context and does not generate**. Generation still needs your own click on «Создать занятие».
Unknown ids are refused with a message instead of being guessed. On a phone-width window the app
shows only "Создание занятий доступно на компьютере".

## Code layout (`prototype/app/`)

| File | Role |
| --- | --- |
| `index.html`, `app.css` | page shell and the app's own styles (visual direction from `/ux-preview/`, no demo code) |
| `../styles/tokens.css`, `../styles/shell.css`, `../scripts/app-shell.js` | design tokens, the page frame with the sidebar and shared controls, and the icon set with the sidebar markup; shared with the local pages ([DESKTOP_UI.md](DESKTOP_UI.md)) |
| `learning-format.js` | pure Russian text helpers |
| `learning-api.js` | the only code that calls the server; search query and generator link builders, and the read-only transcript request |
| `next-ideas.js` | pure logic for the Home ideas (no DOM, no network) |
| `learning-player.js` | real-audio player, resume and queue (browser storage) |
| `transcript-player.js` | the «Слушать с текстом» view: loads the text, draws it with `../scripts/transcript-core.js`, follows the player's position (no audio of its own) |
| `../scripts/transcript-core.js`, `../scripts/playback-lock.js`, `../styles/transcript.css` | transcript logic, styling and the one-voice lock, shared with the episode page |
| `cloud-library.js` | desktop-only: the cloud sign-in state and the per-episode cloud status for the account bar and badges (see [PUBLISH_TO_IPHONE.md](PUBLISH_TO_IPHONE.md)); keeps nothing in browser storage |
| `publish-panel.js` | the desktop-only «Опубликовать на iPhone» dialog and the «Войти в облако» dialog; keeps nothing in browser storage |
| `app.js` | the views and event wiring (plain DOM, no framework) |

The server does not import any of it, and the app does not import `ux-preview/`. Topic matching stays
on the server (`prototype/scripts/topic-matching.js`, shared with the preview); the app only displays
the server's validated results.

## Tests

- `tests/generation/library-audio-endpoint.test.js`: real HTTP: headers, HEAD, Range 200/206/416, id
  validation, 404s, new version after regeneration, study-ready classification, `ready=true`.
- `prototype/tests/learning-player.test.js`: the player against a fake audio element, including hiding the mini
  player (what is kept, what brings it back, what does not, a reload).
- `prototype/tests/learning-app.ui.test.js`: the real server and the app in jsdom with a fake media
  element: empty library, matches, mock exclusion, queue by `ended`, resume, error recovery, favourites,
  default card view and expanded-table sorting, selected-only downloads and confirmed selected-only deletion,
  `/library` compatibility,
  handoff, Russian-only copy, the Home ideas end to end (the idea's own link opened on the real `/create`
  page: prepared and editable, no generation, an explicit click needed), hiding the mini player (pause, place, queue,
  reload, resume, another episode, focus, the button's name), stroked outline icons and the brand link.
- `prototype/tests/publish-ui.test.js`: the account bar, cloud badges and publish dialog end to end against the real server and a mock Supabase
  (one sign-in for two episodes, statuses and historical labels, errors, retry, stale plan, no stored secrets, desktop only).
- `prototype/tests/next-ideas.test.js`: the suggestion logic on the real catalog (gaps, mock exclusion, Mixed Review,
  fallbacks, missing context, wording, short titles with every topic still listed).
- `prototype/tests/desktop-shell.ui.test.js`: the sidebar shared with the local pages, the synchronized text of the
  episode page and the hand-over to the player ([DESKTOP_UI.md](DESKTOP_UI.md)).
- `prototype/tests/unified-player.ui.test.js`: the two modes in jsdom against the real server: one audio element and
  an unbroken position across mode switches, the queue and resume in both modes, hiding the mini player, active line,
  repeat pause and dots, line seeking, follow and «К текущей фразе», ±5 s, text-only, missing, damaged and stale data,
  hostile markup, a late response for an episode already left, the hand-over both ways and the one-voice lock.
- `prototype/tests/transcript-core.test.js`, `prototype/tests/playback-lock.test.js`,
  `tests/generation/transcript-endpoint.test.js`: the shared transcript logic (ruby, repeat dots, highlight, data
  limits), the lock, and the endpoint (whitelist, guard, ids, damaged files, revisions: pinned audio and text, 410
  for a version no longer stored, 400 for malformed ones, restore).
- `prototype/tests/audio-revision.ui.test.js`: two versions of one episode with different sentences and timings and the
  same length of audio. Version A plays, B becomes active, then the text mode is entered: B's timings cannot highlight
  or seek A's audio; after a reload B is in step; restoring an older version; a version that is no longer stored says
  so with no cues; audio without a revision and an answer for another revision get no cues; the races in the text view
  (a late answer for a replaced recording, a recording replaced with no event in between).
- A real-browser run (headless Edge, mock mode, a silent MP3 as long as its sync data, widths 900, 1024 and 1440)
  covers real media events: the highlight through speech and pause, seeking, real scrolling, the queue, reload and the
  hand-over; and, with a disposable library whose episode is replaced and restored while a tab plays, the revision
  checks above.

They use fake MP3 bytes and a fake media element. They check the wiring and the transport, **not** that
a given browser or iPhone decodes the audio.

## Manual acceptance (Windows VS Code, PowerShell)

```powershell
$env:APP_MODE = 'mock'
npm run dev
```

1. Open <http://localhost:3000/> in Chrome. With a clean library: the empty state and a link to
   the generator. With only mock episodes: the same empty state, and a note that test recordings are
   hidden.
2. **Mock check (test audio only):** in "Мои занятия" tick "Показать тестовые записи". A mock episode shows
   "Тест: не озвучка", plays a synthetic tone and has no "В очередь".
   Switch between «Список» and «Расширенная таблица»; the table keeps the active filters and shows the same
   cloud statuses/actions. Verify download and deletion only with a disposable test library.
3. **Real-audio check (needs one real Azure episode you already generated; no extra paid call):**
   generate it normally on the creation page with `APP_MODE=live`, then open the app. In "Практика",
   ～たら and ～ても (lesson 25) should show that episode under "Точное совпадение". Press "Слушать".
4. **Seek and speed:** use the slider, ±15 s and the speed button on the player.
   **Text:** press «Слушать с текстом»: the sound does not stop or restart, the text appears under a compact player and
   the line being spoken is highlighted. Click a line: it plays from there. Tick «Следить за текстом», scroll by hand,
   press «К текущей фразе». Press «Слушать»: still the same place, still playing. «Страница занятия» and «Открыть в
   новом плеере» pass the position to each other and only one of them plays.
   **Versions (disposable library only):** play an episode, then regenerate it (mock mode) in another tab; in the
   playing tab press «Слушать с текстом»: the text is still the one that matches the sound. After a reload the new
   version's sound and text go together. If it was replaced twice, the old tab says so and offers «Обновить страницу».
5. **Resume:** pause, then reload the page. Home shows "Продолжить с mm:ss"; the audio is not playing.
   Press it: playback continues from that point.
   **Hide the mini player:** while something plays, press the round «Скрыть плеер» button at the right of the bottom bar.
   The sound stops and the bar disappears; Home still shows "Продолжить с mm:ss". Reload: the bar stays hidden. Press
   "Продолжить" (or "Слушать" on any card): it is back.
6. **Queue:** add two or three real episodes with "В очередь", open the player, reorder with the arrows,
   press "Слушать очередь с начала" and let the first one end: the next starts on its own.
7. **Handoff:** in "Практика" press "Создать занятие": the generator opens with the request and library
   tags prepared, and nothing is generated until you press «Создать занятие».
8. **Home ideas (no CLI needed):** open <http://localhost:3000/> in a wide window. Under "Сейчас в учебнике" you see
   "Что создать дальше" with two or three cards. Press «Подготовить запрос» on «Диалог по уроку …»: `/create` opens with the
   format «Диалоги», the request text and the library tags already filled in, and the status line says it comes from a
   Home suggestion. Edit anything you like, or just go back. Nothing is created until you press «Создать занятие».

9. **Publish to iPhone (desktop only, optional):** in «Мои занятия» a bar shows the cloud sign-in («Войти в облако» / «Выйти из облака» / «Обновить статусы»)
   and each episode has a cloud badge (Опубликовано, Изменено после публикации, Не опубликовано, Не проверено); a real-speech episode has «Опубликовать на iPhone».
   It needs the `.env` setup and your password once per app run; follow [PUBLISH_TO_IPHONE.md](PUBLISH_TO_IPHONE.md). Nothing is sent until you
   confirm a plan you have read. A published episode also has a red-outline «Удалить из облака»: it shows a read-only plan and needs a typed
   confirmation, removes only that episode from the cloud, and leaves the local episode untouched. A not published episode has «Проверить остатки
   в облаке» instead: a read-only check for files an interrupted removal may have left, with the same confirmation before anything is removed.

Until step 3 has been done with a real Azure MP3, **real-audio acceptance is pending**: the automated
tests cannot prove it.

## Deferred

Automatic or background cloud sync, bulk cloud removal, and phone generation
(Issue #30), a PWA or offline downloads, replacing the legacy generator page, and removing the episode page's own
player (it stays as the fallback until the new one is accepted). Showing the text on the phone, and publishing any text
or timings to the cloud or the iPhone, need a separate privacy review and explicit authorization (phase C).
