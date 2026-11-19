# Study Context v1

Added for [issue #23](https://github.com/fgolos/japanese-shadowing-generator/issues/23).

The app remembers **where you are in your Minna no Nihongo course** and prepares a
useful episode request from it, so you do not retype the lesson number, the grammar
focus and the learner limits after every class. It does this with the **existing**
Generate Episode form, the existing `POST /api/generate-episode` route and the
existing formats. There is no new generator, no new audio player and no automatic
generation.

## Learning context is not lesson content

Study Context is **your own report** of your course position. It is not textbook
content and it is not verified:

- The app has no grammar catalogue. A lesson number never fills in a grammar
  focus; you type the focus yourself.
- It cannot read your scans, PDFs or any private Minna materials, and it never
  quotes or invents textbook excerpts or exercises.
- *Encountered* means "met in class". Nothing in the context says completed,
  mastered or retained, and nothing advances on its own.
- A prepared request is a **topic-inspired** brief. It is never treated as
  source-bound, and generated examples are never labelled as coming from the book.

## What you see

On the **Generate Episode** page there is a compact card:

```text
Minna no Nihongo · Lesson 25 (studying) · ～たら / ～ても     [Practice current lesson] [Edit]
```

- **Edit** opens three fields: current lesson (1-50), lessons encountered (1 up to
  a number below the current lesson) and the grammar focus. **Save** stores them.
- **Practice current lesson** fills the visible request box and selects
  **Active Production Drill** at **Normal** length when the form is empty. You can
  edit the text, switch to any other format (Auto, Transformation, Progressive,
  Dialogue, Vocabulary, Guided Grammar Lesson) and change the length. Nothing is
  generated until you press **Generate Episode**.

The prepared request looks like this (the focus is whatever you saved):

```text
Practice my current Minna no Nihongo lesson (2nd edition): lesson 25.
Grammar focus: ～たら, ～ても.
My course position (my own report, not a textbook excerpt): lessons 1–24 encountered, not necessarily mastered; currently studying lesson 25.
Scope: use grammar and vocabulary from lessons up to 25 only, and do not use structures from later lessons. Outside the focus, prefer grammar I already know from the earlier lessons.
Use natural, everyday spoken Japanese, and Russian for meanings, cues and explanations wherever the format supports it.
Goal: speak and understand the focus grammar fluently in everyday situations.
```

The text is the same for every format, so switching format never changes it.

### Rules the card follows

- **Changing the lesson clears the focus.** Typing a new lesson number empties the
  focus box and asks you to enter that lesson's focus. The server also refuses a
  save that changes the lesson but sends the previous focus back unchanged. (If you
  really want the same focus, save the lesson with an empty focus first, then
  enter it.) The "encountered" number is never changed for you. If it is not below the
  current lesson when you press Save (for example after moving to an earlier
  lesson), Save says so and you correct it.
- **No focus, no shortcut.** With an empty focus the position is saved but the
  Practice button is disabled and the card asks for a focus.
- **Your edits win.** Pressing Practice again does not repeat the text. If the box
  still holds exactly the text the shortcut prepared, it is refreshed (for example
  after you changed the lesson) and your chosen format stays. If you changed the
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
  "schemaVersion": 1,
  "course": "minna_no_nihongo_2nd",
  "currentLesson": 25,
  "currentLessonStatus": "studying",
  "encounteredThrough": 24,
  "currentGrammarFocus": ["～たら", "～ても"],
  "languageForCues": "ru",
  "updatedAt": "2026-11-19T10:00:00.000Z"
}
```

You can edit the file by hand, but the app validates it strictly (lesson 1-50,
`encounteredThrough` below the current lesson, at most 8 focus items of 60
characters, no unknown fields). A file that fails validation is **reported, not
replaced** by the default. The card says the file is unreadable but keeps **Edit**
available: fill in the fields and press Save, and the bad file is kept as
`runtime/study-context.corrupt.json` before the new one is written. Saves are
serialized, so a double-click cannot corrupt the file.

**First launch.** With no file the card shows the starting default (lesson 25,
lessons 1-24 encountered, focus ～たら / ～ても) labelled *not saved yet*. It is only
a default: press **Edit** and **Save** to confirm or change it. Nothing is written
until you save. There is no sync, account or cloud copy.

## API

| Request | Result |
| --- | --- |
| `GET /api/study-context` | `{ status: "ok", studyContext, isSeed, updatedAt }`. `422 STUDY_CONTEXT_CORRUPT` for an invalid file. |
| `PUT /api/study-context` | Body: `currentLesson`, `encounteredThrough`, `currentGrammarFocus` (all required; `course`, `currentLessonStatus`, `languageForCues` optional and fixed). `400 STUDY_CONTEXT_INVALID` (with `field`), `400 STUDY_CONTEXT_FOCUS_UNCHANGED_FOR_NEW_LESSON`, `413` for a body over 16 KB. |

The routes never touch the library and never start a generation.

## How the scope reaches planning and generation

No request field was added: the scope is visible text in the existing `input.text`.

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
| Store, validation, restart, atomic write, corrupt file, 25 to 26, no invented grammar | `tests/generation/study-context-store.test.js` |
| HTTP contract; prepared request through the real mock pipeline; saved episode unchanged | `tests/generation/study-context-store.test.js` |
| Scope through the planner prompt, request contract and generator inputs | `tests/generation/study-context-planning.test.js` |
| A stated scope replaces the default level in Progressive and Guided: brief and planned-input contracts, prompts, review, the prompts the real service sends, the saved episode boundary; Active Production and Dialogue unchanged | `tests/generation/learner-scope-authority.test.js` |
| Request text and form-update rules | `prototype/tests/study-context.test.js` |
| The real page in jsdom against the real server: edit, preview, format switch, no duplicates, nothing generated before Generate | `prototype/tests/study-context.ui.test.js` |

These are offline. They prove the plumbing, not that a real planner or model obeys
the scope.

## Limitations

- **What still depends on the real AI model.** The code guarantees that the stated
  scope reaches the planner, the brief contract, the generator input and the
  prompts, and that no default level is sent next to it. It cannot guarantee that:
  (a) the planner sets `learnerScope` (if it leaves it out, Progressive and Guided
  fall back to the default level, though the scope is still in the constraints);
  (b) the planner copies the scope faithfully; (c) the generation model keeps the
  Japanese at or below lesson 25; (d) the reviewer model judges "within the stated
  scope" correctly, since it has no lesson-by-lesson grammar list to check
  against. These are checked by reading and listening.
- Vocabulary Drill and Transformation Drill still take your text as a topic or
  exercise; Vocabulary Drill also still receives the settings level. The scope text
  is carried but those formats were not changed.
- One course (Minna no Nihongo, second edition), one current lesson, Russian cues.
- Not in this slice: automatic lesson advancement, mastery or retention scores,
  spaced repetition, schedules, reminders, mixed review of earlier lessons,
  weak-point tracking, accounts, PDF or scan ingestion, speech recognition.

## Manual acceptance (offline, free)

Use mock modes, which cost nothing: `Copy-Item .env.example .env`, set
`EPISODE_PLANNER_MODE=mock`, `GENERATION_MODE=mock`, `SPEECH_MODE=mock`, then
`npm run dev` and open <http://localhost:3000>.

1. Click **New**. The Study Context card shows lesson 25, ～たら / ～ても and the note
   *not saved yet*. The request box is empty and the format is Auto.
2. Click **Practice current lesson**. The box holds the request above, the format
   is **Active Production Drill**, the length **Normal**, and no generation has
   started (the progress panel is not shown).
3. Click **Practice current lesson** again. The text does not repeat. Add a line to
   the text and click again: your text is kept.
4. Switch the format to **Dialogue Practice**. The text is unchanged.
5. Click **Edit**, set the lesson to 26. The focus box empties and the card says
   earlier lessons are not marked completed or mastered. Press **Save**: the card
   reads `Lesson 26 (studying) · no grammar focus set` and Practice is disabled.
6. Edit again, enter a focus, **Save**, clear the request box, click **Practice
   current lesson**: the request now says lesson 26 and your new focus only.
7. Stop the server and start it again: the context is still lesson 26.
8. Set the lesson back to 25 with the focus ～たら, ～ても and Save.
9. Click **Practice current lesson**, then **Generate Episode**. A mock Active
   Production Drill appears with ten production prompts, each a Russian cue followed
   by a silent pause before the Japanese. (Mock content is a fixed set of sentences,
   not your request.)
10. Open the saved episode and press **Reuse inputs**: the box holds the lesson 25
    request, even if the context has changed since.

## Optional real test (paid)

Only after the offline check, with real modes in `.env`
(`EPISODE_PLANNER_MODE=ai`, `GENERATION_MODE=real`, `SPEECH_MODE=real`) and the
status line at the bottom reading `AI planner · Real generation · Azure speech`:
repeat steps 2 and 9 with lesson 25 and ～たら / ～ても, leave Active Production Drill
and Normal selected, and press **Generate Episode**. Optionally set
`$env:ACTIVE_PRODUCTION_TRACE = '1'` before `npm run dev` to inspect the attempts
with `npm run trace:active`.

Check by ear and by reading: 10 items; every Russian cue is followed by a silent
window before any Japanese; the Japanese uses nothing beyond lesson 25; some items
use the focus and some use ordinary earlier grammar; nothing is presented as taken
from the textbook.
