const test = require("node:test");
const assert = require("node:assert/strict");

const { buildTimingMap } = require("../../server/generation/timingMapBuilder");
const { expandPlaybackInstances } = require("../../server/generation/playbackInstanceExpander");
const { buildSynthesisPlan } = require("../../server/generation/synthesisPlanner");
const { synthesizeMockSpeechWav } = require("../../server/generation/mockSpeechSynthesizer");
const { assembleLosslessLessonWav } = require("../../server/generation/losslessAudioAssembler");
const { SPEECH_SYNTHESIS_DEFAULTS } = require("../../server/generation/speechSynthesisDefaults");

function makeLesson() {
  return {
    title: "練習",
    topic: "テスト",
    language: "ja",
    sections: [
      {
        id: "sec_1",
        type: "introduction",
        segments: [
          { id: "seg_a", text: "今日は練習します。", repeatCount: 2, pauseAfterMs: 300, synthesisSpeed: 1, practiceMode: "listen", chunkType: "sentence" },
          { id: "seg_b", text: "次の文です。", repeatCount: 1, pauseAfterMs: 200, synthesisSpeed: 0.9, practiceMode: "listen", chunkType: "sentence" }
        ]
      }
    ]
  };
}

function runPipeline(lesson) {
  const playbackInstances = expandPlaybackInstances(lesson);
  const plan = buildSynthesisPlan(playbackInstances, SPEECH_SYNTHESIS_DEFAULTS);
  const synthesizedByKey = {};
  for (const req of plan.synthesisRequests) {
    synthesizedByKey[req.synthesisKey] = synthesizeMockSpeechWav({
      synthesisKey: req.synthesisKey,
      text: req.text,
      synthesisSpeed: req.synthesisSpeed,
      voice: req.voice,
      locale: req.locale,
      outputFormat: req.outputFormat
    });
  }
  const assembled = assembleLosslessLessonWav({ playbackInstances, instanceToSynthesis: plan.instanceToSynthesis, synthesizedByKey });
  return { playbackInstances, assembled };
}

test("converts assembly records correctly", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);
  const map = buildTimingMap(lesson, playbackInstances, assembled.timingRecords, assembled.totalDurationMs);

  assert.equal(map.sampleRate, 24000);
  assert.equal(map.durationMs, assembled.totalDurationMs);
  assert.equal(map.instances.length, playbackInstances.length);
});

test("preserves startMs/speechEndMs/endMs distinction", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);
  const map = buildTimingMap(lesson, playbackInstances, assembled.timingRecords, assembled.totalDurationMs);

  for (const inst of map.instances) {
    assert.ok(inst.startMs <= inst.speechEndMs);
    assert.ok(inst.speechEndMs <= inst.endMs);
  }
});

test("keeps sample offsets from assembler", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);
  const map = buildTimingMap(lesson, playbackInstances, assembled.timingRecords, assembled.totalDurationMs);

  for (let i = 0; i < playbackInstances.length; i += 1) {
    const mapInst = map.instances[i];
    const record = assembled.timingRecords[i];
    assert.equal(mapInst.startSample, record.startSample);
    assert.equal(mapInst.speechEndSample, record.speechEndSample);
    assert.equal(mapInst.endSample, record.endSample);
  }
});

test("sectionId and sectionType are lifted from playback instances", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);
  const map = buildTimingMap(lesson, playbackInstances, assembled.timingRecords, assembled.totalDurationMs);

  for (let i = 0; i < map.instances.length; i += 1) {
    assert.equal(map.instances[i].sectionId, playbackInstances[i].sectionId);
    assert.equal(map.instances[i].sectionType, playbackInstances[i].sectionType);
  }
});

test("output is sorted by playbackIndex", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);
  const map = buildTimingMap(lesson, playbackInstances, assembled.timingRecords, assembled.totalDurationMs);

  for (let i = 0; i < map.instances.length; i += 1) {
    assert.equal(map.instances[i].playbackIndex, i);
  }
});

test("output is deterministic for same input", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);
  const a = buildTimingMap(lesson, playbackInstances, assembled.timingRecords, assembled.totalDurationMs);
  const b = buildTimingMap(lesson, playbackInstances, assembled.timingRecords, assembled.totalDurationMs);
  assert.deepEqual(a, b);
});

test("rejects missing timing record (count mismatch fires first)", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);
  // Fewer records than instances → count mismatch check fires first
  const partial = assembled.timingRecords.slice(0, 1);

  assert.throws(
    () => buildTimingMap(lesson, playbackInstances, partial, assembled.totalDurationMs),
    (error) => error && error.code === "TIMING_MAP_INVALID"
  );
});

test("rejects duplicate timing record", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);
  // Same count as playbackInstances, but last record has the same instanceId as the first.
  const broken = assembled.timingRecords.map((r) => ({ ...r }));
  broken[broken.length - 1] = { ...broken[0] };

  assert.throws(
    () => buildTimingMap(lesson, playbackInstances, broken, assembled.totalDurationMs),
    (error) => error && error.code === "DUPLICATE_TIMING_RECORD"
  );
});

test("rejects timing record with unknown instanceId", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);
  const withUnknown = [
    ...assembled.timingRecords,
    { ...assembled.timingRecords[0], instanceId: "unknown__99", playbackIndex: assembled.timingRecords.length }
  ];

  assert.throws(
    () => buildTimingMap(lesson, playbackInstances, withUnknown, assembled.totalDurationMs),
    (error) => error && error.code === "TIMING_MAP_INVALID"
  );
});

