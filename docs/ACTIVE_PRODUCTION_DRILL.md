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
| Repeat pause | `1200 + 120 ms × characters` | 2 s to 4 s |

Measured for the offline fixture at Normal length:

| Model length | Answer window | Repeat pause |
| --- | --- | --- |
| 8 characters | 5.2 s | 2.2 s |
| 12 characters | 5.8 s | 2.6 s |
| 16 characters | 6.4 s | 3.1 s |
| 20 characters | 7.0 s | 3.6 s |
| 26 characters | 7.9 s | 4.0 s |
| 40 characters | 10.0 s | 4.0 s |

The ten fixture items have answer windows of 5.5 to 7.8 s (6.5 s on average) and
repeat pauses of 2.4 to 4.0 s. If the window feels too short or too long when you
listen, change `PRODUCTION_WINDOW` in the policy file. There is no setting for it
on purpose.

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
| `activeProductionDrillPromptBuilder.js` | The generation prompt. |
| `activeProductionDrillReviewer.js` | The nine per-item review checks, their repair hints and the review prompt. |
| `activeProductionDrillGenerator.js` | The attempt loop (3 attempts, 1 in mock mode) over the shared review runner. |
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

Episode contract (also enforced on the assembled episode): fixed section order;
strict cue/model pairs; cue is `narrator_ru`, an `answer` step expecting a
response, with a 5 to 10 s window; model is a Japanese role, a `repeat` step
with a 2 to 4 s pause; one Japanese voice for every model; no `narrator_en`; no
Japanese in a cue's text or spoken text; no duplicate items.

### Repair

When structural validation or the reviewer rejects items, the next attempt's
prompt contains only the item number, the generator's own rejected text and a
fixed hint for each failed check. Reviewer prose never reaches a prompt, a
diagnostic or a result. Public diagnostics are codes: for example
`attempt_2_rejected_item_4=modelRealizesCueMeaning+naturalJapanese`. After three
attempts the run fails with `ACTIVE_PRODUCTION_DRILL_REVIEW_REJECTED`. A
malformed review stops the run (`ACTIVE_PRODUCTION_DRILL_REVIEW_INVALID`) and an
unavailable reviewer fails closed (`ACTIVE_PRODUCTION_DRILL_REVIEWER_UNAVAILABLE`).
Retries are not increased and nothing is weakened to obtain success.

## Offline and mock behaviour

In mock mode the generator returns a fixed fixture of 14 natural beginner
sentences that mix ～たら, ～ても and ordinary grammar. It is **not** derived from
your request, so a mock episode proves the pipeline, never the content. Real
generation writes new items for the requested topic.

## Known limitations

- There is no diagnostic trace file for this format (unlike the Guided Grammar
  Lesson and Dialogue Practice). Public diagnostics list the rejected item
  numbers and failed checks; add a trace if real runs need it.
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
