# Milestone 3 Phase 1: Playback-Instance Expansion and Synthesis Planning

## Scope

This phase adds deterministic server-side planning primitives only:

- expand authoring segments into concrete playback instances using `repeatCount`
- build a synthesis plan that deduplicates identical speech requests

No Azure Speech calls, audio generation, WAV handling, MP3 encoding, ffmpeg integration, API response changes, or frontend changes are included in this phase.

## Authoring segment vs playback instance

Authoring segments are model-authored script units in `lesson.sections[].segments[]`.

Playback instances are concrete occurrences that the player/audio pipeline will execute:

- one playback instance per repetition occurrence
- stable identity `instanceId = {sourceSegmentId}__{occurrence}`
- global playback order via zero-based `playbackIndex`

Example:

- source segment `segment-7` with `repeatCount=3`
- playback instances: `segment-7__1`, `segment-7__2`, `segment-7__3`

## Why expansion happens before synthesis

`repeatCount` is authoring metadata, not a concrete playback timeline. Expanding first gives an explicit ordered list of what will be played, allowing later phases to attach synthesis artifacts and synchronization data to concrete playback units.

## Why synthesis requests are deduplicated

Many playback instances can require the same spoken output. Deduplication avoids redundant synthesis work while preserving exact playback mapping.

Synthesis identity includes all output-affecting fields:

- text
- synthesisSpeed
- voice
- locale
- outputFormat
- synthesis settings version

If any of these differ, synthesis is not shared.

## Output structures in this phase

Playback expansion output:

- ordered `playbackInstances[]`
- each item includes `instanceId`, `sourceSegmentId`, section metadata, `playbackIndex`, `occurrence`, and segment playback metadata

Synthesis planning output:

- `synthesisRequests[]`: deduplicated synthesis requests with deterministic keys
- `instanceToSynthesis[]`: one mapping entry per playback instance

## Defensive behavior

Even with schema-validated input, Phase 1 fails clearly for:

- missing lesson sections
- missing segment id
- invalid `repeatCount`
- empty text
- invalid `synthesisSpeed`
- duplicate source segment ids

## What remains for next phase

- Azure Speech integration
- synthesis execution and file materialization
- audio format handling and conversion pipeline
- assembly of lesson-level audio artifacts
- synchronization generation from synthesized playback timeline
- API/frontend integration for generated audio and playback