# Guided Grammar Lesson Format

This document defines the canonical Guided Grammar Lesson contract: a fully
flexible, hands-free Russian-to-Japanese guided grammar practice format.

Any Japanese grammar focus can be requested at runtime. No new grammar pack,
builder branch, or application code change is required for a previously unseen
topic.

## Canonical envelope

- formatVersion: `episode_v1`
- format: `podcast_drill`
- episode_type: `guided_grammar_lesson`
- practice format id: `guided_grammar_lesson`
- learner/support language: Russian (`narrator_ru`)
- target language: Japanese

## Pipeline

```text
universal request (POST /api/generate-episode)
  -> episodePracticeFormatRegistry / episodePlanContract
  -> episodePlanToGenerationInputAdapter
  -> plannedGenerationInputContract / plannedGenerationExecutor
  -> generateLessonService
  -> guidedGrammarLessonGenerator
       -> guidedGrammarAnalyzer          => grammar_profile_v1
       -> guidedGrammarSemanticReviewer.reviewProfile
                                         => bounded re-analysis rounds
       -> guidedGrammarContentGenerator  => guided_grammar_lesson_content_v1
       -> guidedGrammarSemanticReviewer.review
                                         => bounded review/correction rounds
       -> guidedGrammarLessonEpisodeBuilder (deterministic) => episode_v1
  -> existing TTS planning, synthesis, audio assembly, script export, library
```

Every intermediate artifact is an independently validatable structured object
and can be used in tests without any LLM call.

Both review stages are request-aware: the original grammar focus, learner
boundary and source notes are rendered into the review prompt, and
`requestedFocusPreserved` is a mandatory check. The profile is reviewed
*before* content generation (`MAX_ANALYSIS_ROUNDS`), so a profile that silently
replaced the requested grammar is re-analyzed with explicit corrections instead
of wasting a content round, and a second rejection fails closed at stage
`guided_grammar_profile_review`.

Both review prompts also state the review boundary: the reviewer sees semantic
content only, while deterministic code adds the introduction and closing, every
pause and response window, voices, speeds, the warm-up replay and the three
dialogue passes. Format wishes in the request (hands-free operation, pauses,
"a dialogue practised three times") are therefore never a reason to reject
content. The planner is told the same thing from the other side: its
`generationConstraints` and `sourceMaterialNotes` describe grammar scope, level
and supplied material, not the lesson format.

The content review receives the validated profile as fixed context and reviews
only `phases` and `dialogue`. The profile is attached by the runtime, so an
objection against it could never be repaired by the content generator.

### Review output is item-level

The reviewer answers boolean checks **and** lists `issues`, each with the
`check` it supports, a JSON `pointer` to the exact item, and `problemRu`. The
prompt defines the checks that decide the contrast phase
(`GUIDED_GRAMMAR_CHECK_DEFINITIONS` in `guidedGrammarReviewChecks.js`);
`targetAttributionCorrect` was previously not defined at all.

- Corrections sent to the next round read `[check] pointer: problem`, next to the
  preserved rejected attempt.
- A check that fails without any issue becomes an explicit correction that
  restates what the check requires, and a `check_without_issue=<check>`
  diagnostic, rather than a blind retry.
- A rejection's public failure diagnostics now include, for the first eight
  issues, `issue <check> <pointer>: <problem>` (problem text capped at 120
  characters), after the existing `failed_check=` lines. They pass the same
  allow-list sanitizer as every other failure diagnostic, so nothing about
  prompts, provider bodies or credentials is added.
- If a repair round returns the **same lesson** and meets the **same
  objections** as the round before, the remaining round is not spent and the
  failure carries `review_not_converging`. A lesson that changed, or an
  objection that changed, still gets its round.

## Diagnostic trace (optional, local)

A rejected lesson used to leave only the stage and the names of the failed
checks, because the profile, the content candidates and the reviewer's issues
existed only in memory. The trace keeps them, **only when you ask for it**.

```powershell
# Enable for one run (PowerShell). Off by default.
$env:GUIDED_GRAMMAR_TRACE = '1'

# Optional: choose the directory (default: runtime/traces/guided-grammar).
$env:GUIDED_GRAMMAR_TRACE_DIR = 'C:\some\folder'
```

