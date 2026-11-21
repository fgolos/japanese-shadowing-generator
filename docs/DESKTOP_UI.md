# Desktop pages: one shell, and the synchronized text player

Issue #49, phase B. The desktop experience has two documents:

| Address | Document | What it is |
| --- | --- | --- |
| `/`, `/app/` | `prototype/app/index.html` | the Learning App: Главная, Практика, Мои занятия, Плеер ([LEARNING_APP.md](LEARNING_APP.md)) |
| `/create`, `/library`, `/episodes/:id` | `prototype/index.html` | the local pages: the generator form, the table of saved episodes, the episode player with its synchronized text |

Phase B gives both the same frame and the same look. It does **not** merge them into one document. Phase B2 (issue
#57) then brought the synchronized text into the Learning App's player as a second mode, «Слушать с текстом»: see
[LEARNING_APP.md](LEARNING_APP.md#listening-with-the-text-issue-57). The page described below stays as the fallback.

## The shared pieces

| File | Shared by both documents |
| --- | --- |
| `prototype/styles/tokens.css` | design tokens: colours, radius, tap size, fonts. The only place a colour token is defined |
| `prototype/styles/shell.css` | the frame: base typography, focus ring, skip link, sidebar (brand, sections, footer note with the mode badge), content column, page title, buttons, inputs |
| `prototype/scripts/app-shell.js` | the icon set and the sidebar markup (`AppShell.navHtml`), so the navigation cannot drift apart |

`prototype/app/app.css` (Learning App) and `prototype/styles/main.css` (local pages) are loaded after them and
hold only what their own pages add. The Learning App looks exactly as it did after phase A, except for the sidebar
section and the «Слушать с текстом» link of that time (now a mode, see below); this was checked by comparing full-page screenshots of
`master` and of this change pixel by pixel (Home, Practice, My lessons and the player, at 1440, 900 and 600 px).
Before/after pictures of the local pages are in `docs/screenshots/issue-49-phase-b/`.

Buttons keep their class names on each side (`.btn …` in the app, `.button …` on the local pages, which their
scripts and tests rely on); `shell.css` gives both names one rule.

### Sidebar

The same five sections everywhere, in the same order:

| Section | Leads to | Marked as current on |
| --- | --- | --- |
| Главная, Практика, Мои занятия | the Learning App (`#/home` …; from a local page `/#/home` …) | the app's screens |
| Создать занятие | `/create` | `/create` |
| Таблица занятий | `/library` | `/library` |

«Таблица занятий» used to be a small link in the sidebar's footer note; it is now a section like the others, so
every page has an active state. The episode page (`/episodes/:id`) marks no section, like the app's own player
screen, and has a «‹ Таблица занятий» link above its title. On a local page the two local sections switch in
place (no reload), exactly like the buttons in the page headers. The brand leads Home from everywhere. The browser
tab is named after the page («Таблица занятий · Мой японский», the episode's own title, …).

Phone-sized windows of the Learning App are unchanged (three sections in the bottom bar). The local pages are
desktop pages; in a window narrower than 900 px their sidebar becomes a bar across the top.

### While an episode is being created

Creating an episode can be a paid call that cannot be taken back, and the Create page is the only place that shows
its progress and receives the result. So while it runs:

- **In-page ways out are stopped:** the sidebar's «Таблица занятий», the «Таблица занятий» button in the page
  header, and browser Back and Forward. The form, the request and the progress stay on screen, nothing is
  cancelled or sent again, and a notice under the title says why: «Занятие ещё создаётся, поэтому остаёмся на этой
  странице. Когда оно будет готово, оно откроется само. Создание не прервано и заново не запускается.»
- **Back and Forward** cannot be cancelled by a page, only undone: the Create page is put back as the newest history
  entry (at most one entry is added, and the entries before it are untouched), so pressing Back again gives the
  same answer instead of getting lost.
- **Full-page ways out** (the sidebar's Главная, Практика, Мои занятия, the brand, reload, closing the tab) still
  get the browser's own "leave this page?" question (`beforeunload`).
- When the result is ready the episode opens by itself, as before. If it fails, the notice goes, the request stays
  in the form to retry, and navigation is the ordinary one again. Without a running creation nothing is intercepted.

## The episode player with synchronized text (`/episodes/:id`)

This player is a learning feature, not legacy to be removed. What it does, as audited before the change, and what
phase B did with each part:

| Capability | Where | Phase B |
| --- | --- | --- |
| Text rendered by section (heading per section), one button per line | `renderTranscript` in `prototype/scripts/app.js`, model from `LessonViewModel.buildTranscriptRenderModel` | kept; restyled |
| Furigana: `<ruby>/<rt>/<rp>` only, anything else never becomes an element | `renderSafeRubyText` | kept |
| Who speaks: F / M / RU / EN / 日 badge, with details for the developer on hover | `buildTranscriptRoleBadge` | kept; restyled |
| The line being spoken is highlighted (`.active`, `aria-current`) from the sync instances | `syncNow`, `updateTranscriptHighlight`, `prototype/scripts/sync.js` | kept; restyled |
| The pause after a line the learner repeats is shown as a call to repeat (`.active-call`) | same | kept; now a distinct amber state |
| One dot per repetition: pending, speaking, your turn, done | `buildRepeatProgressForSources` | kept; restyled |
| Click a line: seek to its first repetition and play | line click handler | kept |
| Play/pause, −5 s, +5 s, speed 0.8 / 1.0 / 1.2 / 1.5, seek bar, clock | `bindEvents` | kept; same icons as the app's player |
| Keys: Space, ← / → (5 s), ↑ / ↓ (volume) | `onGlobalKeyDown` | kept |
| «Автозапуск» (remembered in this browser) | `jsg.playback.autoplayOnOpen` | kept |
| Download MP3 / TXT, rename, «Исходные данные», restore previous version, favourite, delete | episode actions | kept; moved to a row under the player |
| Text-only episodes: text without player, downloads or actions | `loadLibraryLesson` | kept |
| Developer review panel | `renderDeveloperReviewPanel` | kept |

Layout changes: the player is a card that **stays in view** while the text scrolls under it, and the text is set
larger with room for the furigana.

### Following the text: it was switched off, and is now a choice

The audit found that automatic scrolling to the current line had been **disabled since June 2026** (commit
`7abb8d3` set `autoScrollEnabled: false` and removed its controls); the highlight moved, the page did not.
Phase B does not silently turn it back on. It adds a checkbox next to «Автозапуск»:

- **«Следить за текстом»**, off by default, remembered in this browser (`jsg.playback.followTranscript`).
- On: each line is scrolled into view as it starts (without animation if the system asks for reduced motion).
- Scrolling by hand (wheel, touch, Page Up/Down, Home/End) suspends it and shows **«К текущей фразе»**; that
  button, or a click on any line, resumes it. Dragging the scrollbar is not detected.

### From the Learning App's player and back

Since phase B2 the app's player has the text itself (**«Слушать с текстом»**), and the two players hand each other
the position:

- The app's **«Страница занятия»** pauses its own audio and opens `/episodes/:id?t=<seconds>`; the episode page
  continues from that position (paused unless «Автозапуск» is on) and removes `?t=` from the address.
- The episode page's **«Открыть в новом плеере»** (first in its row of actions) pauses its audio and opens
  `/?play=<id>&t=<seconds>&mode=text#/player`; the app opens that episode at that position, paused, with the text,
  and removes the query from the address. An unknown id is ignored.
- Only one of the two (or two tabs of either) makes sound at a time: starting playback in one pauses the other (a
  `BroadcastChannel`, with a `storage`-event fallback; only the episode id and a time are exchanged).
- Both read the same remembered choice for «Следить за текстом».

## Not changed

Generation and its request, saved inputs, the library and its files, approvals, the Study Context, diagnostics,
downloads, cloud sign-in, publication, cloud removal and leftover recovery. No transcript or timing data is sent to
Supabase or the iPhone listener: the text is read from the local library only.

## Tests

- `prototype/tests/desktop-shell.ui.test.js`: the shared sidebar markup; both documents loading tokens and frame
  first and using only defined tokens; the local pages in jsdom against the real server (sections, current state,
  in-place switching, tab names); the synchronized text (sections, furigana, unsafe markup, highlight through
  speech and pause, repeat dots, seek, end of audio, click-to-seek, controls and keys); «Следить за текстом»;
  text-only episodes; the hand-over from the app's player; and, with a held mock generation request, navigation
  while an episode is being created (sidebar, header button, Back, Forward stopped with the notice and nothing lost
  or repeated; the result opening by itself; a failure freeing the page; ordinary navigation afterwards).
- A real-browser run (headless Edge, mock mode, a silent MP3 exactly as long as its sync data) covers what jsdom
  cannot: real playback moving the highlight, real scrolling, the stuck player, real history Back/Forward during a held generation, widths 900, 1024 and 1440.

## Manual acceptance

```powershell
$env:APP_MODE = 'mock'
npm run dev
```

1. Open <http://localhost:3000/>. The sidebar has five sections. Open «Создать занятие», then «Таблица занятий»:
   the sidebar, fonts and buttons stay the same and the open section is marked.
2. In the table, click an episode with real speech. Press play: the line being spoken is highlighted; in the pause
   after a line you repeat it turns amber and its dot turns red.
3. Scroll down: the player stays at the top. Click any line: it plays from there.
4. Tick «Следить за текстом»: the text follows. Scroll with the wheel: «К текущей фразе» appears; press it.
5. Open «Мои занятия», play an episode, open the player, press «Слушать с текстом» (the player's second mode; the
   text appears under a compact player). «Страница занятия» opens this page at the same place, and «Открыть в новом
   плеере» brings you back.
6. Start creating an episode in demo mode (`APP_MODE=mock`) and, while «Занятие создаётся» is shown, press
   «Таблица занятий» in the sidebar, the same button in the header, and the browser's Back: the form and the progress
   stay and a notice explains why; when the episode is ready it opens by itself.

## Deferred

- **Removing this page.** The app's player now has the text (issue #57), but `/episodes/:id` stays as the fallback,
  with all its management actions, until the owner explicitly accepts the new player.
- The table scrolls sideways inside its card in windows narrower than about 1150 px.
- Cancelling a rename with Escape logs a harmless error in the browser console (older than this work).
- **Phase C (iPhone):** the listener's own look, and any text or timings on the phone. Publishing transcripts or
  timing data to Supabase needs a separate privacy review and explicit authorization; none is published today.
