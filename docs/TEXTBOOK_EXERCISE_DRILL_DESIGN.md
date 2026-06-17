# Design: Screenshot-Driven Textbook Exercise Drill

## 1. Goal

Add a new generation format to the existing Japanese Shadowing Generator:

`textbook_exercise_drill_real`

Instead of relying on a one-line topic, the user uploads one textbook screenshot. The app should:

1. inspect the screenshot with Azure OpenAI;
2. identify what the exercise teaches and what the learner is expected to do;
3. generate a structured listening, transformation, repetition, and shadowing lesson;
4. reuse the existing `episode_v1` audio, timing, transcript, player, artifact, and library pipelines.

The first implementation must be a narrow but complete vertical slice. It should support one screenshot and grammar-transformation exercises, especially exercises such as polite-form to plain-form conversion.

## 2. Current Architecture to Preserve

The current application already has stable boundaries for:

- request routing in `server/index.js`;
- Azure OpenAI access through `server/generation/providerAdapter.js`;
- episode generation in `server/generation/generateLessonService.js`;
- `episode_v1` validation;
- playback-step and playback-instance expansion;
- Azure Speech synthesis;
- MP3 assembly;
- timing-map generation;
- synchronized transcript rendering;
- artifact storage and the lesson library.

The screenshot feature must join the pipeline before canonical episode generation.

Target flow:

```text
screenshot + optional note + duration
    -> textbook exercise analysis
    -> textbook drill episode generation
    -> existing episode_v1 scaffolding
    -> existing audio package generation
    -> existing synchronized player and library
```

Everything after a valid `episode_v1` object should remain shared with existing episode types.

## 3. Product Flow

When the user selects **Textbook exercise drill**:

1. Replace the required Topic field with:
   - required image upload;
   - image preview;
   - optional instruction field;
   - existing duration selector.
2. Enable Generate only when a valid image is selected.
3. On Generate:
   - read the image as a data URL or binary payload;
   - send it to the backend;
   - analyze the exercise;
   - generate the lesson;
   - synthesize and assemble audio;
   - open the existing Play view.
4. Show useful progress stages:
   - Uploading screenshot
   - Reading textbook exercise
   - Identifying learning objective
   - Building practice lesson
   - Generating speech
   - Assembling audio
   - Saving episode

Existing topic-driven formats must remain unchanged.

## 4. Scope of the First Vertical Slice

### In scope

- one image per request;
- PNG, JPEG, and WebP;
- configurable maximum upload size;
- screenshot preview and remove/replace action;
- optional user note;
- duration values already supported by the app: 180, 300, and 420 seconds;
- Azure OpenAI multimodal analysis;
- grammar transformation and controlled sentence-production exercises;
- generation of a complete audio-backed `episode_v1`;
- synchronized transcript and current library behavior;
- mock mode for automated tests;
- explicit uncertainty when source text is unreadable.

### Out of scope

- multi-page input;
- PDF input;
- OCR as a separate dependency;
- image cropping or rotation UI;
- handwritten-answer grading;
- manual editing of model interpretation;
- support for every possible textbook activity;
- long verbatim reproduction of textbook pages.

Unsupported exercise types should produce a clear error or warning, not a confident hallucination wearing a tie.

## 5. New Generation Format

Frontend format value:

```text
textbook_exercise_drill_real
```

Canonical episode type:

```text
textbook_exercise_drill
```

Add it to `episode-v1.schema.json` without changing the existing values.

Recommended section order:

1. `brief_setup`
2. `guided_examples`
3. `transformation_drill`
4. `contrast_drill`
5. `active_challenge`
6. `brief_outro`

The contrast section may remain Japanese-only. All transformation exercises should use the consistent pattern below.

## 6. Pedagogical Pattern

For every guided, main, and final transformation item:

1. English meaning, English narrator
2. Polite or source Japanese prompt, Japanese voice
3. Thinking pause
4. Correct Japanese answer, slightly slower
5. Repetition pause
6. Correct Japanese answer, natural speed
7. Shadowing pause

Example:

```text
EN: I drink coffee every morning.
JA: 毎朝、コーヒーを飲みます。
PAUSE
JA slow: 毎朝、コーヒーを飲む。
PAUSE
JA natural: 毎朝、コーヒーを飲む。
PAUSE
```

Voice-language separation is mandatory:

- `narrator_en` contains English only;
- Japanese roles contain Japanese only;
- never place Japanese grammar notation inside an English speech segment.

## 7. Two-Stage Model Design

### Stage A: Analyze the screenshot

Create:

```text
server/generation/textbookExerciseAnalyzer.js
server/generation/textbookExerciseAnalysisPromptBuilder.js
server/generation/schema/textbook-exercise-analysis.schema.json
```

Input:

```js
{
  imageDataUrl,
  imageMimeType,
  optionalInstruction,
  learnerLevel,
  targetDurationSec
}
```

Output contract:

