# Russian-first creation UX, one mock/live switch and the four accepted formats

Issue #36. The learning app (`/`) and the creation page (`/create`) are now fully Russian for the
learner. Japanese appears only as learning content (and `Minna no Nihongo`, file types and the
`APP_MODE` setting name are the only Latin text left in the UI). Internal APIs, JSON field names,
routes and this documentation stay in English.

## Routes

| Route | What it is |
| --- | --- |
| `/` | The learning app: Home, Practice, My lessons, player (it was at `/app/`, which still works) |
| `/create` | "Создать занятие": the creation page with the Study Context card and the topic picker |
| `/app/#/lessons` | The only saved-episodes section: list and expanded-table views |
| `/?play=<id>&t=<seconds>&mode=text#/player` | One-time handoff to the unified player; cleaned after opening |
| `/library` | Retired; returns 404 |
| `/episodes/:id` | Retired; returns 404 |
| `/ux-preview/` | The demo prototype from issue #29 (unchanged) |

The handoff from the learning app is unchanged: "Создать занятие" in Practice opens
`/create?lesson=25&topics=…` (or `?current=…&review=…` for a mixed review), the page validates the ids
against the Minna catalog, prepares the editable request and library tags, and **generates nothing**
until you press "Создать занятие".

## One mode: `APP_MODE`

```powershell
$env:APP_MODE = 'mock'   # free demo (default): no network, test audio
$env:APP_MODE = 'live'   # real: AI planner + AI generation + Azure speech (paid)
npm run dev
```

The server resolves the mode **once**, when it starts (`server/config/runtimeMode.js`), builds one
effective environment from it and gives that environment to every service: the planner, the script
generation, the speech provider and the artifact store. The badge in the page and
`GET /api/runtime-modes` read the same resolved result, so they cannot disagree with what runs.

| `APP_MODE` | Planner | Generation | Speech | Label shown |
| --- | --- | --- | --- | --- |
| `mock` (default) | `mock` | `mock` | `mock` | Демо (без платных вызовов) |
| `live` | `ai` | `real` | `real` (Azure) | Рабочий (Azure) |

