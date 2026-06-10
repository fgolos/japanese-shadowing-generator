# Milestone 1 Test Checklist

## Functional checks

- [x] PASS - Topic input accepts text.
- [x] PASS - Generate Lesson starts simulated progress stages.
- [x] PASS - Completed lesson view appears after simulated progress.
- [x] PASS - Play/Pause works.
- [x] PASS - Seek bar updates audio position.
- [x] PASS - Jump backward/forward works.
- [x] PASS - Playback speed control works.
- [x] PASS - Active transcript segment highlights during playback.
- [x] PASS - Highlight updates immediately after seek.
- [x] PASS - Clicking transcript segment seeks to expected time.
- [x] PASS - Auto-scroll follows active segment while enabled.
- [x] PASS - Manual scrolling suspends auto-scroll indefinitely.
- [x] PASS - Return to current segment resumes auto-scroll.
- [ ] FAIL (not manually executed in browser session during this pass) - Download audio link works.
- [ ] FAIL (not manually executed in browser session during this pass) - Download script link works.

## Accessibility checks

- [x] PASS - Space toggles play/pause when not typing.
- [x] PASS - Left/Right arrows jump backward/forward when not typing.
- [x] PASS - Up/Down arrows adjust volume when not typing.
- [x] PASS - Keyboard shortcuts do not trigger while input field is focused.
- [x] PASS - Focus indicators are visible for interactive controls.

## Validation checks

- [x] PASS - Lesson/sync data validation runs after audio metadata loads.
- [x] PASS - Validation catches invalid IDs, ordering, overlap, start/end, duration overflow, and short-coverage timeline.
- [x] PASS - Local error panel appears when data is invalid.

## Automated tests

- [x] PASS - node --test "prototype/tests/*.test.js" passes.
- [ ] FAIL (not executed in this pass) - Browser fallback tests in prototype/tests/test-runner.html pass.

## Environment checks

- [x] PASS - No external runtime API calls.
- [x] PASS - No secrets required.
