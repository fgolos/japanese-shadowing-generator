# Milestone 3 Phase 7 Manual Test Checklist

Date: 2026-06-11

## Generate in mock mode

- [ ] Open prototype page in Milestone 3 mode.
- [ ] Enter topic and generate lesson.
- [ ] Lesson title/topic and transcript appear.
- [ ] MP3 loads successfully.
- [ ] Play and pause work.
- [ ] Seek bar updates during playback and manual seek works.
- [ ] Current time and total duration display correctly.
- [ ] Transcript highlights active line during speech intervals.
- [ ] Highlight clears during pause intervals.
- [ ] Repeated playback instances re-highlight the same visible line.
- [ ] Clicking transcript seeks to matching segment start.
- [ ] Auto-scroll follows active line changes.
- [ ] Auto-scroll pause/resume UX works when user manually scrolls.
- [ ] MP3 download link works.
- [ ] Script download link works.
- [ ] Generating a second lesson clears prior audio/highlight/download state.

## Error handling checks

- [ ] Non-OK API response shows clear user message.
- [ ] `status: error` response shows clear user message.
- [ ] Missing `audio.src` response path shows clear missing-field error.
- [ ] Missing `sync.instances` response path shows clear missing-field error.
- [ ] Clicking transcript before audio is ready does not crash.
- [ ] Audio load failure shows clear non-stack-trace message.

## Browser checks

- [ ] Desktop Chrome
- [ ] Desktop Edge
- [ ] Safari/iPhone (optional in this phase; required before final release)