Both can also be set in `.env`. With tracing on, the server prints one line,
`[guided-grammar-trace] <file>`, when a guided request starts. The file is
rewritten after every step, so an interrupted request still leaves a readable
trace.

Read it without any provider call:

```powershell
[Console]::OutputEncoding = [Text.Encoding]::UTF8   # Japanese and Russian text
npm run trace:guided                      # the newest trace
npm run trace:guided -- path\to\guided-20261118-120000-ab12.json
```

The report lists the request, the grammar profile, each analysis and content
round (structural attempts and their diagnostics, the corrections sent in), and
for every reviewer issue the check, the reason, and the **actual item** the
pointer names, taken from that round's candidate.

What is stored (`guided_grammar_trace_v1`): the request, the validated profile,
the budget, per round the content candidate as the model wrote it, the
reviewer's failed checks, issues and corrections, and the outcome with the same
diagnostics the failure response carries.

What is never stored: prompts, provider request or response envelopes, HTTP
headers, API keys, environment settings. The trace is built only from parsed
objects the pipeline already holds, and every value still passes a redactor
(sensitive key names, credential-like strings, `data:` URLs and long base64
runs are replaced; strings are capped at 20 000 characters, the file at 2 MB).
It is never returned by an endpoint or included in evaluation reports, it is
written under the git-ignored `runtime/` directory by default, and tracing is
disabled when `NODE_ENV=production`. A write failure never affects generation.
If you point `GUIDED_GRAMMAR_TRACE_DIR` somewhere inside the repository, keep it
out of version control yourself: it contains your requests and the generated
lessons.

### Reading a rejection

| What the trace shows | Meaning | Where the repair lives |
|---|---|---|
| Rejected items are plainly wrong Japanese or Russian | The reviewer was right | Content prompt or model |
| A matrix pairs a target with a core of another word class | The profile's targets cannot share a core | The analyzer (targets) or the matrix grouping instructions |
| The reviewer objects to correct Japanese, or an item that fits two targets | A reviewer false positive | The check definitions in `guidedGrammarReviewChecks.js` |
| A check failed with no issue (`check_without_issue`) | The reviewer did not say what is wrong | The reviewer prompt |
| `review_not_converging` | The model did not change the lesson, or cannot | Look at the corrections it received |

Corrections are repairs, not blind regenerations. Whenever content is rejected,
by the structural contract (`MAX_CONTENT_ATTEMPTS`) or by the semantic reviewer
(`MAX_REVIEW_ROUNDS`, one generation plus two repair rounds), the next prompt
carries the rejected attempt together with the pointers into it and asks the
model to change only what the problems require. The reviewer reports every
defect it finds in one pass and says what the corrected item must express.

## Contract 1: `grammar_profile_v1`

- module: `server/generation/guidedGrammarProfileContract.js`
- schema: `server/generation/schema/grammar-profile-v1.schema.json`

A semantic analysis of the requested grammar, not an audio script.

Key properties:

- `titleRu`, `scopeRu` — Russian title and one short learner-facing scope
  sentence. `scopeRu` and the Russian target labels used by narration contain
  neither Latin nor Japanese script; Japanese forms live in `patternJa` and
  `variationsJa`. This prevents mixed text from reaching the wrong TTS voice.
- `focusKind` — bounded routing hint: `single_pattern`, `contrast_set`,
  `transformation_system`, `contextual_choice`, `mixed`.
- `targets[]` — dynamic list of opaque-id targets, each with `labelRu`,
  `patternJa`, `meaningRu`, `usageRu` plus optional `formationRu`,
  `variations`, `exceptionsRu`, `examples`.
- `relationships[]` — one canonical enum shared by the prompt, the schema, the
  validator and this document (`GRAMMAR_RELATIONSHIP_KINDS`): `contrast`,
  `variation`, `transformation`, `prerequisite`, `equivalence`, `related`.
- `commonErrors[]`, `prerequisitesRu`, `sourceReferences[]`.
- `recommendedDrillCapabilities[]` — subset of the exercise primitives.
- `warnings[]` — every narrowing decision is reported here.

A profile must fit one coherent episode: `MAX_PROFILE_TARGETS = 6`. When a
broader request is narrowed, the analyzer must emit a warning describing the
narrowing. It must never silently drop essential distinctions.

