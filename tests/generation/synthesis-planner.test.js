const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildSynthesisPlan,
  buildSynthesisKey
} = require("../../server/generation/synthesisPlanner");

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function buildInstances() {
  return [
    {
      instanceId: "segment-1__1",
      sourceSegmentId: "segment-1",
      text: "同じ文です。",
      synthesisSpeed: 0.95
    },
    {
      instanceId: "segment-1__2",
      sourceSegmentId: "segment-1",
      text: "同じ文です。",
      synthesisSpeed: 0.95
    },
    {
      instanceId: "segment-2__1",
      sourceSegmentId: "segment-2",
      text: "速度が違います。",
      synthesisSpeed: 1
    }
  ];
}

test("repeated instances deduplicate to one synthesis request", () => {
  const instances = buildInstances();
  const plan = buildSynthesisPlan(instances);

  const deduped = plan.synthesisRequests.find((req) => req.text === "同じ文です。");
  assert.equal(plan.synthesisRequests.length, 2);
  assert.equal(deduped.playbackInstanceIds.length, 2);
});

test("identical text and speed deduplicate", () => {
  const instances = [
    { instanceId: "a__1", text: "テスト", synthesisSpeed: 1 },
    { instanceId: "b__1", text: "テスト", synthesisSpeed: 1 }
  ];
  const plan = buildSynthesisPlan(instances);

  assert.equal(plan.synthesisRequests.length, 1);
  assert.deepEqual(plan.synthesisRequests[0].playbackInstanceIds, ["a__1", "b__1"]);
});

test("identical text with different speed does not deduplicate", () => {
  const instances = [
    { instanceId: "a__1", text: "テスト", synthesisSpeed: 0.9 },
    { instanceId: "b__1", text: "テスト", synthesisSpeed: 1.05 }
  ];
  const plan = buildSynthesisPlan(instances);

  assert.equal(plan.synthesisRequests.length, 2);
});

test("different voices do not deduplicate", () => {
  const instances = [
    { instanceId: "a__1", text: "同じ文", synthesisSpeed: 1, voice: "ja-JP-NanamiNeural" },
    { instanceId: "b__1", text: "同じ文", synthesisSpeed: 1, voice: "ja-JP-KeitaNeural" }
  ];
  const plan = buildSynthesisPlan(instances);

  assert.equal(plan.synthesisRequests.length, 2);
});

test("different output formats do not deduplicate", () => {
  const instances = [
    { instanceId: "a__1", text: "同じ文", synthesisSpeed: 1, outputFormat: "riff-24khz-16bit-mono-pcm" },
    { instanceId: "b__1", text: "同じ文", synthesisSpeed: 1, outputFormat: "audio-24khz-48kbitrate-mono-mp3" }
  ];
  const plan = buildSynthesisPlan(instances);

  assert.equal(plan.synthesisRequests.length, 2);
});

test("synthesis keys are stable and deterministic", () => {
  const identity = {
    text: "安定したキー",
    synthesisSpeed: 1,
    voice: "ja-JP-NanamiNeural",
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm",
    synthesisSettingsVersion: "1"
  };

  const keyA = buildSynthesisKey(identity);
  const keyB = buildSynthesisKey(identity);

  assert.equal(keyA, keyB);
  assert.ok(keyA.startsWith("syn_"));
});

test("every playback instance maps to exactly one synthesis key", () => {
  const instances = buildInstances();
  const plan = buildSynthesisPlan(instances);

  assert.equal(plan.instanceToSynthesis.length, instances.length);
  for (const mapping of plan.instanceToSynthesis) {
    assert.equal(typeof mapping.instanceId, "string");
    assert.equal(typeof mapping.synthesisKey, "string");
  }
});

test("synthesis plan creation does not mutate input", () => {
  const instances = buildInstances();
  const before = clone(instances);

  buildSynthesisPlan(instances);
  assert.deepEqual(instances, before);
});

test("planner fails when synthesisSpeed is below 0.75", () => {
  const instances = [
    { instanceId: "a__1", text: "テスト", synthesisSpeed: 0.74 }
  ];

  assert.throws(
    () => buildSynthesisPlan(instances),
    (error) => error && error.code === "INVALID_SYNTHESIS_SPEED"
  );
});

test("planner fails when synthesisSpeed is above 1.25", () => {
  const instances = [
    { instanceId: "a__1", text: "テスト", synthesisSpeed: 1.26 }
  ];

  assert.throws(
    () => buildSynthesisPlan(instances),
    (error) => error && error.code === "INVALID_SYNTHESIS_SPEED"
  );
});

test("planner rejects duplicate playback instance ids", () => {
  const instances = [
    { instanceId: "dup__1", text: "テスト1", synthesisSpeed: 1 },
    { instanceId: "dup__1", text: "テスト2", synthesisSpeed: 1 }
  ];

  assert.throws(
    () => buildSynthesisPlan(instances),
    (error) => error && error.code === "DUPLICATE_PLAYBACK_INSTANCE_ID"
  );
});