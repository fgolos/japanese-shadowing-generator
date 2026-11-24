# Dialogue Practice Format (Finalized)

This document defines the finalized canonical Dialogue Practice contract for episode_v1 podcast drill generation.

## Canonical envelope

- formatVersion: episode_v1
- format: podcast_drill
- episode_type: dialogue_practice

Legacy compatibility:

- podcast_drill_real requests remain supported.
- free_topic + dialogue_practice now resolves to canonical episode_type dialogue_practice.
- legacy shadowing_marathon episode_type remains accepted for compatibility but is no longer the canonical route for this practice format.

## Exact section order

Dialogue Practice episodes must contain exactly these five sections, in this order:

1. brief_intro
2. natural_dialogue_first
3. guided_dialogue
4. natural_dialogue_final
5. brief_outro

## Stage announcements (issue #73)

Instead of one long upfront instruction, each of the three stages is announced in
Russian immediately before it starts:

1. brief_intro — "Сначала послушай весь диалог." (the invitation to the first full listen)
2. first step of guided_dialogue — "Теперь повторяй каждую реплику: сначала медленно, потом в обычном темпе."
3. first step of natural_dialogue_final — "А теперь послушай диалог ещё раз целиком."

Nothing is announced between the Japanese lines of a continuous stage, and no
announcement uses English. The texts are code-owned constants in
`dialoguePracticeEpisodeBuilder.js`; the contract validator requires the two
stage-opening steps (`narrator_ru`, listen-only, zero pause, Russian-only text)
but does not pin the exact wording.

## Section rules

### 1) brief_intro

Exactly 1 spoken step:

- role: `narrator_ru` (`ru-RU-SvetlanaNeural`, locale `ru-RU`)
- one short Russian sentence inviting the learner to listen to the whole dialogue
- Russian-only text: no English, no Japanese, no Latin letters; it never mentions the scenario

There is no Japanese or English introduction and no long scenario-wide instruction.

- interaction: listen
- expectsLearnerResponse: false
- pauseAfterMs: 0

### 2) natural_dialogue_first

- Japanese-only dialogue lines.
- Japanese speaker roles only.
- Natural speed.
- No learner pauses.
- No narration.

Per step:

- interaction: listen
- expectsLearnerResponse: false
- pauseAfterMs: 0

### 3) guided_dialogue

The first step is the Russian stage announcement (`gd-stage-ru`): `narrator_ru`,
listen-only, zero pause, Russian-only text. Then, for each dialogue line, this
exact triplet:

1. Russian meaning
- role: `narrator_ru`
- the line's `russianMeaning`: Russian (Cyrillic) only, no Japanese characters, not study narration
- any length: a short reply such as "Да." is a correct cue, there is no minimum
- interaction: listen
- no learner pause

2. Japanese clear pass
- role: same Japanese speaker as source line
- text: same Japanese line text
- slower speed
- interaction: repeat
- expectsLearnerResponse: true
- pauseAfterMs > 0

3. Japanese natural pass
- role: same Japanese speaker as source line
- text: exactly identical to clear pass text
- natural speed
- interaction: shadow
- expectsLearnerResponse: true
- pauseAfterMs > 0

### 4) natural_dialogue_final

The first step is the Russian stage announcement (`nd2-stage-ru`): `narrator_ru`,
listen-only, zero pause, Russian-only text. The remaining steps must match
natural_dialogue_first exactly:

- same line count
- same order
- same speaker role per line
- same Japanese text per line

And:

- natural speed
- no learner pauses
- no narration

### 5) brief_outro

Exactly 1 spoken step:

- role: `narrator_ru`
- one short Russian line ("На сегодня всё."), Russian-only text

No summary or encouragement speech. Nothing is spoken between dialogue lines in the two natural passes.

The step:

- interaction: listen
- expectsLearnerResponse: false
- pauseAfterMs: 0

## Shared language constraints

- `narrator_ru` spoken text must be Russian-only. No spoken segment uses English or `narrator_en`.
- Japanese speaker spoken text must be Japanese-only.
- No romaji.
- No mixed-language spoken segments.
- Japanese speakers keep their roles: speaker A is `speaker_female_ja`, speaker B is `speaker_male_ja`, in all three stages.

The boundary and cue rules live in a dialogue-specific validator in
`episodeV1Contract.js`. The English-narrator boundary rules of Transformation and
Vocabulary are unchanged.

