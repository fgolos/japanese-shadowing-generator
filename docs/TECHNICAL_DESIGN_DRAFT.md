# Technical Design Draft

## Scope and constraints

### Confirmed requirements

- Single private user product for first release.
- One-button generation from topic to complete lesson (script, audio, synchronized transcript, downloads, library).
- Mobile usability on iPhone.
- Phrase-level or sentence-level synchronization (word-level not required).
- Retry and partial-failure handling.

### Product decisions applied

- Synchronization uses a mixed strategy: natural phrase-level by default, short sentences may remain single segment.
- Duration tolerance is +/-10% of requested duration.
- One fixed Japanese voice in prototype.
- Furigana excluded from prototype.
- Editing is simple segment-based editing (no waveform editor).
- Downloads are MP3 audio + plain-text script only.
- Managed cloud for final production, local dev must remain fully functional.
- Completed lessons kept until manual deletion.
- Temporary abandoned artifacts auto-delete after 7 days.
- First-release search scope: title and topic only.
- Synthesis speed and playback speed are separate controls.

### Explicit non-goals for this draft

- No application code.
- No framework initialization.
- No package installation.
- No cloud provisioning steps.

---

## 1. Revised recommended architecture

### Recommendation

Use a modular single application (UI + API + generation pipeline in one deployable app process) with optional background execution mode inside the same app.

Core modules:

- Web UI module:
  - topic form, settings, progress, player/transcript, library, segment editor.
- API module:
  - lesson CRUD, generation triggers, retry/regenerate, downloads.
- Generation orchestrator module:
  - stage runner with checkpoints for script, TTS, assembly, sync, validation.
- Storage adapter module:
  - local filesystem mode for development, object storage mode for production.
- Persistence module:
  - metadata store and status history.

### Why this is the primary choice

- Lowest operational complexity for one user.
- Satisfies requirement to avoid microservices.
- Keeps a migration path to queue/worker architecture later.

### Assumptions

- Generation throughput is low enough that one in-process runner is acceptable initially.

### Remaining uncertainty

- Whether production hosting platform permits long-running request-independent jobs in the same app process without reliability issues.

---

## 2. Simplest viable deployment option

### Recommendation (minimal production)

Single managed application service + managed object storage.

- App service hosts:
  - web UI,
  - API,
  - in-process generation runner.
- Object storage stores:
  - generated MP3,
  - script text files,
  - optional temporary segment artifacts.
- Metadata persistence in first production iteration:
  - embedded file-backed database (SQLite) if hosting supports persistent volume,
  - otherwise small managed key-value/document store.

### Why this is simplest

- Avoids dedicated queue service and separate worker deployment.
- Avoids mandatory managed SQL.
- Minimizes fixed monthly cost and operational overhead.

### Assumptions

- Persistent storage volume is available and reliable enough for SQLite mode.

### Remaining uncertainty

- If hosting storage is ephemeral-only, SQLite is not acceptable and a managed datastore becomes required.

---

## 3. Alternative robust option and when to use it

### Alternative architecture

Modular monolith API/UI + dedicated background worker + queue.

- Web/API app handles user traffic and state updates.
- Queue holds generation jobs.
- Worker consumes jobs and executes pipeline stages with retries.
- Metadata store can stay same as minimal option initially, then move to managed SQL if needed.

### Trigger conditions to move to this option

- Long-running generation tasks exceed app platform request/runtime limits.
- Frequent partial failures due to process restarts/redeploy interruptions.
- Need to run multiple lesson generations concurrently.
- Need clearer separation between interactive latency and background workload.

### Pros and cons

- Pros:
  - stronger reliability for long tasks,
  - cleaner retry behavior,
  - better concurrency control.
- Cons:
  - higher fixed cost,
  - more services to configure and monitor,
  - more deployment complexity.

---

## 4. Specific recommended technologies with reasons

### Recommendation

