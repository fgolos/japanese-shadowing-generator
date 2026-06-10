# Technical Design Draft

## Scope and intent

This draft revises the prior technical proposal using the provided product decisions and simplification constraints.

It does not include application code, framework initialization, package installation, or cloud provisioning.

---

## Labeling legend

- Requirement: confirmed product requirement from the functional specification and/or explicit product decisions.
- Recommendation: proposed implementation choice.
- Assumption: practical inference not fully fixed by requirements.
- Remaining uncertainty: item still needing validation or product confirmation.

---

## 1) Revised recommended architecture

### Requirement

- Single private user product.
- No microservices.
- Managed cloud target for final app, accessible on laptop and iPhone.
- Local development must remain fully functional.
- Do not assume managed SQL, dedicated queue, or separate worker deployment are required.

### Recommendation

Use a single-application monolith architecture first:

- One web application process hosts:
  - UI pages (generation, lesson player, library, settings),
  - API endpoints,
  - generation pipeline orchestrator.
- Background jobs run inside the same application process using an internal job runner.
- Metadata persistence:
  - local/dev: JSON files or SQLite file,
  - production minimal path: SQLite file for metadata (single instance) plus object storage for MP3/script artifacts.
- Lesson script segments and synchronization timing stored as structured JSON documents per lesson version.

This satisfies low complexity and low fixed cost for one-user use while still supporting retries and partial failure handling.

### Assumption

- Generation volume is low enough that one lesson generation at a time (or very low concurrency) is acceptable in early release.

### Remaining uncertainty

- Expected daily generation volume is not yet quantified; this affects when to adopt a queued worker split.

---

## 2) Simplest viable deployment option

### Requirement

- Managed cloud deployment in final app.
- Accessible from laptop and iPhone.
- Lowest complexity and lowest fixed monthly cost preference.

### Recommendation

Deploy a single managed web service instance that runs both web/API and in-process background generation, with object storage for downloadable artifacts.

Minimal production stack:

- Managed web app runtime (single instance).
- Object storage bucket for MP3 and TXT artifacts.
- Metadata in local SQLite file on persistent attached storage for single-user scope.
- HTTPS + custom domain.

Why this is simplest:

- No separate queue service.
- No separate worker deployment.
- No mandatory managed SQL instance.
- Lowest fixed service count while still enabling cloud access from iPhone and laptop.

### Assumption

- Platform offers persistent disk/volume suitable for a single SQLite file.

### Remaining uncertainty

- Exact hosting vendor/platform choice remains open and should be selected by fixed monthly cost, persistence support, and operational simplicity.

---

## 3) More robust alternative and when it becomes necessary

### Requirement

- Compare minimal single-application architecture against a more robust queued-worker architecture.

### Recommendation: robust option

Move to a monolith plus queue-worker split when needed:

- Web/API app receives requests and stores state.
- Dedicated queue for generation jobs.
- Separate worker process consumes jobs.
- Metadata moves to managed relational database when concurrency/reliability demands increase.

### Trigger conditions for migration

Adopt the robust option when one or more are observed consistently:

- Frequent job interruption due to app restarts/deployments.
- Need for concurrent generation beyond what in-process jobs can safely handle.
- Noticeable UI/API slowdown during generation.
- Recovery complexity from partial failures grows.
- Need for stronger durability guarantees and operational observability.

### Trade-off summary

- Minimal single-app:
  - Pros: lowest fixed cost, fastest delivery, low operational complexity.
  - Cons: weaker isolation between web traffic and generation jobs.
- Robust queued-worker:
  - Pros: better reliability and scaling for long-running generation.
  - Cons: more services, higher fixed cost, higher ops complexity.

---

## 4) Specific recommended technologies with reasons

### Requirement

- Keep technology choices simple and practical for one private user.

### Recommendation

Frontend and player:

- Responsive web UI using standard browser audio element.
- Transcript synchronization with timeupdate events and timestamp map lookup.
- Reason: maximum compatibility on laptop and iPhone Safari without native apps.

Backend:

- Single server application exposing JSON API + server-rendered or SPA-compatible frontend.
- Reason: one deployable unit lowers complexity.

