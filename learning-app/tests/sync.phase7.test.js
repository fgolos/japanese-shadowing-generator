const test = require("node:test");
const assert = require("node:assert/strict");
const {
  findActivePlaybackInstance,
  getFirstInstanceForSource,
  mapInstanceToTranscriptLine
} = require("../scripts/sync.js");

const instances = [
  { instanceId: "i1", sourceSegmentId: "s1", startMs: 0, speechEndMs: 1000, endMs: 1300 },
  { instanceId: "i2", sourceSegmentId: "s1", startMs: 1300, speechEndMs: 2200, endMs: 2500 },
  { instanceId: "i3", sourceSegmentId: "s2", startMs: 2500, speechEndMs: 3400, endMs: 3400 }
];

test("active during speech interval and inactive during pause interval", () => {
  assert.equal(findActivePlaybackInstance(instances, 0).instanceId, "i1");
  assert.equal(findActivePlaybackInstance(instances, 999).instanceId, "i1");
  assert.equal(findActivePlaybackInstance(instances, 1000), null);
  assert.equal(findActivePlaybackInstance(instances, 1299), null);
});

test("boundary conditions are deterministic", () => {
  assert.equal(findActivePlaybackInstance(instances, 1300).instanceId, "i2");
  assert.equal(findActivePlaybackInstance(instances, 2200), null);
  assert.equal(findActivePlaybackInstance(instances, 2500).instanceId, "i3");
  assert.equal(findActivePlaybackInstance(instances, 3400), null);
});

test("repeated instances map to same source segment", () => {
  assert.equal(findActivePlaybackInstance(instances, 1500).sourceSegmentId, "s1");
  assert.equal(findActivePlaybackInstance(instances, 500).sourceSegmentId, "s1");
});

test("getFirstInstanceForSource returns first occurrence", () => {
  const first = getFirstInstanceForSource(instances, "s1");
  assert.equal(first.instanceId, "i1");
  assert.equal(getFirstInstanceForSource(instances, "missing"), null);
});

test("mapInstanceToTranscriptLine finds matching line by source id", () => {
  const transcriptLines = [
    { sourceSegmentId: "s1", text: "A" },
    { sourceSegmentId: "s2", text: "B" }
  ];

  const mapped = mapInstanceToTranscriptLine(instances[2], transcriptLines);
  assert.equal(mapped.text, "B");
  assert.equal(mapInstanceToTranscriptLine({ sourceSegmentId: "missing" }, transcriptLines), null);
});

test("mapInstanceToTranscriptLine matches merged transcript aliases", () => {
  const transcriptLines = [
    {
      sourceSegmentId: "ps-1-ja-clear",
      sourceSegmentIds: ["ps-1-ja-clear", "ps-1-ja-natural"],
      text: "週末は映画を見たり、本を読んだりします。"
    }
  ];

  const mapped = mapInstanceToTranscriptLine({ sourceSegmentId: "ps-1-ja-natural" }, transcriptLines);
  assert.equal(mapped.text, "週末は映画を見たり、本を読んだりします。");
});

test("helpers normalize sourceStepId to sourceSegmentId for episode timing instances", () => {
  const stepInstances = [
    { instanceId: "e1", sourceStepId: "step-1", startMs: 0, speechEndMs: 900, endMs: 1200 },
    { instanceId: "e2", sourceStepId: "step-2", startMs: 1200, speechEndMs: 2000, endMs: 2400 }
  ];

  const active = findActivePlaybackInstance(stepInstances, 100);
  assert.equal(active.sourceSegmentId, "step-1");

  const first = getFirstInstanceForSource(stepInstances, "step-2");
  assert.equal(first.instanceId, "e2");
  assert.equal(first.sourceSegmentId, "step-2");

  const mapped = mapInstanceToTranscriptLine(
    { sourceStepId: "step-2" },
    [{ sourceSegmentId: "step-2", text: "line" }]
  );
  assert.equal(mapped.text, "line");
});

test("episode timing pause window stays inactive while pause metadata is preserved", () => {
  const stepInstances = [
    {
      instanceId: "e1",
      sourceStepId: "step-1",
      startMs: 0,
      speechEndMs: 900,
      endMs: 1200,
      requestedPauseAfterMs: 300,
      actualPauseAfterMs: 300
    }
  ];

  assert.equal(findActivePlaybackInstance(stepInstances, 899).instanceId, "e1");
  assert.equal(findActivePlaybackInstance(stepInstances, 900), null);
  assert.equal(findActivePlaybackInstance(stepInstances, 1199), null);
  assert.equal(stepInstances[0].requestedPauseAfterMs, 300);
  assert.equal(stepInstances[0].actualPauseAfterMs, 300);
});