## Timing

Pauses exist only in the guided stage, and the windows are derived from how long the
line takes to say. A line is scored in speech units (about one mora each: kana 1,
kanji 2, a comma 2, small ゃゅょ 0) at 135 ms per unit, which gives its natural-speed
duration; an explicit `estimatedJapaneseSpeechDurationMs` replaces that estimate.

After each model line the learner gets one window, the same after the slow sample
(repeat, 0.9x) and after the natural sample (shadow):

`1000 ms + 1.5 x natural line`, capped at 8000 ms.

Short replies stay short ("はい。" gets about 1.4 s), a 14-unit line about 3.8 s, and long
lines reach the cap (the episode schema allows at most 10000 ms of silence after a
step). Issue #72 asked for a longer window after the slow sample and a shorter one
after the natural sample. The owner's real listens overruled that: a window twice as
long for the slow sample was too long, and a shorter one (1.3 x the slow line) was
too short, while 1000 ms + 1.5 x the natural line felt right after both. So the two
are deliberately equal, a conscious deviation from the issue wording; the tests pin
that equality. The numbers remain a hypothesis from listening feedback, not a
validated optimum; the constants are at the top of
`dialoguePracticeEpisodeBuilder.js`. The two natural passes have zero pauses, so the
first and last continuous listenings contain no learner windows. Longer windows only
lengthen future audio: already published MP3s are not regenerated. The windows are
silence the assembler inserts and the timing map is built from the assembled audio, so
text sync follows them exactly.

## Japanese meta-language rejection

Dialogue Japanese text must not contain instructional/meta-language phrases such as:

- 例文
- 文法
- 文型
- パターン
- 練習 / 復習 / 確認 (instructional usage)

Invalid output must be rejected (and regenerated by bounded retry where available), not lexically rewritten.

## Generation design

Pass 1 model output is structured data, not final SSML:

{
  "title": "...",
  "lines": [
    {
      "speaker": "A",
      "russianMeaning": "...",
      "japaneseText": "..."
    },
    {
      "speaker": "B",
      "russianMeaning": "...",
      "japaneseText": "..."
    }
  ],
  "scenarioRu": "..."
}

`russianMeaning` is a faithful, idiomatic Russian translation of the Japanese line
(same meaning, tense, polarity, politeness, nuance). `scenarioRu` is a short
Russian label used only as reviewer context and in the trace; it is never spoken.
The old `englishMeaning`, `scenarioEn` and `scenarioJa` fields no longer exist.

**The scenario label is repaired, not enforced by retry.** `scenarioRu` must be one Russian phrase: at most 80
characters and 12 words, one sentence, one line, no Japanese script. Because it is a technical label, a candidate
whose label breaks these rules is not rejected (that cost up to three paid attempts). The validator
(`repairScenarioRu` in `dialoguePracticeStructuredValidator.js`) only deletes text: Japanese script and bracketed
Japanese, everything after the first sentence, and words over the limits (a cut never ends on a dangling
preposition or conjunction). The candidate then carries the diagnostic `scenario_ru_repaired`. A good label is left
untouched. When no Russian is left (English or Japanese only) the candidate fails with
`PODCAST_DRILL_PASS1_INVALID_SCENARIO_RU` and a concrete reason in the diagnostics (`scenario_not_russian`,
`scenario_has_japanese`, `scenario_not_one_short_phrase`); the Windows app then says the problem is the service
label of the scenario, not the grammar. Every check of the Japanese lines, their Russian meanings and both
reviewers is unchanged.

**Connection failures are retried.** A dropped connection (`fetch failed`, reset, DNS), a 408/429/5xx answer from the
model service is retried inside `callRealProvider` (`providerAdapter.js`) up to two times after 1 s and 3 s, for
every generator and reviewer call. A rejected request (other 4xx) and a timeout are not retried. Before this, one
network hiccup on the third attempt threw away the two paid attempts before it. `PROVIDER_TRANSIENT_RETRY_DELAYS_MS`
(comma separated milliseconds, empty to disable) overrides the waits; tests use `1,1`. The Windows app reports
`PROVIDER_ERROR` as «не удалось связаться с сервисом генерации», not as a planning failure.

