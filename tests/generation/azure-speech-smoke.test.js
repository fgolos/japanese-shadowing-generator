const test = require("node:test");
const assert = require("node:assert/strict");

const { synthesizeAzureSpeechWav } = require("../../server/generation/azureSpeechSynthesizer");
const { parsePcmWavBuffer } = require("../../server/generation/wavUtils");

test("optional azure speech smoke test", async (t) => {
  if (String(process.env.RUN_AZURE_SPEECH_SMOKE || "") !== "1") {
    t.skip("RUN_AZURE_SPEECH_SMOKE is not set to 1; skipping optional smoke test");
    return;
  }

  const result = await synthesizeAzureSpeechWav(
    {
      synthesisKey: "syn_smoke",
      text: "テストです。",
      synthesisSpeed: 1,
      voice: process.env.AZURE_SPEECH_VOICE || "ja-JP-NanamiNeural",
      locale: process.env.AZURE_SPEECH_LOCALE || "ja-JP",
      outputFormat: process.env.AZURE_SPEECH_OUTPUT_FORMAT || "riff-24khz-16bit-mono-pcm"
    },
    {
      env: process.env,
      speechConfig: {
        key: process.env.AZURE_SPEECH_KEY,
        region: process.env.AZURE_SPEECH_REGION,
        endpoint: process.env.AZURE_SPEECH_ENDPOINT,
        voice: process.env.AZURE_SPEECH_VOICE || "ja-JP-NanamiNeural",
        locale: process.env.AZURE_SPEECH_LOCALE || "ja-JP",
        outputFormat: process.env.AZURE_SPEECH_OUTPUT_FORMAT || "riff-24khz-16bit-mono-pcm",
        requestTimeoutMs: Number(process.env.AZURE_SPEECH_REQUEST_TIMEOUT_MS || 30000),
        retryAttempts: 1
      }
    }
  );

  const parsed = parsePcmWavBuffer(result.wavBuffer);
  assert.equal(parsed.sampleRate, 24000);
  assert.equal(parsed.channels, 1);
  assert.equal(parsed.bitsPerSample, 16);
  assert.ok(parsed.durationMs > 0);
});