Target ids are opaque. Production code never branches on a target id, a Japanese
pattern string, or a grammar name.

A pattern that is formed differently for different word classes (verbs,
adjectives, nouns) is **one target**: the analyzer describes each class in
`formationRu` and `variationsJa` instead of declaring the pattern once per word
class. Separate targets are for forms that are genuinely different things to
learn. The contrast phase then gives each word class its own matrix (see
Contract 2). A profile that does declare word-class-specific targets is still
supported: their matrices are grouped by compatibility.

## Exercise primitives

The hands-free content generator may only compose the lesson from this allow
list:

`model`, `recognize`, `produce`, `transform`, `compare`, `classify`.

Screen-oriented completion and lettered-choice interactions, and correction
items that deliberately play an incorrect Japanese sentence, are intentionally
not part of this audio format.

Per-phase allow lists live in `PHASE_ALLOWED_PRIMITIVES`
(`guidedGrammarLessonContentContract.js`) and are enforced by both the schema
and the builder.

## Contract 2: `guided_grammar_lesson_content_v1`

- module: `server/generation/guidedGrammarLessonContentContract.js`
- schema: `server/generation/schema/guided-grammar-lesson-content-v1.schema.json`

Contains the validated profile, five drill phases (`warmup`, `recognition`,
`production`, `contrastOrVariation`, `quiz`) and one semantic `dialogue`.

Each drill carries: an allow-listed `type`, `targetIds`, `promptSegments` and
`answerSegments` (each segment declares its `language`, `ja` or `ru`).

`contrastOrVariation` is different: it carries `matrices[]`. A matrix declares
one `lexicalCore { kind, ja, stemJa, ru }` and one row for each target that can
grammatically be applied to that core, so the learner hears one lexical core
pass through those targets while only the practised grammar changes. `kind` is
one of `verb`, `adjective`, `noun_predicate` or `sentence_frame`, which keeps
the model usable for verb morphology, adjective paradigms, particle contrasts
and sentence-level distinctions alike. The phase may add optional extra drills
after its matrices.

A matrix covers a **compatible subset** of the targets, not necessarily all of
them. Targets that belong to different word classes cannot share one core (a
verb core cannot take an adjective-specific target), so each compatible group
gets its own matrix with a core of the fitting kind, and the matrices together
cover every target. A target never repeats inside one matrix. A lesson uses at
most `MAX_CONTRAST_MATRICES` (3) matrices.

When all targets fit one core, each matrix covers all of them and the length
budget (1 / 2 / 3 matrices for short / normal / long) decides how many are used.
When the targets need several groups, **coverage takes precedence over the
length budget**, up to the ceiling. The generation prompt says exactly this: it
gives the length budget as the normal count, says the count may exceed it when
groups need it, and states the ceiling, so it never asks for a number the
validator and the builder would not accept.

`selectContrastMatrices` is used by both the validator and the builder. It
tries every subset of at most three matrices (the schema allows at most six
candidates), takes the one that covers the most targets, prefers fewer matrices
and then the earliest in authored order, and fills any remaining slots up to the
length budget in authored order. It is exhaustive rather than first-fit because
first-fit can spend all three slots on narrow matrices and never reach a later
one that covers the rest. A lesson with more incompatible groups than the
ceiling cannot be covered; it fails with a diagnostic and needs narrowing.

The LLM never emits pauses, speeds, voice ids, repeated passes, or raw episode
sections. Validation rejects any such field.

Additional semantic validation:

- the warmup contains exactly one model row per target;
- every profile target is practised in *each* of `recognition`, `production`,
  `contrastOrVariation`, `quiz`, and in the dialogue;
- recognition and the final quiz are both Japanese to full Russian meaning: the
  only allowed primitive in each is `recognize`, and the Russian reveal must
  state what the sentence means rather than name the grammatical category. A
  reveal that is too short, that restates a profile label or meaning, or that is
  only a fragment of one, is rejected. The spoken quiz instruction asks what the
  sentence means, so the quiz cannot reveal a label; `classify` and `compare`
  are not allowed there. If classification practice is wanted later it needs its
  own section with its own spoken instruction, not a reused quiz;
