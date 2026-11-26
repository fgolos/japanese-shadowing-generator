# Milestone 1 Test Checklist

## Functional checks

- [x] PASS - Topic input accepts text.
- [x] PASS - Generate Lesson starts simulated progress stages.
- [x] PASS - Completed lesson view appears after simulated progress.
- [x] PASS - Play/Pause works.
- [x] PASS (verified with npx serve byte-range support) - Seek bar updates audio position.
- [x] PASS (verified with npx serve byte-range support) - Jump backward/forward works.
- [x] PASS - Playback speed control works.
- [x] PASS - Active transcript segment highlights during playback.
- [x] PASS - Highlight updates immediately after seek.
- [x] PASS (verified with npx serve byte-range support) - Clicking transcript segment seeks to expected time.
- [x] PASS - Auto-scroll follows active segment while enabled.
- [x] PASS - Manual scrolling suspends auto-scroll indefinitely.
- [x] PASS - Return to current segment resumes auto-scroll.
- [x] PASS - Download audio link is wired to local MP3 asset.
- [x] PASS - Download script link is wired to local TXT asset.

## Manual end-to-end alignment verification

- [x] PASS - Full lesson listening confirms the highlighted phrase matches the spoken phrase throughout.
- [x] PASS - Seeking across the timeline confirms the highlighted phrase matches the spoken phrase after each seek.
- [x] PASS (verified with working local media serving) - Transcript click-to-seek confirms jumped phrase is the phrase currently spoken at destination.
- [x] PASS (deterministic generation proof) - MP3 was rebuilt from the exact lesson transcript segments in order with fixed pauses; sync timestamps were generated from measured segment audio durations.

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

- [x] PASS - node --test "learning-app/tests/*.test.js" passes.
- [ ] FAIL (not executed in this pass) - Browser fallback tests in learning-app/tests/test-runner.html pass.

## Environment checks

- [x] PASS - No external runtime API calls.
- [x] PASS - No secrets required.
