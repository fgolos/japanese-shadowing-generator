# Study Context

> **Labels since issue #36.** The page described here is now at `/create` and its labels are Russian.
> Mapping used in this document: Generate Episode = «Создать занятие», Practice current lesson =
> «Практика текущего урока», Mixed Review = «Смешанное повторение», Edit = «Изменить», Save =
> «Сохранить», Cancel = «Отмена», Study Context card = «Моё обучение». Behaviour is unchanged; see
> [RUSSIAN_CREATION_UX.md](RUSSIAN_CREATION_UX.md).

Added for [issue #23](https://github.com/fgolos/japanese-shadowing-generator/issues/23)
and extended for [issue #26](https://github.com/fgolos/japanese-shadowing-generator/issues/26)
(Study Context v2, the Minna topic picker). The grammar topics themselves are
documented in [MINNA_CATALOG.md](MINNA_CATALOG.md).

The app remembers **where you are in your Minna no Nihongo course** and prepares a
useful episode request from it, so you do not retype the lesson number, the grammar
focus and the learner limits after every class. It does this with the **existing**
Generate Episode form, the existing `POST /api/generate-episode` route and the
existing formats. There is no new generator, no new audio player and no automatic
generation.

## Learning context is not lesson content

Study Context is **your own report** of your course position and your choices. The
textbook's grammar topics live separately in a read-only catalog
([MINNA_CATALOG.md](MINNA_CATALOG.md)); the context only stores the ids of the
topics you ticked.

- A lesson number never fills in a grammar focus. You tick topics (or type your own
  focus).
- The app cannot read your scans or PDFs, and it never quotes or invents textbook
  excerpts or exercises.
- Prior exposure is **derived**: lessons 1 to (current lesson − 1) are described as
  "encountered, not necessarily mastered". It is not stored and not editable.
  Nothing in the context says completed, mastered or retained, and nothing advances
  on its own.
- A prepared request is a **topic-inspired** brief. It is never treated as
  source-bound, and generated examples are never labelled as coming from the book.

## What you see

On the **Generate Episode** page there is a compact card:

```text
Minna no Nihongo · Lesson 25 (studying) · ～たら, ～ても     [Practice current lesson] [Mixed Review] [Edit]
```

**Mixed Review** prepares a request that mixes the current lesson's ticked targets with
the earlier targets you ticked for review (four items and six items in a normal
episode). It is enabled only when both sides have a standalone target, and its
reason is shown when it is not. It is documented in [MIXED_REVIEW.md](MIXED_REVIEW.md).

**Edit** opens the editor:

- **Current lesson (1-50).**
- A **topic list** grouped by lesson with a search box (it matches Japanese
  labels, Russian labels, topic ids and a lesson number, ignoring spaces).
  - The **current lesson is expanded**; its topics are checkboxes that mean
    *practise this*. Each topic shows its role: *target*, *supporting word* or
    *usage rule*.
  - **Earlier lessons** are collapsed. Expand one (or search) and tick a topic to
    **keep it for review**. These ticks are what **Mixed Review** draws its earlier
    items from; **Practice current lesson** ignores them.
  - **Later lessons are hidden.** *Show later lessons* previews them, but their
    boxes are disabled, so a later lesson's grammar can never be selected or used
    for the current lesson.
  - A lesson whose topics are not verified yet (none today) shows *not yet
    verified* and lists nothing.
- **Other focus** (optional text) for something that is not in the list.
- **Save** stores it.

**Practice current lesson** fills the visible request box and selects
**Active Production Drill** at **Normal** length when the form is empty. You can
edit the text, switch to any other format and change the length. Nothing is
generated until you press **Generate Episode**.

The prepared request looks like this for ～たら and ～ても (the topics are
whatever you ticked; Japanese labels are the book's headings, the Russian text in
brackets is the catalog's short label):

```text
Practice my current Minna no Nihongo lesson (2nd edition): lesson 25.
Grammar targets to practise: ～たら (Условие и последовательность с 〜たら); ～ても (Уступка с 〜ても).
My course position (my own report, not a textbook excerpt): lessons 1–24 encountered, not necessarily mastered; currently studying lesson 25.
Scope: use grammar and vocabulary from lessons up to 25 only, and do not use structures from later lessons. Outside the focus, prefer grammar I already know from the earlier lessons.
Use natural, everyday spoken Japanese, and Russian for meanings, cues and explanations wherever the format supports it.
Goal: speak and understand the focus grammar fluently in everyday situations.
Catalog topic ids (reference): mn-25-tara, mn-25-temo.
```

The text is the same for every format. Topics are listed **by role**, taken from the
catalog and never guessed from the wording:

- `target` topics go under *Grammar targets to practise*.
- `supporting` topics (for example もし) go under *Supporting words (use them
  naturally inside complete sentences; never make them a stand-alone drill)*.
- `usage_rule` topics go under *Usage rules (show them in natural complete
  sentences; do not drill them as isolated items)*.
- If you tick only a supporting word or a usage rule, the request says that no
  stand-alone target is selected and asks for natural sentences built around it,
  instead of forcing it into an artificial drill.
- Your own typed focus is added as *Other focus I typed myself*.
- The topic ids are a plain reference line. **Practice current lesson** adds no
  request field (Mixed Review does: see [MIXED_REVIEW.md](MIXED_REVIEW.md)).

### Rules the card follows

- **Changing the lesson drops the old topics.** The old lesson's ticks no longer fit,
  so they are not selected and not saved (and are not moved to review: moving on is
  not review). Retyping the old number brings the ticks back until you save. Typed
  text that still holds the old lesson's text is cleared, and the server refuses a
  save that changes the lesson but sends the same typed text back unchanged.
- **No selection, no shortcut.** With nothing ticked and no typed focus the position
  is saved, Practice is disabled and the card says to pick a topic.
- **Your edits win.** Pressing Practice again does not repeat the text. If the box
  still holds exactly the text the shortcut prepared, it is refreshed (for example
  after you changed the topics) and your chosen format stays. If you changed the
  text in any way, it is left alone and the card says so. Clear the box to prepare
  again.
- **Reuse mode and generation.** While you are reusing a saved episode's inputs the
  shortcut refuses (press **New** first), and it does nothing during a generation.
- **Nothing is injected.** Requests you write yourself, or with Auto, are sent
  exactly as before. Study Context is only used when you press Practice current
  lesson.

## Where it is stored

`runtime/study-context.json`, which is git-ignored. Override the path with the
`STUDY_CONTEXT_PATH` environment variable. The file is written atomically
(temporary file, then rename) and holds only:

```json
{
  "schemaVersion": 2,
  "course": "minna_no_nihongo_2nd",
  "currentLesson": 25,
  "currentLessonStatus": "studying",
  "currentFocusTopicIds": ["mn-25-tara", "mn-25-temo"],
  "reviewTopicIds": ["mn-24-kuremasu"],
  "legacyFocusText": [],
  "languageForCues": "ru",
  "updatedAt": "2026-11-19T10:00:00.000Z"
}
```

The app validates it strictly: lesson 1-50; every id must exist in the catalog;
`currentFocusTopicIds` (at most 12) must all belong to the **current lesson**;
`reviewTopicIds` (at most 60) must all belong to **earlier** lessons;
`legacyFocusText` is at most 8 items of 60 characters; no unknown fields. Ids are
stored in catalog order without duplicates. A file that fails validation is
**reported, not replaced** by the default. The card says the file is unreadable but
keeps **Edit** available: pick the lesson and topics and press Save, and the bad
file is kept as `runtime/study-context.corrupt.json` before the new one is written.
Saves are serialized, so a double-click cannot corrupt the file.

**First launch.** With no file the card shows the starting default (lesson 25,
～たら and ～ても) labelled *not saved yet*. It is only a default: press **Edit** and
**Save** to confirm or change it. Nothing is written until you save. There is no
sync, account or cloud copy.

### Migration from Study Context v1

Study Context v1 stored `encounteredThrough` and a free-text `currentGrammarFocus`.
A saved v1 file is upgraded **in memory when it is read**:

- `currentLesson` and `updatedAt` are kept.
- `encounteredThrough` is dropped (exposure is derived from the lesson).
- Each free-text focus item becomes a topic id **only** when it exactly equals the
  Japanese label or an alias of exactly one topic of the **same lesson** (ignoring
  tilde and width variants such as `〜`, `～`, `~`). Everything else, including near
  matches such as `～たら conditional`, an ambiguous label, or text typed for another
  lesson, is kept unchanged in `legacyFocusText`, which you can still edit.
- The v1 file on disk is **not touched** by reading. The card tells you it was
  upgraded. The first **Save** writes the v2 file and first copies the original to
  `runtime/study-context.v1.backup.json` (once; an existing backup is never
  overwritten).
- A v1 file with unknown fields or an invalid lesson is reported as unreadable, like
  any corrupt file, and is not guessed at.

Saved episodes and their Reuse-inputs snapshots are not part of this file and are
never modified.

## API

| Request | Result |
| --- | --- |
| `GET /api/minna-catalog` | `{ status: "ok", catalog }`. The read-only catalog. No write verb exists. |
| `GET /api/study-context` | `{ status: "ok", studyContext, isSeed, migratedFromV1, updatedAt }`. `422 STUDY_CONTEXT_CORRUPT` for an invalid file. |
| `PUT /api/study-context` | Body: `currentLesson`, `currentFocusTopicIds`, `reviewTopicIds` (required) and `legacyFocusText` (optional); `course`, `currentLessonStatus`, `languageForCues` are optional and fixed. `400 STUDY_CONTEXT_INVALID` (with `field`), `400 STUDY_CONTEXT_FOCUS_UNCHANGED_FOR_NEW_LESSON`, `413` for a body over 16 KB. |

The routes never touch the library and never start a generation.

## How the scope reaches planning and generation

For **Practice current lesson** no field reaches planning or generation: the scope is visible text in the existing `input.text`. The ticked catalog ids additionally travel as an optional `studySelection` request field that is **metadata only**: it is validated and saved with the episode so the library can find it by grammar, and it never reaches the planner or generators. See [REAL_LIBRARY_METADATA.md](REAL_LIBRARY_METADATA.md).

1. The planner prompt has a generic **LEARNER SCOPE** rule: when a request states
   the course, lesson or level the learner is studying, copy it faithfully into
   `generationConstraints` (and `learnerScope` where the brief has it), never
   replace it with a default level, treat it as a limit and not as supplied source
   material.
2. In Progressive Sentence Drill and Guided Grammar Lesson briefs `learnerScope` is
   an **optional** field (a non-empty string, at most 600 characters). The planner
   sets it only when the learner stated a scope; it is never guessed, converted or
   restated as another level, textbook series or CEFR grade.
3. The brief then reaches each format's generator:
   - **Active Production Drill and Dialogue** as the learner boundary text, with no
     level label (unchanged).
   - **Progressive Sentence Drill and Guided Grammar Lesson** as `learnerScope`
     (see below), plus the constraints as before.
4. All four are topic-inspired only, so a study request cannot become source-bound.

The catalog's topic roles reach the planner as the wording described above; the ids
are only a reference line. A planner or model that ignores the "supporting word,
not a stand-alone drill" wording is not stopped by the code (see Limitations).

### A stated scope replaces the default level

The generation settings default `learnerLevel` is `genki_16`. For Progressive and
Guided, a stated scope and that default would be two competing level statements, so
**a stated scope replaces the level** instead of sitting next to it:

- The planned generator input holds exactly one of `learnerLevel` (a known level) or
  `learnerScope`, never both; the contract rejects both and rejects neither for
  Progressive. A scope is bounded text and is never mapped onto a level.
- The service no longer falls back to the settings level when a scope is present.
- **Progressive:** the generation prompt says `learnerScope (stated by the learner;
  authoritative, no other level applies)`, and the linguistic reviewer judges
  `learnerLevelAppropriate` as "stays within the stated learner scope" and is told
  that no other level applies and none may be inferred. The saved episode records
  `Scope: ...` instead of `Level: genki_16` as its learner boundary.
- **Guided:** the scope is added to the learner boundary text that the grammar
  analyzer and both reviewers receive, and is stated directly in the lesson-content
  prompt, labelled as authoritative with no other level inferred; the level is not
  sent. Without a scope the content prompt is unchanged.
- **Without a stated scope nothing changes:** the settings level is sent exactly as
  before, and the learner-level setting is still validated.

No equivalence is assumed between Minna lesson 25, a Genki lesson or a CEFR level.

## Saved episodes

An episode keeps the exact input snapshot it was generated with. Editing the
context later changes nothing that is already saved, and **Reuse inputs** reopens
the saved text (for example "lesson 25") exactly as it was.

## Tests

| What | Where |
| --- | --- |
| Catalog schema, provenance, duplicates, stable ids, verified vs pending | `tests/generation/minna-catalog.test.js` |
| Store, validation, restart, atomic write, corrupt file, 25 to 26, v1 migration and backup, no invented grammar | `tests/generation/study-context-store.test.js` |
| HTTP contract (catalog and context); prepared request through the real mock pipeline; saved episode unchanged | `tests/generation/study-context-store.test.js` |
| Scope through the planner prompt, request contract (every lesson's largest request) and generator inputs | `tests/generation/study-context-planning.test.js` |
| A stated scope replaces the default level in Progressive and Guided; Active Production and Dialogue unchanged | `tests/generation/learner-scope-authority.test.js` |
| Request text by topic role, search, form-update rules | `learning-app/tests/study-context.test.js` |
| The real page in jsdom against the real server: picker, several topics, review ticks, later-lesson safety, lesson change, empty selection, migration, corrupt file, nothing generated before Generate | `learning-app/tests/study-context.ui.test.js` |

These are offline. They prove the plumbing, not that a real planner or model obeys
the scope or the topic roles.

## Limitations

- **What still depends on the real AI model.** The code guarantees that the stated
  scope reaches the planner, the brief contract, the generator input and the
  prompts, and that no default level is sent next to it. It cannot guarantee that:
  (a) the planner sets `learnerScope` (if it leaves it out, Progressive and Guided
  fall back to the default level, though the scope is still in the constraints);
  (b) the planner copies the scope faithfully; (c) the generation model keeps the
  Japanese at or below lesson 25 and treats supporting words and usage rules as
  context; (d) the reviewer model judges "within the stated scope" correctly, since
  it has no lesson-by-lesson grammar list to check against. These are checked by
  reading and listening.
- Vocabulary Drill and Transformation Drill still take your text as a topic or
  exercise; Vocabulary Drill also still receives the settings level. The scope text
  is carried but those formats were not changed.
- One course (Minna no Nihongo, second edition), one current lesson, Russian cues.
- Review topics are used only by Mixed Review ([MIXED_REVIEW.md](MIXED_REVIEW.md)).
- Not in this slice: automatic lesson advancement, mastery or retention scores,
  spaced repetition, schedules, reminders, weak-point
  tracking, accounts, PDF or scan ingestion, speech recognition.

## Manual acceptance (offline, free)

Use mock modes, which cost nothing: `Copy-Item .env.example .env`, set
`EPISODE_PLANNER_MODE=mock`, `GENERATION_MODE=mock`, `SPEECH_MODE=mock`, then
`npm run dev` and open <http://localhost:3000>.

1. Click **New**. The Study Context card shows lesson 25, ～たら, ～ても and the note
   *not saved yet*. The request box is empty and the format is Auto.
2. Click **Practice current lesson**. The box holds the request above, the format
   is **Active Production Drill**, the length **Normal**, and no generation has
   started (the progress panel is not shown).
3. Click **Practice current lesson** again. The text does not repeat. Add a line to
   the text and click again: your text is kept.
4. Switch the format to **Dialogue Practice**. The text is unchanged.
5. Click **Edit**. Lesson 25 is open with four topics; ～たら and ～ても are ticked.
   Also tick **もし** (a *supporting word*) and press **Save**. Clear the request
   box and click **Practice current lesson**: the request now has a *Supporting
   words* line for もし that says it is never a stand-alone drill.
6. **Edit**, untick everything and **Save**: the card says no topics are selected
   and Practice is disabled with an explanation.
7. **Edit**, type `たら` in the search box, tick a topic of an earlier lesson, then
   clear the search and **Save**. The card shows `Review: 1 topic`, and the
   prepared request does not mention it.
8. **Edit**, tick *Show later lessons*: lesson 26 and later are listed but their
   boxes are disabled.
9. **Edit**, set the lesson to 26. Lesson 26 opens, no lesson 25 topic stays ticked,
   and the card says earlier lessons are not marked completed or mastered. **Save**,
   tick a topic of lesson 26, **Save**, clear the request box and click **Practice
   current lesson**: the request says lesson 26 and only that topic.
10. Stop the server and start it again: the context is still lesson 26.
11. Set the lesson back to 25 with ～たら, ～ても and Save, click **Practice current
    lesson**, then **Generate Episode**. A mock Active Production Drill appears
    with ten production prompts, each a Russian cue followed by a silent pause
    before the Japanese. (Mock content is a fixed set of sentences, not your
    request.)
12. Open the saved episode and press **Reuse inputs**: the box holds the lesson 25
    request, even if the context has changed since.

To test the **v1 migration**, stop the server and put a v1 file at
`runtime/study-context.json` before starting it, for example:

```powershell
$v1 = '{"schemaVersion":1,"course":"minna_no_nihongo_2nd","currentLesson":25,"currentLessonStatus":"studying","encounteredThrough":24,"currentGrammarFocus":["～たら","my own note"],"languageForCues":"ru","updatedAt":"2026-11-18T09:30:00.000Z"}'
[IO.File]::WriteAllText("$PWD\runtime\study-context.json", $v1, (New-Object Text.UTF8Encoding $false))
```

On load the card shows ～たら, my own note and says it was upgraded; the file is
still v1. (Run the command from the repository root, in the same folder where you
run `npm run dev`, with the `runtime` folder present.) Press **Edit**, **Save**: the
file becomes v2 and the original is kept as
`runtime\study-context.v1.backup.json`.

## Optional real test (paid)

Only after the offline check, with real modes in `.env`
(`EPISODE_PLANNER_MODE=ai`, `GENERATION_MODE=real`, `SPEECH_MODE=real`) and the
status line at the bottom reading `AI planner · Real generation · Azure speech`:
repeat steps 2 and 11 with lesson 25 and ～たら, ～ても, leave Active Production
Drill and Normal selected, and press **Generate Episode**. Optionally set
`$env:ACTIVE_PRODUCTION_TRACE = '1'` before `npm run dev` to inspect the attempts
with `npm run trace:active`.

Check by ear and by reading: 10 items; every Russian cue is followed by a silent
window before any Japanese; the Japanese uses nothing beyond lesson 25; some items
use the focus and some use ordinary earlier grammar; nothing is presented as taken
from the textbook.
