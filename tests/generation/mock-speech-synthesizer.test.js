const test = require("node:test");
const assert = require("node:assert/strict");

const { synthesizeMockSpeechWav } = require("../../server/generation/mockSpeechSynthesizer");
const { parsePcmWavBuffer } = require("../../server/generation/wavUtils");

function buildInput(overrides) {
  return {
    synthesisKey: "syn_123",
    text: "今日は練習します。",
    synthesisSpeed: 1,
    voice: "ja-JP-NanamiNeural",
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm",
    ...(overrides || {})
  };
}

test("returns valid WAV", () => {
  const out = synthesizeMockSpeechWav(buildInput());
  const parsed = parsePcmWavBuffer(out.wavBuffer);

  assert.equal(out.synthesisKey, "syn_123");
  assert.ok(parsed.sampleCount > 0);
  assert.ok(out.durationSamples > 0);
});

test("identical input returns byte-identical WAV", () => {
  const a = synthesizeMockSpeechWav(buildInput());
  const b = synthesizeMockSpeechWav(buildInput());

  assert.deepEqual(a.wavBuffer, b.wavBuffer);
  assert.equal(a.durationSamples, b.durationSamples);
});

test("slower speed produces longer audio", () => {
  const slow = synthesizeMockSpeechWav(buildInput({ synthesisSpeed: 0.8 }));
  const fast = synthesizeMockSpeechWav(buildInput({ synthesisSpeed: 1.2 }));

  assert.ok(slow.durationSamples > fast.durationSamples);
});

test("different text changes deterministic output", () => {
  const a = synthesizeMockSpeechWav(buildInput({ text: "短い文です。" }));
  const b = synthesizeMockSpeechWav(buildInput({ text: "もっと長い文をここに入れます。" }));

  assert.notDeepEqual(a.wavBuffer, b.wavBuffer);
});

test("duration is bounded", () => {
  const longText = "あ".repeat(5000);
  const out = synthesizeMockSpeechWav(buildInput({ text: longText, synthesisSpeed: 0.75 }));
  assert.ok(out.durationMs <= 12000);
  assert.ok(out.durationMs >= 120);
});

test("invalid input fails clearly", () => {
  assert.throws(
    () => synthesizeMockSpeechWav(buildInput({ synthesisSpeed: "1.0" })),
    (error) => error && error.code === "INVALID_SYNTHESIS_SPEED"
  );

  assert.throws(
    () => synthesizeMockSpeechWav(buildInput({ outputFormat: "audio-24khz-48kbitrate-mono-mp3" })),
    (error) => error && error.code === "UNSUPPORTED_WAV_FORMAT"
  );
});