AI script generation:

- LLM API with strict structured JSON output schema.
- Reason: consistent downstream segmentation, validation, and editing.

Text-to-speech:

- Single fixed Japanese neural voice in prototype.
- Reason: aligns with product decision and reduces QA/cost variability.

Audio assembly:

- Server-side segment concatenation with configured pauses and repetition rules.
- No loudness normalization initially.
- Reason: deterministic output and sync timing; normalization is deferred unless testing shows level inconsistency.

Artifact storage:

- Object storage for MP3 and TXT files.
- Reason: durable downloads, simple iPhone sharing/download behavior.

Metadata storage:

- Start with SQLite or JSON-backed persistence in local/dev and minimal production.
- Reason: avoids mandatory managed SQL in first release.

### Assumption

- Chosen hosting platform supports running required audio assembly tooling in the app runtime.

### Remaining uncertainty

- Exact TTS and LLM providers should be chosen after short quality and cost comparison tests on Japanese output.

---

## 5) Minimal first-version data model

### Requirement

- Prefer structured JSON for lesson segments and timing initially.
- Design for one private user.

### Recommendation

Use a compact model with one main lesson record and version records.

Lesson:

- lesson_id
- topic_original
- title
- status
- created_at
- updated_at
- requested_duration_sec
- actual_duration_sec
- latest_version_id
- last_error_user_message

LessonVersion:

- version_id
- lesson_id
- mode (full, audio_only, alternative)
- settings_snapshot_json
- script_json
- sync_map_json
- synthesis_plan_json
- artifact_audio_mp3_path
- artifact_script_txt_path
- generation_report_json
- created_at

Preferences (single-user):

- defaults_json

Status history (optional but recommended):

- event_id
- lesson_id
- version_id
- stage
- status
- timestamp
- detail_json

### script_json recommended shape

- title
- sections[]
- segments[] where each segment has:
  - segment_id
  - section_type
  - text_japanese
  - chunk_type (sentence or phrase)
  - repeat_count
  - pause_after_ms
  - synthesis_speed

### sync_map_json recommended shape

- segments[] where each entry has:
  - segment_id
  - start_ms
  - end_ms
  - display_text

### Assumption

- JSON fields remain maintainable at one-user scale and first-release scope.

### Remaining uncertainty

- If future analytics/search by script content is needed, some JSON parts may later be indexed or normalized.

---

## 6) Generation pipeline and status model

### Requirement

- Show clear progress stages.
- Handle partial failures, retries, and recovery.
- Preserve topic/settings.
- Distinguish synthesis speed from playback speed.

### Recommendation

Pipeline stages:

1. ValidateInput
2. GenerateScript
3. ValidateScript
4. PlanSegmentsAndPauses
5. SynthesizeSegments
6. AssembleAudio
7. BuildTimingMap
8. ValidateOutputs
9. PublishArtifacts
10. Complete

Status model:

- draft
- queued
- generating_script
- validating_script
- generating_audio
- assembling_audio
- building_sync
- finalizing
- completed
- partial_failed
- failed

Retry and recovery behavior:

- Automatic retry with backoff for transient provider failures.
- Manual retry actions:
  - Retry full generation,
  - Retry audio only.
- Checkpointed stage outputs in version record to resume safely.
- Idempotency token on generate request to prevent duplicate lessons from repeated clicks.

### Synthesis speed vs playback speed

- Synthesis speed:
  - stored in lesson settings snapshot,
  - applied at generation time to segment audio.
- Playback speed:
  - runtime player control only,
  - does not regenerate lesson assets.

### Assumption

- In-process job runner is sufficient for early retry/recovery needs.

### Remaining uncertainty

- Exact retry limits and timeout thresholds should be tuned after first integration tests.

---

## 7) Audio assembly and synchronization design

### Requirement

- Mixed segmentation strategy.
- Primarily natural phrase-level segments.
- Short sentences may remain one segment.
- Longer sentences should split into natural grammatical or breathing chunks.
- Word-level highlighting not required.
- Duration tolerance is plus or minus 10 percent.
- MP3 required for first release.

### Recommendation

Segmentation strategy:

