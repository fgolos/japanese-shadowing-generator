const test = require("node:test");
const assert = require("node:assert/strict");

const { validateLessonAudioPackage } = require("../../server/generation/packageValidator");

function makeValidPackage() {
  const mp3Buffer = Buffer.alloc(512, 0xff);
  return {
    lesson: { title: "T", sections: [] },
    playbackInstances: [
      { instanceId: "seg_a__1" },
      { instanceId: "seg_b__1" }
    ],
    synthesisPlan: { requestCount: 2, instanceCount: 2 },
    audio: {
      mp3Buffer,
      contentType: "audio/mpeg",
      durationMs: 1500,
      byteLength: mp3Buffer.length,
      format: { bitrate: "96k", codec: "libmp3lame", sampleRate: 24000, channels: 1 }
    },
    sync: {
      sampleRate: 24000,
      durationMs: 1500,
      instances: [
        { instanceId: "seg_a__1" },
        { instanceId: "seg_b__1" }
      ]
    },
    script: {
      text: "今日は練習します。",
      txtBuffer: Buffer.from("今日は練習します。", "utf8"),
      contentType: "text/plain; charset=utf-8",
      byteLength: Buffer.from("今日は練習します。", "utf8").length
    },
    diagnostics: {
      playbackInstanceCount: 2,
      uniqueSynthesisRequestCount: 2,
      assembledWavDurationMs: 1500,
      mp3ProbedDurationMs: 1500,
      durationDeltaMs: 0,
      mockProvider: true
    }
  };
}

test("accepts a valid package", () => {
  const result = validateLessonAudioPackage(makeValidPackage());
  assert.equal(result.ok, true);
});

test("rejects empty MP3 buffer", () => {
  const pkg = makeValidPackage();
  pkg.audio.mp3Buffer = Buffer.alloc(0);
  pkg.audio.byteLength = 0;
  assert.throws(
    () => validateLessonAudioPackage(pkg),
    (error) => error && error.code === "PACKAGE_VALIDATION_FAILED"
  );
});

test("rejects byteLength mismatch", () => {
  const pkg = makeValidPackage();
  pkg.audio.byteLength = 9999;
  assert.throws(
    () => validateLessonAudioPackage(pkg),
    (error) => error && error.code === "PACKAGE_VALIDATION_FAILED"
  );
});

test("rejects non-positive audio durationMs", () => {
  const pkg = makeValidPackage();
  pkg.audio.durationMs = 0;
  assert.throws(
    () => validateLessonAudioPackage(pkg),
    (error) => error && error.code === "PACKAGE_VALIDATION_FAILED"
  );
});

test("rejects non-positive sync durationMs", () => {
  const pkg = makeValidPackage();
  pkg.sync.durationMs = -1;
  assert.throws(
    () => validateLessonAudioPackage(pkg),
    (error) => error && error.code === "PACKAGE_VALIDATION_FAILED"
  );
});

test("rejects sync instance count mismatch", () => {
  const pkg = makeValidPackage();
  pkg.sync.instances = [{ instanceId: "seg_a__1" }];
  assert.throws(
    () => validateLessonAudioPackage(pkg),
    (error) => error && error.code === "PACKAGE_VALIDATION_FAILED"
  );
});

test("rejects missing sync entry for a playback instance", () => {
  const pkg = makeValidPackage();
  pkg.sync.instances = [{ instanceId: "seg_a__1" }, { instanceId: "other__1" }];
  assert.throws(
    () => validateLessonAudioPackage(pkg),
    (error) => error && error.code === "PACKAGE_VALIDATION_FAILED"
  );
});

test("rejects empty script text", () => {
  const pkg = makeValidPackage();
  pkg.script.text = "";
  assert.throws(
    () => validateLessonAudioPackage(pkg),
    (error) => error && error.code === "PACKAGE_VALIDATION_FAILED"
  );
});

test("rejects missing diagnostics", () => {
  const pkg = makeValidPackage();
  delete pkg.diagnostics;
  assert.throws(
    () => validateLessonAudioPackage(pkg),
    (error) => error && error.code === "PACKAGE_VALIDATION_FAILED"
  );
});

test("rejects missing script txtBuffer", () => {
  const pkg = makeValidPackage();
  delete pkg.script.txtBuffer;
  assert.throws(
    () => validateLessonAudioPackage(pkg),
    (error) => error && error.code === "PACKAGE_VALIDATION_FAILED"
  );
});

test("rejects empty script txtBuffer", () => {
  const pkg = makeValidPackage();
  pkg.script.txtBuffer = Buffer.alloc(0);
  assert.throws(
    () => validateLessonAudioPackage(pkg),
    (error) => error && error.code === "PACKAGE_VALIDATION_FAILED"
  );
});

test("rejects script txtBuffer byteLength mismatch", () => {
  const pkg = makeValidPackage();
  pkg.script.byteLength = 9999;
  assert.throws(
    () => validateLessonAudioPackage(pkg),
    (error) => error && error.code === "PACKAGE_VALIDATION_FAILED"
  );
});

test("rejects script txtBuffer content mismatch with text", () => {
  const pkg = makeValidPackage();
  pkg.script.txtBuffer = Buffer.from("different content entirely", "utf8");
  pkg.script.byteLength = pkg.script.txtBuffer.length;
  assert.throws(
    () => validateLessonAudioPackage(pkg),
    (error) => error && error.code === "PACKAGE_VALIDATION_FAILED"
  );
});

test("accepts audio/sync duration within tolerance", () => {
  const pkg = makeValidPackage();
  pkg.audio.durationMs = 1550; // 50ms delta from sync.durationMs (1500) — within 100ms tolerance
  const result = validateLessonAudioPackage(pkg);
  assert.equal(result.ok, true);
});

test("rejects audio/sync duration outside tolerance", () => {
  const pkg = makeValidPackage();
  pkg.audio.durationMs = 1700; // 200ms delta from sync.durationMs (1500) — exceeds 100ms tolerance
  assert.throws(
    () => validateLessonAudioPackage(pkg),
    (error) => error && error.code === "PACKAGE_VALIDATION_FAILED"
  );
});
