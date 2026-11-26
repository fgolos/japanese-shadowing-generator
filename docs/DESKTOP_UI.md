# Desktop pages: one shell, and the synchronized text player

Issue #49, phase B. The desktop experience has two documents:

| Address | Document | What it is |
| --- | --- | --- |
| `/`, `/app/` | `learning-app/app/index.html` | the Learning App: Главная, Практика, Мои занятия, Плеер ([LEARNING_APP.md](LEARNING_APP.md)) |
| `/create`, `/library` | `learning-app/index.html` | the local pages: the generator form and the table of saved episodes |

The documents share the same frame and look. The Learning App owns the only episode player, including the
synchronized-text mode. `/episodes/:id` is retired and returns 404; generator results and episode links open the
Learning App directly. See [LEARNING_APP.md](LEARNING_APP.md#listening-with-the-text-issue-57).

## The shared pieces

| File | Shared by both documents |
| --- | --- |
| `learning-app/styles/tokens.css` | design tokens: colours, radius, tap size, fonts. The only place a colour token is defined |
| `learning-app/styles/shell.css` | the frame: base typography, focus ring, skip link, sidebar (brand, sections, footer note with the mode badge), content column, page title, buttons, inputs |
| `learning-app/scripts/app-shell.js` | the icon set and the sidebar markup (`AppShell.navHtml`), so the navigation cannot drift apart |

`learning-app/app/app.css` (Learning App) and `learning-app/styles/main.css` (local pages) are loaded after them and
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
every page has an active state. On a local page the two local sections switch in
place (no reload), exactly like the buttons in the page headers. The brand leads Home from everywhere. The browser
tab is named after the page («Таблица занятий · Мой японский», «Создать занятие · Мой японский»).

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

## Retired standalone episode player (`/episodes/:id`)

Issue #101 moved episode playback and management into the Learning App's single player. The route now returns 404.
The following table records the former page's behavior as historical context; it is not a description of a served page.

| Capability | Where | Phase B |
| --- | --- | --- |
| Text rendered by section (heading per section), one button per line | `renderTranscript` in `learning-app/scripts/app.js`, model from `LessonViewModel.buildTranscriptRenderModel` | kept; restyled |
| Furigana: `<ruby>/<rt>/<rp>` only, anything else never becomes an element | `renderSafeRubyText` | kept |
| Who speaks: F / M / RU / EN / 日 badge, with details for the developer on hover | `buildTranscriptRoleBadge` | kept; restyled |
| The line being spoken is highlighted (`.active`, `aria-current`) from the sync instances | `syncNow`, `updateTranscriptHighlight`, `learning-app/scripts/sync.js` | kept; restyled |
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

### Historical behavior: following the text

The audit found that automatic scrolling to the current line had been **disabled since June 2026** (commit
`7abb8d3` set `autoScrollEnabled: false` and removed its controls); the highlight moved, the page did not.
Phase B does not silently turn it back on. It adds a checkbox next to «Автозапуск»:

- **«Следить за текстом»**, off by default, remembered in this browser (`jsg.playback.followTranscript`).
- On: each line is scrolled into view as it starts (without animation if the system asks for reduced motion).
- Scrolling by hand (wheel, touch, Page Up/Down, Home/End) suspends it and shows **«К текущей фразе»**; that
  button, or a click on any line, resumes it. Dragging the scrollbar is not detected.

### Historical handoff behavior

Before #101, the app and standalone page handed position to one another. That two-player handoff was removed; links
now open the unified player at `/?play=<id>&t=<seconds>&mode=text#/player`.

## Not changed

Generation and its request, saved inputs, the library and its files, approvals, the Study Context, diagnostics,
downloads, cloud sign-in, publication, cloud removal and leftover recovery. No transcript or timing data is sent to
Supabase or the iPhone listener: the text is read from the local library only.

## Tests

- `learning-app/tests/desktop-shell.ui.test.js`: shared sidebar and styles, local-page navigation, held mock generation
  navigation, and the retired episode route returning 404.
- A real-browser run (headless Edge, mock mode, a silent MP3 exactly as long as its sync data) covers what jsdom
  cannot: real playback moving the highlight, real scrolling, the stuck player, real history Back/Forward during a held generation, widths 900, 1024 and 1440.

## Manual acceptance

```powershell
$env:APP_MODE = 'mock'
npm run dev
```

1. Open <http://localhost:3000/>. The sidebar has five sections. Open «Создать занятие», then «Таблица занятий»:
   the sidebar, fonts and buttons stay the same and the open section is marked.
2. Open «Мои занятия», choose an episode with real speech and press play: the line being spoken is highlighted; in the pause
   after a line you repeat it turns amber and its dot turns red.
3. Scroll down: the player stays at the top. Click any line: it plays from there.
4. Tick «Следить за текстом»: the text follows. Scroll with the wheel: «К текущей фразе» appears; press it.
5. In «Мои занятия», open an episode and press «Слушать с текстом». Opening another episode from the table or a
   generation result uses this same player; playback and text remain in one audio element.
6. Start creating an episode in demo mode (`APP_MODE=mock`) and, while «Занятие создаётся» is shown, press
   «Таблица занятий» in the sidebar, the same button in the header, and the browser's Back: the form and the progress
   stay and a notice explains why; when the episode is ready it opens by itself.

## Deferred

- Reviewing the dormant standalone-player JavaScript in `learning-app/scripts/app.js`; the live `/create` flow and
  its input handoff are in the same legacy script, so that cleanup needs a focused call-site pass.
- The table scrolls sideways inside its card in windows narrower than about 1150 px.
- Cancelling a rename with Escape logs a harmless error in the browser console (older than this work).
- **Phase C (iPhone):** the listener's own look, and any text or timings on the phone. Publishing transcripts or
  timing data to Supabase needs a separate privacy review and explicit authorization; none is published today.
