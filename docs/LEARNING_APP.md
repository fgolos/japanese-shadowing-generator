# Learning app (`/app/`): Home, Practice, My lessons and a real player

Issue #34. The approved Russian UX direction (see [PRODUCT_UX_VISION.md](PRODUCT_UX_VISION.md))
now runs on **real local data**: the saved episodes, the Minna catalog, the Study Context and a
real `<audio>` element. The demo at `/ux-preview/` and the generator page stay as they were.

Open it with `npm run dev`, then <http://localhost:3000/> (since issue #36 the app is the front door;
`/app/` still works). The creation page lives at `/create`, the table of saved episodes at `/library` and the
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
- **Мои занятия**: search (title, topic labels, lesson), goal, status and favourite filters, sort, grouped
  by lesson. Filtering is on the lean list in the browser.
- **Плеер**: play/pause, ±15 s, seek, speed, previous/next, favourite and the queue (add, reorder,
  remove, clear). A mini player shows on the other screens and can be hidden with its «Скрыть плеер» button
  (see "Hiding the mini player" below). Media Session metadata and controls are
  set where the browser supports them; this is **not verified on iPhone**. On a desktop-width window
  «Слушать с текстом» opens the episode page with the synchronized Japanese text at the same position
  ([DESKTOP_UI.md](DESKTOP_UI.md)).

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

`GET|HEAD /api/library/lessons/:lessonId/audio` streams the active version's MP3 as `audio/mpeg`
with `Accept-Ranges: bytes`. Single ranges return `206` with `Content-Range`; an unsatisfiable or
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
| `learning-api.js` | the only code that calls the server; search query and generator link builders |
| `next-ideas.js` | pure logic for the Home ideas (no DOM, no network) |
| `learning-player.js` | real-audio player, resume and queue (browser storage) |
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
  handoff, Russian-only copy, the Home ideas end to end (the idea's own link opened on the real `/create`
  page: prepared and editable, no generation, an explicit click needed), hiding the mini player (pause, place, queue,
  reload, resume, another episode, focus, the button's name), stroked outline icons and the brand link.
- `prototype/tests/publish-ui.test.js`: the account bar, cloud badges and publish dialog end to end against the real server and a mock Supabase
  (one sign-in for two episodes, statuses and historical labels, errors, retry, stale plan, no stored secrets, desktop only).
- `prototype/tests/next-ideas.test.js`: the suggestion logic on the real catalog (gaps, mock exclusion, Mixed Review,
  fallbacks, missing context, wording, short titles with every topic still listed).
- `prototype/tests/desktop-shell.ui.test.js`: the sidebar shared with the local pages, the synchronized text of the
  episode page and the hand-over from the player ([DESKTOP_UI.md](DESKTOP_UI.md)).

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
3. **Real-audio check (needs one real Azure episode you already generated; no extra paid call):**
   generate it normally on the creation page with `APP_MODE=live`, then open the app. In "Практика",
   ～たら and ～ても (lesson 25) should show that episode under "Точное совпадение". Press "Слушать".
4. **Seek and speed:** use the slider, ±15 s and the speed button on the player.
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
(Issue #30), a PWA or offline downloads, replacing the legacy generator page, and the synchronized text
inside this app's own player (today it is on the episode page, see [DESKTOP_UI.md](DESKTOP_UI.md)).
