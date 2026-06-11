# Milestone 5 Phase 1 - Azure Real-Use Readiness Checklist

Date: 2026-06-11

## Purpose

This document provides a practical local-run readiness checklist for real-use generation with Azure OpenAI and Azure Speech, while preserving the existing Milestone 3 and Milestone 4 architecture and constraints.

This phase is documentation only. No code changes are required or included.

## Supported Runtime Mode Combinations

Current supported combinations:

1. mock/mock
- GENERATION_MODE=mock
- SPEECH_MODE=mock
- Intended use: deterministic regression and local UI checks without paid calls.

2. real/mock
- GENERATION_MODE=real
- MODEL_PROVIDER=azure_openai or openai_compatible
- SPEECH_MODE=mock
- Intended use: real text generation validation while keeping speech deterministic and low-cost.

3. real/azure
- GENERATION_MODE=real
- MODEL_PROVIDER=azure_openai or openai_compatible
- SPEECH_MODE=azure
- Intended use: full end-to-end real-use path with provider-backed text and speech.

## Environment Variable Contract

Use values from local .env, based on placeholders in [.env.example](../.env.example).

### Server

- PORT
- REQUEST_TIMEOUT_MS

### Generation

- GENERATION_MODE
- MODEL_PROVIDER
- DEBUG_MODEL_PROMPTS

### Azure OpenAI

- AZURE_OPENAI_ENDPOINT
- AZURE_OPENAI_API_KEY
- AZURE_OPENAI_DEPLOYMENT
- AZURE_OPENAI_API_VERSION

### OpenAI-compatible fallback

- MODEL_BASE_URL
- MODEL_API_KEY
- MODEL_NAME

### Speech

- SPEECH_MODE
- AZURE_SPEECH_KEY
- AZURE_SPEECH_REGION
- AZURE_SPEECH_ENDPOINT
- AZURE_SPEECH_VOICE
- AZURE_SPEECH_LOCALE
- AZURE_SPEECH_OUTPUT_FORMAT
- AZURE_SPEECH_REQUEST_TIMEOUT_MS
- AZURE_SPEECH_MAX_CONCURRENCY
- AZURE_SPEECH_RETRY_ATTEMPTS
- AZURE_SPEECH_SYNTHESIS_SETTINGS_VERSION

### Artifacts and tooling

- ARTIFACT_ROOT
- ARTIFACT_TTL_MS
- FFMPEG_PATH
- FFPROBE_PATH

### Optional smoke

- RUN_AZURE_SPEECH_SMOKE

## Safe .env Setup Checklist

- Never commit secrets. Keep local keys and tokens only in .env or secure local secret tooling.
- Keep DEBUG_MODEL_PROMPTS=false unless intentionally debugging prompts in local development.
- Do not enable prompt logging in production-like use.
- Confirm Azure keys, endpoint values, and deployment names are correct before real calls.
- Confirm Azure Speech voice, locale, and output format are valid for your configured region/service.
- Restart the dev server after env changes so the process re-reads .env at startup.

## Commands

Run from repository root.

1. Automated tests
- npm.cmd test

2. Start local app
- npm.cmd run dev

3. Optional focused Azure speech smoke test (only when explicitly enabled and credentials are configured)
- Set RUN_AZURE_SPEECH_SMOKE=1
- Run: node --test tests/generation/azure-speech-smoke.test.js

4. Browser URL
- Open http://localhost:3000

## Manual Smoke Test Sequence

Use this sequence in order. Keep each stage green before moving forward.

### A) mock/mock baseline

Env values to set:
- GENERATION_MODE=mock
- SPEECH_MODE=mock

What to generate:
- Topic example: Last weekend in Japan

Verify in UI:
- Lesson appears with transcript and playable audio.
- Transcript highlighting advances with playback and clears during pause intervals.
- Click-to-seek works.
- MP3 and TXT download links are visible and functional.

Verify in developer review panel:
- diagnostics.generationMode is mock.
- diagnostics.speechMode is mock.
- diagnostics.provider indicates mock path.
- validationMeta.durationReview is present.
- validationMeta.naturalnessReview is present.

Expected failure modes:
- Topic validation failures for empty/invalid input.
- Local artifact expiry or cleanup can invalidate older links.

### B) real/mock text generation only

Env values to set:
- GENERATION_MODE=real
- MODEL_PROVIDER=azure_openai or openai_compatible
- For azure_openai:
  - AZURE_OPENAI_ENDPOINT
  - AZURE_OPENAI_API_KEY
  - AZURE_OPENAI_DEPLOYMENT
  - AZURE_OPENAI_API_VERSION
- For openai_compatible:
  - MODEL_BASE_URL
  - MODEL_API_KEY
  - MODEL_NAME
- SPEECH_MODE=mock
- DEBUG_MODEL_PROMPTS=false

What to generate:
- Topic example: Ordering food at a Japanese restaurant

Verify in UI:
- Lesson content appears and differs appropriately from mock fixture output.
- Audio/transcript playback still works (mock speech path).

