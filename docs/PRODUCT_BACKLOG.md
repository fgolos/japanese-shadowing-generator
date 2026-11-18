# Product backlog

Reviewed against the repository on 2026-11-12.

This is a cleaned-up record of earlier product ideas, not a committed delivery
plan. Statuses below reflect source-code inspection, not a new browser session or
an end-to-end AI quality evaluation. No implementation priority has been agreed.

## Product principle: generic interpretation, not topic-specific patches

Interpret arbitrary learner text and images semantically. Do not fix individual
topics, vocabulary items, textbook names, or input phrases with production
keyword tables, special-case branches, or required prefixes such as `Topic:`.
Fix the shared prompt, contract, review, or generation mechanism instead.

This does not prohibit structural validation, supported-format registries,
provider limits, or deterministic test fixtures. It also does not promise that
every AI request will succeed.

The AI planner already follows this direction: Auto selection belongs to the
model, while explicitly selected formats must be preserved. See
[episodePlannerPromptBuilder.js](../server/generation/episodePlannerPromptBuilder.js)
and [AI_EPISODE_PLANNER.md](AI_EPISODE_PLANNER.md).
That is not proof that every downstream generator is free of heuristics.

## Open backlog

### BL-01 - Keep the generation result and progress visible

**Status:** Not implemented.

Currently, the progress panel is hidden in `finally` on both success and failure.
Success also navigates to the generated episode. Milestones have not-started,
active, and completed states, but no failed state.

- Preserve the completed or failed run summary instead of automatically hiding it.
- Identify the failed stage in red, with a text/status cue as well as color.
- Distinguish success and failure from the running state.
- Decide how the summary remains accessible after successful navigation to the
  episode; keeping a panel visible only on the now-hidden create view is not enough.

Evidence: [generation UI](../prototype/scripts/app.js) (`generateMilestone2Lesson`,
`updateProgressMilestoneVisuals`) and
[progress panel markup](../prototype/index.html).

### BL-02 - Simplify the reference-image panel on `/create`

**Status:** Still applicable; the old `textbook*` element names are obsolete.

The current universal image panel still has a separate blue drop zone, an
initially hidden preview, an Upload image button, and a Remove button.

- Use one always-visible preview/empty-state area as the click, paste, and drop
  target instead of a separate drop-zone control.
- Put upload instructions and supported file types below that area.
- Remove the redundant Upload image button.
- Find a clearer place for Remove, associated with the attached image.
- Preserve keyboard access and the existing upload, paste, and drag/drop flows.

Evidence: [create-view markup](../prototype/index.html)
(`universalImageDropZone`, `universalImagePreview`, `universalImageSelectBtn`,
`universalImageRemoveBtn`) and [styles](../prototype/styles/main.css).

### BL-03 - Support multiple reference images in the browser

**Status:** Partially implemented at the API/planner level, not in the create UI.

The universal request accepts an image array, and the AI planner forwards images
in order with configured limits. The browser currently holds and submits only
one image.

- Allow adding, previewing, and removing several images.
- Preserve their supplied order throughout planning.
- Surface applicable limits explicitly rather than silently dropping images.

Evidence: [browser request builder](../prototype/scripts/app.js)
(`buildUniversalEpisodeRequestPayload`),
[input contract](../server/generation/episodeInputContract.js), and
[planner input limits](AI_EPISODE_PLANNER.md).

### BL-04 - Design library organization

**Status:** Open product-design question.

The library currently provides a flat table with search, sorting, favorites,
renaming, downloads, and deletion. It does not expose textbook/chapter
collections, a hierarchy, or tags.

Explore organization that accommodates:

- textbooks such as Genki and Minna no Nihongo, with chapters inside each;
- grammar and vocabulary topics;
- material from a movie, book, or another arbitrary source;
- episodes that belong to more than one grouping.

Compare a hierarchy, tags, collections, or a combination before choosing a data
model. Textbook names are user metadata, not hard-coded categories.

Evidence: [library UI](../prototype/index.html) and
[library storage/index](../server/generation/libraryStore.js).

### BL-05 - Save original inputs for editing and regeneration