```json
{
  "analysisVersion": "textbook_exercise_analysis_v1",
  "sourceLanguage": "ja",
  "exerciseKind": "form_transformation",
  "title": "Polite forms to plain forms",
  "learningObjective": "Convert polite verb forms into plain forms while preserving tense and polarity.",
  "learnerAction": "Listen to a polite sentence, produce the plain equivalent, then repeat and shadow it.",
  "targetPatterns": [
    {
      "id": "nonpast_affirmative",
      "sourcePattern": "～ます",
      "targetPattern": "dictionary form",
      "description": "Non-past affirmative"
    }
  ],
  "sourceExamples": [
    {
      "sourceText": "毎日、彼に電話します。",
      "expectedAnswer": "毎日、彼に電話する。",
      "category": "nonpast_affirmative",
      "confidence": 0.98
    }
  ],
  "constraints": {
    "preserveTense": true,
    "preservePolarity": true,
    "mostlyGenerateNewExamples": true
  },
  "ambiguities": [],
  "confidence": 0.96
}
```

Rules:

- return JSON only;
- never silently reconstruct unreadable text;
- put uncertainty in `ambiguities`;
- use only a small number of source examples;
- infer the teaching purpose, not merely transcribe visible text;
- reject or flag unsupported exercise kinds.

Validate with AJV. Allow one bounded repair attempt if the JSON is malformed. Do not proceed to lesson generation when confidence is below a configurable threshold or critical ambiguities remain.

### Stage B: Generate the drill material

Create:

```text
server/generation/textbookExerciseDrillPass1Generator.js
server/generation/textbookExerciseDrillPromptBuilder.js
server/generation/textbookExerciseDrillEpisodeBuilder.js
```

Pass the validated analysis to the lesson generator. The generator should produce structured drill items, not final SSML.

Recommended internal item:

```json
{
  "englishMeaning": "I drink coffee every morning.",
  "sourceJapanese": "毎朝、コーヒーを飲みます。",
  "answerJapanese": "毎朝、コーヒーを飲む。",
  "category": "nonpast_affirmative",
  "estimatedJapaneseSpeechDurationMs": 2400
}
```

The builder expands each item into canonical episode steps using the established roles, repetition counts, speaking rates, and pause metadata.

## 8. Request Transport

The current endpoint accepts a small JSON body. For the first implementation, keep the endpoint and send a base64 data URL in JSON:

```json
{
  "formatVersion": "episode_v1",
  "episodeType": "podcast_drill",
  "episodeGenerationMode": "real",
  "canonicalEpisodeType": "textbook_exercise_drill",
  "generationFormat": "textbook_exercise_drill_real",
  "targetDurationSec": 300,
  "optionalInstruction": "Focus on polite to plain verb forms.",
  "image": {
    "mimeType": "image/png",
    "dataUrl": "data:image/png;base64,..."
  }
}
```

Because this is larger than the current `MAX_REQUEST_BODY_BYTES`, introduce a separate configurable limit for textbook-image requests, for example 8 MB, while retaining the existing small limit for ordinary requests.

Do not log image data, base64 payloads, API keys, or full request bodies.

A later refactor may switch to multipart upload. It is not required for the first slice.

## 9. Provider Adapter Changes

Extend `providerAdapter.js` with a dedicated method:

```js
generateTextbookExerciseAnalysis({
  prompt,
  imageDataUrl,
  imageMimeType,
  input
})
```

Do not overload `generatePass1()` with hidden image behavior.

The Azure request builder must support multimodal user content for both Azure endpoint modes currently handled by the adapter. Keep text-only generation behavior unchanged.

The selected Azure OpenAI deployment must support image input. On startup or request failure, return a clear configuration/provider error rather than retrying text-only and pretending it saw the image.

Mock mode should return a deterministic analysis fixture without calling Azure.

## 10. Episode Contract

Update `server/generation/schema/episode-v1.schema.json`:

- add `textbook_exercise_drill` to `episode_type`;
- define the six required sections and exact order;
- reuse the existing step definitions and roles;
- do not invent a parallel transcript/audio schema.

Store source metadata in diagnostics or a small optional metadata structure. Do not store the base64 image in the canonical episode object.

Recommended metadata:

```json
{
  "sourceKind": "textbook_screenshot",
  "exerciseKind": "form_transformation",
  "learningObjective": "Convert polite verb forms into plain forms.",
  "analysisConfidence": 0.96
}
```

## 11. Validation

Add textbook-specific validation after generation:

- each transformation item has English meaning, source Japanese, and answer Japanese;
- source and answer are not identical;
- target category is one detected by the analysis;
- tense is preserved;
- polarity is preserved;
- role-language assignment is correct;
- repeated answers are textually identical;
- the generated set covers all important target patterns;
- most drill items are newly generated rather than copied;
- sentence difficulty increases gradually;
- Japanese sounds natural and fits the learner boundary;
- no romaji;
- no unnecessary grammar lecture in spoken output;
- no unsupported claim when the screenshot is ambiguous.

For the initial `form_transformation` subtype, require deterministic coverage by duration:

