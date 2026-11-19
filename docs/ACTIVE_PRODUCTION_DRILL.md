# Active Production Drill

Format id: `active_production_drill` (canonical `episode_type` is the same).
Added for [issue #19](https://github.com/fgolos/japanese-shadowing-generator/issues/19).

## What it trains

Independent sentence production. The learner hears a Russian meaning or
situation, says a complete Japanese sentence aloud **before hearing any
Japanese**, then compares with one natural model and repeats it. It is not a
shadowing exercise, a grammar lecture or a source-form transformation drill, and
nothing is recorded or graded: there is no speech recognition and no learner
profile.

## What the learner hears

For each of the items:

1. **Russian cue** (`narrator_ru`, Russian Azure voice): a short meaning or
   situation, for example `Если завтра будет дождь, я останусь дома.`
2. **Silent answer window**: the learner says their own Japanese sentence.
3. **One Japanese model** (a single Japanese voice, `speaker_female_ja`).
4. **Short repeat pause**: the learner repeats the model.

The intro is one Russian step (`Я говорю фразу по-русски. Скажи её по-японски
вслух. Потом услышишь образец и повторишь.`) and the outro is one Russian step
(`На сегодня всё.`). There is no English narration and no second copy of any
instruction.

## Content counts

| Practice length | Unique production items |
| --- | --- |
| Short | 6 |
| Normal | 10 |
| Long | 14 |

Counts live in `DRILL_CONTENT_PROFILES.activeProduction`
(`server/generation/drillCoreProfiles.js`). Every item is unique (cue and model),
and the generator never replays an item to fill time. Runtime is a consequence of
the item count, not a target: ten items last about 2.5 to 3 minutes of real audio.

## Pauses

Defined once in `server/generation/activeProductionDrillPolicy.js` and enforced
again by the episode contract.

| Pause | Formula (Japanese characters of the model) | Bounds |
| --- | --- | --- |
| Silent answer window | `4000 + 150 ms × characters` | 5 s to 10 s |
| Repeat pause | `2200 + 120 ms × characters` | 3 s to 5 s |

The repeat pause was `1200 + 120 ms × characters`, 2 s to 4 s. Listening feedback
found that too tight for saying the model aloud, so the whole range moved up by
about one second ([issue #25](https://github.com/fgolos/japanese-shadowing-generator/issues/25)).
Only the repeat pause changed: the answer window, the length scaling and every other
format's pauses are as before. Episodes saved earlier keep the pauses they were
generated with; nothing re-validates them.

Before and after, by model length:

| Model length | Answer window | Repeat pause (before) | Repeat pause (now) |
| --- | --- | --- | --- |
| 4 characters | 5.0 s | 2.0 s | 3.0 s |
| 8 characters | 5.2 s | 2.2 s | 3.2 s |
| 12 characters | 5.8 s | 2.6 s | 3.6 s |
| 16 characters | 6.4 s | 3.1 s | 4.1 s |
| 20 characters | 7.0 s | 3.6 s | 4.6 s |
| 26 characters | 7.9 s | 4.0 s | 5.0 s |
| 40 characters | 10.0 s | 4.0 s | 5.0 s |

For the ten offline fixture items the answer windows are 5.5 to 7.8 s (6.5 s on
average, unchanged). Repeat pauses went from 2.4–4.0 s (3.16 s on average) to
3.4–5.0 s (4.16 s on average), so a ten-item episode is 10 s longer in total. The
numbers above are measured on the policy; how comfortable the rendered pause is
needs your ears. If it still feels too short or too long, change `REPEAT_WINDOW` or
`PRODUCTION_WINDOW` in the policy file. There is no setting for it on purpose.

## Architecture

```text
request -> planner (active_production_drill brief)
        -> content generator (russianCue + japaneseModel items)
        -> structural validation -> per-item linguistic review -> bounded repair
        -> deterministic episode builder -> episode_v1 contract
        -> shared compose / audio / artifact tail
```

| Module | Role |
| --- | --- |
| `activeProductionDrillPolicy.js` | Counts, narration, voices, pause formulas, structural cue/model checks, offline fixture. |
| `activeProductionDrillPromptBuilder.js` | The full-set generation prompt and the targeted-repair prompt. |
| `activeProductionDrillReviewer.js` | The nine per-item review checks, their repair hints and the review prompt. |
| `activeProductionDrillGenerator.js` | The attempt loop (3 attempts, 1 in mock mode) with targeted repair, over the shared review runner. |
| `activeProductionTrace.js` | The opt-in local trace and its plain-text report (`npm run trace:active`). |
| `activeProductionDrillEpisodeBuilder.js` | The audio topology. |
| `episodeV1Contract.js` | `validateActiveProductionDrillSections`: order, windows, voices, leakage. |

Everything else is shared with the other formats: the practice-format registry,
the planner brief contract, the planned-input contract and executor, the item
review runner (`itemReviewPipeline.js`), the Russian-text checks of Dialogue
Practice, and the composer, audio and artifact tail in `generateLessonService.js`
(`finishCanonicalEpisode`, shared with the Guided Grammar Lesson).

### Planner brief

`generationBrief` carries `productionObjective`, `targetLanguageOrMaterial` and
`learnerScope`. The planner's learner scope is passed to the generator as the
learner boundary text. The request's `learnerLevel` setting (default `genki_16`)
is **not** forwarded, so this format never silently substitutes a level the
learner did not ask for.

### Grounding

Topic-inspired only. The drill writes its own cue/model pairs; supplied
sentences, textbook items and images are not preserved verbatim. A source-bound
request for this format fails closed before any provider call.

## Validation

Structural (`activeProductionDrillPolicy.js`, no linguistic claims):

- exactly the requested number of items, unique cues and models;
- cue: Russian, no Japanese, no English clause (a name such as `IKEA` is fine),
  at most two short sentences, no grammar label, exercise instruction or
  construction hint (`по-японски`, `используй …`, `в форме …`);
- model: Japanese script only (no romaji, readings or Russian), at most two short
  clauses, no meta language.

Linguistic review (per item, strict closed check set, fails closed in real mode):
`russianCueNaturalAndClear`, `modelRealizesCueMeaning`, `naturalJapanese`,
`cueGivesNoFormHint`, `cueSolvableIndependently`, `withinLearnerScope`,
`noTeachingOrMetaLanguage`, `notDuplicateOrNearDuplicate`,
`grammarFocusUsedNaturally`.

The reviewer judges the model as **one** acceptable answer: another valid
phrasing is never a failure, and the cue must not be so narrow that only one
wording fits. The Russian register (ты or вы) follows the speakers'
relationship, not the Japanese verb form.

**Command and request cues.** A bare Russian command as a cue ("Позвони мне.")
does not say whether the learner should give a polite request or a blunt order,
so the generator is told to phrase it as an instruction naming the act and the
person ("Попроси друга позвонить тебе, когда он придёт домой."). The Japanese model
is then the request itself (`家に帰ったら、電話してください。`), not a report that
someone asked, and the reviewer is told so: a cue that starts with "Скажи / Попроси /
Предложи / Спроси" describes what to say, and the model need not contain "ask". The
reviewer accepts a polite request such as `〜てください` for an imperative or
request cue (plain command forms are taught late).

**Implicit pronouns.** Japanese leaves "me", "you", "him" and "my" implicit, and
idioms such as `よろしく伝えてください` already mean "give my regards", so the
reviewer must not reject a model merely because such an element is not spelled
out, and the generator must not put such elements in the cue. Real differences
still fail: a different event, condition, tense or polarity, a missing or added
fact, or a model clearly ruder or more polite than the situation needs.

These came from two real failed runs (traces `active-production-20261119-101450-oinx`
and `active-production-20261119-102841-q19x`), where correct models were rejected for
the polite-request, omitted-pronoun and "does not say ask" reasons above. Repair
prompts still carry only code-written hints, never reviewer prose; the hint for
`modelRealizesCueMeaning` now also says that the model is the request itself and
that the cue may be rewritten.

Episode contract (also enforced on the assembled episode): fixed section order;
strict cue/model pairs; cue is `narrator_ru`, an `answer` step expecting a
response, with a 5 to 10 s window; model is a Japanese role, a `repeat` step
with a 3 to 5 s pause; one Japanese voice for every model; no `narrator_en`; no
Japanese in a cue's text or spoken text; no duplicate items.

### Repair (targeted)

The first attempt writes the whole set. After that, only the items that failed are
regenerated; the others are kept exactly as they were.

1. Attempt 1 asks for all items (`{"items":[...]}`).
2. If the set is structurally valid it is reviewed item by item. If it is not (a
   bad cue, a duplicate), only the bad items are marked for replacement and the
   set is not reviewed yet.
3. Attempt 2 and 3 are **targeted**: the prompt shows the whole current set with
   each item marked `KEEP` or `REPLACE`, plus the failed checks, and asks for
   `{"replacements":[{"position":9,...}]}` for exactly those positions.
4. The response must replace exactly the requested positions, once each, with a
   string cue and model. Replacements are spliced into the kept items and the
   **whole set** is validated again (so a replacement that duplicates any other
   item is caught) and then **reviewed again as a whole**, because duplicates and
   the overall mix depend on context. An item that was accepted before can still
   be rejected now; then it is replaced in the next attempt, and earlier
   repairs stay.
5. A full set is requested again only when there is no usable candidate (output
   that is not JSON, the wrong number of items) or when every item failed.

The budget does not grow: at most three provider generation calls, targeted or
not. A targeted response that cannot be used (not JSON, a position that was not
asked for, a missing or duplicated position, a malformed entry) uses up an attempt
and the next attempt is targeted at the same positions again; it never falls back
to regenerating the accepted items. After three attempts the run fails with
`ACTIVE_PRODUCTION_DRILL_REVIEW_REJECTED` (the last review rejected items) or
`ACTIVE_PRODUCTION_DRILL_GENERATION_INVALID` (the last response was unusable). A
malformed review stops the run (`ACTIVE_PRODUCTION_DRILL_REVIEW_INVALID`) and an
unavailable reviewer fails closed (`ACTIVE_PRODUCTION_DRILL_REVIEWER_UNAVAILABLE`).
Nothing is weakened to obtain success.

The next prompt carries only the item number, the item text and a fixed,
code-authored hint for each failed check. Reviewer prose never reaches a prompt, a
diagnostic or a result. Public diagnostics are codes, for example
`attempt_3_rejected_item_9=modelRealizesCueMeaning`.

### Diagnostic trace (opt-in, local)

Public diagnostics say which item failed which check but not what the item said,
so the first real failure (`attempt_3_rejected_item_9=modelRealizesCueMeaning`)
could not be explained afterwards. A run made before the trace existed cannot be
reconstructed. For a **future** run, turn the trace on:

```powershell
$env:ACTIVE_PRODUCTION_TRACE = '1'
```

Then read the newest trace, with no provider call:

```powershell
[Console]::OutputEncoding = [Text.Encoding]::UTF8
npm run trace:active                      # newest trace
npm run trace:active -- <path-to-trace>   # a specific file
```

One JSON file per request is written to `runtime/traces/active-production/`
(git-ignored; override with `ACTIVE_PRODUCTION_TRACE_DIR`). For every attempt it
records whether it was a full or a targeted generation, which positions were
replaced, the cue/model pairs with each item marked `generated`, `kept` or
`replacement`, the structural outcome, the review checks per item, the
reviewer's explanation for each rejected item, the feedback sent into the next
attempt and the final outcome. The report starts with the request and ends with
the public diagnostics.

Safety: off by default and never on when `NODE_ENV=production`; it is built only
from the parsed items and verdicts the generator already holds, so prompts,
provider responses, HTTP headers, API keys and environment settings never reach
the file; every value passes the shared redactor (secret-looking strings are
replaced); strings and file size are capped; a write failure never affects
generation. The reviewer's explanation is recorded only here and is never sent
to a provider or returned by an endpoint or an evaluation report. It does contain
your request and the generated sentences, so share the report text rather than
the file.

## Mixed Review

The same format can be generated as a **Mixed Review** of current-lesson and earlier
grammar chosen from the Minna catalog: four items on the current lesson and six on
earlier topics for a normal episode, in an unpredictable order, with the topic of
every item checked. The audio structure, pauses, voices and episode contract are
exactly the ones above. See [MIXED_REVIEW.md](MIXED_REVIEW.md).

## Offline and mock behaviour

In mock mode the generator returns a fixed fixture of 14 natural beginner
sentences that mix ～たら, ～ても and ordinary grammar. It is **not** derived from
your request, so a mock episode proves the pipeline, never the content. Real
generation writes new items for the requested topic.

## Known limitations

- A targeted replacement is written with the other nine items in view, but the
  reviewer is a language model as well: a replacement can still be rejected, and
  the run then fails after the third attempt rather than trying again.
- Whether the real model writes cues that are clear without hinting, and models
  that are natural, can only be judged by reading and listening. The reviewer
  is a language model too.
- The window is a function of the model's length, not of how hard the sentence
  is for you.
- One voice and one speed for all models. Nothing teaches the learner when the
  model differs from what they said: they compare by ear.

## Verifying it

```powershell
npm test
npm run test:eval
npm run eval:run -- --run-id ap-mock --corpus evaluation/corpus/minna-lesson25-pilot.json --case active-production-tara-temo
```

The mock run must report 10 Japanese production windows and a shortest window of
5.5 s. For one real, paid pilot and the listening checklist see
`docs/MINNA_LESSON25_PILOT.md`, section "Active Production Drill".