- Start from section and sentence structure.
- For each sentence:
  - keep as single segment if short and naturally speakable in one breath,
  - split into phrase chunks when long or rhythmically dense.
- Chunk boundaries should follow natural Japanese particles/phrase breaks when possible.

Assembly process:

- Synthesize segment audio in script order using fixed voice and configured synthesis speed.
- Insert pauses according to section and segment settings.
- Concatenate into one MP3 output.
- Do not normalize loudness by default.
- Run validation checks for clipping, missing segments, ordering, and duration window.

Synchronization:

- Compute cumulative start/end millisecond offsets during assembly.
- Store sync_map_json for UI highlighting.
- In player:
  - map current playback time to active segment,
  - auto-scroll to active segment unless user temporarily overrides scrolling,
  - click segment to seek.

Duration targeting:

- Pre-estimate target speaking time by section template and segment count.
- After assembly, enforce acceptance window of plus or minus 10 percent from requested duration.
- If outside window:
  - mark partial_failed with duration_out_of_range,
  - offer regenerate action.

### Assumption

- Segment-level offsets are sufficiently stable for phrase-level highlighting on browser players.

### Remaining uncertainty

- Segmentation heuristics may need iterative tuning for naturalness across grammar-heavy topics.

---

## 8) Security and secret-handling approach

### Requirement

- Private use, no public sharing by default.
- Deletion behavior must be clear.
- Authentication required in later milestone before production release.

### Recommendation

Security baseline:

- Enforce HTTPS in production.
- Private authentication for single user (email/password or passwordless link).
- Session cookies with secure and httpOnly flags.
- Server-side authorization checks on all lesson/artifact endpoints.

Secrets:

- Keep LLM/TTS API keys only in environment variables or hosting secret manager.
- Never embed secrets in frontend code.
- Redact secrets from logs and error responses.

Artifact access:

- Use private object storage by default.
- Serve downloads via authenticated API or short-lived signed URLs.

Deletion and retention:

- Completed lessons retained until manual delete.
- Temporary abandoned artifacts auto-cleaned after 7 days.
- Deletion should remove both metadata and related artifacts.

### Assumption

- Hosting platform supports secure secret storage and HTTPS termination.

### Remaining uncertainty

- Final auth mechanism choice should balance simplicity with secure account recovery.

---

## 9) Local-development approach

### Requirement

- Local development must be fully functional.
- Milestone 1 must be mock interactive prototype without AI/TTS/database/auth/cloud.

### Recommendation

Local mode structure by milestone:

- Milestone 1:
  - Static sample lesson JSON and static audio file.
  - No external services.
  - Demonstrate player behaviors and download controls.
- Milestones 2-3:
  - Add provider adapters with mock/fake modes and real modes.
  - Persist lesson metadata in local JSON files or SQLite.
- Milestones 4-5:
  - Add local lesson library persistence and retry simulation.
- Milestone 6 readiness:
  - Same app code path configurable for local and cloud via environment flags.

Developer experience recommendations:

- Keep provider integrations behind interface adapters so mock mode is easy.
- Store fixtures for script_json and sync_map_json to run deterministic tests.
- Include local cleanup task for stale temporary artifacts.

### Assumption

- Local audio assembly tooling can run on development machines consistently.

### Remaining uncertainty

- Final local storage format choice (JSON file vs SQLite) can be finalized after Milestone 2 complexity is visible.

---

## 10) Revised milestone plan

### Requirement

Use the revised implementation order exactly.

### Milestone 1: local mock interactive prototype

- Build responsive lesson player prototype using static audio + static timing JSON.
- Demonstrate:
  - transcript highlighting,
  - auto-scroll,
  - click-to-seek,
  - seek synchronization,
  - playback-speed changes,
  - mobile layout,
  - download controls.
- Exclusions:
  - no AI,
  - no TTS,
  - no database,
  - no authentication,
  - no cloud integration.

### Milestone 2: real structured script generation and validation

- Implement real script generation to structured JSON.
- Add validation checks for:
  - topic relevance,
  - non-empty sections,
  - pedagogical progression,
  - basic level suitability heuristics.