Technology choices are intentionally conservative and low-complexity.

- Frontend:
  - Server-rendered web app with progressive enhancement.
  - Reason: simple deployment, good mobile compatibility, fewer moving parts.
- Audio playback/sync:
  - Native HTML5 audio element + transcript sync controller.
  - Reason: excellent browser support including iPhone Safari.
- Backend API:
  - REST-style JSON endpoints.
  - Reason: straightforward implementation, easy local testing.
- Generation:
  - LLM API for script generation with strict structured JSON output contract.
  - Reason: controllable output format and stage validation.
- TTS:
  - One cloud Japanese neural TTS voice.
  - Reason: fixed voice quality and predictable UX for prototype.
- Audio assembly:
  - Server-side FFmpeg-based concatenate/pause pipeline.
  - Reason: reliable deterministic timing + robust MP3 generation.
- Persistence (initial):
  - SQLite (or lightweight document store) for lesson metadata.
  - Reason: minimal operational cost, sufficient for one user.
- Artifact storage:
  - Filesystem locally, object storage in production.
  - Reason: local simplicity + durable production downloads.

### Assumptions

- FFmpeg or equivalent audio tooling is available in target runtime.

### Remaining uncertainty

- Exact hosting provider capabilities for bundled native binaries and persistent disk.

---

## 5. Minimal first-version data model

### Recommendation

Prefer JSON-oriented lesson records first, with selective indexing fields.

Core entity: Lesson

- id
- title
- topic_original
- status
- created_at
- updated_at
- requested_duration_sec
- actual_duration_sec
- settings_json
- script_json
- sync_map_json
- generation_log_json
- audio_artifact_path
- script_artifact_path
- retry_count
- failure_summary
- deleted_at (soft delete marker)

Optional entity: Preferences (single user)

- id (singleton)
- defaults_json
- updated_at

### JSON shapes

- settings_json includes:
  - target duration,
  - synthesis speed profile by section,
  - pause config,
  - repetition config,
  - style register.
- script_json includes ordered sections and segments:
  - section type,
  - segment id,
  - segment text,
  - repetition/pause directives.
- sync_map_json includes:
  - segment id,
  - start_ms,
  - end_ms,
  - text snapshot for display stability.

### Why not heavy normalization first

- Faster iteration and lower schema churn while prompt and segmentation rules evolve.
- One-user workload does not justify many relational tables yet.

### Indexed fields for first release search/library

- title
- topic_original
- status
- created_at

### Remaining uncertainty

- If editing/versioning grows quickly, a separate LessonVersion table may become necessary earlier.

---

## 6. Generation pipeline and status model

### Recommendation

Pipeline stages:

1. Accepted
2. ScriptGenerating
3. ScriptValidated
4. AudioSynthesizing
5. AudioAssembling
6. SyncMapBuilding
7. FinalValidating
8. Completed

Failure statuses:

- PartialFailedScript
- PartialFailedAudio
- FailedTerminal

Operational statuses:

- Queued
- Running
- RetryScheduled
- Cancelled

### Stage behavior

- ScriptGenerating:
  - LLM produces structured sections + candidate phrase segmentation.
- ScriptValidated:
  - checks topic relevance, non-empty structure, Japanese-only output, section progression.
  - checks estimated duration target with +/-10% acceptance bound.
- AudioSynthesizing:
  - synthesize each segment with fixed voice and per-section synthesis speed.
- AudioAssembling:
  - append pauses and repetitions, concatenate to lesson MP3.
  - no loudness normalization unless test evidence shows problematic variance.
- SyncMapBuilding:
  - compute exact start/end timestamps from assembled segment order and measured durations.
- FinalValidating:
  - ensure all expected segments exist once assembled,
  - ensure timestamps strictly increase,
  - ensure downloadable MP3 and TXT artifact paths exist.

### Retry and recovery