Structural validation of `russianMeaning`: Cyrillic, no Japanese characters, no
English clauses (see below), one sentence (an ellipsis such as "Ну... хорошо." is one sentence), and not study
narration such as "Повторяй за мной" (`PODCAST_DRILL_PASS1_INSTRUCTION_AS_MEANING`).
This is a lexical guard only: that the Russian actually translates the Japanese is
judged by the strict line reviewer (`russianMeaningAligned`), which also checks
register and treats an equally short reply as correct.

**Register.** The Russian register (ты or вы, and the matching tone) is chosen from the
speakers' relationship and the situation, not from the Japanese verb form. です/ます
between friends or acquaintances may well be ты; casual speech to a stranger or a
superior may call for вы. Neither the generator prompt nor the reviewer maps Japanese
forms to pronouns. The reviewer fails a register that does not fit the relationship,
changes the tone or degree of respect, or is inconsistent through the dialogue, and
does not fail a line merely because です/ます became ты.

**English inside the Russian.** "Да, I'll come tomorrow." is rejected
(`PODCAST_DRILL_PASS1_INVALID_RUSSIAN_MEANING`, and by the episode contract for a
guided cue). Names and established terms in Latin letters are fine: Wi-Fi, IKEA,
iPhone, Apple Store, PDF, e-mail. The rule is lexical: common English words, four or
more Latin words, or a Latin word written entirely in lowercase (except a short list
such as Wi-Fi and e-mail) count as English. A rare phrase of three or fewer
unfamiliar capitalised Latin words can pass the structural check; the strict line
reviewer is the semantic backstop.

Deterministic builders/assemblers expand each line into:

- natural_dialogue_first line
- guided_dialogue RU/clear/natural triplet
- natural_dialogue_final line

Stable step IDs must remain deterministic so playback instance IDs keep stable mapping for transcript sync and seek behavior.

## Linguistic review (two independent gates)

After deterministic structural validation, generated dialogue passes through two
independent, provider-backed review gates. Both must approve. Neither gate can
rewrite dialogue content; each returns only booleans plus a stable, machine-
readable code. Reviewer free text is never threaded into regeneration prompts or
public diagnostics. It can be read in one place only: the opt-in local trace
(see "Diagnostic trace" below).

### Gate 1 — per-line review

`server/generation/dialoguePracticeLinguisticReviewer.js`, run through the shared
item-review runner. Judges each line against its immediate context (natural
Japanese, Russian alignment, coherence with the previous line, register/speaker
consistency, learner boundary, no meta-language, no duplication, arc support,
no unresolved final question).

Each reviewed line is validated as a **closed check set** (`perItemStrictChecks`):
the response must carry exactly the declared checks — a missing, extra, or
non-boolean check fails the response as malformed rather than being tolerated.
The reviewer still returns a free-text `reason` when a line is invalid (required
by the runner), but the generator ignores that prose and builds regeneration
feedback from our own data only: the numeric line position, the generator's own
rejected Japanese line (each attempt is a fresh sample, so a bare position says
nothing), and each failing check name with a fixed explanation, for example
`line 3 ("..."): naturalJapanese (the Japanese must be natural, ...)`.

