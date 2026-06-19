# Transformation Drill Format

This document defines the finalized canonical Transformation Drill contract for episode_v1 generation.

## Canonical envelope

- formatVersion: episode_v1
- format: podcast_drill
- episode_type: transformation_drill
- content source route: textbook_screenshot + transformation_drill
- legacy compatibility route: generationFormat=textbook_exercise_drill_real

## Analyzer scope

- exerciseKind must be form_transformation.
- objective fields drive script construction:
  - objective.fromForm
  - objective.toForm
  - objective.mustPreserve
- Analyzer scope remains intentionally narrow to textbook form transformation exercises.

## Structured data model

Provider output must remain structured items only:

{
  "englishMeaning": "...",
  "sourcePromptJa": "...",
  "answerJa": "..."
}

The deterministic episode builder creates playback steps from structured items.

## Section order

Exactly three sections, in this order:

1. brief_intro
2. transformation_practice
3. brief_outro

### 1) brief_intro

Exactly two spoken steps:

1. narrator_en
  - explains source form -> target form transformation
  - explains learner action: hear source, answer in pause, then repeat and shadow correct answer
2. speaker_*_ja
  - natural Japanese explanation of the same transformation objective and learner action

Both lines must describe the analyzed transformation objective.

### 2) transformation_practice

Each item is exactly four steps in this sequence:

1. English meaning
  - role: narrator_en
  - language: English only
  - interaction: listen
  - pauseAfterMs: 0
2. Japanese source prompt
  - role: speaker_*_ja
  - source form from analyzed exercise
  - interaction: answer
  - expectsLearnerResponse: true
  - thinking pause scales by source sentence length
3. Japanese answer clear pass
  - role: same speaker_*_ja as source
  - transformed target form
  - interaction: repeat
  - clear/slower synthesis speed
  - expectsLearnerResponse: true
  - learner pause scales by answer length
4. Japanese answer natural pass
  - role: same speaker_*_ja as source
  - text must be identical to clear pass
  - interaction: shadow
  - natural synthesis speed
  - expectsLearnerResponse: true
  - learner pause scales by answer length

Do not use repeatCount=2 for answer playback because clear and natural passes have different interactions and synthesis speeds.

### 3) brief_outro

Exactly two spoken steps:

1. narrator_en summary and encouragement
2. speaker_*_ja summary and encouragement

Both summarize the same analyzed transformation objective.

## Validation requirements

Every item must satisfy:

- sourcePromptJa and answerJa differ
- sourcePromptJa uses required source form
- answerJa uses required target form
- deterministic checks enforce objective.mustPreserve structure constraints, including tense/polarity preservation guardrails
- one sentence in sourcePromptJa and one sentence in answerJa
- englishMeaning is English only
- Japanese fields are Japanese only
- no Japanese grammar/meta-language in Japanese fields
- no duplicate sourcePromptJa+answerJa pairs
- no duplicate answerJa

Meaning alignment is model-dependent and may still require manual review for nuanced semantic drift.

Regression guardrails include:

- noun/na-adjective polite->plain: 先生です->先生だ, 静かでした->静かだった
- negative noun/na-adjective: 先生じゃありません->先生じゃない, 静かじゃありませんでした->静かじゃなかった
- i-adjective: 近いです->近い, 近くありませんでした->近くなかった
- verb: 行きます->行く, 行きませんでした->行かなかった
- reject invalid i-adjective family such as 近くじゃありませんでした / 近くじゃなかった

## No item duplication

- Do not cycle or duplicate items to fill duration.
- Provider generation must return enough unique valid items for requested duration.
- If enough unique valid items cannot be produced, generation fails clearly.

## Transcript behavior

The transcript should present each transformation item as:

- English meaning
- Japanese source prompt
- Japanese answer repeated unit (clear + natural passes)

Playback mapping still preserves one-to-one mapping to underlying playback instances for seeking and highlighting.