**Status:** Checkpoint 1 implemented and covered by automated tests on
2026-11-18 (save inputs, Reuse inputs, Generate as new). Checkpoint 2
(regenerate in place with one-step restore) is not implemented. Tracked in
[#5](https://github.com/fgolos/japanese-shadowing-generator/issues/5).

Implemented:

- The universal save path stores the validated request with the episode as an
  optional, versioned `source-inputs` folder: text, original images in order,
  requested practice format (Auto stays `auto`, distinct from the format Auto
  selected), and practice length. Deleting the episode removes it.
- Source inputs are fetched only on demand
  (`GET /api/library/lessons/:lessonId/source-inputs`). Library listings and
  playback responses do not include them; playback reports only whether they
  exist.
- **Reuse inputs** on an episode opens the create form with the inputs restored.
  **Generate as new** creates a separate episode and leaves the original
  unchanged; a failed generation leaves the edited form in place.
- Episodes without saved inputs still play, and Reuse inputs says that nothing
  was saved.
- The create form still edits one image. A saved request with more images loads
  the first and states which images are not included (multi-image editing is
  BL-03).

Still open (checkpoint 2):

- An explicit **Regenerate this episode** action that replaces generated content
  under the same episode ID, preserving its URL, custom name, favorite status,
  and creation date, without adding a library entry.
- Stage the complete replacement before switching the active version, so a
  failure leaves the old version playable and readers never see a mix.
- Retain only the immediately previous version and expose **Restore previous
  version** without another AI call.

Evidence: [universal result persistence](../server/index.js)
(`finalizeUniversalEpisodeResult`, `buildSourceInputsForLibrary`),
[package storage](../server/generation/libraryStore.js) (`saveLessonPackage`,
`readLessonSourceInputs`), and [reuse UI](../prototype/scripts/app.js)
(`reuseInputsFromCurrentEpisode`, `buildReusedInputsFormModel`).

### BL-06 - Audit remaining semantic heuristics and codify the genericity rule

**Status:** Planner direction implemented; repository-wide audit still open.

- Add the product principle above to repository Copilot/contributor instructions.
  Instructions are a guardrail, not a guarantee of future agent behavior.
- Inspect production generators, adapters, validators, and reviewers for
  topic/vocabulary-specific patches or lexical proxies for semantic judgments.
- Replace confirmed problems with shared mechanisms and focused regression
  cases across varied inputs; do not remove legitimate structural constraints.

Concrete audit lead: `validateFreeTopicContentRelevance` in
[vocabularyDrillGenerator.js](../server/generation/vocabularyDrillGenerator.js)
tokenizes the requested topic into English-only words and checks overlap with
English output fields. Its current call site is advisory, not a rejection gate.
Assess whether this warning adds value alongside semantic review; it is not
evidence of a specific-topic hard-coded patch.

This review did not perform the full downstream audit.

### BL-07 - Evaluate best-effort adaptation to explicitly chosen formats

**Status:** Partially implemented; broader quality goal still needs evaluation.

The planner already keeps an explicit format and is instructed to adapt the
pedagogical plan to it. Do not reintroduce client-side "this topic cannot use
that format" keyword rules.

- Evaluate varied text-only, image-only, and combined inputs across enabled
  formats, including unusual but meaningful pairings.
- Improve generic planning/generation where a useful adaptation is possible.
- Explain genuine incompatibilities without silently switching the format or
  inventing source material that the learner asked to preserve.

The original aspiration that any input can become any format is not a current
guarantee. Grounding capabilities differ by format; `source_plus_generated` is
not currently supported at execution. Expanding those guarantees requires
corresponding generator and provenance support, not bypassing validation.

Evidence: [planner format rules](../server/generation/episodePlannerPromptBuilder.js)
and [grounding capabilities](../server/generation/groundingPolicy.js).

## Already implemented / retired from the active backlog

| Earlier idea | Current state |
| --- | --- |
| Remove "What are you studying?" source-category dropdown | Removed from the current create form. |
| Use free-form text and an optional screenshot instead of source-specific forms | Implemented; text-only, image-only, and combined input are supported. Multiple browser images remain BL-03. |
| Offer a manual practice format or Auto | Implemented; Auto is the default. Real semantic selection requires `EPISODE_PLANNER_MODE=ai`; mock mode is deterministic test/local behavior. |
| Do not require input keywords such as `Topic:` or infer Auto in browser code | Implemented at the universal input/planner boundary. The downstream audit remains BL-06. |
| Rework controls named `textbookImageDropZone`, `textbookImagePreview`, and `textbookRequirementHint` | Those identifiers are retired. Preserve the UX intent against the current universal image panel instead (BL-02). |

Evidence: [current create form](../prototype/index.html),
[universal request builder](../prototype/scripts/app.js),
[request-builder regression tests](../prototype/tests/app.universal-generation.test.js),
and [AI planner documentation](AI_EPISODE_PLANNER.md).