Each candidate is judged on its own: the line reviewer is **not** shown feedback
from earlier attempts, whose line numbers refer to a different candidate. It is
shown the speaker of the previous line, because a line may follow the same
speaker. `grammarFocusUsedNaturally` fails only when the focus is misused,
unnatural or forced; a line that does not use the grammar focus is fine, in line
with the generator prompt ("natural, not forced") and the pilot request ("not in
every line").

Failure policy:

- reviewer unavailable / transport error → fail closed
  (`PODCAST_DRILL_PASS1_REVIEWER_UNAVAILABLE`);
- malformed after bounded retries → fail closed
  (`PODCAST_DRILL_PASS1_REVIEW_INVALID`), no regeneration on an uninterpretable
  response;
- content rejection → bounded regeneration with prose-free feedback, then
  `PODCAST_DRILL_PASS1_REVIEW_REJECTED` if unresolved.

An attempt that fails structural validation (not valid JSON, wrong line count,
ends on a question, and so on) is also fed back, with a fixed explanation, so the
next attempt is never given a previous attempt's stale feedback.

Attempts are capped at three, unchanged.

### Gate 2 — whole-conversation review

`server/generation/dialoguePracticeConversationReviewer.js`, run **only after
every line passes Gate 1**, on a separate validation path (one verdict object,
not a line item). It judges the dialogue end to end with a closed set of checks:

- `openingNatural`
- `turnSequenceCoherent`
- `noUnexplainedTopicJump`
- `speakerRolesConsistent`
- `registerConsistentAcrossDialogue`
- `communicativeObjectiveAchieved`
- `endingResolved`
- `overallNaturalConversation`

Line approval is insufficient when the conversation verdict is invalid, and a
coherent arc cannot rescue a rejected line. The verdict is a single object with
the closed check set above plus a `reasonCode`: `null` when valid, otherwise
EXACTLY ONE code from a fixed allowlist (`OPENING_UNNATURAL`,
`TURN_SEQUENCE_INCOHERENT`, `UNEXPLAINED_TOPIC_JUMP`,
`SPEAKER_ROLES_INCONSISTENT`, `REGISTER_INCONSISTENT`,
`COMMUNICATIVE_OBJECTIVE_NOT_ACHIEVED`, `ENDING_UNRESOLVED`,
`UNNATURAL_CONVERSATION`). The reviewer never emits prose; only the stable code
is echoed back on regeneration.

Failure policy:

- reviewer unavailable / transport error → fail closed
  (`DIALOGUE_CONVERSATION_REVIEWER_UNAVAILABLE`);
- malformed after bounded retries (unparseable, wrong check set, or a
  non-allowlisted `reasonCode`) → fail closed
  (`DIALOGUE_CONVERSATION_REVIEW_INVALID`), no regeneration;
- content rejection → bounded regeneration echoing only the stable
  `reasonCode`, then `DIALOGUE_CONVERSATION_REVIEW_REJECTED` if unresolved.

Both gates are grammar- and topic-agnostic: no keyword routing, dictionaries, or
hardcoded answers in production. Mock mode uses deterministic offline verdicts.

## Diagnostic trace

A failed generation reports only codes. Ordinary diagnostics (also in a saved
`response.json`) now carry, as bounded codes with no Japanese text and no reviewer
prose:

- the rejected line and failing checks of the last attempt:
  `attempt_3_rejected_line_5=naturalJapanese+registerConsistent`;
- one outcome per attempt, so a repeated problem is visible:
  `attempt_1_outcome=structural:PODCAST_DRILL_PASS1_INVALID_JSON`,
  `attempt_2_outcome=line_review_rejected:line_5=naturalJapanese`,
  `attempt_3_outcome=conversation_review_rejected:ENDING_UNRESOLVED`.

For the actual sentences, enable the trace. It is **off by default** and never
written when `NODE_ENV=production`. One JSON file per request is written to
`runtime/traces/dialogue-practice/` (git-ignored; override with
`DIALOGUE_PRACTICE_TRACE_DIR`). For every attempt it records the feedback carried
into the prompt, the structurally validated candidate (position, speaker,
Japanese, Russian meaning), the structural status, the per-line review (every
check, the rejected positions, the reviewer's explanation), the
whole-conversation review (status, `reasonCode`, failed checks, or that it did not
run), and the feedback sent into the next attempt.

What it never records: prompts, provider envelopes or headers, credentials,
environment configuration. Every value passes the shared redactor, strings and
file size are capped, and a failure to write never affects generation. The
reviewer's explanation is private to this file and capped at 400 characters; it is
never used in a prompt or a public diagnostic. The trace is never returned by an
endpoint or included in evaluation reports, and it contains your request text and
the generated dialogue, so send the report text rather than the file.

```powershell
[Console]::OutputEncoding = [Text.Encoding]::UTF8
npm run trace:dialogue                      # newest trace, readable report; no provider call
npm run trace:dialogue -- <path-to-trace>   # a specific file
```

A run made before this existed has no trace: its candidate cannot be recovered.
Only runs started with `DIALOGUE_PRACTICE_TRACE=1` can be inspected.

| What the report shows | Where the repair belongs |
| --- | --- |
| The same line and check on all three attempts | Read the line. If it is genuinely wrong, the generator prompt; if it is fine, the reviewer wording for that check. |
| Different lines or checks each attempt | Sampling variance; look at which check recurs. |
| `structural:` outcomes | The generator output shape or a structural rule. |
| Line review accepted, conversation rejected | The arc, via the `reasonCode`. |