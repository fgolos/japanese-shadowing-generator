# Real library metadata (library v1)

Issue #32. The local library now records, for each new episode, **which Minna lesson and
which catalog grammar topics the learner explicitly requested**, so the new UX can find
existing episodes by grammar instead of guessing. Nothing is migrated: old episodes can be
discarded with an explicit reset (see "Clean reset").

Scope of this step: the data model, the request boundary, a lean listing/search API and the
reset command. The production page, the four audio formats and Study Context are unchanged.
No cloud, Supabase, Vercel or mobile generation.

## The rule that keeps the data honest

Tags come **only** from structured request fields chosen in the UI (`studySelection` or
`mixedReview`). They are never derived from the request text, the title, the generated
Japanese or anything a model says. The record says what was **requested**, not what was
proven to be in the audio (`coverage.verified` is always `false`).

## How the selection travels

1. **Study Context picker.** The learner ticks topics for the current lesson in the card.
2. **Practice current lesson** prepares the usual editable request text **and** a typed
   selection `{ lessonNumber, topicIds }`. A visible notice under the form lists the tags
   (in Russian: "Занятие будет сохранено с выбранными темами: урок 25 - ～たら, ～ても"). Editing the
   text does **not** change the tags; the **Не сохранять темы** button drops them. Without a ticked grammar
   target nothing is tagged and the card says so. **Mixed Review** sends `mixedReview`
   instead and no `studySelection`.
3. **`POST /api/generate-episode`** accepts the optional `studySelection` (any format). It is
   validated against `server/data/minna-catalog.json`: lesson 1-50, at least one and at most
   12 unique ids, every id must belong to the stated lesson, at least one `target` (a
   selection of only supporting words or usage rules is rejected). If `mixedReview` is also
   present, the selection must equal its current side exactly or the request is rejected
   with `EPISODE_INPUT_STUDY_SELECTION_INVALID`; `mixedReview` stays the single source.
   `studySelection` never reaches the planner or the generators.
4. **Save.** The server builds a `study` record from the validated fields and passes it with
   the episode to the library store. A request without an explicit selection (free text,
   Auto, Dialogue, an image) is saved **unclassified**: no `study` at all.
5. **Reuse inputs** restores the saved selection (and shows the notice), so a regenerated or
   "generate as new" episode keeps its tags unless the learner removes them.

## Schema

### `study` (index entry, and `study.json` inside each version package)

```json
{
  "schemaVersion": 1,
  "course": "minna_no_nihongo_2nd",
  "catalogVersion": "...",
  "intent": "current_lesson",
  "lessonNumber": 25,
  "currentTopicIds": ["mn-25-tara", "mn-25-temo"],
  "reviewTopicIds": [],
  "coverage": { "basis": "requested", "verified": false }
}
```

- `intent`: `current_lesson` or `mixed_review`. For `mixed_review`, `reviewTopicIds` lists the
  earlier topics and `coverage.note` is `mixed_review_samples_review_topics`: a normal
  episode has 4 current and 6 review slots, so with many selected review topics some may not
  appear. The record does not claim they all did.
- Topic kinds (`target` / `supporting` / `usage_rule`) are **not** stored; they are read from
  the catalog at match time, so the catalog stays the single source of truth.
- The record is stored per version: regenerating replaces the tags with the new version's
  (a version without a selection has none), and "restore previous version" brings the old
  tags back with the old audio. Identity, creation date, favourite and custom name persist.
- The saved source-input manifest also keeps `studySelection` for Reuse inputs.
- A damaged `study` in the index reads as unclassified; it never breaks listing.

### Lean library record (`GET /api/library/episodes`)

Built from the index entry only: no MP3, script or generation result is read.

| Field | Meaning |
| --- | --- |
| `id`, `title`, `createdAt`, `savedAt` | identity and display |
| `audioKind`, `studyReady` | `real_speech` / `true` only when the recorded speech mode is real and generation was not mock; `test_audio` for mock tones; `none` without audio. Filter with `ready=true` |
| `playable`, `storage` | `true` / `audio` only for a real audio package. A text-only scaffold is `false` / `text_only` |
| `format`, `goal` | the format actually used (`canonicalEpisodeType`) and its goal: `speak` (Active Production), `grammar` (Guided Grammar), `shadow` (Progressive), `dialogue`. `null` for other formats |
| `intent` | `current_lesson`, `mixed_review` (from the structured request), else `dialogue` (only when the real format is Dialogue Practice) or `custom` |
| `lessonNumber`, `currentTopicIds`, `reviewTopicIds`, `requestedTopicIds` | the requested tags (empty / `null` when unclassified) |
| `coverage` | `{basis: "requested", verified: false}` or `{basis: "none"}` |
| `durationSec`, `isFavorite`, `playCount`, `generationMode`, `speechMode` | listener facts |

## Matching