| Duration | Guided | Main | Contrast pairs | Final |
|---|---:|---:|---:|---:|
| 180 sec | 2 | 6 | 2 | 3 |
| 300 sec | 4 | 12 | 4 | 6 |
| 420 sec | 4 | 17 | 5 | 8 |

Treat these as generation targets. The existing duration review remains the final authority.

## 12. Frontend Changes

Modify:

```text
prototype/index.html
prototype/scripts/app.js
prototype/styles/main.css
```

Add:

- generation-format option `Textbook exercise drill`;
- file input with `accept="image/png,image/jpeg,image/webp"`;
- accessible drag-and-drop area if simple to implement;
- image preview;
- Remove/Replace control;
- optional instruction textarea;
- format-aware field visibility and help text;
- client-side file type and size validation;
- FileReader conversion to data URL;
- disabled Generate button until requirements for the selected format are met.

Keep existing Topic behavior for existing formats.

Do not render the source image inside the scrolling transcript in the first slice. It may be shown in developer diagnostics or library metadata later.

## 13. Service Integration

In `generateLessonService.js`:

1. recognize `canonicalEpisodeType === "textbook_exercise_drill"`;
2. validate screenshot input;
3. emit progress callback for analysis;
4. call `textbookExerciseAnalyzer`;
5. validate analysis;
6. emit progress callback for lesson construction;
7. call the textbook drill generator;
8. build the canonical episode;
9. run existing annotation/scaffolding/audio pipeline;
10. return the same audio-backed response shape used by current real episode generation.

Do not duplicate audio synthesis or artifact logic.

## 14. Error Codes

Add explicit codes, for example:

```text
TEXTBOOK_IMAGE_REQUIRED
TEXTBOOK_IMAGE_TYPE_UNSUPPORTED
TEXTBOOK_IMAGE_TOO_LARGE
TEXTBOOK_IMAGE_INVALID
TEXTBOOK_ANALYSIS_PROVIDER_ERROR
TEXTBOOK_ANALYSIS_INVALID_JSON
TEXTBOOK_ANALYSIS_LOW_CONFIDENCE
TEXTBOOK_ANALYSIS_AMBIGUOUS
TEXTBOOK_EXERCISE_UNSUPPORTED
TEXTBOOK_DRILL_GENERATION_INVALID
```

Map them to plain user-facing messages.

## 15. Security and Privacy

- validate MIME type from both declared type and data URL prefix;
- enforce size before decoding and after decoding;
- never write the image into the public prototype directory;
- never expose local file paths;
- never log base64;
- do not persist the image in the library during the first slice;
- preserve current secret handling;
- clear large image state after generation where practical.

## 16. Tests

### Backend unit tests

Add tests for:

- image request validation;
- size and MIME limits;
- mock analyzer output;
- analyzer schema validation;
- malformed analysis repair behavior;
- low-confidence rejection;
- unsupported exercise rejection;
- textbook episode section order;
- item expansion pattern;
- role-language separation;
- duration profile item counts;
- existing generation formats unchanged;
- real textbook path reuses the existing audio package generator.

### Frontend tests

Add tests for:

- selecting textbook format shows image controls and hides Topic requirement;
- selecting another format restores Topic behavior;
- invalid file type is rejected;
- oversized file is rejected;
- preview/remove flow;
- Generate enablement;
- request payload contains image data only for textbook format;
- existing generation request payloads remain unchanged.

### Manual acceptance test

Use the polite-to-plain textbook screenshot previously tested.

Expected lesson:

- identifies four tense/polarity transformations;
- provides English meaning before every transformation prompt;
- source polite Japanese follows;
- thinking pause follows;
- plain answer is spoken slowly;
- repetition pause follows;
- same answer is spoken naturally;
- shadowing pause follows;
- contrast section remains Japanese-only;
- audio and transcript remain synchronized;
- MP3 and script downloads work;
- saved lesson reloads correctly.

## 17. Implementation Sequence

Implement as one coherent feature branch, but use these checkpoints:

### Checkpoint 1: Input and mock vertical slice

- UI upload and preview
- request contract
- backend validation
- deterministic mock analysis
- deterministic textbook episode
- existing mock speech/audio path
- tests

### Checkpoint 2: Real multimodal analysis

- Azure image request
- strict analysis schema
- repair and confidence handling
- diagnostics
- tests with mocked provider responses

### Checkpoint 3: Real generated drill and production path

- generated drill items from analysis
- textbook-specific validation
- full real Azure Speech package
- library save/reload
- manual acceptance test

Do not split this into dozens of ceremonial phases. Each checkpoint should leave a runnable end-to-end path.

## 18. Definition of Done

The feature is done when:

1. the user can choose Textbook exercise drill;
2. upload one supported screenshot;
3. optionally add guidance;
4. select 3, 5, or 7 minutes;
5. generate a lesson;
6. receive correct transcript and audio in the existing synchronized player;
7. download artifacts;
8. save and reload the lesson;
9. existing formats still pass all tests;
10. mock and real provider modes both behave predictably;
11. unreadable or unsupported screenshots fail honestly.
