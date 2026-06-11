const test = require("node:test");
const assert = require("node:assert/strict");

const {
  resolveSpeechMode,
  resolveAzureSpeechConfig,
  assertAzureSpeechConfigForUse,
  buildAzureSpeechEndpoint
} = require("../../server/generation/azureSpeechConfig");

test("default speech mode is mock", () => {
  assert.equal(resolveSpeechMode({ env: {} }), "mock");
});

test("azure mode missing key fails only on use", () => {
  const cfg = resolveAzureSpeechConfig({
    env: {
      SPEECH_MODE: "azure",
      AZURE_SPEECH_REGION: "japaneast",
      AZURE_SPEECH_VOICE: "ja-JP-NanamiNeural"
    }
  });

  assert.throws(
    () => assertAzureSpeechConfigForUse(cfg),
    (error) => error && error.code === "SPEECH_CONFIG_MISSING"
  );
});

test("azure mode missing voice fails only on use (no silent fallback)", () => {
  const cfg = resolveAzureSpeechConfig({
    env: {
      SPEECH_MODE: "azure",
      AZURE_SPEECH_KEY: "test-key",
      AZURE_SPEECH_REGION: "japaneast"
    }
  });

  assert.throws(
    () => assertAzureSpeechConfigForUse(cfg),
    (error) => error && error.code === "SPEECH_CONFIG_MISSING"
  );
});

test("region-based endpoint construction", () => {
  const endpoint = buildAzureSpeechEndpoint({ region: "japaneast" });
  assert.equal(endpoint, "https://japaneast.tts.speech.microsoft.com/cognitiveservices/v1");
});

test("explicit endpoint override is used", () => {
  const endpoint = buildAzureSpeechEndpoint({
    endpoint: "https://custom.example.com/cognitiveservices/v1/"
  });
  assert.equal(endpoint, "https://custom.example.com/cognitiveservices/v1");
});

test("config module does not require env at import time", () => {
  const cfg = resolveAzureSpeechConfig({ env: {} });
  assert.equal(typeof cfg, "object");
  assert.equal(cfg.locale, "ja-JP");
});

test("invalid mode is rejected", () => {
  assert.throws(
    () => resolveSpeechMode({ speechMode: "bogus", env: {} }),
    (error) => error && error.code === "SPEECH_MODE_INVALID"
  );
});