- exercise language direction is an exact audible shape, not a minimum.
  Recognition and quiz items are Japanese-only prompts followed by one Russian
  reveal. Production is one Russian cue followed by one Japanese reveal.
  Transform is an explicit Russian instruction, then a Japanese source, then a
  Japanese answer. Compare is two or more Japanese alternatives followed by one
  Russian explanation. Additional or reordered segments are rejected;
- every contrast matrix is validated structurally: `stemJa` must be copied from
  the core (the piece of `lexicalCore.ja` that never inflects) and must appear
  in every row. The checks that follow apply to the **core clause** of a row:
  the text from the previous clause break to the next one (`、 ， 。 ！ ？`).
  Within it, everything after the core may only contain kanji contributed by
  that row's target pattern, and all rows must keep the same core clause. A
  shared scene or topic word combined with unrelated predicates therefore fails,
  which is what separates a real lexical core from a decorative anchor.
  Grammar that joins the core to a second clause (a condition, a concession, a
  reason, a time frame) puts a comma between the clauses, and the continuation
  after it is **not compared**: a condition and a concession need different
  outcomes, so `駅に行ったら、電話します。` and `駅に行っても、友達に会えません。` are one
  matrix. Before this rule every kanji after the core had to belong to the
  pattern, which rejected exactly these sentences. The diagnostics name the
  offending character and say to add the comma, because they are fed back to
  the model as corrections. These kanji checks are a lexical proxy; the
  semantic reviewer's `contrastMatrixSharesLexicalCore` and
  `contrastOrVariationCoherent` remain the judge of whether a matrix is really
  coherent;
- the matrices together cover every target (the coverage rule above);
- `contrastOrVariation` always contains at least one matrix;
- no verbatim duplicate prompts inside a phase;
- Japanese speech contains Japanese script but no Cyrillic or Latin text;
  Russian speech contains Cyrillic but no Japanese or Latin text;
- underscores, visual blanks, arrows, slashes, and lettered options such as
  `A:` / `B:` are rejected before episode construction.

## Fixed section topology

Every guided grammar episode has exactly these 10 sections, in this order:

| # | sectionId | Purpose |
|---:|---|---|
| 0 | `brief_intro` | Russian introduction to the grammar and the activity. |
| 1 | `guided_warmup` | Model of the important forms, meanings and contrasts. |
| 2 | `recognition_drill` | Hear Japanese and say its full Russian meaning. |
| 3 | `production_drill` | Produce Japanese from a Russian cue. |
| 4 | `contrast_or_variation_drill` | One lexical core heard through the targets that fit it, row by row; one matrix per compatible group. |
| 5 | `dialogue_recognition` | One line at a time: JA -> comprehension pause -> RU. |
| 6 | `dialogue_repeat` | Same lines, same order: JA -> repetition pause. No Russian translations. |
| 7 | `dialogue_shadowing` | Same dialogue once, continuous, alternating Japanese voices. |
| 8 | `listening_quiz` | Japanese listening-only test: hear a sentence, say what it means, hear the full Russian meaning. Same action as recognition. |
| 9 | `brief_outro` | Russian recap and closing. |

The three dialogue passes are deterministic projections of one semantic
dialogue selected once by the builder. They are never generated independently.

Section order and membership are enforced by
`validateGuidedGrammarLessonSections` in `episodeV1Contract.js` and by the
`episode-v1` JSON Schema.

## Deterministic policy

`server/generation/guidedGrammarLessonPolicy.js` owns all timings and counts:

| Constant | Value |
|---|---|
| `RECOGNITION_RESPONSE_MS` | 3000 |
| `QUIZ_RESPONSE_MS` | 3000 |
| `PRODUCTION_RESPONSE_MIN_MS` / `MAX_MS` | 4000 / 8000 (+120 ms per Japanese character beyond 8) |
| `DIALOGUE_RECOGNITION_PAUSE_MS` | 2000 |
| `DIALOGUE_REPEAT_MIN_MS` / `MAX_MS` | 4000 / 8000 (length scaled) |
| `EXPLANATORY_GAP_MS` | 600 |
| `SHADOWING_GAP_MS` | 250 |
| `MAX_PAUSE_MS` | 10000 (episode schema limit) |

Content volume scales with **both** the requested length and the number of
validated targets:

```text
count = clamp(targetCount * LENGTH_VOLUME_MULTIPLIER[length],
              PHASE_FLOOR_COUNTS[length][phase],
              PHASE_CAP_COUNTS[length][phase])
```

