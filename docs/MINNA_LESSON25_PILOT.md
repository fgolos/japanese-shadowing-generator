# Minna no Nihongo lesson 25 pilot

A five-episode pilot: four cases from
[issue #6](https://github.com/fgolos/japanese-shadowing-generator/issues/6) and
the Active Production Drill added for
[issue #19](https://github.com/fgolos/japanese-shadowing-generator/issues/19). It
answers one question: **after a Minna no Nihongo lesson, does this app produce
audio practice that helps me speak?** The pilot uses lesson 25 (～たら and ～ても,
with a contrast against ～とき and ～と).

The pilot is finished when the five episodes have been generated with real AI
and real speech, listened to, and the [review sheet](#review-sheet) is filled
in. It is a checkpoint: nothing else gets built until that review says where
the largest problem is.

## What this pilot can and cannot tell you

| Evidence | What it shows | What it cannot show |
| --- | --- | --- |
| Automated structural checks (`npm run eval:run`) | The episode was generated, is well-formed, plays, and how many pauses ask you to speak. | Whether the Japanese is natural, the explanations are right, or the practice is useful. |
| Offline mock run | The pipeline works end to end for every pilot format, with no network. | Anything about content. Mock generation returns the same canned lesson whatever you ask for, and mock audio is not speech. |
| AI judge (optional, paid) | A second opinion to triage what to listen to first. | It is a language model reading a transcript. It does not hear the audio and it can be wrong about Japanese. |
| Your listening | Whether the Japanese sounds right, the pauses work, and you could answer. | Whether you will speak more fluently in a month. Only repeated use over time shows that. |

No automated check, AI judge, or mock audio can establish that the app makes
you more fluent. A green run means "worth listening to", not "good".

## Learner boundary

Every pilot prompt states the same boundary, because the app has no learner
profile yet:

- Minna no Nihongo I, second edition.
- Lessons 1–24 studied, lesson 25 in progress.
- Predominantly です／ます style.
- No structures from later lessons unless they are explained.

## The five scenarios

| # | Case id | Practice format (as shown in the app) | What a good episode does |
| --- | --- | --- | --- |
| 1 | `guided-tara-temo-formation` | Guided Grammar Lesson (RU) | Models how ～たら and ～ても are formed from verbs, い-adjectives, な-adjectives and nouns, then makes you produce Japanese from a Russian cue, with a pause before the model answer. |
| 2 | `guided-toki-to-tara-contrast` | Guided Grammar Lesson (RU) | Contrasts ～とき, ～と and ～たら in realistic situations. Where two forms are both natural, it says so instead of calling one wrong. |
| 3 | `progressive-tara` | Progressive Sentence Drill | Sentences with ～たら that grow longer and stay natural and within level. |
| 4 | `dialogue-plans-weather-friends` | Dialogue Practice | A polite everyday dialogue about plans, weather and meeting friends, using ～たら and ～ても only where they belong. |
| 5 | `active-production-tara-temo` | Active Production Drill (RU) | Ten unique Russian situations. You say the Japanese yourself in a silent window, then hear one natural model and repeat it. Mixes ～たら, ～ても and ordinary grammar. |

Use **Practice length: Normal** for all five. If case 1 does not get through
all four word classes at Normal, record that as a finding, then try Long.

### Copy-ready prompts

Paste one prompt into **What would you like to practise?**, pick the practice
format from the table above, and attach no images. These are the same texts as
`evaluation/corpus/minna-lesson25-pilot.json`; a test keeps the two in sync.

1. `guided-tara-temo-formation`, Guided Grammar Lesson (RU)

```text
Урок 25: условная форма ～たら («если, когда») и уступительная ～ても («даже если»).
Хочу научиться быстро образовывать обе формы от глаголов, прилагательных на い, прилагательных на な и существительных и естественно употреблять их в простых бытовых фразах.
Уровень: Minna no Nihongo I (2-е издание), уроки 1–24 пройдены, урок 25 прохожу сейчас. В основном стиль です／ます. Не используй грамматику из более поздних уроков без объяснения.
```

2. `guided-toki-to-tara-contrast`, Guided Grammar Lesson (RU)

```text
Хочу понять разницу между ～とき, ～と и ～たら и научиться выбирать нужную форму в реальных ситуациях: дорога и транспорт, погода, планы, встречи с друзьями.
Важно: если в ситуации естественно подходят две формы, назови обе допустимыми и объясни оттенок, не объявляй одну из них ошибкой.
Уровень: Minna no Nihongo I (2-е издание), уроки 1–24 пройдены, урок 25 прохожу сейчас. В основном стиль です／ます. Не используй грамматику из более поздних уроков без объяснения.
```

3. `progressive-tara`, Progressive Sentence Drill

```text
Practise ～たら in sentences that start short and grow longer, the way people actually say them in everyday polite conversation: plans, weather, meeting friends, shopping, travel.
Learner level: Minna no Nihongo I (2nd edition), lessons 1–24 studied, lesson 25 in progress. Mostly です／ます style. Keep vocabulary and grammar within that level, and avoid structures from later lessons.
```

4. `dialogue-plans-weather-friends`, Dialogue Practice

```text
A polite everyday conversation about weekend plans: what to do if the weather is good or bad, and arranging to meet friends.
Use ～たら and ～ても only where a native speaker would naturally say them, not in every line.
Learner level: Minna no Nihongo I (2nd edition), lessons 1–24 studied, lesson 25 in progress. Mostly です／ます style. Keep vocabulary and grammar within that level, and avoid structures from later lessons.
```

5. `active-production-tara-temo`, Active Production Drill (RU)

```text
Хочу тренироваться говорить сам: слышу ситуацию по-русски, сам говорю фразу по-японски вслух и только потом слышу образец.
Тренирую ～たら («если, когда») и ～ても («даже если») в простых бытовых ситуациях: планы, погода, встречи с друзьями, покупки, дорога. Часть фраз пусть будет на обычной знакомой грамматике.
Уровень: Minna no Nihongo I (2-е издание), уроки 1–24 пройдены, урок 25 прохожу сейчас. В основном стиль です／ます. Не используй грамматику из более поздних уроков.
```

The prompts contain grammar labels and original wording only. Do not attach
textbook scans or paste textbook exercises into a prompt that will be committed.

## Known before listening

Two things are visible in the code and in the offline run, before any real
episode exists. Neither has been confirmed by listening, so treat them as
things to check, not as conclusions.

### 1. Only the guided lessons and the Active Production Drill make you produce Japanese before the answer

The evaluator counts the pauses in which an episode asks you to speak, by what
you are asked to do. The pattern is fixed by each format's episode builder, so
it is the same for mock and real content; only the counts grow with real
content.

| Format | Say Japanese before the answer | Say the meaning | Repeat | Shadow |
| --- | --- | --- | --- | --- |
| Guided Grammar Lesson (RU), Normal | 6 planned, each 4–8 s | 12 planned | matrix rows and dialogue lines | none with a pause |
| Progressive Sentence Drill, Normal | **0** | 0 | 8 | 8 |
| Dialogue Practice, Normal | **0** | 0 | 8 | 8 |
| Active Production Drill (RU), Normal | 10 planned, each 5–10 s | 0 | 10 | none |

The guided figures are the lesson budget for up to three grammar targets; a
generated lesson can contain fewer, which the run report shows per episode.

In Progressive Sentence Drill and Dialogue Practice (both with a Russian meaning cue) the meaning is followed at once by the Japanese sentence, which you then
repeat and shadow. That is how these two formats are designed. Whether it is enough for
spontaneous speaking is exactly what cases 3 and 4 are there to find out.

Offline mock run for comparison (canned content, so the guided counts are
smaller than a real lesson's):

| Case | Say Japanese before the answer | Say the meaning | Repeat | Shadow |
| --- | --- | --- | --- | --- |
| 1 and 2 (guided) | 2, shortest 4.1 s | 4 | 6 | 0 |
| 3 (progressive) | 0 | 0 | 8 | 8 |
| 4 (dialogue) | 0 | 0 | 8 | 8 |
| 5 (active production) | 10, shortest 5.5 s | 0 | 10 | 0 |

### 2. The level in your prompt competes with a built-in "Genki lesson 16"

The request has no learner-level field, so the boundary written in your prompt
reaches a generator only through the planner's brief. What each pilot format's
generator is told about level:

| Format | Level information the generator receives |
| --- | --- |
| Guided Grammar Lesson (RU) | The fixed label `genki_16`, plus the planner's lesson scope and constraints. **If the planner sets `learnerScope` (a stated course or lesson scope), that scope replaces the label.** |
| Progressive Sentence Drill | The fixed label `genki_16`, plus the planner's constraints as topic preferences. Its reviewer checks sentences against `genki_16` too. **If the planner sets `learnerScope`, the scope replaces the label in both the generation prompt and the reviewer.** |
| Dialogue Practice | No level label. Only the planner's communicative objective and constraints. |
| Active Production Drill (RU) | No level label. Only the planner's learner scope and constraints; the request's `genki_16` default is deliberately not forwarded. |

`genki_16` is the default in `DEFAULT_GENERATION_SETTINGS`
(`server/generation/generationSettings.js`), and the app offers no way to change
it per request.

So in cases 1 to 3 a level stated in the prompt competes with a different
built-in one, and in case 4 it survives only if the planner copies it into its
constraints. Listen for level drift in every case, most of all in the last
third of case 3, where the progressive drill is asked for "genuinely complex"
sentences with subordinate clauses.

This describes the situation when the pilot was written. Since Study Context v1
(issue #23) a stated scope can replace the label for Guided and Progressive when
the planner declares `learnerScope`; see `docs/STUDY_CONTEXT.md`. Whether the
planner does so in a real run, and whether the model then keeps to the scope, still
needs real output and your ears. Check the trace or the saved episode: a scope shows
as `Scope: ...` in a Progressive episode's learner boundary instead of
`Level: genki_16`.

## Route A: the app in the browser (main route)

This is how the episodes will really be used, so do the review this way.

1. Install once: `npm install`, then `Copy-Item .env.example .env`.
2. Choose the modes in `.env`. The pilot needs real content and real speech,
   which are **paid** Azure calls made only when you click Generate:

   ```text
   EPISODE_PLANNER_MODE=ai
   GENERATION_MODE=real
   SPEECH_MODE=real
   SPEECH_PROVIDER=azure
   MODEL_PROVIDER=azure_openai
   ```

   plus the Azure OpenAI and Azure Speech credentials described in
   `.env.example`. To rehearse the steps for free first, set all three modes to
   `mock`.
3. Start the app: `npm run dev`, then open <http://localhost:3000>.
4. Check the line at the bottom of the page. For the pilot it must read
   `AI planner · Real generation · Azure speech`. If it says `Mock`, the
   episode you are about to generate cannot be reviewed.
5. Click **New**. Paste a prompt from [above](#copy-ready-prompts), choose its
   **Practice format**, leave **Practice length** at Normal, attach no images,
   and click **Generate Episode**.
6. The episode opens when it is ready and is saved to the library.
7. Listen to the whole episode once **without the transcript**, speaking aloud
   in every pause. This is the pass that counts.
8. Listen again with the transcript and fill in the [review sheet](#review-sheet).
9. Repeat for the other three prompts.

If generation fails, note the message and the case in the review sheet. A
format that cannot produce the episode is a finding too. **Reuse inputs** on any
saved episode reopens the form with the same prompt.

## Route B: the evaluation harness

Use this to check the plumbing offline, or to generate all five at once and
keep them together as a run you can compare against later.

### Offline (free, no network)

```powershell
# The repository's own checks.
npm run check:mojibake
npm test
npm run test:eval

# Validate the pilot corpus and print what a run would do. Makes no calls.
npm run eval:dry-run -- --corpus evaluation/corpus/minna-lesson25-pilot.json

# Run all five cases through the real pipeline with mock planner, mock
# generation and mock speech.
npm run eval:run -- --run-id minna25-pilot-mock --corpus evaluation/corpus/minna-lesson25-pilot.json

# Open the review dashboard for that run (http://127.0.0.1:4500/).
npm run eval:review -- --run minna25-pilot-mock
```

A healthy mock run reports 5 executions, 0 `generation failed`, 0
`structural checks fail`, and 5 `structural checks warning`. The warnings come
from the mocks, not from the episodes: the mock planner always reports a
confidence of 0.5 (`planner_confidence_warning`), and canned content is shorter
than a real episode (`duration_ratio_in_range`). The `requiredStrings` of a case
are not checked in a mock run, because mock content ignores the prompt.

Artifacts are written to `evaluation/runs/minna25-pilot-mock/` (git-ignored):
`report.html`, `summary.json`, `summary.csv`, and per case `script.txt`,
`audio.mp3`, `response.json` and `deterministic-evaluation.json`. To run the
same id again, add `--force` (replace it) or `--resume` (continue it).

### Real AI and real speech (paid, optional, never automatic)

Nothing in the repository runs these for you. The CLI refuses a paid mode
unless `--allow-paid-calls` is present, and prints the plan first.

```powershell
# Real planner and real generation, mock speech: read real content without
# paying for speech. The transcript is reviewable, the audio is not.
npm run eval:run -- --run-id minna25-pilot-text --corpus evaluation/corpus/minna-lesson25-pilot.json --planner ai --generation real --allow-paid-calls

# Fully real, including Azure Speech: the run to listen to.
npm run eval:run -- --run-id minna25-pilot-real --corpus evaluation/corpus/minna-lesson25-pilot.json --planner ai --generation real --speech real --allow-paid-calls

# Listen and read in the dashboard.
npm run eval:review -- --run minna25-pilot-real
```

Add `--judge ai` for an AI second opinion (also paid). In a real run the
`requiredStrings` are checked: cases 1 to 3 fail if the generated content never
contains the target form at all.

Keep the real run directory. It is the "before" example for any later change to
a learning format: generate again under a new run id and compare with

```powershell
npm run eval:compare -- --baseline minna25-pilot-real --candidate <new-run-id>
```

### Retesting one guided lesson with the diagnostic trace (paid)

The first real attempt at case 1, `guided-tara-temo-formation`, produced no
episode: the semantic reviewer rejected the lesson after three repair rounds
with `failed_check=targetAttributionCorrect` and
`failed_check=contrastOrVariationCoherent`. The profile, the three candidates
and the reviewer's objections were not kept, so the reason could not be read
afterwards. Issue #9 corrected the contrast-matrix contract, made rejections
item-level, and added an optional trace. Whether the real model now produces a
valid lesson is **not established until you run it**.

One case, real planner, real generation and real speech, with the trace on. This
is paid; speech is billed only if the lesson passes review.

```powershell
$env:GUIDED_GRAMMAR_TRACE = '1'; npm run eval:run -- --run-id minna25-guided-retest --corpus evaluation/corpus/minna-lesson25-pilot.json --case guided-tara-temo-formation --planner ai --generation real --speech real --allow-paid-calls
```

To check the lesson text first without paying for speech, use the same command
with `--speech mock` and a different `--run-id`.

Then read what happened, whether the run succeeded or not:

```powershell
[Console]::OutputEncoding = [Text.Encoding]::UTF8
npm run trace:guided                  # round-by-round report with the rejected items
npm run eval:review -- --run minna25-guided-retest    # listen, if a lesson was produced
```

`docs/GUIDED_GRAMMAR_LESSON_FORMAT.md` (section "Diagnostic trace") explains the
report and has a table mapping what you see to where the repair belongs. Send
the report text, not the trace file, if you want to discuss a failure: the file
holds your request and the generated lesson.

In the browser form, choose **Practice length: Long** if you want three contrast
matrices, for example one per word class; Normal uses two. The evaluation corpus
always runs at Normal.

### Verifying the voice and quiz fixes in the next real episode (Issue #11)

The first successful real episode (`minna25-guided-retest`) had two defects that
passed every automatic check: all ～たら examples were spoken by the female voice
and all ～ても/～でも examples by the male voice (so the voice gave the answer
away), and the final quiz asked "what does it mean?" but revealed labels such as
`если или когда`. Both are fixed in code and covered by offline tests, but only a
new real episode shows it. `script.txt` is written next to every execution, so
the check is free to run on any episode, including the old one.

Before (the old episode, expected to fail):

```powershell
[Console]::OutputEncoding = [Text.Encoding]::UTF8
node scripts/check-script-voices.js evaluation/runs/minna25-guided-retest/executions/guided-tara-temo-formation__r01/script.txt
```

It lists two Japanese voices in every exercise section and quiz reveals such as
`если или когда.`, `даже если.`, `условие и уступка.`, and exits with 1.

After (new run, same case; this is the paid command from the section above with a
new run id):

```powershell
$env:GUIDED_GRAMMAR_TRACE = '1'; npm run eval:run -- --run-id minna25-guided-retest2 --corpus evaluation/corpus/minna-lesson25-pilot.json --case guided-tara-temo-formation --planner ai --generation real --speech real --allow-paid-calls
node scripts/check-script-voices.js evaluation/runs/minna25-guided-retest2/executions/guided-tara-temo-formation__r01/script.txt
```

Expected: every exercise section (Разогрев, Японский — русский, Русский —
японский, Контраст и варианты, Финальная проверка на слух) shows exactly one
Japanese voice (`ЯП, женский голос`), every quiz reveal is a sentence-length
translation, and the exit code is 0. Dialogue sections are not in that list; they
keep two voices.

Then listen, because the script only proves what was requested, not what was
synthesised:

1. In the recognition and production drills, check that you can no longer tell
   which pattern is coming from the voice alone. A male voice must appear only in
   the dialogue.
2. In the final check, answer each Japanese sentence's meaning aloud and confirm
   the reveal is that meaning.
3. If the lesson was rejected instead, `npm run trace:guided` shows whether the
   reviewer's new `quizRevealsFullMeaning` check was the one that failed.

The script check is deliberately a heuristic (a reveal under three words, or one
starting with a lowercase letter, is flagged as label-like). A natural lowercase
translation would be a false alarm; read the flagged line before deciding.

### Retesting the Progressive Sentence Drill with Russian cues (paid, Issue #13)

The first real episode (`minna25-progressive-real`) used English meaning cues, a
bilingual intro and outro of 4 spoken steps and 490 characters, and repeat pauses
that felt a little short. Issue #13 changed all three. This is one case, real
planner, real generation and real Azure Speech, under a new run id:

```powershell
npm run eval:run -- --run-id minna25-progressive-ru --corpus evaluation/corpus/minna-lesson25-pilot.json --case progressive-tara --planner ai --generation real --speech real --allow-paid-calls
```

To read the sentences and Russian cues first without paying for speech, run the
same command with `--speech mock` and a different `--run-id`.

Check the script, then the pauses (both free and offline):

```powershell
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$run = 'evaluation/runs/minna25-progressive-ru/executions/progressive-tara__r01'
$lines = Get-Content "$run/script.txt" -Encoding UTF8
"English narrator lines (expect 0): " + @($lines | Where-Object { $_ -like '[[]EN]*' }).Count
"Russian narrator lines (expect 10 = intro + 8 cues + outro): " + @($lines | Where-Object { $_ -like '[[]RU]*' }).Count

$response = Get-Content "$run/response.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$steps = $response.generationResult.episode.sections[1].steps
$steps | Where-Object { $_.interaction -in 'repeat', 'shadow' } | Format-Table id, interaction, pauseAfterMs
```

Expected, by construction: the intro is one Russian sentence and the outro is
`На сегодня всё.`; every meaning cue is `[RU]`; repeat pauses are about 1.2x the
old ones for the same sentence (for example 3300, 3802, 4646, 6970 ms where the
first episode had 2750, 3168, 3872, 5808 ms); shadow pauses are unchanged
(2500 to about 5000 ms). The compare command above shows the same run next to
`minna25-pilot-real` if you also keep that one.

Then listen, because the checks only prove what was requested:

1. The Russian cue is spoken by a Russian voice, not by an English voice reading
   Cyrillic, and the Russian reads as a natural translation of the Japanese.
2. Repeat windows feel longer but not like dead air. 20% is an initial
   hypothesis: if it is still short or now too long, change `REPEAT_PAUSE_SCALE`
   in `server/generation/progressiveGrammarDrillEpisodeBuilder.js` (1.32 now,
   1.1 before) and retest.
3. The Japanese is still natural, varied and growing longer.

If the run produces no episode, `npm run eval:review -- --run minna25-progressive-ru`
shows the failure. A `PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_MEANING` means the
model returned a meaning that was not Russian; a reviewer rejection on
`russianMeaningAligned` means the reviewer judged the Russian a poor translation.

### Retesting Dialogue Practice with the diagnostic trace (paid, Issue #14)

The first real attempt at case 4, `dialogue-plans-weather-friends`, produced no
dialogue: after three attempts the last candidate had one rejected line
(`PODCAST_DRILL_PASS1_REVIEW_REJECTED`). Which line, which check, and whether it
was the same on every attempt were not kept, and that run cannot be inspected
afterwards. Issue #14 adds an optional trace and clearer failure codes. Whether
the real model now produces a dialogue is **not established until you run it**.

One case, real planner, real generation and real speech, with the trace on, under
a new run id. This is paid; speech is billed only if the dialogue passes both
review gates.

```powershell
$env:DIALOGUE_PRACTICE_TRACE = '1'; npm run eval:run -- --run-id minna25-dialogue-retest --corpus evaluation/corpus/minna-lesson25-pilot.json --case dialogue-plans-weather-friends --planner ai --generation real --speech real --allow-paid-calls
```

To read the dialogue first without paying for speech, use the same command with
`--speech mock` and a different `--run-id`.

Then read what happened, whether it succeeded or not (free, no provider call):

```powershell
[Console]::OutputEncoding = [Text.Encoding]::UTF8
npm run trace:dialogue
npm run eval:review -- --run minna25-dialogue-retest    # listen, if a dialogue was produced
```

The report lists each attempt's candidate, the lines the reviewer rejected with
the failed checks and its explanation, and the conversation verdict. Even without
the trace, `response.json` now carries lines such as
`attempt_3_rejected_line_5=naturalJapanese`. Details and a table of what each
pattern means are in `docs/DIALOGUE_PRACTICE_FORMAT.md` ("Diagnostic trace").
Success means an MP3 you have listened to and found natural and at your level.

### Retesting Dialogue Practice with Russian cues (paid, Issue #17)

`minna25-dialogue-retest` produced a Dialogue Practice episode you were happy with,
in English cues with a bilingual intro and outro. Issue #17 gives it the same three
changes as the Progressive drill: Russian meaning cues (spoken by the Russian
voice), a one-sentence Russian intro and a one-line Russian outro, and repeat
pauses about 20% longer. The Japanese dialogue, the A/B voices and the three
stages are unchanged, and shadow pauses are untouched. This is one case, real
planner, real generation and real Azure Speech, under a new run id (paid; speech is
billed only if the dialogue passes both review gates):

```powershell
$env:DIALOGUE_PRACTICE_TRACE = '1'; npm run eval:run -- --run-id minna25-dialogue-ru --corpus evaluation/corpus/minna-lesson25-pilot.json --case dialogue-plans-weather-friends --planner ai --generation real --speech real --allow-paid-calls
```

The trace is optional but cheap: if the run is rejected, `npm run trace:dialogue`
shows the exact line, the failed check and the Russian next to it. To read the
dialogue first without paying for speech, use the same command with `--speech mock`
and a different `--run-id`.

Check the script and the pauses (free, offline):

```powershell
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$run = 'evaluation/runs/minna25-dialogue-ru/executions/dialogue-plans-weather-friends__r01'
$lines = Get-Content "$run/script.txt" -Encoding UTF8
"English narrator lines (expect 0): " + @($lines | Where-Object { $_ -like '[[]EN]*' }).Count
"Russian narrator lines (expect lines + 2: one cue per line, intro, outro): " + @($lines | Where-Object { $_ -like '[[]RU]*' }).Count

$response = Get-Content "$run/response.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$guided = ($response.generationResult.episode.sections | Where-Object { $_.type -eq 'guided_dialogue' }).steps
$guided | Where-Object { $_.interaction -in 'repeat', 'shadow' } | Format-Table id, interaction, pauseAfterMs
```

Expected, by construction: the intro is one Russian sentence and the outro is
`На сегодня всё.`; every guided cue is `[RU]`; repeat and shadow pauses follow the
length of each line (`docs/DIALOGUE_PRACTICE_FORMAT.md`, Timing; longer than in
`minna25-dialogue-retest` for long lines, similar for short replies), and the two
natural passes have no pauses. Then listen, because the checks only prove what was
requested:

1. The cue is spoken by the Russian voice and the Russian is a natural, faithful
   translation of the Japanese line (register, tense and nuance, short replies
   such as "Да." included).
2. After the slow sample a long line can be repeated aloud in full, the natural
   sample leaves the same window, and a short reply is not followed by dead air.
   The numbers are an initial hypothesis: tune the constants at the top of
   `server/generation/dialoguePracticeEpisodeBuilder.js`.
3. The Japanese dialogue is as natural as before. The Russian field is a new thing
   the strict reviewer has not met on the real model yet, so a rejection on
   `russianMeaningAligned` in the trace is a result worth reading, not a bug to
   silence.

### Trying the Active Production Drill (paid, Issue #19)

The format is described in `docs/ACTIVE_PRODUCTION_DRILL.md`. It has only been run
with mock content. This is one case, real planner, real generation and real Azure
Speech (paid; speech is billed only if the items pass review):

```powershell
npm run eval:run -- --run-id minna25-active-production --corpus evaluation/corpus/minna-lesson25-pilot.json --case active-production-tara-temo --planner ai --generation real --speech real --allow-paid-calls
```

To read the ten cue/model pairs first without paying for speech, use the same
command with `--speech mock` and a different `--run-id`. If the run is rejected,
the failure shows codes only, for example
`attempt_3_rejected_item_4=modelRealizesCueMeaning`. To see what was rejected, use
the trace described next.

Check the script and the pauses (free, offline):

```powershell
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$run = 'evaluation/runs/minna25-active-production/executions/active-production-tara-temo__r01'
$lines = Get-Content "$run/script.txt" -Encoding UTF8
"English narrator lines (expect 0): " + @($lines | Where-Object { $_ -like '[[]EN]*' }).Count
"Russian narrator lines (expect 12: intro, 10 cues, outro): " + @($lines | Where-Object { $_ -like '[[]RU]*' }).Count
"Japanese voices (expect 1): " + @($lines | Where-Object { $_ -like '[[]JP *' } | ForEach-Object { ($_ -split ' ')[0..1] -join ' ' } | Sort-Object -Unique).Count

$response = Get-Content "$run/response.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$practice = ($response.generationResult.episode.sections | Where-Object { $_.type -eq 'production_practice' }).steps
$practice | Where-Object { $_.interaction -in 'answer', 'repeat' } | Format-Table id, interaction, pauseAfterMs
```

Expected, by construction: ten `answer` rows of 5000 to 10000 ms, each immediately
followed by a `repeat` row of 3000 to 5000 ms (2000 to 4000 ms before issue #25), one Japanese voice, no English. Then
listen, because the checks only prove what was requested:

1. Before each model, can you form the sentence from the Russian alone? A cue that
   hints at the Japanese form, or is too vague to answer, is a content problem.
2. Is each model natural Japanese that a native speaker would say, and within
   lessons 1–25? Is your own different but correct answer also fine? The drill must
   not make you feel a valid variation was wrong.
3. Is the window right? About 6 to 8 s is the design target. If it is too short or
   too long, change `PRODUCTION_WINDOW` in
   `server/generation/activeProductionDrillPolicy.js`.
4. Is the Russian natural, with a ты or вы that fits the situation?
5. Do the ten items mix ～たら, ～ても and ordinary grammar, or does one pattern
   dominate?
### Retesting the Active Production Drill with the diagnostic trace (paid, Issue #21)

The first real run of case 5 produced no episode: after three attempts the last
candidate had one rejected item, `attempt_3_rejected_item_9=modelRealizesCueMeaning`.
Only the codes were kept, so which sentence it was and why the reviewer rejected it
cannot be recovered. Issue #21 added an opt-in trace and made repair targeted: a
rejected item is replaced on its own, the accepted ones are kept, and the whole set
is reviewed again, with the same three-attempt budget. Whether the real model now
produces a passing set is **not established until you run it**.

One case, real planner, real generation and real speech, with the trace on, under a
fresh run id (paid; speech is billed only if the items pass review):

```powershell
$env:ACTIVE_PRODUCTION_TRACE = '1'; npm run eval:run -- --run-id minna25-active-production2 --corpus evaluation/corpus/minna-lesson25-pilot.json --case active-production-tara-temo --planner ai --generation real --speech real --allow-paid-calls
```

To read the items first without paying for speech, use the same command with
`--speech mock` and a different `--run-id`. Then read what happened, whether the run
succeeded or not:

```powershell
[Console]::OutputEncoding = [Text.Encoding]::UTF8
npm run trace:active                      # attempt by attempt, with the rejected items
npm run eval:review -- --run minna25-active-production2   # listen, if an episode was produced
```

In the report, look at each rejected item and judge the reviewer yourself: if the
Japanese model really does say what the Russian cue asks, the reviewer is too
strict for that case; if not, the generator is. `docs/ACTIVE_PRODUCTION_DRILL.md`
("Repair" and "Diagnostic trace") explains the report. Send the report text, not the
trace file.

## Review sheet
Copy this section into a new file, for example
`docs/MINNA_LESSON25_PILOT_REVIEW.md`, and fill it in there so the blank sheet
stays reusable. Record the run id or the episode names, and the date.

Score each cell 1–5: 1 = unusable, 2 = weak, 3 = acceptable, 4 = good,
5 = excellent. Write `n/a` where a criterion does not apply. Do not average the
scores. A row of fours with one critical failure is a failed episode.

| Criterion | What to check | 1 guided ～たら／～ても | 2 guided contrast | 3 progressive | 4 dialogue | 5 active production |
| --- | --- | --- | --- | --- | --- | --- |
| Japanese naturalness | Would a native speaker say each model sentence this way, in this situation? | | | | |
| Grammar and acceptable alternatives | Forms are built correctly. Explanations and translations match the Japanese. Where two forms are both natural, neither is called wrong. | | | | |
| Learner-level fit | Vocabulary and grammar stay within lessons 1–25 and です／ます, or anything beyond is explained. | | | | |
| Independent production before the answer | How many times did you have to say Japanese yourself before hearing it, and could you? Write the count you experienced. | | | | |
| TTS and pause usability | Voices read the right language, pronunciation of the target forms is right, pauses are long enough to answer and short enough to keep pace. | | | | |
| Usefulness for spontaneous conversation | After this episode, could you say these things unprompted in a real conversation? | | | | |
| Critical failures (codes below) | List every code that occurred, or `none`. | | | | | |
| Verdict | `accept`, `needs_work` or `reject`. Any critical failure rules out `accept`. | | | | | |

### Critical failures

One occurrence is enough. Note the case, the sentence, and roughly where in the
episode it happens.

| Code | Critical failure | Where to look |
| --- | --- | --- |
| CF1 | Unnatural or incorrect Japanese presented as the model answer. | All cases. |
| CF2 | A valid alternative is corrected as wrong, or the lesson states a rule that excludes a natural form. | Case 2 above all: the contrast rows and the final quiz. |
| CF3 | A prompt that should make you produce Japanese is followed by its answer with no usable pause. | Cases 1, 2 and 5: the Russian-to-Japanese section, and every cue of case 5. For cases 3 and 4 see the note below. |
| CF4 | Serious level drift: the episode depends on grammar or vocabulary well beyond lesson 25 without explaining it. | All cases, most of all the end of case 3. |
| CF5 | A wrong explanation or a translation that does not match the Japanese. | Cases 1 and 2. |
| CF6 | Audio that defeats the exercise: text read by the wrong-language voice, a mispronounced target form, or speech that is cut off. | All cases. |

Note on CF3 for cases 3 and 4: these formats play the Japanese straight after
the Russian meaning by design (see [Known before listening](#known-before-listening)).
Do not mark that as a generation defect. Record instead, under "Independent
production", whether the missing chance to answer first made the episode
noticeably less useful to you. That is a product finding about the format.

### Observations

| Case | What worked | What did not | Example (quote the sentence) |
| --- | --- | --- | --- |
| 1 | | | |
| 2 | | | |
| 3 | | | |
| 4 | | | |
| 5 | | | |

## Deciding what to build next

Pick the single largest obstacle the review demonstrated and open one issue for
it. Suggested mapping:

| What the review showed | Where the next issue should look |
| --- | --- |
| CF1, CF2 or CF5 in a guided lesson | The guided lesson's analysis, content and semantic-review prompts. |
| CF1 in case 3 or 4 | That format's generation prompt and linguistic reviewer. |
| CF4, or level scored low across cases | How the learner's level reaches the generators (the built-in `genki_16` label above). |
| Cases 3 and 4 scored low on independent production and on usefulness | Whether those formats need an answer-first step, or whether guided lessons should carry the speaking practice. |
| Pauses too short or too long | The timing policy of that format's episode builder (`PRODUCTION_WINDOW` for case 5). |
| Case 5 cues hint at the form, are vague, or the models are unnatural | `activeProductionDrillPromptBuilder.js` and the review checks in `activeProductionDrillReviewer.js`. |
| CF6 or low TTS scores | Voices, speeds and pronunciation handling. |
| Generation failed for a case | That failure, before anything else. |

If nothing stands out and the episodes are useful, the next step is to use the
app after the next few lessons and see whether that holds.

## Status of this checkpoint

Checked offline when this pilot was added: the pilot corpus validates, all four
cases run through the real pipeline in mock modes, and all four can be generated
and opened from the browser form in mock modes. Case 5 (Active Production Drill)
was added later and passes the same offline checks; it has not been generated with
real AI or real speech either.

Not done, and not claimed: no real AI content and no real speech were generated,
and nobody has listened to a pilot episode. Everything about naturalness,
correctness, level and usefulness is still open until the review sheet is
filled in.
