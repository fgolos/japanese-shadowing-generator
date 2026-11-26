# Milestone 1 Plan

## Purpose

Define an execution-ready plan for Milestone 1 only: a fully local mock interactive prototype using one static Japanese lesson, one static audio file, and static script/synchronization data.

## Scope boundary

### Requirements

- No application backend generation.
- No AI integration.
- No TTS integration.
- No persistence/database.
- No authentication.
- No cloud resources.
- No external services or secrets.

### Recommendation

Build a static frontend prototype (HTML, CSS, JavaScript) served locally.

### Assumptions

- A local browser and a local static file server are available.
- One sample MP3 file can be placed in the repository.
- The browser audio element metadata is available and is the source of truth for actual duration.

### Remaining uncertainty

- Exact Japanese sample audio source/licensing must be confirmed before committing a real file.

---

## 1) Recommended frontend technology and why

### Recommendation

Use vanilla HTML + CSS + JavaScript (no framework) for Milestone 1.

### Why

- Lowest setup complexity.
- Zero package installation required.
- Fastest path to interactive player and transcript sync behaviors.
- Works well on desktop and iPhone Safari.
- Keeps milestone strictly local and mock-driven.

### Alternative (not recommended for Milestone 1)

- Lightweight frontend framework.
  - Pros: component ergonomics.
  - Cons: adds tooling/build complexity not needed for one static prototype.

---

## 2) Proposed project structure

### Recommendation

Create a self-contained static prototype area.

```text
learning-app/
  index.html
  styles/
    main.css
  scripts/
    app.js
    sync.js
  data/
    lesson.mock.json
    sync.mock.json
  assets/
    audio/
      lesson-sample.mp3
    downloads/
      lesson-script.txt
```

### Notes

- Keep all Milestone 1 assets local in repository.
- script download can use the same content as lesson script in a prepared TXT file.

---

## 3) Screen and component breakdown

### Single-screen flow

1. Generate form area.
2. Simulated progress area.
3. Completed lesson area (revealed after simulation).

### Component breakdown

- TopicInputSection
  - topic text input (pre-filled example allowed).
  - Generate Lesson button.
- GenerationProgressPanel
  - staged text updates:
    - Creating the lesson script
    - Preparing the audio
    - Synchronizing the transcript
    - Finalizing your lesson
- LessonHeader
  - title, topic, duration.
- AudioControlBar
  - play/pause,
  - seek bar,
  - current time/duration,
  - playback speed selector,
  - jump backward/forward buttons.
- TranscriptPanel
  - phrase-level segment list,
  - active highlight,
  - click-to-seek behavior.
- AutoScrollControl
  - status label when manual scroll is active,
  - Return to current segment button.
- DownloadPanel
  - Download audio button,
  - Download script button.

---

## 4) Mock lesson data format

### Recommendation

Use two JSON files: lesson structure and sync timing.

### lesson.mock.json

```json
{
  "lessonId": "mock-001",
  "topic": "～たり～たりする",
  "title": "休みの日に何をしますか",
  "audio": {
    "src": "assets/audio/lesson-sample.mp3",
    "declaredDurationSecMetadata": 75
  },
  "sections": [
    {
      "id": "short-practice",
      "label": "Short practice",
      "segments": ["s1", "s2", "s3"]
    },
    {
      "id": "shadowing",
      "label": "Shadowing",
      "segments": ["s4", "s5", "s6"]
    }
  ],
  "segments": [
    {
      "id": "s1",
      "text": "休みの日は、",
      "level": "phrase"
    },
    {
      "id": "s2",
      "text": "本を読んだり、",
      "level": "phrase"
    },
    {
      "id": "s3",
      "text": "映画を見たりします。",
      "level": "phrase"
    }
  ]
}
```

### sync.mock.json

```json
{
  "lessonId": "mock-001",
  "segments": [
    { "id": "s1", "startMs": 0, "endMs": 2600 },
    { "id": "s2", "startMs": 2600, "endMs": 5100 },
    { "id": "s3", "startMs": 5100, "endMs": 8200 }
  ]
}
```

### Data constraints

- Segment IDs must exist in both files.
- startMs/endMs must be strictly increasing.
- No overlaps.
- Each segment must satisfy startMs < endMs.
- No timestamp in sync data may exceed actual audio duration reported by the browser audio element after metadata loads.
- Static MP3, transcript JSON, sync JSON, and downloadable TXT script must describe the same spoken content.

### Duration source of truth

- The browser audio element duration is authoritative for runtime behavior and validation.
- JSON duration fields, if present, are optional metadata only and must not drive synchronization logic.

---

## 5) Synchronization algorithm

### Requirement coverage

- Phrase-level highlight.
- Correct highlight after manual seek.
- Click transcript segment to seek.
- Playback-speed changes must not break sync.

### Recommendation

Algorithm:

