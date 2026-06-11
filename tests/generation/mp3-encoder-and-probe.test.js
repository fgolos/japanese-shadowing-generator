const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const { encodeWavBufferToMp3 } = require("../../server/generation/mp3Encoder");
const { probeAudioFile } = require("../../server/generation/audioProbe");
const { encodeAndProbeLessonMp3 } = require("../../server/generation/encodeAndProbeLessonMp3");
const { synthesizeMockSpeechWav } = require("../../server/generation/mockSpeechSynthesizer");

function isExecutableAvailable(command, args) {
  const res = spawnSync(command, args, { encoding: "utf8" });
  return !res.error && res.status === 0;
}

function makeValidWav() {
  return synthesizeMockSpeechWav({
    synthesisKey: "syn_mp3_test",
    text: "これはMP3テストです。",
    synthesisSpeed: 1,
    voice: "ja-JP-NanamiNeural",
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm"
  }).wavBuffer;
}

test("rejects empty WAV buffer", async () => {
  await assert.rejects(
    () => encodeWavBufferToMp3(Buffer.alloc(0)),
    (error) => error && error.code === "INVALID_WAV"
  );
});

test("rejects invalid WAV buffer", async () => {
  await assert.rejects(
    () => encodeWavBufferToMp3(Buffer.from([0x00, 0x01, 0x02])),
    (error) => error && error.code === "INVALID_WAV"
  );
});

test("missing ffmpeg path fails clearly", async () => {
  await assert.rejects(
    () => encodeWavBufferToMp3(makeValidWav(), { ffmpegPath: "__missing_ffmpeg__" }),
    (error) => error && error.code === "FFMPEG_NOT_AVAILABLE"
  );
});

test("missing ffprobe path fails clearly", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "shadowing-mp3-probe-"));
  const filePath = path.join(tempDir, "input.mp3");

  try {
    fs.writeFileSync(filePath, Buffer.from([0x01, 0x02, 0x03]));
    await assert.rejects(
      () => probeAudioFile(filePath, { ffprobePath: "__missing_ffprobe__" }),
      (error) => error && error.code === "FFPROBE_NOT_AVAILABLE"
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("non-zero encoder process exit maps to clear error", async () => {
  await assert.rejects(
    () => encodeWavBufferToMp3(makeValidWav(), { ffmpegPath: process.execPath }),
    (error) => error && error.code === "MP3_ENCODING_FAILED"
  );
});

test("invalid ffprobe JSON maps to clear error", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "shadowing-mp3-json-"));
  const filePath = path.join(tempDir, "input.mp3");

  try {
    fs.writeFileSync(filePath, Buffer.from([0x49, 0x44, 0x33, 0x03]));
    await assert.rejects(
      () => probeAudioFile(filePath, { ffprobePath: process.execPath }),
      (error) => error && error.code === "MP3_PROBE_FAILED"
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("real encode/probe returns non-empty MP3 and positive duration when ff tools are available", async (t) => {
  const ffmpegAvailable = isExecutableAvailable("ffmpeg", ["-version"]);
  const ffprobeAvailable = isExecutableAvailable("ffprobe", ["-version"]);
  if (!ffmpegAvailable || !ffprobeAvailable) {
    t.skip("ffmpeg/ffprobe not available in PATH; skipping integration encode/probe test");
    return;
  }

  const wavBuffer = makeValidWav();
  const result = await encodeAndProbeLessonMp3(wavBuffer, {
    ffmpegPath: "ffmpeg",
    ffprobePath: "ffprobe",
    durationToleranceMs: 100
  });

  assert.ok(result.mp3Buffer.length > 0);
  assert.ok(result.probe.durationMs > 0);
  assert.ok(result.durationValidation.deltaMs <= 100);
});

test("probe rejects empty file", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "shadowing-empty-probe-"));
  const filePath = path.join(tempDir, "empty.mp3");

  try {
    fs.writeFileSync(filePath, Buffer.alloc(0));
    await assert.rejects(
      () => probeAudioFile(filePath),
      (error) => error && error.code === "MP3_PROBE_FAILED"
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

