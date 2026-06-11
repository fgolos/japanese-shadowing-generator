const test = require("node:test");
const assert = require("node:assert/strict");

const { assembleLosslessLessonWav } = require("../../server/generation/losslessAudioAssembler");
const { synthesizeMockSpeechWav } = require("../../server/generation/mockSpeechSynthesizer");
const { parsePcmWavBuffer } = require("../../server/generation/wavUtils");

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function buildPlaybackInstances() {
  return [
    {
      instanceId: "seg-1__1",
      sourceSegmentId: "seg-1",
      playbackIndex: 0,
      occurrence: 1,
      text: "今日は練習します。",
      synthesisSpeed: 1,
      pauseAfterMs: 400
    },
    {
      instanceId: "seg-2__1",
      sourceSegmentId: "seg-2",
      playbackIndex: 1,
      occurrence: 1,
      text: "もう一文です。",
      synthesisSpeed: 0.9,
      pauseAfterMs: 250
    }
  ];
}

function makeSynth(key, text, synthesisSpeed) {
  return synthesizeMockSpeechWav({
    synthesisKey: key,
    text,
    synthesisSpeed,
    voice: "ja-JP-NanamiNeural",
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm"
  });
}

test("assembles one playback instance", () => {
  const playbackInstances = [buildPlaybackInstances()[0]];
  const key = "syn_a";
  const mapping = [{ instanceId: "seg-1__1", synthesisKey: key }];
  const synthesized = {
    [key]: makeSynth(key, "今日は練習します。", 1)
  };

  const result = assembleLosslessLessonWav({
    playbackInstances,
    instanceToSynthesis: mapping,
    synthesizedByKey: synthesized
  });

  const parsed = parsePcmWavBuffer(result.assembledWavBuffer);
  assert.equal(result.timingRecords.length, 1);
  assert.equal(parsed.sampleCount, result.totalSampleCount);
});

test("assembles multiple instances with exact boundaries", () => {
  const playbackInstances = buildPlaybackInstances();
  const mapping = [
    { instanceId: "seg-1__1", synthesisKey: "syn_a" },
    { instanceId: "seg-2__1", synthesisKey: "syn_b" }
  ];
  const synthesized = {
    syn_a: makeSynth("syn_a", "今日は練習します。", 1),
    syn_b: makeSynth("syn_b", "もう一文です。", 0.9)
  };

  const result = assembleLosslessLessonWav({
    playbackInstances,
    instanceToSynthesis: mapping,
    synthesizedByKey: synthesized
  });

  assert.equal(result.timingRecords[0].startSample, 0);
  assert.equal(result.timingRecords[1].startSample, result.timingRecords[0].endSample);
  assert.equal(result.timingRecords.at(-1).endSample, result.totalSampleCount);
});

test("repeated instances reuse same synthesis result", () => {
  const playbackInstances = [
    {
      instanceId: "seg-1__1",
      sourceSegmentId: "seg-1",
      playbackIndex: 0,
      occurrence: 1,
      text: "同じ文です。",
      synthesisSpeed: 1,
      pauseAfterMs: 100
    },
    {
      instanceId: "seg-1__2",
      sourceSegmentId: "seg-1",
      playbackIndex: 1,
      occurrence: 2,
      text: "同じ文です。",
      synthesisSpeed: 1,
      pauseAfterMs: 100
    }
  ];

  const shared = makeSynth("syn_shared", "同じ文です。", 1);
  const result = assembleLosslessLessonWav({
    playbackInstances,
    instanceToSynthesis: [
      { instanceId: "seg-1__1", synthesisKey: "syn_shared" },
      { instanceId: "seg-1__2", synthesisKey: "syn_shared" }
    ],
    synthesizedByKey: {
      syn_shared: shared
    }
  });

  assert.equal(result.diagnostics.uniqueSynthesisKeysUsed, 1);
  assert.equal(result.diagnostics.reusedSynthesisCount, 1);
});