Mock mode makes **zero outbound calls**. Its audio is a synthetic tone, and the saved episode is marked
as test audio and is not "study ready": the learning app hides it (unless you tick "Показать тестовые
записи") and Home says so. Live mode needs the settings the real providers need in `.env`; anything missing is listed by
**name only** (never the values) as a warning on start-up and in `/api/runtime-modes`
(`missingLiveConfig`): for the model, the Azure OpenAI variables when `MODEL_PROVIDER=azure_openai`
or `MODEL_BASE_URL`/`MODEL_API_KEY`/`MODEL_NAME` otherwise (the real provider's default); for speech,
`AZURE_SPEECH_KEY`, `AZURE_SPEECH_VOICE` and a region or endpoint. Only services that are really live
are checked, so a developer mix is not blamed for settings it does not use.

### Old variables and contradictions

`EPISODE_PLANNER_MODE`, `GENERATION_MODE` and `SPEECH_MODE` still exist, with these rules:

- **Only `APP_MODE` set**: it wins.
- **`APP_MODE` plus a legacy variable that disagrees** (for example `APP_MODE=live` and `SPEECH_MODE=mock`,
  perhaps left over in an old `.env`): the server **refuses to start** (`RUNTIME_MODE_CONTRADICTION`) and
  says which variable to remove. Silently mixing mock speech with a live badge is exactly the failure this
  prevents.
- **Only legacy variables**: all three mock (unset ones count as mock) is mock; all three live
  (`ai`/`real`/`real`, and the `azure` aliases) is live; anything mixed or partial is refused
  (`RUNTIME_MODE_AMBIGUOUS`).
- **Developer override**: `ALLOW_MODE_OVERRIDES=1` allows a mix, for example real generation with mock
  speech. The mode is then `custom` and the badge says "Разработка: смешанный режим" with a warning.
- Invalid values give `APP_MODE_INVALID` / `RUNTIME_MODE_VALUE_INVALID`. All messages are in Russian.

**Transition from an old `.env` (do this once, before the first start).** The server loads `.env` at
start-up, so legacy lines there are read even when your PowerShell session has nothing set. Open `.env`,
delete the three legacy lines (or put `#` in front of them) and add one line, `APP_MODE=mock` or
`APP_MODE=live`. Until you do, the server stops with a Russian message that names each contradicting
variable; nothing runs by accident. `.env.example` shows the new shape. A variable set in the PowerShell
session beats the same variable in `.env`.

## Isolated library for smoke tests (`LIBRARY_ROOT`)

Saved episodes go to `runtime/library` unless `LIBRARY_ROOT` names another folder. Use it for any
smoke test, so nothing touches your real episodes (artifacts have `ARTIFACT_ROOT`, the Study Context
`STUDY_CONTEXT_PATH`):

```powershell
$tmp = Join-Path $env:TEMP 'smoke'
$env:APP_MODE = 'mock'
$env:LIBRARY_ROOT = "$tmp\library"; $env:ARTIFACT_ROOT = "$tmp\artifacts"; $env:STUDY_CONTEXT_PATH = "$tmp\study-context.json"
npm run dev   # the console prints "Библиотека занятий: <the temp folder>"
```

Nothing is migrated, copied or deleted: switching the variable just points the server at a different
(possibly empty) folder, and unsetting it brings your own library back. `npm run library:reset` only
ever works on `runtime/library` and ignores `LIBRARY_ROOT`. Remember that the legacy-mode lines in
`.env` still apply (see above): set `APP_MODE` there, or in the same session.

## The four accepted formats

| Name in the UI | `practiceFormat` | Idea |
| --- | --- | --- |
| Говорю сам | `active_production_drill` | Russian cue, your own answer in the pause, Japanese model, repeat (also the mixed review) |
| Разбираю грамматику | `guided_grammar_lesson` | A short guided grammar lesson in Russian with Japanese examples |
| Слушаю и повторяю | `progressive_sentence_drill` | Progressive sentences to repeat after the model |
| Диалоги | `dialogue_practice` | Short dialogues in two Japanese voices |

"Авто" lets the planner choose among exactly these four. `transformation_drill` and `vocabulary_drill` are
**retired**: they are not in the selector, not in the Auto prompt, and not selectable by the planner. Their
generator code is kept, so nothing is lost if they return. Asking for one explicitly (through the API, or a
saved request) is refused with `EPISODE_INPUT_PRACTICE_FORMAT_DISABLED` instead of being swapped for another
format; an old saved episode of those formats opens as before, and "Исходные данные" falls back to Auto
with a note.

## Spoken-language audit

Every accepted format speaks only **Russian** (the Russian narrator) and **Japanese** (the two Japanese
voices). `tests/generation/spoken-language-audit.test.js` runs each format through the real server in
mock mode and checks that no other voice (no English narrator) and no Latin-letter word is spoken.

What this does **not** prove: what a live AI model writes inside a line. Instructions to the model
require Russian cues and Japanese answers, and the reviewers check the Japanese, but an unexpected
English word in a live episode is something only listening can rule out. Listen to one episode per format
after the first live run (checklist below).

## Russian copy

The creation page, the Study Context card and picker, progress stages, errors, confirmation dialogs and
accessibility labels are Russian. Server error messages are English and developer-facing, so the page never
shows them: it shows a Russian explanation chosen from the error code (`learning-app/scripts/ru-messages.js`)
plus the technical codes. Free-text reviewer notes, when the server provides some, are shown after the
Russian explanation under "Техническая подробность". The request text that the "Практика текущего урока"
button prepares is an instruction to the AI (English), editable and labelled as such; it is not UI copy.

Tests: `learning-app/tests/study-context.ui.test.js` ("the creation page is Russian…"),
`learning-app/tests/learning-app.ui.test.js` (Russian-only copy, the mode notice, routes),
`tests/generation/runtime-mode.test.js` (resolver, no secrets in output, no outbound calls in mock),
`tests/generation/learner-format-policy.test.js` (four formats, retired formats refused).

## Manual acceptance (Windows PowerShell)

**1. Demo (free).**

```powershell
# first make sure .env has no GENERATION_MODE / SPEECH_MODE / EPISODE_PLANNER_MODE lines (see above)
$env:APP_MODE = 'mock'
npm run dev
```

The console says `Сейчас: Демо (без платных вызовов). Адрес: http://localhost:3000/`.

1. Open <http://localhost:3000/>. Home shows the demo notice and "Сейчас: Демо (без платных вызовов)".
2. Practice, lesson 25: tick ～たら and ～ても, press "Создать занятие". `/create` opens in Russian with the
   topics and an editable request prepared; nothing is generated yet.
3. The format list shows Авто plus the four Russian names, nothing else.
4. Press "Создать занятие". When it finishes, the episode plays a test tone. Back in the app the new
   recording is hidden from the study lists; "Мои занятия" with "Показать тестовые записи" shows it as a test.
5. Stop the server, then check the guard: `$env:APP_MODE='live'; $env:SPEECH_MODE='mock'; npm run dev`
   must stop with a Russian message about the contradiction. Close that PowerShell window (or
   `Remove-Item Env:SPEECH_MODE, Env:APP_MODE`) afterwards.

**2. Live (paid, one acceptance run, only after the review).**

```powershell
# same .env rule as above; the Azure keys stay in .env
$env:APP_MODE = 'live'
npm run dev
```

1. The console shows `Сейчас: Рабочий (Azure)` and lists any missing key by name.
2. Create one lesson-25 episode in "Говорю сам" with ～たら and ～ても (a short one). Listen: Russian cue,
   your pause, the Japanese model, the repeat pause. No English narration.
3. Repeat once each for "Разбираю грамматику", "Слушаю и повторяю" and "Диалоги" if you want the full audit.
4. In the app the episode appears as study ready under the right topics and plays.

## Remaining risks

- Live AI output (see the spoken-language audit above) and Azure behaviour are not covered by automated
  tests; they need the listening check.
- The mixed-mode override is a developer tool: a `custom` badge means real calls may happen in part.
- The developer review panel keeps technical field names (translated labels, English values such as role ids).
