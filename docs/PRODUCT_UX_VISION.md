# Product UX vision: a Japanese learning companion

Status: **interactive prototype only** (Issue #29, UX redesign 1/5). The production app
is unchanged. Nothing here is wired to the real library, the Azure pipeline or any cloud.

## Why

Today the app is an MP3 generation tool: you type a request, wait, and get a file. What
the owner actually wants is a companion that answers, quickly and hands-free, the question
"what should I listen to now?". Generation is the expensive, rare step. Listening is the
daily one. The redesign puts listening first and generation last.

Approved direction:

- Generate on a Windows desktop, for now. Listen on desktop **and** iPhone.
- Mobile generation is deferred (Issue #30).
- The whole interface is Russian. Japanese appears only as learning content.
- The learner picks a goal and grammar topics, sees suitable episodes that already exist,
  and only then considers generating something new.
- Quick access to audio while walking or travelling matters most.

## Try the prototype

```powershell
npm run dev
```

Open <http://localhost:3000/ux-preview/>. Mock modes cost nothing, and the preview never
calls any API. `/ux-preview` without the slash also works. Use "Показать как" in the demo
banner to force the phone (about 430 px wide) or desktop layout on any window size, or
resize the window: phone below 900 px, desktop from 900 px.

State (where you stopped, queue, favourites) is kept in this browser's `localStorage`
under `uxPreview.v1`. "О демо" has a reset button.

## Information architecture

Three places in the main navigation, none named after a generator:

| Place | Russian label | Purpose |
| --- | --- | --- |
| Home | Главная | Continue listening, current lesson, quick practice, walking queue |
| Practice | Практика | Pick a goal and topics, see matching episodes, then maybe create |
| My lessons | Мои занятия | Searchable listening library grouped by lesson |

The player (Плеер) is a full screen reached from any episode, plus a mini player above the
navigation on every other screen.

Learning goals replace format names:

| Goal shown to the learner | Existing format behind it |
| --- | --- |
| Говорю сам | Active Production Drill (including Mixed Review) |
| Разбираю грамматику | Guided Grammar Lesson |
| Слушаю и повторяю | Progressive Sentence Drill |
| Диалоги | Dialogue Practice (a separate goal: pick a situation, not a topic) |

Dialogue Practice is not tied to grammar topics, so it never appears in topic matches.

## User journeys

1. **Resume.** Home opens with "Продолжить с 03:12". One tap, playback continues. Nothing
   ever plays by itself on load.
2. **Practice the current grammar.** Home, "Практиковать урок 25". Practice opens with the
   current focus already ticked. Matching episodes appear right below the topics. A
   desktop can then create something new.
3. **Mixed Review.** The "Повторение" tab uses the current-lesson topics and the earlier
   topics, and explains the 4 current plus 6 earlier split of a ten-item episode.
4. **Conversation practice.** The "Диалоги" tab: pick a situation, read a short sample
   exchange, find existing dialogues for it. A situation with none shows an honest empty
   state.
5. **On the go.** "Собрать из 3 занятий" builds a queue (unfinished first, varied goals).
   The queue can be reordered, listened to in one run and survives a restart. Finished
   episodes are marked as listened.

## How "matching episodes" works

Only grammar topics of kind `target` count. `supporting` words (such as もし) and
`usage_rule` entries never make an episode match and never hide one, in line with
[Mixed Review](MIXED_REVIEW.md).

- **Exact**: the episode covers every chosen target.
- **Partial**: it covers at least one but not all (the card says "Покрыто 1 из 2. Нет: ～ても.").
- **None**: it covers none and is not shown.

Exact results list the tightest fit first (fewest unrelated extra targets), then the newest.
Only the Mixed Review tab puts a Mixed Review episode ahead of that. Partial results are
ordered by coverage, then newest, and are never mixed in with exact ones.

Important: the demo episodes carry topic ids directly. **The real library does not index
episodes by catalog topic yet.** That indexing is a stage 2 task (see the roadmap).

## What is real and what is simulated

| Real in the prototype | Simulated |
| --- | --- |
| Screens, navigation, responsive layout | Audio. A timer moves the position, nothing is heard |
| Topic ids, lessons and kinds, checked by a test against `server/data/minna-catalog.json` | The 14 episodes, their titles, lengths and dates (fictional, labelled "Демо") |
| Matching, search, filters and grouping logic | Creating or re-creating an episode. The desktop sheets only show a draft and send nothing |
| Resume, queue, favourites, listened marks (this browser only) | Syncing between desktop and iPhone |
| Russian-only copy, checked by a test | Anything cloud, account or payment related |

The example sentences and the sample dialogues are illustrations written for the demo,
not textbook text.

## Screen states worth checking

- First visit: seeded progress so "continue" has something to show.
- Nothing chosen, or only a supporting word chosen: a hint asks for a grammar target.
- No matching episodes: an explanation instead of a blank list.
- Phone: no create button, only "Создание доступно на компьютере".
- Queue finished: playback stops and nothing is left to resume.

## Design decisions and trade-offs

- **Mobile first, device attribute as the single source of truth.** Layout keys off
  `#app[data-device]`, not only media queries, so the demo switch behaves exactly like a
  real viewport. Cost: a little duplicated CSS for the phone frame.
- **Plain DOM, no framework or build step.** It runs from the existing static server and
  keeps the prototype disposable. Cost: hand-written rendering and event delegation.
- **Hash routes** (`#/home`, `#/practice/lesson`, ...) so the server needs no changes and
  reloads work.
- **Existing first, new second.** Results render before the create section in the DOM and
  on screen. This is the main behaviour change from today's generator form.
- **Big touch targets.** Controls are at least 44 px, primary actions 48 px or more, with
  safe-area insets for iPhone.
- **Japanese typography.** Hiragino / Yu Gothic / Meiryo / Noto Sans JP first, generous line
  height, large sample text.
- **No pretending.** Every demo surface says it is a demo.

## Staged migration roadmap

1. **Validate the prototype** (this PR). Use it for a week, note what is confusing.
2. **Russian-first production UI** on top of the current local app. Keep the four formats.
   Add a mock/live preset so the daily path never needs technical terms. Reuse the
   components proven here.
3. **Topic-indexed local library** (started in Issue #32, see
   [REAL_LIBRARY_METADATA.md](REAL_LIBRARY_METADATA.md): requested topic ids saved per episode,
   a lean search API with exact/partial matching, an explicit reset of the old library).
   The listening UI on real data (search before generating, real audio, resume and a
   queue, browser-local) is `/app/`: see [LEARNING_APP.md](LEARNING_APP.md). Still to come: an
   accepted/draft state.
4. **Cloud listening** (design and offline publication boundary: [CLOUD_LISTENING_PLAN.md](CLOUD_LISTENING_PLAN.md)). A private Vercel site with Supabase storage that receives only
   approved (accepted) episodes, never automatic uploads of drafts. A mobile PWA for the
   iPhone.
5. **Mobile generation** (Issue #30), only after the previous stages are stable.

## Known gaps and risks

- Accessibility was designed in (landmarks, labels, focus rings, reduced motion, skip
  link, tap sizes) and checked by automated tests, but **not** with VoiceOver or a real
  iPhone. Do that before stage 2.
- Lock-screen controls, background audio and offline listening need a real audio element
  and a service worker. A timer cannot prove they will feel right.
- The match rules assume the future index stores target topic ids per episode. If the
  planner's attribution ever changes shape, the index has to follow.
- Queue and resume are per browser. The two devices will disagree until stage 4.

## Tests

- `learning-app/tests/ux-preview.logic.test.js`: matching, library, state and player logic,
  and a guard that every demo topic exists in the real catalog with the same lesson and kind.
- `learning-app/tests/ux-preview.ui.test.js`: the real server and jsdom: routes, one-tap
  resume, no autoplay, matches before the create section, phone vs desktop, queue
  auto-advance, no API calls, Russian-only copy, basic accessibility, and that the
  production page does not link to the preview.

```powershell
node --test learning-app/tests/ux-preview.logic.test.js learning-app/tests/ux-preview.ui.test.js
npm test
```
