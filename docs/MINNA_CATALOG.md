# Minna no Nihongo grammar catalog

Added for [issue #26](https://github.com/fgolos/japanese-shadowing-generator/issues/26).

A **read-only, versioned list of the grammar topics the textbook introduces in each
lesson (1-50)**, used by the topic picker in the Study Context card
([STUDY_CONTEXT.md](STUDY_CONTEXT.md)). It records what the book *lists* for a lesson. It
is not mastery, a level estimate, or a guarantee about vocabulary.

- Data: [`server/data/minna-catalog.json`](../server/data/minna-catalog.json)
  (single source of truth).
- Loader and validator: [`server/minnaCatalog.js`](../server/minnaCatalog.js).
- Served to the page by `GET /api/minna-catalog`. There is no write route.
- The learner's own choices (ticks) live separately in the Study Context and only
  reference topic ids.

## What is verified, honestly

| | Count |
| --- | --- |
| Lessons | 50 of 50 have a transcribed topic list (`status: "verified"`), 0 pending |
| Topics | 252 (197 `target`, 34 `supporting`, 21 `usage_rule`) |
| Topics checked against the **grammar page** itself | 4 (all of lesson 25: `verification: "grammar_page"`, PDF pages 181-182) |
| Topics checked against the book's **printed contents list** only | 248 (`verification: "contents_listing"`) |
| Reviewed by the owner | **No** (`transcription.reviewedByOwner: false`) |

So "verified" means: *the topic list of this lesson was read, page by page, from the
"Grammar" list in the table of contents of the textbook's Russian notes, and every
numbered book item is accounted for.* It does **not** mean the explanation pages
were read for each topic, and it is not a claim that a human has proof-read every
label. For lessons 1-24 and 26-50 the page that explains each topic has **not** been
checked; only lesson 25 was verified against its grammar pages (as the issue
specifies). Please skim the labels of the lessons you care about and report
mistakes; fixing one is a one-line JSON edit.

## Sources

Two volumes of the Russian *Translation & Grammar Notes*
(*Перевод и грамматический комментарий для лиц, говорящих по-русски*), which list
each lesson's grammar under "IV. Грамматика" and in the table of contents
("СОДЕРЖАНИЕ"):

| Source id | Lessons | Notes |
| --- | --- | --- |
| `mnn1-notes-ru-2014` | 1-25 | Elementary I, notes volume (2014). Lesson 25's grammar is PDF pages 181-182 (printed 158-159); the lesson starts on printed page 154. |
| `mnn2-notes-ru-2017` | 26-50 | Elementary II, notes volume (2017). Has its own pagination (lesson 26 starts on printed page 8). |

The book also has two Russian sections after lesson 25 (*I. Тема и подлежащее*, p. 160
and *II. Придаточное предложение*, p. 163) that explain topics across lessons. They
are not lessons and are not modelled.

**The scans are private and are not in this repository, in the workspace, or in any
API response.** The PDFs are image-only (no text layer), so the lists were read
visually from rendered pages. Nothing in the catalog is copied from an explanation or
an example sentence.

## Schema

```jsonc
{
  "schemaVersion": 1,
  "course": "minna_no_nihongo_2nd",
  "catalogVersion": "2026-11-19",
  "description": "...",
  "transcription": { "method": "...", "reviewedByOwner": false, "kindIsEditorial": true, "labelsAreOriginalParaphrases": true },
  "sources": [ { "id": "mnn1-notes-ru-2014", "title": "...", "lessonRange": [1, 25] } ],
  "lessons": [
    {
      "lessonNumber": 25,                       // 1..50, in order, each exactly once
      "status": "verified",                     // or "pending" (no source, no topics)
      "source": {
        "sourceId": "mnn1-notes-ru-2014",
        "contentsPdfPage": 23,                  // PDF page of the contents list that was read
        "lessonStartPrintedPage": 154           // the book's own page number where the lesson starts
      },
      "topics": [
        {
          "id": "mn-25-tara",                   // mn-<lesson>-<slug>; stable, never reused
          "ja": "～たら",                       // optional; only when the heading has Japanese text
          "ru": "Условие и последовательность с 〜たら",   // short label
          "kind": "target",                     // target | supporting | usage_rule
          "tocItems": [1, 2],                   // the book's own item numbers this topic covers
          "verification": "grammar_page",       // or "contents_listing"
          "grammarPdfPage": 181,                // required for, and only for, grammar_page
          "hint": "...",                        // optional, short
          "relatedTopicIds": ["mn-25-tara"],    // optional, same lesson only
          "aliases": ["～たら", "たら"]         // optional exact spellings, used by the v1 migration
        }
      ]
    }
  ]
}
```

Validation (`validateMinnaCatalog`, run when the server loads the file and by
`tests/generation/minna-catalog.test.js`):

- Lessons 1-50 exactly once, in order; a known `course` and `schemaVersion`.
- Topic ids unique, shaped `mn-<lesson>-<slug>` with the lesson number matching.
- Each verified lesson has a registered source that covers the lesson, increasing
  start pages within a source, and 1-12 topics.
- Every numbered book item of a verified lesson is accounted for exactly once
  (`tocItems` run 1..n with no gap and no item claimed twice). A skipped heading
  fails the load.
- `kind` is one of the three values; `ja`, if present, contains Japanese text
  (a Russian-only heading has no `ja`); labels and hints are bounded.
- `grammar_page` needs `grammarPdfPage`; nothing else may have one.
- A **pending** lesson must have no source and no topics, so an unverified lesson can
  never show an invented topic.
- Unknown fields are rejected anywhere. A bad file stops the server from starting,
  with every problem listed, instead of serving a partial curriculum.

## Editorial rules

- **Headings, not explanations.** `ja` is the heading as printed (with the book's
  СУЩ and ГЛАГ written as N and V). `ru` is a short label, a paraphrase of the
  heading, not copied text. No textbook explanation or example is stored.
- **`kind` is an editorial classification, not stated by the book.** Numbered
  patterns are `target`. Fillers, question words and adverbs (for example `ね`,
  `いつ`, `もし`) are `supporting`. Overview or rule headings (for example subject
  marking in subordinate clauses) are `usage_rule`. This is a judgement for choosing
  sensible exercises; correct it if you disagree. The picker shows the kind and the
  request text relies on it, never on guessing from the wording.
- **Supporting words and usage rules are not forced into stand-alone drills.** The
  prepared request says so (see STUDY_CONTEXT.md).
- **Where the heading is short or ambiguous**, the label is neutral. For example
  `mn-6-ka` (`～か`) and `mn-10-asia-store` are listed as the contents list shows
  them and are marked as supporting.
- **Several book items, one topic** is allowed: lesson 25's items 1 and 2 are both
  `～たら`, so `mn-25-tara` has `tocItems: [1, 2]`.
- **Ids are stable.** Add topics and lessons; do not rename or reuse an id, because
  Study Context files and the future Mixed Review refer to them.

## Adding or correcting a lesson

1. Open the source page (the contents list and, if you can, the grammar pages) in
   your private copy of the book.
2. Edit `server/data/minna-catalog.json`: keep the lesson's `source` pages, list every
   numbered grammar item once in `tocItems`, give each a short `ru` label (and `ja`
   when the heading has Japanese), choose `kind`, and use `contents_listing` unless
   you read that topic's grammar page, in which case use `grammar_page` and add
   `grammarPdfPage`.
3. To leave a lesson unverified, use `{ "lessonNumber": N, "status": "pending", "topics": [] }`.
   The picker then shows *not yet verified* and lists nothing.
4. Run `npm test`. The validator names any problem.

## Known gaps

- Per-topic grammar-page numbers are only recorded for lesson 25.
- The owner has not reviewed the transcription yet.
- The Main Textbook indexes were not used to cross-check the notes volumes.
- The two cross-lesson sections after lesson 25 are not modelled.
- Vocabulary is out of scope: the catalog lists grammar only.
