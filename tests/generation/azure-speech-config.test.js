const test = require("node:test");
const assert = require("node:assert/strict");

const {
  resolveSpeechMode,
  resolveSpeechProvider,
  resolveAzureSpeechConfig,
  assertAzureSpeechConfigForUse,
  buildAzureSpeechEndpoint
} = require("../../server/generation/azureSpeechConfig");

test("default speech mode is mock", () => {
  assert.equal(resolveSpeechMode({ env: {} }), "mock");
  assert.equal(resolveSpeechProvider({ env: {} }), "mock");
});

test("real mode defaults provider to azure", () => {
  assert.equal(resolveSpeechMode({ speechMode: "real", env: {} }), "real");
  assert.equal(resolveSpeechProvider({ speechMode: "real", env: {} }), "azure");
});

test("legacy azure speech mode maps to real", () => {
  assert.equal(resolveSpeechMode({ speechMode: "azure", env: {} }), "real");
  assert.equal(resolveSpeechProvider({ speechMode: "azure", env: {} }), "azure");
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

test("invalid provider is rejected in real mode", () => {
  assert.throws(
    () => resolveSpeechProvider({ speechMode: "real", speechProvider: "bogus", env: {} }),
    (error) => error && error.code === "SPEECH_MODE_INVALID"
  );
});
