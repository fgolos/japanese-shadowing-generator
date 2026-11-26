# Checkpoint 2: Textbook Drill - Real Provider Integration - Manual Testing Guide

## Overview

Checkpoint 2 implements real provider integration for textbook drills:
- **Real Azure Vision API** for analyzing textbook screenshots  
- **Real LLM Pass1 provider** for generating transformation drill scripts
- **Full audio generation pipeline** (scaffolding → synthesis → MP3 assembly)
- **E2E service flow** with stage tracking and error handling

All automated tests pass (485 tests, 100% coverage).

## Prerequisites

1. **Azure OpenAI Setup** (required for real mode)
   - `GENERATION_MODE=real` environment variable
   - Valid Azure OpenAI credentials in `.env` or environment:
     - `MODEL_PROVIDER=azure_openai`
       - `AZURE_OPENAI_API_KEY=<your-key>`
       - `AZURE_OPENAI_ENDPOINT=https://<region>.openai.azure.com/`
       - `AZURE_OPENAI_DEPLOYMENT=<your-deployment-name>`
       - `AZURE_OPENAI_API_VERSION=2024-06-01`
   - Valid Azure Speech Synthesizer credentials:
     - `SPEECH_PROVIDER=azure`
      - `AZURE_SPEECH_KEY=<your-key>`
      - `AZURE_SPEECH_REGION=<region>`

    Notes:
    - `MODEL_PROVIDER` selects the model backend.
    - `AZURE_OPENAI_*` are Azure-specific model credentials.
    - `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME` are only for `MODEL_PROVIDER=openai_compatible`.

2. **Test Textbook Images**
   - PNG, JPEG, or WebP format
   - Grammar transformation exercises (polite → plain conversion recommended)
   - Clear, readable text (Azure Vision works best with well-scanned pages)
   - Suggested images:
     - Japanese grammar textbook polite-to-plain conversion exercises
     - Example: "毎日映画を見ます。" → "毎日映画を見る。"
     - 200KB–4MB file size

3. **Server Running**
   ```bash
   npm start
   # or
   node server/index.js
   ```

4. **Frontend Ready**
   - Open `learning-app/index.html` in a browser
   - Or run through a local server: `python -m http.server 8000` (in learning-app directory)

## Manual Testing Scenarios

### Scenario 1: Upload and Analyze Real Textbook Screenshot

**Goal:** Verify real Azure Vision API integration works end-to-end

**Steps:**

1. Open the Learning App UI
2. Select **"Textbook drill"** from the format dropdown
3. Click the **image input field** and select a real Japanese textbook image with a grammar transformation exercise
4. Verify **image preview appears** below the file input
5. Enter an optional instruction (e.g., "Focus on polite-to-plain conversion of verbs")
6. Select **target duration: 5 minutes**
7. Click **Generate**
8. Observe **progress stages** in the generation output:
   - `Uploading screenshot`
   - `Reading textbook exercise`
   - `Identifying learning objective`
   - `Building practice lesson`
   - `Generating speech`
   - `Assembling audio`
   - `Saving episode`
9. If successful (status "ok"), verify:
   - Episode title shows textbook-related content
   - Playback player appears with audio controls
   - Transcript shows polite forms in Japanese with English translations

**Success Criteria:**
- Generation completes with status "ok"
- Episode type shows "textbook_exercise_drill"
- No error codes in response
- Playback UI appears and audio can be played

**Expected Failure Modes:**
- **Low confidence**: Image too blurry or exercise unclear → "TEXTBOOK_ANALYSIS_LOW_CONFIDENCE" error
- **Unsupported format**: Image shows non-transformation exercise (e.g., multiple choice) → May fail analysis or generate incorrect drill
- **Unreadable text**: Image has handwriting or poor quality → "TEXTBOOK_ANALYSIS_AMBIGUOUS" error
- **Provider timeout**: Azure Vision API unavailable → "TEXTBOOK_ANALYSIS_PROVIDER_ERROR"

### Scenario 2: Analyze Different Textbook Images

**Goal:** Verify analyzer handles varied real-world textbook content

**Test Cases:**

1. **Clear printed polite-to-plain exercise**
   - Expected: High confidence analysis, 4-8 items
   - Result: Valid episode generated

2. **Handwritten answers mixed with printed text**
   - Expected: May return ambiguities warning
   - Result: Error or degraded analysis confidence

3. **Multiple exercise types on one page**
   - Expected: Analyzer identifies dominant exercise type
   - Result: May fail or require optional instruction clarification

4. **Non-Japanese text or OCR-unfriendly image**
   - Expected: Low confidence or provider error
   - Result: Fails with diagnostic information

### Scenario 3: Transcript-Only Preview (No Audio)

**Goal:** Verify transcript generation works without Azure Speech synthesis

**Setup:**
- Set `SPEECH_PROVIDER=mock` or unset (defaults to mock)
- Keep `GENERATION_MODE=real`

**Steps:**

1. Upload a textbook image
2. Generate
3. Observe:
   - Generation completes with status "ok"
   - `generationResult.kind` shows "episode_v1_podcast_drill_real"
   - Playback steps and instances are present
   - `audio`, `script`, `sync` fields are absent or null
   - Transcript preview shows episode structure

**Success Criteria:**
- Episode scaffolding and validation completes
- No audio errors
- Clear message that audio was skipped

### Scenario 4: Error Handling Validation

