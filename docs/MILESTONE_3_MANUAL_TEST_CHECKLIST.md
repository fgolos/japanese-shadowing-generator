# Milestone 3 Manual Test Checklist

Date: 2026-06-11

## Mock mode

### 1) Env settings

- [ ] In `.env`, set `GENERATION_MODE=mock`.
- [ ] In `.env`, set `SPEECH_MODE=mock`.

### 2) Start app

- [ ] Run `npm install` (if dependencies are not installed).
- [ ] Run `npm run dev`.
- [ ] Open `http://localhost:3000`.

### 3) Generate lesson

- [ ] Enter topic and submit generation.
- [ ] Confirm API response success and lesson appears.

### 4) Playback and transcript sync

- [ ] Press play and confirm audio starts.
- [ ] Confirm transcript highlighting advances with spoken segments.
- [ ] Confirm highlight clears during pause intervals.
- [ ] Confirm clicking transcript seeks to correct position.
- [ ] Confirm auto-scroll follows active line.

### 5) Downloads

- [ ] Confirm MP3 download link is visible and downloads.
- [ ] Confirm TXT download link is visible and downloads.

### 6) Second generation reset

- [ ] Generate a second lesson with a different topic.
- [ ] Confirm old highlight and playback state are reset.
- [ ] Confirm new MP3/TXT links point to new request artifacts.

## Azure speech mode

### 1) Env settings

- [ ] Keep generation mode as desired (`mock` or `real`).
- [ ] Set `SPEECH_MODE=azure`.
- [ ] Set required Azure speech vars:
  - [ ] `AZURE_SPEECH_KEY`
  - [ ] `AZURE_SPEECH_REGION` or `AZURE_SPEECH_ENDPOINT`
  - [ ] `AZURE_SPEECH_VOICE`
- [ ] Optional but recommended:
  - [ ] `AZURE_SPEECH_LOCALE`
  - [ ] `AZURE_SPEECH_OUTPUT_FORMAT`

### 2) Restart and generate

- [ ] Restart server after env changes.
- [ ] Generate a lesson.

### 3) Verify Azure speech behavior

- [ ] Confirm audio contains real Azure Japanese speech (not mock tone).
- [ ] Confirm transcript highlighting still matches playback timing.
- [ ] Confirm click-to-seek and auto-scroll still work.
- [ ] Confirm MP3/TXT downloads still work.

## Network and devtools checks

- [ ] In Network tab, confirm `POST /api/generate-lesson` returns `200`.
- [ ] Confirm MP3 artifact request returns `200` (full) or `206` (range).
- [ ] Confirm TXT artifact request returns `200`.
- [ ] Confirm browser console has no uncaught errors during generation/playback.

## Optional sanity checks

- [ ] Run full automated suite: `npm test`.
- [ ] If Azure credentials are available, run optional smoke test:
  - [ ] Set `RUN_AZURE_SPEECH_SMOKE=1`
  - [ ] Run `node --test tests/generation/azure-speech-smoke.test.js`