- Retry policies:
  - transient API errors: automatic exponential backoff with max attempts.
  - validation/content errors: manual regenerate with preserved inputs.
- Recovery checkpointing:
  - each stage writes checkpoint to generation_log_json.
  - restart resumes from last successful stage.

### Assumptions

- In-process background execution can survive typical lesson generation duration.

### Remaining uncertainty

- Maximum safe timeout per generation under chosen hosting plan.

---

## 7. Audio assembly and synchronization design

### Confirmed requirements

- Highlight active segment.
- Auto-scroll transcript.
- Click segment to seek.
- Seek and playback-speed changes keep synchronization stable.

### Recommendation

Mixed segmentation strategy:

- Short/simple sentences: one segment.
- Long/complex sentences: split into natural phrase chunks based on punctuation, particles, and breathing points.
- No word-level segmentation.

Assembly approach:

- Generate per-segment audio in target sequence.
- Insert configured pauses after each segment or repetition block.
- Concatenate into single MP3 artifact.
- Record measured duration per emitted audio chunk.
- Build sync map from cumulative durations.

Player synchronization loop:

- Poll or timeupdate on currentTime.
- Binary search sync_map_json to locate active segment.
- Update highlight on segment boundary changes only.
- On transcript click, set audio currentTime to selected start_ms.

Auto-scroll behavior:

- If auto-scroll enabled, keep active segment in viewport center zone.
- Detect manual scroll interaction and temporarily suspend auto-scroll.
- Offer Return to current segment action after inactivity timeout.

Playback-speed distinction:

- Synthesis speed is baked into generated MP3 (section-level generation choice).
- Player speed is runtime playbackRate and does not alter sync boundaries.

### Assumptions

- Native audio timeupdate frequency is sufficient for phrase-level highlight transitions.

### Remaining uncertainty

- Some devices may require requestAnimationFrame-assisted updates for smoother long transcript highlighting.

---

## 8. Security and secret-handling approach

### Recommendation

Security model for one private user:

- Milestones 1-5 local/private mode can run without external auth.
- Milestone 6 adds private authentication before cloud production use.

Secret handling:

- Store API keys in environment variables only.
- Never commit secrets to repository.
- Use provider-managed secret store in production.
- Redact secrets and raw provider responses from logs.

Data protection:

- HTTPS-only in production.
- Private artifact storage with signed time-limited download URLs.
- Clear delete flow removes lesson metadata + artifacts.
- Auto-clean abandoned temporary artifacts older than 7 days.

### Assumptions

- Single user account lifecycle is sufficient; no multi-user RBAC needed.

### Remaining uncertainty

- Whether script text should be encrypted at rest at application level beyond storage provider defaults.

---

## 9. Local-development approach

### Recommendation

Local development must be fully functional and staged by milestone:

- Milestone 1:
  - static mock lesson JSON + static MP3.
  - no AI/TTS/database/auth/cloud dependencies.
- Milestones 2-3:
  - real AI/TTS integration with local filesystem artifact storage.
  - metadata may remain file-backed or SQLite.
- Milestones 4-5:
  - local persistence + library + retries + editing/regeneration.
- Milestone 6:
  - production parity checks with cloud-like env variables and private auth.

Local execution modes:

- Interactive mode for UI/API.
- Background generation mode in same application process.

### Assumptions

- Developer machine can run audio assembly binaries locally.

### Remaining uncertainty

- Cross-platform path/encoding handling for Japanese filenames in local downloads needs explicit test coverage.

---

## 10. Revised milestone plan

### Milestone 1: Local mock interactive prototype

### Confirmed requirements for this milestone

- Demonstrate:
  - transcript highlighting,
  - auto-scroll,
  - click-to-seek,
  - seek synchronization,
  - playback-speed changes,
  - mobile layout,
  - download controls.

### Recommendation

- Use static MP3 + static sync JSON + static script JSON.
- No AI, no TTS, no DB, no auth, no cloud integration.