test("final pause is retained", () => {
  const playbackInstances = [
    {
      instanceId: "seg-1__1",
      sourceSegmentId: "seg-1",
      playbackIndex: 0,
      occurrence: 1,
      text: "最後に休止があります。",
      synthesisSpeed: 1,
      pauseAfterMs: 500
    }
  ];

  const speech = makeSynth("syn_last", "最後に休止があります。", 1);
  const speechSamples = parsePcmWavBuffer(speech.wavBuffer).sampleCount;

  const result = assembleLosslessLessonWav({
    playbackInstances,
    instanceToSynthesis: [{ instanceId: "seg-1__1", synthesisKey: "syn_last" }],
    synthesizedByKey: { syn_last: speech }
  });

  assert.ok(result.totalSampleCount > speechSamples);
  assert.equal(result.timingRecords[0].endSample, result.totalSampleCount);
});

test("millisecond timing is derived from samples", () => {
  const playbackInstances = [buildPlaybackInstances()[0]];
  const key = "syn_timing";
  const result = assembleLosslessLessonWav({
    playbackInstances,
    instanceToSynthesis: [{ instanceId: "seg-1__1", synthesisKey: key }],
    synthesizedByKey: {
      [key]: makeSynth(key, "今日は練習します。", 1)
    }
  });

  const rec = result.timingRecords[0];
  assert.equal(rec.startMs, (rec.startSample * 1000) / 24000);
  assert.equal(rec.speechEndMs, (rec.speechEndSample * 1000) / 24000);
  assert.equal(rec.endMs, (rec.endSample * 1000) / 24000);
});

test("input objects are not mutated", () => {
  const playbackInstances = buildPlaybackInstances();
  const mapping = [
    { instanceId: "seg-1__1", synthesisKey: "syn_a" },
    { instanceId: "seg-2__1", synthesisKey: "syn_b" }
  ];
  const synthesizedByKey = {
    syn_a: makeSynth("syn_a", "今日は練習します。", 1),
    syn_b: makeSynth("syn_b", "もう一文です。", 0.9)
  };

  const beforeInstances = clone(playbackInstances);
  const beforeMapping = clone(mapping);

  assembleLosslessLessonWav({ playbackInstances, instanceToSynthesis: mapping, synthesizedByKey });

  assert.deepEqual(playbackInstances, beforeInstances);
  assert.deepEqual(mapping, beforeMapping);
});

test("missing mapping fails clearly", () => {
  assert.throws(
    () => assembleLosslessLessonWav({
      playbackInstances: [buildPlaybackInstances()[0]],
      instanceToSynthesis: [],
      synthesizedByKey: {}
    }),
    (error) => error && error.code === "MISSING_SYNTHESIS_MAPPING"
  );
});

test("missing audio fails clearly", () => {
  assert.throws(
    () => assembleLosslessLessonWav({
      playbackInstances: [buildPlaybackInstances()[0]],
      instanceToSynthesis: [{ instanceId: "seg-1__1", synthesisKey: "syn_none" }],
      synthesizedByKey: {}
    }),
    (error) => error && error.code === "MISSING_SYNTHESIZED_AUDIO"
  );
});

test("malformed WAV fails clearly", () => {
  assert.throws(
    () => assembleLosslessLessonWav({
      playbackInstances: [buildPlaybackInstances()[0]],
      instanceToSynthesis: [{ instanceId: "seg-1__1", synthesisKey: "syn_bad" }],
      synthesizedByKey: {
        syn_bad: { synthesisKey: "syn_bad", wavBuffer: Buffer.from([0x00, 0x01]) }
      }
    }),
    (error) => error && error.code === "INVALID_WAV"
  );
});

test("invalid playback order fails", () => {
  const instances = buildPlaybackInstances();
  instances[1].playbackIndex = 5;

  assert.throws(
    () => assembleLosslessLessonWav({
      playbackInstances: instances,
      instanceToSynthesis: [
        { instanceId: "seg-1__1", synthesisKey: "syn_a" },
        { instanceId: "seg-2__1", synthesisKey: "syn_b" }
      ],
      synthesizedByKey: {
        syn_a: makeSynth("syn_a", "今日は練習します。", 1),
        syn_b: makeSynth("syn_b", "もう一文です。", 0.9)
      }
    }),
    (error) => error && error.code === "INVALID_PLAYBACK_ORDER"
  );
});