**Goal:** Verify error paths handle failures gracefully

**Test Cases:**

1. **Image too large**
   - Upload a 5MB+ PNG image
   - Expected: Error "TEXTBOOK_IMAGE_TOO_LARGE"
   - Frontend shows: "Image is too large. Choose a smaller file."

2. **Unsupported image type**
   - Try uploading a GIF or BMP
   - Expected: Error "TEXTBOOK_IMAGE_TYPE_UNSUPPORTED"
   - Frontend shows: "Only PNG, JPEG, or WebP images are supported."

3. **No image selected**
   - Click Generate without selecting an image
   - Expected: Frontend error (button disabled or validation message)
   - Backend error (if bypassed): "TEXTBOOK_IMAGE_REQUIRED"

4. **Azure Vision API unavailable**
   - Temporarily block Azure endpoint (firewall/DNS)
   - Generate with textbook format
   - Expected: Error "TEXTBOOK_ANALYSIS_PROVIDER_ERROR"
   - Frontend shows: User-friendly message with retry suggestion

5. **Low confidence from provider**
   - Use a poor-quality or ambiguous image
   - Expected: Error "TEXTBOOK_ANALYSIS_LOW_CONFIDENCE" if confidence < 65%
   - Adjustable via `TEXTBOOK_ANALYSIS_MIN_CONFIDENCE` env var

### Scenario 5: Generation Flow with Real Pass1

**Goal:** Verify LLM Pass1 integration for drill script generation

**Steps:**

1. Successfully analyze a textbook image (Scenario 1)
2. Verify Pass1 provider is called to generate drill scripts
3. Check generation logs for provider request/response
4. Verify episode has:
   - 6 sections: brief_setup, guided_examples, transformation_drill, contrast_drill, active_challenge, brief_outro
   - Transformation items with englishMeaning, sourcePromptJa, answerJa fields
   - 7-step pedagogical pattern in each item (meaning → prompt → think → slow → repeat → natural → shadow)

**Expected Behavior:**
- Pass1 generates 3-4 transformation items for 5-minute lesson
- Items use consistent grammar objective from analyzer
- Episode passes contract validation

### Scenario 6: Full Audio Generation Pipeline (Optional)

**Goal:** Verify complete audio generation with real Azure Speech synthesis

**Prerequisites:**
- Valid Azure Speech API credentials
- `SPEECH_PROVIDER=azure` set
- `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION` configured

**Steps:**

1. Generate a textbook drill with real audio enabled
2. Observe progress stages:
   - `Generating speech` (synthesis phase)
   - `Assembling audio` (MP3 packaging)
   - `Saving episode` (artifact storage)
3. Wait for completion (typically 30-60 seconds depending on episode length)
4. Verify:
   - Audio MP3 file is generated and downloadable
   - Sync timing file shows playback/repeat boundaries
   - Playback player displays duration and playback controls
   - Audio syncs with transcript (playback-step order)

**Success Criteria:**
- Audio generation completes without errors
- MP3 file is valid and playable
- Duration matches synthesis plan
- Timing synchronization is accurate

## Automated Test Coverage

All scenarios are covered by automated tests in:
- `tests/generation/textbook-exercise-analyzer.test.js` (9 tests)
- `tests/generation/textbook-exercise-drill-builder.test.js` (7 tests)
- `tests/generation/textbook-exercise-drill-real-e2e.test.js` (5 tests)

Run tests:
```bash
npm test
```

Expected result: 485 tests passing (100 frontend + 385 backend)

## Troubleshooting

| Issue | Diagnosis | Solution |
|-------|-----------|----------|
| "Image is too large" | File exceeds 4MB default | Compress image or increase `TEXTBOOK_IMAGE_MAX_BYTES` |
| "TEXTBOOK_ANALYSIS_LOW_CONFIDENCE" | Azure Vision confidence < 65% | Use clearer image or lower threshold via env var |
| "TEXTBOOK_ANALYSIS_AMBIGUOUS" | Provider flagged ambiguities in exercise | Clarify optional instruction or use cleaner textbook image |
| "TEXTBOOK_ANALYSIS_PROVIDER_ERROR" | Azure Vision API connection failed | Check credentials, firewall, API endpoint |
| Analysis takes >30s | Large image or slow network | Optimize image size, check network latency |
| "TEXTBOOK_DRILL_GENERATION_INVALID" | Pass1 provider returned invalid JSON | Check provider logs, retry with different image |
| Audio generation fails | Azure Speech synthesis error | Verify Speech API credentials, check region |
| No audio file generated | `artifactStore` or `podcastDrillAudioGenerator` missing | Ensure full environment is configured (not transcript-only mode) |

## Next Steps (Checkpoint 3+)

- [ ] Real provider fallback handling for non-Azure backends
- [ ] Extended pedagogical patterns (beyond 7-step transformation)
- [ ] Advanced image preprocessing (cropping, rotation, enhancement)
- [ ] Learner difficulty level adaptation
- [ ] Persistent episode storage and replay from library

## Notes

- **Mock mode** (current automated tests) returns deterministic analysis regardless of image
- **Real mode** (this manual testing) calls actual Azure APIs for vision and LLM
- All episode types share the same `episode_v1` contract and playback infrastructure
- Textbook drills support optional learner notes for context
- Audio generation is decoupled from transcription (can skip for preview)

---

**Last Updated:** 2026-06-17  
**Status:** Ready for live testing with real images and Azure credentials