1. On audio time update, compute currentMs from currentTime.
2. Binary-search sync segments by [startMs, endMs).
3. If active segment changed:
   - update transcript highlight,
   - update aria-current state.
4. On manual seek events:
   - immediately recompute active segment,
   - render highlight before next timeupdate tick.
5. On transcript segment click:
   - set audio currentTime to startMs / 1000,
   - set active highlight immediately,
   - optionally auto-play based on current playback state.

### Why binary search

- Stable and efficient for many segments.
- Avoids linear scan jank on mobile.

---

## 6) Auto-scroll behavior

### Requirement coverage

- Automatic scrolling to active segment.
- Temporary suspension when user manually scrolls.
- Return to current segment action.

### Recommendation

State model:

- autoScrollEnabled: true/false (default true).
- manualScrollSuspendedByUser: true/false.

Behavior:

1. If autoScrollEnabled and not manually suspended, scroll active segment into view (center or nearest).
2. On transcript wheel/touch/drag scroll:
  - set manual suspension flag,
   - show non-blocking message and Return to current segment button.
3. Do not resume auto-scroll automatically after a timeout.
4. If user taps Return to current segment:
  - clear manual suspension,
   - scroll immediately to active segment,
   - keep playback uninterrupted.

Accessibility note:

- Do not shift keyboard focus during auto-scroll.

---

## 7) Sample audio requirements

### Requirements

- One static audio file.
- Works in local browser and iPhone.
- Downloadable.

### Recommendation

- Format: MP3.
- Duration: 60-90 seconds for Milestone 1.
- Encoding: common CBR or VBR settings broadly compatible with Safari.
- Content: Japanese-only lesson-style speech with enough phrase segments to visibly demonstrate repeated highlighting and transcript scrolling.
- Loudness: reasonably consistent; no post-normalization requirement for Milestone 1.

### Consistency requirement

- The spoken content in MP3 must match:
  - transcript segments in lesson.mock.json,
  - timing segments in sync.mock.json,
  - downloadable lesson-script.txt text.

### Validation checks before milestone sign-off

- File plays in desktop browser.
- File plays in iPhone Safari.
- Downloaded file opens in iPhone Files/Music-compatible app flow.

---

## 8) Test strategy

### Automated unit tests (pure logic)

- Add automated tests for synchronization lookup logic:
  - given currentMs, returns expected active segment ID,
  - handles boundary transitions at startMs/endMs,
  - handles seek jumps correctly.
- Add automated tests for timing-data validation logic:
  - referenced segment IDs exist,
  - timestamps are ordered,
  - timestamps do not overlap,
  - startMs < endMs,
  - no endMs exceeds actual audio duration provided to validator.

### Manual functional test passes

- Desktop browsers: Chrome/Edge + Safari if available.
- iPhone Safari responsive and touch interaction pass.

### Structured test checklist

1. Generate flow simulation timing and stage text order.
2. Audio controls: play/pause/seek/jump/speed.
3. Sync correctness at start, mid, near segment boundaries, and end.
4. Transcript click-to-seek.
5. Auto-scroll and manual suspension interactions (no auto-resume without explicit Return action).
6. Download controls for MP3 and TXT.
7. Keyboard actions and focus states.
8. No network calls to external services.
9. All timing-data validation checks execute at load time after audio metadata is available.

### Accessibility checks

- Tab order is logical.
- Buttons and controls have labels.
- Active segment not indicated by color alone (for example bold + marker).
- Keyboard shortcuts do not trigger while typing in topic input.

---

## 9) Detailed acceptance criteria (Milestone 1 only)

The milestone is complete only if all criteria pass locally:

1. Topic input field exists and accepts text.
2. Generate Lesson button exists and is clickable.
3. Simulated progress shows at least four user-friendly stages.
4. Completed lesson view appears after simulation.
5. Audio play and pause work.
6. User can seek via progress bar.
7. Playback-speed control works (for example 0.8x, 1.0x, 1.2x).
8. Transcript highlights active phrase segment during playback.
9. Manual seek updates highlight correctly within 250 ms.
10. Clicking transcript segment seeks audio to that segment start.
11. Auto-scroll keeps active segment visible when not suspended.
12. Manual transcript scroll suspends auto-scroll until explicit user action.
13. Return to current segment action recenters active segment and resumes auto-scroll.
14. Layout is usable on iPhone viewport widths with tappable controls.
15. Audio download control downloads MP3.
16. Script download control downloads TXT script.
17. Keyboard accessibility supports play/pause and seek shortcuts without breaking text input.
18. Prototype runs fully local without external APIs, secrets, or cloud dependencies.
19. On load, synchronization data is validated against segment IDs, ordering, overlap rules, start/end validity, and actual audio duration from browser metadata.
20. Static MP3, transcript JSON, sync JSON, and downloadable TXT script are content-consistent.

---

## 10) Exact implementation steps in order

### Phase A: Foundation and assets