test("rejects non-positive totalDurationMs", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);

  assert.throws(
    () => buildTimingMap(lesson, playbackInstances, assembled.timingRecords, 0),
    (error) => error && error.code === "TIMING_MAP_INVALID"
  );

  assert.throws(
    () => buildTimingMap(lesson, playbackInstances, assembled.timingRecords, -100),
    (error) => error && error.code === "TIMING_MAP_INVALID"
  );
});

test("rejects duplicate playback instance IDs", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);
  // Replace last instance with a copy of the first (duplicate instanceId, same count).
  const broken = playbackInstances.map((pi) => ({ ...pi }));
  broken[broken.length - 1] = { ...broken[0] };

  assert.throws(
    () => buildTimingMap(lesson, broken, assembled.timingRecords, assembled.totalDurationMs),
    (error) => error && error.code === "DUPLICATE_PLAYBACK_INSTANCE_ID"
  );
});

test("rejects blank timing record instanceId", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);
  const broken = assembled.timingRecords.map((r) => ({ ...r }));
  broken[1] = { ...broken[1], instanceId: "" };

  assert.throws(
    () => buildTimingMap(lesson, playbackInstances, broken, assembled.totalDurationMs),
    (error) => error && error.code === "TIMING_MAP_INVALID"
  );
});

test("rejects timingRecords count mismatch", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);

  // Fewer records than instances.
  assert.throws(
    () => buildTimingMap(lesson, playbackInstances, assembled.timingRecords.slice(0, 1), assembled.totalDurationMs),
    (error) => error && error.code === "TIMING_MAP_INVALID"
  );

  // More records than instances.
  const extra = [...assembled.timingRecords, { ...assembled.timingRecords[0], instanceId: "extra__1", playbackIndex: 99 }];
  assert.throws(
    () => buildTimingMap(lesson, playbackInstances, extra, assembled.totalDurationMs),
    (error) => error && error.code === "TIMING_MAP_INVALID"
  );
});

test("rejects non-finite sample field in timing record", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);
  const broken = assembled.timingRecords.map((r) => ({ ...r }));
  broken[0] = { ...broken[0], startSample: Number.NaN };

  assert.throws(
    () => buildTimingMap(lesson, playbackInstances, broken, assembled.totalDurationMs),
    (error) => error && error.code === "TIMING_MAP_INVALID"
  );
});

test("rejects invalid startSample/speechEndSample/endSample ordering", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);

  // startSample === speechEndSample (not strictly less than).
  const broken1 = assembled.timingRecords.map((r) => ({ ...r }));
  broken1[0] = { ...broken1[0], speechEndSample: broken1[0].startSample };
  assert.throws(
    () => buildTimingMap(lesson, playbackInstances, broken1, assembled.totalDurationMs),
    (error) => error && error.code === "TIMING_MAP_INVALID"
  );

  // endSample < speechEndSample.
  const broken2 = assembled.timingRecords.map((r) => ({ ...r }));
  broken2[0] = { ...broken2[0], endSample: broken2[0].speechEndSample - 1 };
  assert.throws(
    () => buildTimingMap(lesson, playbackInstances, broken2, assembled.totalDurationMs),
    (error) => error && error.code === "TIMING_MAP_INVALID"
  );
});

test("rejects first timing record not starting at sample 0", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);
  const broken = assembled.timingRecords.map((r) => ({ ...r }));
  broken[0] = { ...broken[0], startSample: 1 };

  assert.throws(
    () => buildTimingMap(lesson, playbackInstances, broken, assembled.totalDurationMs),
    (error) => error && error.code === "TIMING_MAP_INVALID"
  );
});

test("rejects gap between timing records", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);
  if (assembled.timingRecords.length >= 2) {
    const broken = assembled.timingRecords.map((r) => ({ ...r }));
    // Move record 1's start forward by 100 samples, creating a gap.
    broken[1] = { ...broken[1], startSample: broken[0].endSample + 100 };

    assert.throws(
      () => buildTimingMap(lesson, playbackInstances, broken, assembled.totalDurationMs),
      (error) => error && error.code === "TIMING_MAP_INVALID"
    );
  }
});

test("rejects final endSample duration mismatch", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);
  const broken = assembled.timingRecords.map((r) => ({ ...r }));
  const last = broken.length - 1;
  // Add 10000 extra samples (~417ms) to the last endSample; totalDurationMs stays unchanged.
  broken[last] = { ...broken[last], endSample: broken[last].endSample + 10000 };

  assert.throws(
    () => buildTimingMap(lesson, playbackInstances, broken, assembled.totalDurationMs),
    (error) => error && error.code === "TIMING_MAP_INVALID"
  );
});

test("rejects overlapping sample offsets in crafted records", () => {
  const lesson = makeLesson();
  const { playbackInstances, assembled } = runPipeline(lesson);

  // Clone records but make the second record start before the first ends.
  const broken = assembled.timingRecords.map((r, i) => ({ ...r }));
  if (broken.length >= 2) {
    broken[1] = { ...broken[1], startSample: broken[0].startSample - 1 };

    assert.throws(
      () => buildTimingMap(lesson, playbackInstances, broken, assembled.totalDurationMs),
      (error) => error && error.code === "TIMING_MAP_INVALID"
    );
  }
});
