const test = require("node:test");
const assert = require("node:assert/strict");

const { createPcmWavBuffer, parsePcmWavBuffer } = require("../../server/generation/wavUtils");

function insertJunkChunkBeforeData(wavBuffer, junkSize) {
  const fmtChunkEnd = 12 + 8 + 16;
  const junkChunkSize = 8 + junkSize + (junkSize % 2);

  const out = Buffer.alloc(wavBuffer.length + junkChunkSize);

  wavBuffer.copy(out, 0, 0, fmtChunkEnd);
  out.write("JUNK", fmtChunkEnd, "ascii");
  out.writeUInt32LE(junkSize, fmtChunkEnd + 4);

  const junkDataStart = fmtChunkEnd + 8;
  Buffer.alloc(junkSize, 0x7f).copy(out, junkDataStart);
  if (junkSize % 2 === 1) {
    out[junkDataStart + junkSize] = 0;
  }

  wavBuffer.copy(out, fmtChunkEnd + junkChunkSize, fmtChunkEnd);
  out.writeUInt32LE(out.length - 8, 4);

  return out;
}

function makePcmSamples(sampleCount) {
  const pcm = Buffer.alloc(sampleCount * 2);
  for (let i = 0; i < sampleCount; i += 1) {
    pcm.writeInt16LE((i % 64) * 100, i * 2);
  }
  return pcm;
}

test("creates and parses valid PCM WAV", () => {
  const pcm = makePcmSamples(2400);
  const wav = createPcmWavBuffer(pcm);
  const parsed = parsePcmWavBuffer(wav);

  assert.equal(parsed.sampleRate, 24000);
  assert.equal(parsed.channels, 1);
  assert.equal(parsed.bitsPerSample, 16);
  assert.equal(parsed.bytesPerSample, 2);
  assert.equal(parsed.sampleCount, 2400);
  assert.equal(parsed.durationMs, 100);
  assert.deepEqual(parsed.pcmBuffer, pcm);
});

test("correct sample count and duration are reported", () => {
  const pcm = makePcmSamples(36000);
  const parsed = parsePcmWavBuffer(createPcmWavBuffer(pcm));

  assert.equal(parsed.sampleCount, 36000);
  assert.equal(parsed.durationMs, 1500);
});

test("handles extra chunks and non-44-byte header", () => {
  const pcm = makePcmSamples(1200);
  const wav = createPcmWavBuffer(pcm);
  const withJunk = insertJunkChunkBeforeData(wav, 11);
  const parsed = parsePcmWavBuffer(withJunk);

  assert.equal(parsed.sampleCount, 1200);
  assert.deepEqual(parsed.pcmBuffer, pcm);
});

test("rejects truncated RIFF", () => {
  const bad = Buffer.from("RIFF", "ascii");
  assert.throws(
    () => parsePcmWavBuffer(bad),
    (error) => error && error.code === "INVALID_WAV"
  );
});

test("rejects missing fmt chunk", () => {
  const dataChunk = Buffer.alloc(8 + 20);
  dataChunk.write("data", 0, "ascii");
  dataChunk.writeUInt32LE(20, 4);
  const wav = Buffer.alloc(12 + dataChunk.length);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVE", 8, "ascii");
  dataChunk.copy(wav, 12);

  assert.throws(
    () => parsePcmWavBuffer(wav),
    (error) => error && error.code === "INVALID_WAV"
  );
});

test("rejects missing data chunk", () => {
  const fmt = Buffer.alloc(8 + 16);
  fmt.write("fmt ", 0, "ascii");
  fmt.writeUInt32LE(16, 4);
  fmt.writeUInt16LE(1, 8);
  fmt.writeUInt16LE(1, 10);
  fmt.writeUInt32LE(24000, 12);
  fmt.writeUInt32LE(48000, 16);
  fmt.writeUInt16LE(2, 20);
  fmt.writeUInt16LE(16, 22);

  const wav = Buffer.alloc(12 + fmt.length);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVE", 8, "ascii");
  fmt.copy(wav, 12);

  assert.throws(
    () => parsePcmWavBuffer(wav),
    (error) => error && error.code === "INVALID_WAV"
  );
});

test("rejects stereo WAV", () => {
  const wav = createPcmWavBuffer(makePcmSamples(100));
  wav.writeUInt16LE(2, 22);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt32LE(96000, 28);

  assert.throws(
    () => parsePcmWavBuffer(wav),
    (error) => error && error.code === "UNSUPPORTED_WAV_FORMAT"
  );
});

test("rejects wrong sample rate", () => {
  const wav = createPcmWavBuffer(makePcmSamples(100));
  wav.writeUInt32LE(22050, 24);
  wav.writeUInt32LE(44100, 28);

  assert.throws(
    () => parsePcmWavBuffer(wav),
    (error) => error && error.code === "UNSUPPORTED_WAV_FORMAT"
  );
});

test("rejects wrong bit depth", () => {
  const wav = createPcmWavBuffer(makePcmSamples(100));
  wav.writeUInt16LE(8, 34);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt32LE(24000, 28);

  assert.throws(
    () => parsePcmWavBuffer(wav),
    (error) => error && error.code === "UNSUPPORTED_WAV_FORMAT"
  );
});

test("rejects non-PCM format", () => {
  const wav = createPcmWavBuffer(makePcmSamples(100));
  wav.writeUInt16LE(3, 20);

  assert.throws(
    () => parsePcmWavBuffer(wav),
    (error) => error && error.code === "UNSUPPORTED_WAV_FORMAT"
  );
});

test("rejects empty audio data", () => {
  assert.throws(
    () => createPcmWavBuffer(Buffer.alloc(0)),
    (error) => error && error.code === "INVALID_WAV"
  );
});

test("rejects unaligned PCM byte length", () => {
  assert.throws(
    () => createPcmWavBuffer(Buffer.alloc(3)),
    (error) => error && error.code === "INVALID_WAV"
  );
});