test("duplicate instance id fails", () => {
  const instances = [
    buildPlaybackInstances()[0],
    { ...buildPlaybackInstances()[1], instanceId: "seg-1__1", playbackIndex: 1 }
  ];

  assert.throws(
    () => assembleLosslessLessonWav({
      playbackInstances: instances,
      instanceToSynthesis: [
        { instanceId: "seg-1__1", synthesisKey: "syn_a" },
        { instanceId: "seg-1__1", synthesisKey: "syn_b" }
      ],
      synthesizedByKey: {
        syn_a: makeSynth("syn_a", "今日は練習します。", 1),
        syn_b: makeSynth("syn_b", "もう一文です。", 0.9)
      }
    }),
    (error) => error && error.code === "DUPLICATE_PLAYBACK_INSTANCE_ID"
  );
});

test("empty playbackInstances fails clearly", () => {
  assert.throws(
    () => assembleLosslessLessonWav({
      playbackInstances: [],
      instanceToSynthesis: [],
      synthesizedByKey: {}
    }),
    (error) => error && error.code === "EMPTY_PLAYBACK_INSTANCES"
  );
});

test("duplicate synthesis mapping entries are rejected", () => {
  const playbackInstances = [buildPlaybackInstances()[0]];

  assert.throws(
    () => assembleLosslessLessonWav({
      playbackInstances,
      instanceToSynthesis: [
        { instanceId: "seg-1__1", synthesisKey: "syn_a" },
        { instanceId: "seg-1__1", synthesisKey: "syn_b" }
      ],
      synthesizedByKey: {
        syn_a: makeSynth("syn_a", "今日は練習します。", 1),
        syn_b: makeSynth("syn_b", "もう一文です。", 0.9)
      }
    }),
    (error) => error && error.code === "DUPLICATE_PLAYBACK_INSTANCE_ID" && /mapping/i.test(error.message)
  );
});

test("excessive output size fails", () => {
  const playbackInstances = [
    {
      instanceId: "seg-1__1",
      sourceSegmentId: "seg-1",
      playbackIndex: 0,
      occurrence: 1,
      text: "制限テスト",
      synthesisSpeed: 1,
      pauseAfterMs: 0
    }
  ];

  assert.throws(
    () => assembleLosslessLessonWav(
      {
        playbackInstances,
        instanceToSynthesis: [{ instanceId: "seg-1__1", synthesisKey: "syn_limit" }],
        synthesizedByKey: {
          syn_limit: makeSynth("syn_limit", "制限テスト", 1)
        }
      },
      {
        limits: {
          MAX_PLAYBACK_INSTANCES: 10,
          MAX_ASSEMBLED_SAMPLES: 1,
          MAX_PCM_BYTES: 2
        }
      }
    ),
    (error) => error && error.code === "AUDIO_ASSEMBLY_TOO_LARGE"
  );
});

test("partial limits override preserves default limits", () => {
  const playbackInstances = Array.from({ length: 100 }, (_, i) => ({
    instanceId: `seg-1__${i + 1}`,
    sourceSegmentId: "seg-1",
    playbackIndex: i,
    occurrence: i + 1,
    text: "非常に長いテキスト".repeat(200),
    synthesisSpeed: 0.75,
    pauseAfterMs: 0
  }));

  const instanceToSynthesis = playbackInstances.map((item) => ({
    instanceId: item.instanceId,
    synthesisKey: "syn_long"
  }));

  assert.throws(
    () => assembleLosslessLessonWav(
      {
        playbackInstances,
        instanceToSynthesis,
        synthesizedByKey: {
          syn_long: makeSynth("syn_long", "非常に長いテキスト".repeat(200), 0.75)
        }
      },
      {
        limits: {
          MAX_PLAYBACK_INSTANCES: 5000
        }
      }
    ),
    (error) => error && error.code === "AUDIO_ASSEMBLY_TOO_LARGE"
  );
});