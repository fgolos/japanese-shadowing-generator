# Mixed Review

> **Labels since issue #36.** The page described here is now at `/create` and its labels are Russian.
> Mapping used in this document: Generate Episode = «Создать занятие», Practice current lesson =
> «Практика текущего урока», Mixed Review = «Смешанное повторение», Edit = «Изменить», Save =
> «Сохранить», Cancel = «Отмена», Study Context card = «Моё обучение». Behaviour is unchanged; see
> [RUSSIAN_CREATION_UX.md](RUSSIAN_CREATION_UX.md).

Added for [issue #25](https://github.com/fgolos/japanese-shadowing-generator/issues/25),
on top of the Minna catalog and topic picker ([MINNA_CATALOG.md](MINNA_CATALOG.md),
[STUDY_CONTEXT.md](STUDY_CONTEXT.md)).

A Mixed Review is an **Active Production Drill** (see
[ACTIVE_PRODUCTION_DRILL.md](ACTIVE_PRODUCTION_DRILL.md)) whose ten exercises are
drawn from **two groups of grammar topics you ticked**: the current lesson, and
earlier lessons. There is no new format, no new player and no new audio structure:
every item is still a Russian cue, a silent production window, one Japanese model,
and a repeat pause.

The goal is that you must **choose the right grammar from the meaning**, because the
cue never names it, and because the order does not tell you which lesson an item
belongs to.

## What you do

1. Open **Generate Episode** and press **Edit** on the Study Context card.
2. Tick the **grammar targets** of the current lesson (for example ～たら and ～ても)
   and, in earlier lessons, the **targets** you want to review (for example ～とき and
   ～と). **Save.**
3. Press **Mixed Review**. The button is disabled, with the reason written under it,
   until you have saved at least one standalone grammar **target** in the current
   lesson and at least one from an earlier lesson. Supporting words and usage rules
   do not count as targets. **Practice current lesson** keeps working on its own.
4. The request box is filled with a visible, editable request, the format is set to
   **Active Production Drill** and the length to **Normal** (when the form was empty).
   A notice above the request box lists exactly which topics will be sent, for example
   *Current lesson: ～たら, ～ても. Earlier lessons: ～とき [L23], ～と [L23], … A
   normal 10-item episode has 4 items on the current lesson and 6 on earlier topics.*
5. Edit the text if you like, then press **Generate Episode**. Nothing is generated
   before that.

The shortcut follows the same rules as Practice current lesson: it fills an empty
form, refreshes the text only while it is still exactly what the shortcut prepared,
and never overwrites text you edited. It refuses while a saved episode's inputs are
being reused or a generation is running. Pressing it twice does not repeat the text.
Pressing **Practice current lesson** afterwards replaces the Mixed Review text and
drops the intent.

The notice has **Remove Mixed Review**, and choosing any other practice format also
removes it, because a Mixed Review only exists as an Active Production Drill. A
request without the notice is an ordinary Active Production request.

## How the 4/6 distribution is enforced

A prompt that says "four and six" would be a request the model may ignore. The split
is instead decided and checked by code, at four layers:

1. **An explicit, validated intent, not text.** The request has one optional field,
   `mixedReview: { currentTopicIds: [...], reviewTopicIds: [...] }`, holding catalog
   topic ids and nothing else. It is validated against the catalog by
   `server/generation/mixedReviewPlan.js`: every id must exist; all current topics
   must belong to **one** lesson; every review topic must come from a lesson
   **before** it (so no later lesson's grammar can be requested); there must be at
   least one standalone `target` on each side; the lists are bounded (12 and 60).
   It is only accepted with an explicit `practiceFormat: "active_production_drill"`.
   The text of the request is never read to find topics: ids typed into the text
   change nothing. The intent travels unchanged through the request contract, the
   planner adapter, the planned-input contract, the executor and the service to the
   generator, and the browser shows it before you press Generate.
2. **A slot plan made by the generator, not by the model.** For `N` items the
   generator computes `current = round(0.4 × N)` and `review = N − current`: **4 / 6**
   for 10 items, 2 / 4 for a short episode (6 items), 6 / 8 for a long one (14).
   Each slot is assigned one **target topic**. With few topics every selected target
   is used and the number of uses differs by at most one. With **more review targets
   than review slots**, a random subset is sampled, each topic once, and the rest are
   reported as not sampled (so over several episodes every ticked topic is reached).
   The order of the groups is shuffled and re-drawn until it is *unpredictable*: no run
   of more than three of one group and no short pattern simply repeated, so neither
   strict alternation nor "all new grammar first" is possible. The plan is fixed for
   the whole request, so a repair can never change it.
3. **Structured attribution, checked.** The model must write one item per slot, in
   that order, and copy the `topicId` of the slot into the item. A missing or wrong
   `topicId` is a structural problem like a malformed item: it is repaired for that
   position only, it never reaches the reviewer, and after three attempts the run
   fails with `attempt_3_structural_item_5=topic_mismatch`.
4. **An independent linguistic review of the attribution.** The reviewer (a separate
   call) sees every item with its assigned target and must answer a new strict check,
   `targetAttributionCorrect`: the Japanese model really uses *that* construction,
   correctly and naturally, as the way to say the cue; unrelated easy grammar, a
   merely similar construction, or a forced sentence fails. Using the current
   lesson's grammar does not satisfy an earlier lesson's slot. All the ordinary
   checks (natural Japanese, within the learner scope, cue gives no form hint, no
   duplicates, ...) still apply. A rejected item is replaced alone by the existing
   targeted repair, which keeps that slot's topic. After acceptance the quota and the
   coverage of every sampled review topic are **recounted from the delivered
   attribution**; if anything is off the set is not delivered
   (`mixed_review_quota_expected=4/6_actual=5/5`).

A reviewer that is unavailable, or that returns no `targetAttributionCorrect` verdict,
fails closed exactly like the ordinary review. The attempt budget does not grow
(three provider generations, targeted or not), and no check was weakened.

The result is recorded in the episode diagnostics: `mixed_review_quota=4/6`,
`mixed_review_current_lesson=25` and one `mixed_review_item_N=current:mn-25-tara` /
`review:mn-23-toki-tense` line per item, plus the topics that were not sampled or are
context only. These are ids and codes only.

## Topic kinds

The kind of each topic comes from the catalog (`target`, `supporting`, `usage_rule`),
never from guessing at the wording.

- **`target`** topics are the only ones that get their own items.
- **`supporting`** words (for example もし) and **`usage_rule`** topics (for example
  subject marking in subordinate clauses) get **no slot** and are never counted. They
  are given to the generator as *context only*: they may appear naturally inside a
  complete sentence, but no item is written to be about one of them and no sentence
  is bent to include one. Forcing a filler word or a clause rule into its own
  exercise produces unnatural sentences.
- If you tick only supporting words or usage rules on one side, Mixed Review stays
  disabled and says so, instead of producing a forced drill.

## Why textbook exposure is not mastery

The catalog records what the textbook **lists** for a lesson, mostly from the
contents headings ([MINNA_CATALOG.md](MINNA_CATALOG.md)). Ticking a topic means "I want
this in my practice", not "I have learned it", and the course position in the request
is described as "encountered, not necessarily mastered". Nothing here estimates
proficiency, tracks results, schedules reviews or picks weak points for you: the topics
are exactly the ones you ticked. The app also does not know the detail of any
construction beyond its catalog heading, so it never invents grammar explanations or
example sentences from the catalog.

## Saved episodes and Reuse inputs

A Mixed Review episode saves its topic ids with its inputs, so **Reuse inputs** restores
the text *and* the Mixed Review notice, and **Generate as new** / **Regenerate** send
the same intent again. Episodes saved before this feature, and ordinary Active
Production episodes, have no such field and behave exactly as before. If the saved ids
cannot be matched to the catalog, the notice says so and the text is reused as an
ordinary Active Production request. Study Context selections are not changed by any of
this, and saved episodes are never modified.

## Repeat pause

Issue #25 also asked for a longer repeat pause in Active Production. The repeat
window is now `2200 + 120 ms × characters`, clamped to 3–5 s (it was
`1200 + 120 ms × characters`, 2–4 s). The 5–10 s production window and the other
three formats are unchanged. Before/after values are in
[ACTIVE_PRODUCTION_DRILL.md](ACTIVE_PRODUCTION_DRILL.md#pauses).

## Limits you should know about

- **Grammar identification is done by a language model.** The code guarantees which
  topic each item is *assigned* and that the model *claimed* it, and recounts both.
  Whether the sentence really demonstrates that construction is judged by the
  reviewer model, which can be wrong in either direction. Read the episode, and use
  the trace (below) when something sounds off.
- The catalog gives a heading, not a specification. A heading such as `～と` or `～とき`
  is understood by the model from its own knowledge of Japanese.
- Most topics were verified against the book's contents list, not its explanation
  pages ([MINNA_CATALOG.md](MINNA_CATALOG.md)).
- With many review topics, ten items cannot cover all of them: a random subset is used
  each time.
- The text in the request box is for you and the planner. The authoritative intent is
  the topic list in the notice; editing the text does not change which topics are
  used, and the grammar you typed there cannot add a topic.
- Scope ("nothing after lesson 25") is stated in the prompts and judged by the
  reviewer; there is no per-lesson vocabulary or grammar list to check it against.
- Not included: spaced repetition, mastery scores, weak-point detection, scheduling,
  speech recognition, a new audio format.

## Diagnostics

Set the trace flag before starting the server, as for Active Production:

```powershell
$env:ACTIVE_PRODUCTION_TRACE = '1'
npm run dev
```

After a run, `npm run trace:active` prints the latest trace. For a Mixed Review it also
shows the lesson, the quota, the topic assigned to each position, what the model wrote
as `topicId`, and which items the reviewer rejected and why. The reviewer's wording is
recorded only in the local trace file; it never reaches a prompt or a public diagnostic.

## Testing offline (free)

Mock modes cost nothing and use no provider:

```powershell
Copy-Item .env.example .env        # if you have no .env yet
# in .env: EPISODE_PLANNER_MODE=mock, GENERATION_MODE=mock, SPEECH_MODE=mock
npm run dev
```

Open <http://localhost:3000>, choose **New**, then:

1. Press **Edit**, tick ～たら and ～ても in lesson 25, tick ～とき and ～と in lesson 23
   (open the lesson, or search for them), **Save**. **Mixed Review** is now enabled.
   With only the lesson 25 topics ticked it is disabled and explains why.
2. Press **Mixed Review**. The request appears, the format is Active Production Drill,
   and the notice lists the topics. No generation has started.
3. Press **Generate Episode**. A mock episode is produced and played. Its content is a
   fixed set of sentences (the mock does not write grammar for your topics), but the
   structure is the real one: 10 production windows, a repeat pause of 3–5 s each.
4. Open the saved episode and press **Reuse inputs**: the request and the Mixed Review
   notice come back.

The automated checks are the real acceptance for the plumbing:

```powershell
npm run check:mojibake
npm test
npm run test:eval
```

## One real acceptance test (paid; Azure OpenAI and Azure Speech)

Only after the offline check. In `.env` set real modes
(`EPISODE_PLANNER_MODE=ai`, `GENERATION_MODE=real`, `SPEECH_MODE=real`), with your
provider settings already in place. Then:

```powershell
$env:ACTIVE_PRODUCTION_TRACE = '1'
npm run dev
```

The status line at the bottom must read `AI planner · Real generation · Azure speech`.
Tick ～たら and ～ても (lesson 25) and two or three earlier targets (for example ～とき,
～と, ～てあげます), **Save**, press **Mixed Review**, leave Normal selected and press
**Generate Episode**. This is one planner call, up to three generation calls, up to
three review calls and ten Russian cues plus ten Japanese models of speech. If it
fails, `npm run trace:active` shows exactly what was rejected.

Check by ear and by reading:

- **4 and 6.** The episode diagnostics (or the trace) list ten items, four on lesson 25
  and six on the earlier topics, and every earlier topic you ticked appears.
- **By meaning, not by hint.** Before each Japanese model you can form a sentence from
  the Russian alone; nothing in the cue names the grammar.
- **The right grammar.** Each model really uses its assigned construction naturally.
  This is the part only you can judge: if a sentence uses a different construction, or
  a forced one, note the item number.
- **No order pattern.** You cannot tell from the order which lesson an item is from. Run
  it twice: the order differs.
- **Nothing after lesson 25** in grammar or vocabulary.
- **Repeat pause.** The pause after each model is enough to repeat it comfortably (it is
  3–5 s now). If not, say what length felt right.
- **Voice.** The same Japanese voice for every model; Russian cues in the Russian voice.