`GET /api/library/episodes` (read-only, never starts a generation):

| Query | Meaning |
| --- | --- |
| `topics=id,id` | ordinary practice search |
| `current=id,id&review=id,id` | a real Mixed Review search (validated like a Mixed Review request) |
| `q=text` | title / format text (works for untagged episodes) |
| `goal=speak\|grammar\|shadow\|dialogue`, `playable=true` | filters |

Unknown ids, duplicates, a bad goal, or `topics` together with `current`/`review` return `400`.
Without `topics`/`current` it returns `{ episodes: [...] }`. With them it returns
`{ exact: [...], partial: [...], selectedTargetIds, needs }`, each entry
`{ episode, coveredTopicIds, missingTopicIds, extraTargetIds }`.

The rules are the ones the accepted UX prototype defined. They live in one shared,
environment-neutral module, `learning-app/scripts/topic-matching.js` (pure functions: no DOM,
storage or server code), which both the server's library search and the UX preview load.
The demo-only `learning-app/ux-preview/logic.js` just uses it too; the server never imports it:

- Only grammar `target` topics count. Supporting words and usage rules never make an episode
  match; choosing only those returns `needs: "target"`.
- **Exact**: the episode's requested topics cover every chosen target (extra targets are
  reported in `extraTargetIds`). **Partial**: it covers some but not all
  (`missingTopicIds` says which). Nothing else is shown.
- Ordinary search: exact matches ordered by fewest unrelated extra targets, then newest. A
  Mixed Review episode goes first **only** for a real Mixed Review search.
- Untagged and dialogue episodes never match a grammar search.

Example: an episode requested for ～たら only is a **partial** match for a search of ～たら +
～ても. An episode requested for ～たら + ～ても is an **exact** match for ～たら alone (with ～ても
reported as extra) and for both together.

UX wording: say "совпадение по выбранным темам при создании". The tags do not prove every
construction was heard.

## Clean reset of the old library

`npm run library:reset` is a **dry run by default**. It prints what it would delete and
changes nothing. Nothing else (server start, dev, tests, generation) ever runs it.

```powershell
# 1. Stop the app server (Ctrl+C in its window) so no file is in use.

# 2. Dry run: lists the index and every episode folder with file counts and sizes.
npm run library:reset

# 3. If the list is what you expect, delete it for real.
npm run library:reset -- --confirm
```

Scope, enforced in `server/generation/libraryReset.js`:

- Only `<repo>\runtime\library`, and only the index (`index.json`, `index.json.tmp`),
  UUID-named episode folders and leftover `.tmp-<uuid>` staging folders.
- Anything else inside the folder is listed as `keep` and left alone. Study Context
  (`runtime\study-context.json`), the Minna catalog, `.env`, settings, traces and artifacts
  are outside the scope and never read or written.
- A link or junction (as the folder or as an entry) is refused or skipped, never followed.
- Safe to repeat. After a reset the library is empty; no sample episodes are created.

## Manual acceptance (Windows PowerShell)

```powershell
$env:EPISODE_PLANNER_MODE = 'mock'; $env:GENERATION_MODE = 'mock'; $env:SPEECH_MODE = 'mock'
npm run dev
```

1. Open http://localhost:3000/. In the Study Context card press **Edit**, tick ～たら and ～ても for
   lesson 25, **Save**.
2. Press **Practice current lesson**. A notice "Занятие будет сохранено с выбранными темами ..." appears under the form. Press
   **Generate Episode** (mock mode, no paid calls).
3. In another PowerShell window:

```powershell
$r = Invoke-RestMethod 'http://localhost:3000/api/library/episodes?topics=mn-25-tara,mn-25-temo'
$r.exact.episode | Format-List title, intent, lessonNumber, requestedTopicIds, coverage, playable, durationSec
# Only one topic chosen still matches (the extra topic is reported):
(Invoke-RestMethod 'http://localhost:3000/api/library/episodes?topics=mn-25-tara').exact.extraTargetIds
# An unrelated topic does not match:
(Invoke-RestMethod 'http://localhost:3000/api/library/episodes?topics=mn-24-kuremasu').exact.Count
```

4. Press **Не сохранять темы** before another Generate: that episode is saved untagged and
   does not appear in the grammar searches above, but is listed by
   `Invoke-RestMethod 'http://localhost:3000/api/library/episodes'`.
5. For a Mixed Review, tick an earlier target (for example ～とき) as review in the card, press
   **Mixed Review** then Generate, and search with
   `...episodes?current=mn-25-tara,mn-25-temo&review=mn-23-toki-tense`.

## Next PR boundary

Not in this step: replacing the production page with the new UX, the new player/queue,
cross-device state, accounts, Supabase, Vercel, a PWA, mobile generation (Issue #30) and any
automatic publication. When cloud listening arrives, only owner-approved episodes should be
published from these lean records, never every draft.