### Milestone 2: Real structured script generation and validation

- Add LLM script generation returning structured lesson JSON.
- Add validation checks for topic fit, Japanese-only output, progression structure, and estimated duration target (+/-10%).

### Milestone 3: Real segment-based TTS and audio assembly

- Add phrase/sentence segmentation execution.
- Add fixed-voice TTS generation.
- Add pause/repetition assembly.
- Build sync map from measured segment durations.
- Publish MP3 and plain-text script downloads.

### Milestone 4: Persistence and lesson library

- Add metadata persistence for lessons.
- Add library list/detail views.
- Add title/topic search only.
- Add manual deletion with confirmation.

### Milestone 5: Retries, partial-failure recovery, editing, regeneration

- Add stage checkpoints and retry scheduling.
- Add partial-failure statuses and user-friendly retry actions.
- Add segment-based editing and regeneration options:
  - regenerate complete lesson,
  - regenerate audio only.

### Milestone 6: Private auth, production storage, cloud deployment, final iPhone testing

- Add private authentication.
- Switch artifact storage to production object storage.
- Deploy managed cloud production stack.
- Execute final iPhone validation for playback/download/share behavior.

---

## 11. Estimated recurring cost categories

### Fixed monthly categories

- Managed app hosting runtime.
- Storage baseline (object storage capacity minimums).
- Optional minimal datastore service if not using persistent SQLite volume.
- Optional monitoring/log retention.

### Variable usage categories

- LLM token usage per generated lesson.
- TTS character/second usage per lesson.
- Storage egress/bandwidth for MP3 downloads.
- Regeneration and retry frequency.

### Cost-control recommendations

- Cap max requested lesson duration.
- Prevent duplicate submissions via idempotency keys.
- Keep one fixed voice in prototype.
- Delay queue/worker split until needed by reliability/load triggers.

### Remaining uncertainty

- Real monthly total depends heavily on generation frequency and average lesson duration.

---

## 12. Remaining risks or decisions

### Risks

- Japanese level suitability is probabilistic, not guaranteed exact to Genki Lesson 16.
- Phrase segmentation quality may vary by topic and generated style.
- Long-running generation may be less reliable in single-process mode on some hosting plans.
- iPhone download/share behavior can vary by browser and iOS version.

### How to encourage and check level suitability

### Recommendation

- Prompt constraints:
  - request beginner/lower-intermediate vocabulary and grammar,
  - explicitly avoid advanced grammar unless topic requires it,
  - require gradual complexity progression.
- Automatic checks (heuristic):
  - maintain denylist/watchlist of advanced grammar patterns,
  - track sentence length and kanji density thresholds,
  - verify section progression from short/simple to longer/natural.
- Optional fallback:
  - if validation fails, request one rewrite pass before marking failure.

### Limitation acknowledgement

- Exact curriculum-grade compliance (for example strict Genki Lesson 16 alignment) cannot be guaranteed automatically without a formal linguistic grading model and manual review.

### Remaining decisions

- Final hosting provider selection based on support for persistent volume and background execution behavior.
- Exact threshold values for level heuristics (sentence length, kanji density, grammar watchlist).
- Whether to add lesson version history table at Milestone 4 or defer to later.

---

## Requirement labeling summary

### Confirmed requirements

- Derived from the functional specification plus explicit product decisions in this revision request.

### Recommendations

- Minimal single-application architecture first.
- JSON-first lesson model with indexed title/topic fields.
- Fixed voice, MP3 + TXT downloads, mixed phrase-level synchronization.
- No audio normalization by default; enable only if testing demonstrates inconsistency.

### Assumptions

- Low concurrency and one-user load profile.
- Hosting platform can support in-process generation in early production.

### Remaining uncertainties

- Persistent storage guarantees on chosen host.
- Need/timing for queue-worker split.
- Exact heuristic tuning for Japanese level checks.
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