Verify in developer review panel:
- diagnostics.generationMode is real.
- diagnostics.speechMode is mock.
- validation metadata remains populated and coherent.
- Prompt logging is absent unless intentionally enabled in non-production environment.

Expected failure modes:
- Missing Azure/OpenAI provider env values causing provider error.
- Provider timeout or transient availability errors.
- Response validation failure if provider output is malformed or not schema-compliant.

### C) real/azure full generation plus speech

Env values to set:
- GENERATION_MODE=real
- MODEL_PROVIDER=azure_openai or openai_compatible
- SPEECH_MODE=azure
- Azure/OpenAI provider values as in section B.
- Required Azure Speech:
  - AZURE_SPEECH_KEY
  - AZURE_SPEECH_REGION or AZURE_SPEECH_ENDPOINT
  - AZURE_SPEECH_VOICE
- Recommended Azure Speech:
  - AZURE_SPEECH_LOCALE
  - AZURE_SPEECH_OUTPUT_FORMAT
  - AZURE_SPEECH_REQUEST_TIMEOUT_MS
  - AZURE_SPEECH_RETRY_ATTEMPTS
  - AZURE_SPEECH_MAX_CONCURRENCY

What to generate:
- Topic example: Asking for directions at a train station

Verify in UI:
- Generation succeeds and real Japanese TTS audio plays.
- Highlighting remains synced with audio.
- MP3 and TXT downloads work for current request artifacts.

Verify in developer review panel:
- diagnostics.generationMode is real.
- diagnostics.speechMode is azure.
- diagnostics.provider indicates Azure speech path.
- duration review and naturalness review metadata are visible.
- Duration delta and playback instance metrics are populated.

Expected failure modes:
- Invalid or missing Azure speech configuration.
- Provider timeout or transient 429/5xx style errors.
- ffmpeg or ffprobe unavailable for encode/probe steps.
- Artifact route failures if request artifact write/lookup fails.

## Real-Study Readiness Checklist

Before regular study use:

- Generate a lesson with a practical personal topic you actually need.
- Inspect the script before repeated study cycles.
- Inspect naturalness warnings and re-generate topic/settings if quality is weak.
- Check actual duration review against your intended study slot.
- Download MP3 and TXT for retention while persistence is not implemented.
- Treat runtime artifacts as ephemeral until the library phase is implemented.

## Troubleshooting

### Missing Azure OpenAI config

Symptoms:
- Generation fails in real mode with provider configuration/credentials errors.

Checks:
- Confirm AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_API_KEY, AZURE_OPENAI_DEPLOYMENT.
- Confirm MODEL_PROVIDER matches intended path.
- Confirm AZURE_OPENAI_API_VERSION is valid for your endpoint.

### Invalid Azure Speech config

Symptoms:
- Audio package generation fails when SPEECH_MODE=azure.

Checks:
- Confirm AZURE_SPEECH_KEY is present.
- Confirm AZURE_SPEECH_VOICE is present and valid.
- Confirm region/endpoint is valid: AZURE_SPEECH_REGION or AZURE_SPEECH_ENDPOINT.
- Confirm locale and output format are compatible.

### Timeout or provider error

Symptoms:
- 502-style generation failure with retryable provider/speech errors.

Checks:
- Increase REQUEST_TIMEOUT_MS and/or AZURE_SPEECH_REQUEST_TIMEOUT_MS for long runs.
- Retry once after transient 429/5xx conditions.
- Keep lesson size moderate when debugging provider stability.

### ffmpeg or ffprobe unavailable

Symptoms:
- Encoding/probing failures in audio packaging.

Checks:
- Confirm ffmpeg and ffprobe are installed and discoverable in PATH.
- If needed, set FFMPEG_PATH and FFPROBE_PATH explicitly.

### Response validation failure

Symptoms:
- Real generation returns validation-related failure even with provider response.

Checks:
- Re-run with simpler topic.
- Verify model/provider output is JSON-only and schema-conformant.
- Temporarily use mock/mock to validate local UI path independently.

### Actual duration short or long

Symptoms:
- validationMeta.durationReview classification is short or long.

Checks:
- Adjust generation settings (target duration, focus, repetition intensity, pause style).
- Re-generate and compare durationReview values.
- Prioritize practical acceptability over perfect estimate alignment.

### No audio or artifact route issue

Symptoms:
- Player cannot load MP3/TXT artifact URL or returns not found.

Checks:
- Regenerate to create fresh request-scoped artifacts.
- Verify artifact links from current response payload.
- Remember ARTIFACT_TTL_MS cleanup may remove older request artifacts.

## Cost and Latency Cautions

- Azure OpenAI and Azure Speech calls may incur cost.
- Retry behavior can increase total cost.
- Longer lessons can take noticeably longer to complete.
- Use mock/mock and real/mock for most regression testing; reserve real/azure for focused smoke checks.

## Hard Boundaries Confirmed For This Phase

- No .env changes included.
- No secrets included.
- No code changes.
- No persistence implementation.
- No accounts/auth, deployment, streaming, or background-job additions.
- No library UI/API implementation in this phase.
- No package script changes.
- No paid Azure calls executed as part of this documentation task.