### Milestone 3: real TTS, assembly, timing, MP3 download

- Implement segment-based TTS generation.
- Apply pause and repetition logic.
- Assemble final MP3.
- Generate sync timing map.
- Provide MP3 download.

### Milestone 4: persistence and lesson library

- Add persistent lesson/version storage.
- Add library with statuses and reopen.
- First-release search scope limited to title and topic.

### Milestone 5: retries, partial failure recovery, editing, regeneration

- Add status checkpoints and retry behavior.
- Add partial failure recovery paths.
- Add simple segment-based editing.
- Add regenerate full and regenerate audio-only flows.

### Milestone 6: private auth, production storage, cloud deployment, final iPhone testing

- Add private authentication.
- Finalize production artifact storage configuration.
- Deploy managed cloud production stack.
- Perform final iPhone validation for playback, sync UX, and downloads.

---

## 11) Estimated recurring cost categories

### Requirement

- Provide cost categories, favoring low fixed cost architecture.

### Recommendation

Fixed monthly categories:

- Managed web app runtime.
- Object storage baseline.
- Optional minimal monitoring/log retention.
- Optional auth provider cost (if not included in hosting platform).

Variable usage categories:

- LLM token usage for script generation and validation prompts.
- TTS character/audio generation usage.
- Storage growth from retained lesson artifacts.
- Download egress bandwidth.

Cost control recommendations:

- Keep one fixed voice in prototype.
- Keep default lesson duration near five minutes.
- Reuse successful script output for audio-only retries.
- Auto-delete abandoned temporary artifacts after 7 days.

### Assumption

- One-user usage keeps monthly fixed and variable costs modest.

### Remaining uncertainty

- Real cost profile depends strongly on chosen providers and regeneration frequency.

---

## 12) Remaining risks or decisions

### Requirement

- Clearly identify remaining risks and uncertainties.

### Risks

- Japanese level suitability cannot be guaranteed exactly to Genki Lesson 16 through automation alone.
- Phrase segmentation may still sound unnatural for some topics without iterative tuning.
- Provider outages or latency may impact generation reliability.
- Single-instance deployment has weaker isolation for long-running generation.

### Recommendation: level suitability approach

Use a practical multi-step guardrail approach:

1. Prompt constraints:
   - explicitly request Genki-16-approximate grammar/vocabulary ceiling and gradual complexity.
2. Structural checks:
   - enforce required lesson sections and progression from short/simple to natural-speed passages.
3. Heuristic checks:
   - flag uncommon kanji/advanced grammar patterns and excessive sentence length.
4. Regeneration path:
   - if checks fail, run one revision pass or mark partial_failed with user-friendly retry action.
5. Human control:
   - support segment-based edits and regeneration to correct edge cases quickly.

This encourages appropriate level output while acknowledging that exact textbook-lesson compliance cannot be guaranteed by AI.

### Remaining uncertainties needing confirmation

- Preferred hosting platform vendor (based on fixed cost and operational simplicity).
- Exact private authentication method in Milestone 6.
- Initial threshold values for level-suitability heuristics and duration-out-of-range handling.

---

## Requirements, recommendations, assumptions, uncertainty summary

### Requirements resolved in this draft

- Mixed phrase/sentence sync strategy, no word-level highlighting.
- Duration tolerance set to plus or minus 10 percent.
- One fixed Japanese voice for prototype.
- No furigana required in prototype.
- Segment-based editing only.
- First-release downloads limited to MP3 and plain-text Japanese script.
- Managed cloud target with full local development support.
- Completed lessons retained until manual deletion; temporary abandoned artifacts cleaned after 7 days.
- Library search first release limited to title and topic.
- Synthesis speed separated from playback speed.

### Core recommendations

- Start with minimal single-application managed deployment.
- Store script segments and timing as structured JSON initially.
- Defer normalization and architectural expansion until concrete operational signals appear.

### Key assumptions

- Low concurrency and single-user load in first release.
- Hosting platform supports persistent storage and required audio tooling.

### Remaining uncertainties

- Vendor/provider choices and final auth approach.
- Exact heuristic thresholds for level suitability and retry behavior.
