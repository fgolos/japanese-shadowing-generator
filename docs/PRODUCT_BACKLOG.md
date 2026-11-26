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

Evidence: [generation UI](../learning-app/scripts/app.js) (`generateMilestone2Lesson`,
`updateProgressMilestoneVisuals`) and
[progress panel markup](../learning-app/index.html).

### BL-02 - Simplify the reference-image panel on `/create`

**Status:** Still applicable; the old `textbook*` element names are obsolete.

The current universal image panel still has a separate blue drop zone, an
Upload images button, and a Remove all button, now with a list of numbered
thumbnails (each with its own Earlier, Later, and Remove controls) added by
BL-03.

- Use one always-visible preview/empty-state area as the click, paste, and drop
  target instead of a separate drop-zone control.
- Put upload instructions and supported file types below that area.
- Remove the redundant Upload images button.
- Preserve keyboard access and the existing upload, paste, and drag/drop flows.

Evidence: [create-view markup](../learning-app/index.html)
(`universalImageDropZone`, `universalImageList`, `universalImageSelectBtn`,
`universalImageRemoveBtn`) and [styles](../learning-app/styles/main.css).

### BL-03 - Support multiple reference images in the browser

**Status:** Implemented in the create form and covered by automated tests on
2026-11-18. One limit remains (below).

- The create form holds several images: add by upload, paste, or drop (several
  at once), preview each as a numbered thumbnail, reorder, and remove.
- Images are sent, saved, and restored in the order shown.
- Limits are stated in the form and enforced there: 6 images, 4 MB each, 20 MB
  in total, matching the planner's default input limits. A file that is not
  added is named with the reason. A saved request that exceeds the limits loads
  the leading images that fit and says which are not included.
- Every practice format accepts the same input (text only, images only, or
  both, with any number of images within the limits). Transformation Drill,
  which used to reject more than one image, now sends all images to the
  worksheet analysis in a single request, in order, and treats them as one
  worksheet: instructions on one image apply to items on the next, a section may
  continue across images, and each item records the image it was read from. An
  item with a missing, out-of-range, or out-of-order image reference fails the
  analysis rather than being guessed.

Still open:

- The form's limits are constants. If `EPISODE_PLANNER_MAX_IMAGES` or
  `EPISODE_PLANNER_MAX_TOTAL_IMAGE_BYTES` are raised or lowered, the form does
  not follow; the server remains the authority and rejects an oversized request.
- Multi-image Transformation Drill is verified with mock and fake providers
  only. The wording that asks the model to read several images as one worksheet
  has not been run against the real model.

Evidence: [browser form](../learning-app/scripts/app.js)
(`planReferenceImageAdditions`, `buildUniversalEpisodeRequestPayload`),
[input contract](../server/generation/episodeInputContract.js),
[planner input limits](AI_EPISODE_PLANNER.md),
[worksheet analyzer](../server/generation/textbookExerciseAnalyzer.js)
(`validateAndStampImageProvenance`),
[analysis prompt](../server/generation/textbookExerciseAnalysisPromptBuilder.js),
and [executor](../server/generation/plannedGenerationExecutor.js).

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

Evidence: [library UI](../learning-app/index.html) and
[library storage/index](../server/generation/libraryStore.js).

### BL-05 - Save original inputs for editing and regeneration

**Status:** Implemented and covered by automated tests on 2026-11-18: checkpoint
1 (save inputs, Reuse inputs, Generate as new) and checkpoint 2 (regenerate in
place with one-step restore). Tracked in
[#5](https://github.com/fgolos/japanese-shadowing-generator/issues/5).

Checkpoint 1:

- The universal save path stores the validated request with the episode as an
  optional, versioned `source-inputs` folder: text, original images in order,
  requested practice format (Auto stays `auto`, distinct from the format Auto
  selected), and practice length. Deleting the episode removes it.
- Source inputs are fetched only on demand
  (`GET /api/library/lessons/:lessonId/source-inputs`). Library listings and
  playback responses do not include them; playback reports only whether they
  exist.
- **Reuse inputs** on an episode opens the create form with the inputs restored,
  every image included (see BL-03). **Generate as new** creates a separate
  episode and leaves the original unchanged; a failed generation leaves the
  edited form in place.
- Episodes without saved inputs still play, and Reuse inputs says that nothing
  was saved.

Checkpoint 2:

- **Regenerate this episode**, offered beside Generate as new and confirmed
  before it runs, replaces the generated content and saved inputs under the same
  episode ID. The URL, a custom name, favorite status, creation date, and play
  count are kept, and no library entry is added.
- The complete replacement is staged in its own folder, then made active by
  rewriting one pointer file. A generation or save failure leaves the old version
  playable and the edited form in place. Reads never return a mix of versions.
- Only the immediately previous version is retained. **Restore previous
  version** switches back to its content and inputs from disk, with no planner,
  model, or speech call; restoring again switches back. Deleting the episode
  removes every version.
- A name the user gives an episode is now marked as custom in the library index.
  Previously the next library listing replaced it with a generated name, so
  there was no custom name to preserve.

Not included, by design: a full history browser, diffs, or named revisions.

Evidence: [universal result persistence](../server/index.js)
(`finalizeUniversalEpisodeResult`, `buildSourceInputsForLibrary`),
[package storage](../server/generation/libraryStore.js) (`saveLessonPackage`,
`readLessonSourceInputs`, `replaceLessonPackage`,
`restorePreviousLessonVersion`), and [reuse UI](../learning-app/scripts/app.js)
(`reuseInputsFromCurrentEpisode`, `buildReusedInputsFormModel`,
`startGeneration`, `restorePreviousVersionOfCurrentEpisode`).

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
| Use free-form text and an optional screenshot instead of source-specific forms | Implemented; text-only, image-only, and combined input are supported, with several images in the browser (see BL-03 for the remaining limits). |
| Offer a manual practice format or Auto | Implemented; Auto is the default. Real semantic selection requires `EPISODE_PLANNER_MODE=ai`; mock mode is deterministic test/local behavior. |
| Do not require input keywords such as `Topic:` or infer Auto in browser code | Implemented at the universal input/planner boundary. The downstream audit remains BL-06. |
| Rework controls named `textbookImageDropZone`, `textbookImagePreview`, and `textbookRequirementHint` | Those identifiers are retired. Preserve the UX intent against the current universal image panel instead (BL-02). |

Evidence: [current create form](../learning-app/index.html),
[universal request builder](../learning-app/scripts/app.js),
[request-builder regression tests](../learning-app/tests/app.universal-generation.test.js),
and [AI planner documentation](AI_EPISODE_PLANNER.md).