`LENGTH_VOLUME_MULTIPLIER` is `1 / 2 / 3` for short / normal / long. Floors keep
one- and two-target lessons useful; caps (and `MAX_DRILLS_PER_PHASE` = 18,
`MAX_DIALOGUE_LINES` = 14, `MAX_CONTRAST_MATRICES` = 3) stop a broad profile
from inflating without bound. Dialogue lines are always even, so every exchange
is complete. Contrast volume is counted in whole matrices — one per multiplier
step — because a partial matrix would stop covering every target.

Resulting budgets:

| targets | length | recognition | production | matrices | dialogue | quiz |
|---:|---|---:|---:|---:|---:|---:|
| 1 or 2 | short | 4 | 4 | 1 | 4 | 4 |
| 1 or 2 | normal | 6 | 6 | 2 | 6 | 6 |
| 1 or 2 | long | 8 | 8 | 3 | 8 | 8 |
| 6 | short | 6 | 6 | 1 | 6 | 6 |
| 6 | normal | 12 | 12 | 2 | 12 | 12 |
| 6 | long | 18 | 18 | 3 | 14 | 14 |

Normal and long lessons additionally replay the complete warm-up matrix once at
`SYNTHESIS_SPEEDS.japaneseWarmupReplay`. The replay is derived by the builder
from the Japanese already modelled in the warm-up; the model is never asked to
author duplicate rows. Counts are never hardcoded per grammar topic.

`expectsLearnerResponse` is set on exactly the steps that open a learner
response window, so the existing global response cue behaviour is unchanged.

## Voices

- Russian narration uses the new `narrator_ru` role
  (`ru-RU-SvetlanaNeural`, locale `ru-RU`). Russian is never routed through
  `narrator_en`.
- Dialogue speakers A and B use two distinct Japanese voices
  (`speaker_female_ja` / `speaker_male_ja`) in all three dialogue passes, because
  the speaker is part of the scene.
- **Every Japanese line outside the dialogue uses one voice**
  (`DRILL_JAPANESE_ROLE`, `speaker_female_ja`): warm-up and its replay,
  recognition, production, contrast matrices and the quiz. Voice never depends
  on which target a sentence practises or on its position. Alternating voices
  there once made the speaker a perfect predictor of the grammar target (all
  ～たら examples female, all ～ても/～でも examples male), so the learner could
  answer from the voice instead of the grammar. The cost is less voice variety in
  drills; it is deliberate and has no randomness to reproduce.
- No spoken segment in this format uses English text or `narrator_en`.
- `narrator_ru` is optional in `speakerMap` for all existing episode types, so
  previously stored episodes remain valid.

## Golden fixtures

`tests/generation/fixtures/guidedGrammarLessonFixtures.js` provides four
architecture fixtures that all build valid episodes through the same generic
builder with no LLM call:

1. `contrast_set` — the six modal-construction reference lesson.
2. `single_pattern` — `～たことがある` / `～たことがない`.
3. `contextual_choice` — `は` vs `が`.
4. `transformation_system` — the conjugation family of one adjective class.

The production builder contains no literal reference to these grammar names,
Japanese strings, or target ids.

## Request

The universal endpoint is unchanged:

```json
{
  "input": { "text": "Хочу потренировать частицы は и が" },
  "practiceFormat": "guided_grammar_lesson",
  "practiceLength": "normal"
}
```

The planner brief (`guided_grammar_lesson_brief_v1`) requires `grammarFocus`
and `lessonScopeSummary`; `sourceMaterialNotes` is optional. Grounding is
`topic_inspired` only.

## Documented assumptions

- `dialogue_repeat` and `dialogue_shadowing` each open with one short Russian
  narrator instruction step. "No Russian" in the repeat pass is implemented as
  "no Russian translations of the dialogue lines"; the section validator
  enforces that no narration appears between dialogue lines.
- Spoken Russian fields and segments contain no Latin or Japanese script.
  Textbook names and level metadata remain available in non-spoken request and
  analytic fields. The format uses `narrator_ru`, forbids `narrator_en`, and
  rejects mixed-script segments before TTS planning.
- Supporting learner languages other than Russian or target languages other
  than Japanese is explicitly out of scope, per the issue non-goals.