1. Create prototype folder structure.
2. Add static sample MP3 file.
3. Add lesson.mock.json and sync.mock.json.
4. Add script TXT file for download.
5. Ensure all four assets (MP3, transcript JSON, sync JSON, TXT) represent the same spoken content.

### Phase B: Static UI shell

5. Build single-page layout sections: input, progress, lesson.
6. Add responsive CSS for desktop + iPhone widths.
7. Add visible focus styles and accessible labels.

### Phase C: Simulated generation

8. Implement Generate button handler.
9. Disable button during simulation to avoid duplicate triggers.
10. Show staged progress sequence with timed transitions.
11. Reveal completed lesson after final stage.

### Phase D: Audio + transcript sync interactions

12. Load static lesson and sync JSON.
13. Wait for audio metadata load, then use browser audio duration as runtime source of truth.
14. Validate synchronization data at load time (ID existence, ordered timestamps, non-overlap, start<end, within audio duration).
15. Render transcript segment list.
16. Implement audio timeupdate highlight logic with binary search.
17. Implement manual seek highlight correction.
18. Implement transcript click-to-seek.
19. Implement playback-speed control.

### Phase E: Auto-scroll behavior

20. Implement active-segment auto-scroll.
21. Detect manual scroll and set persistent manual suspension flag.
22. Add Return to current segment action.
23. Resume auto-scroll only on explicit return action.

### Phase F: Downloads, keyboard, and validation

24. Wire audio and script download controls.
25. Add keyboard shortcuts (Space, Left, Right; optional Up/Down for volume).
26. Guard shortcuts when topic input is focused.
27. Add automated tests for sync lookup and timing-data validation.
28. Execute full acceptance checklist on desktop and iPhone.
29. Document any browser-specific quirks and final test results.

---

## 11) Commands Copilot expects to run

The following are planned local commands only (no installs, no cloud):

### Repository navigation and setup

- PowerShell:
  - Get-Location
  - Get-ChildItem
  - New-Item -ItemType Directory -Force learning-app, learning-app/styles, learning-app/scripts, learning-app/data, learning-app/assets, learning-app/assets/audio, learning-app/assets/downloads

### Static file creation and updates

- PowerShell examples:
  - New-Item -ItemType File learning-app/index.html
  - New-Item -ItemType File learning-app/styles/main.css
  - New-Item -ItemType File learning-app/scripts/app.js
  - New-Item -ItemType File learning-app/scripts/sync.js
  - New-Item -ItemType File learning-app/data/lesson.mock.json
  - New-Item -ItemType File learning-app/data/sync.mock.json
  - New-Item -ItemType File learning-app/assets/downloads/lesson-script.txt

### Local preview server

- Preferred if Python is available:
  - python -m http.server 8080 --directory learning-app
- Fallback if Node is available without installs:
  - npx --yes serve learning-app -l 8080

### Verification helpers

- PowerShell:
  - Get-ChildItem -Recurse learning-app
  - Select-String -Path learning-app/scripts/*.js -Pattern "fetch\(|http|https|apiKey|token"

### Automated test run (no package installs)

- Preferred if Node built-in test runner is available:
  - node --test learning-app/tests/*.test.js
- Fallback (browser-only):
  - open learning-app/tests/test-runner.html and verify all test cases pass locally.

Note: final command selection depends on tools already available locally; no package installation is part of this milestone.

---

## 12) Files expected to be created

- learning-app/index.html
- learning-app/styles/main.css
- learning-app/scripts/app.js
- learning-app/scripts/sync.js
- learning-app/data/lesson.mock.json
- learning-app/data/sync.mock.json
- learning-app/assets/audio/lesson-sample.mp3
- learning-app/assets/downloads/lesson-script.txt
- learning-app/tests/sync.lookup.test.js
- learning-app/tests/sync.validation.test.js
- learning-app/tests/test-runner.html
- docs/MILESTONE_1_TEST_CHECKLIST.md

Optional helper files:

- learning-app/README.md

---

## 13) Risks and browser-specific concerns

### Risks

- timeupdate event cadence may be coarse on some browsers, causing highlight lag near boundaries.
- iPhone autoplay restrictions may block auto-play after seek without user gesture.
- Smooth scrolling behavior can vary between browsers.
- Japanese font rendering differences may affect line wrapping and active-segment positioning.

### Mitigations

- Recompute highlight on seeked event immediately, not only on timeupdate.
- Keep user-triggered playback model (no forced autoplay).
- Use robust active-segment visibility checks before scroll.
- Test with realistic Japanese text lengths and smaller viewport widths.
- Fail fast at load time when sync data is invalid relative to audio metadata duration.

### Out-of-scope reminders

- No backend generation logic.
- No external APIs.
- No persistence.
- No auth.
- No cloud deployment.

---

## Milestone 1 completion definition

Milestone 1 is complete when the static local prototype passes all 20 acceptance criteria and demonstrates the full interaction loop from topic entry and simulated generation to synchronized playback and downloads, entirely offline/local.
