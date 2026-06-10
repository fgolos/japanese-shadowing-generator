const test = require("node:test");
const assert = require("node:assert/strict");

const { expandPlaybackInstances } = require("../../server/generation/playbackInstanceExpander");

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function buildLesson() {
  return {
    title: "test",
    topic: "test",
    language: "ja",
    sections: [
      {
        id: "sec_a",
        type: "introduction",
        segments: [
          {
            id: "segment-1",
            text: "今日は練習します。",
            repeatCount: 1,
            pauseAfterMs: 450,
            synthesisSpeed: 0.95,
            practiceMode: "listen",
            chunkType: "phrase"
          },
          {
            id: "segment-2",
            text: "短い文です。",
            repeatCount: 2,
            pauseAfterMs: 700,
            synthesisSpeed: 0.9,
            practiceMode: "repeat_after",
            chunkType: "sentence"
          }
        ]
      },
      {
        id: "sec_b",
        type: "shadowing",
        segments: [
          {
            id: "segment-3",
            text: "自然な流れで読みます。",
            repeatCount: 3,
            pauseAfterMs: 300,
            synthesisSpeed: 1,
            practiceMode: "shadow",
            chunkType: "sentence"
          }
        ]
      }
    ]
  };
}

test("repeatCount=1 creates one playback instance", () => {
  const lesson = buildLesson();
  const instances = expandPlaybackInstances(lesson);
  const first = instances.filter((item) => item.sourceSegmentId === "segment-1");

  assert.equal(first.length, 1);
  assert.equal(first[0].instanceId, "segment-1__1");
  assert.equal(first[0].occurrence, 1);
});

test("repeatCount>1 creates multiple playback instances", () => {
  const lesson = buildLesson();
  const instances = expandPlaybackInstances(lesson);
  const second = instances.filter((item) => item.sourceSegmentId === "segment-2");

  assert.equal(second.length, 2);
  assert.deepEqual(second.map((item) => item.instanceId), ["segment-2__1", "segment-2__2"]);
});

test("ordering across multiple sections is preserved", () => {
  const lesson = buildLesson();
  const instances = expandPlaybackInstances(lesson);

  assert.deepEqual(
    instances.map((item) => item.instanceId),
    [
      "segment-1__1",
      "segment-2__1",
      "segment-2__2",
      "segment-3__1",
      "segment-3__2",
      "segment-3__3"
    ]
  );
});

test("stable instance id format is segmentId__occurrence", () => {
  const lesson = buildLesson();
  const instances = expandPlaybackInstances(lesson);

  assert.deepEqual(
    instances.map((item) => item.instanceId),
    instances.map((item) => `${item.sourceSegmentId}__${item.occurrence}`)
  );
});

test("playbackIndex is global and zero-based", () => {
  const lesson = buildLesson();
  const instances = expandPlaybackInstances(lesson);

  assert.deepEqual(
    instances.map((item) => item.playbackIndex),
    [0, 1, 2, 3, 4, 5]
  );
});

test("occurrence is one-based within source segment", () => {
  const lesson = buildLesson();
  const instances = expandPlaybackInstances(lesson);
  const third = instances.filter((item) => item.sourceSegmentId === "segment-3");

  assert.deepEqual(third.map((item) => item.occurrence), [1, 2, 3]);
});

test("metadata is preserved on each repetition", () => {
  const lesson = buildLesson();
  const instances = expandPlaybackInstances(lesson);
  const second = instances.filter((item) => item.sourceSegmentId === "segment-2");

  for (const item of second) {
    assert.equal(item.sectionId, "sec_a");
    assert.equal(item.sectionType, "introduction");
    assert.equal(item.text, "短い文です。");
    assert.equal(item.repeatCount, 2);
    assert.equal(item.pauseAfterMs, 700);
    assert.equal(item.synthesisSpeed, 0.9);
    assert.equal(item.practiceMode, "repeat_after");
    assert.equal(item.chunkType, "sentence");
  }
});

test("input lesson object is not mutated", () => {
  const lesson = buildLesson();
  const before = clone(lesson);
  expandPlaybackInstances(lesson);
  assert.deepEqual(lesson, before);
});

test("pauseAfterMs remains attached to every repetition", () => {
  const lesson = buildLesson();
  const instances = expandPlaybackInstances(lesson);
  const third = instances.filter((item) => item.sourceSegmentId === "segment-3");

  assert.deepEqual(third.map((item) => item.pauseAfterMs), [300, 300, 300]);
});

test("invalid repeatCount fails clearly", () => {
  const lesson = buildLesson();
  lesson.sections[0].segments[0].repeatCount = 0;

  assert.throws(
    () => expandPlaybackInstances(lesson),
    (error) => error && error.code === "INVALID_REPEAT_COUNT"
  );
});

test("missing segment id fails clearly", () => {
  const lesson = buildLesson();
  delete lesson.sections[0].segments[0].id;

  assert.throws(
    () => expandPlaybackInstances(lesson),
    (error) => error && error.code === "MISSING_SEGMENT_ID"
  );
});

test("duplicate source segment ids fail clearly", () => {
  const lesson = buildLesson();
  lesson.sections[1].segments[0].id = "segment-2";

  assert.throws(
    () => expandPlaybackInstances(lesson),
    (error) => error && error.code === "DUPLICATE_SOURCE_SEGMENT_ID"
  );
});

test("empty segment text fails clearly", () => {
  const lesson = buildLesson();
  lesson.sections[0].segments[1].text = "   ";

  assert.throws(
    () => expandPlaybackInstances(lesson),
    (error) => error && error.code === "EMPTY_SEGMENT_TEXT"
  );
});

test("synthesisSpeed below 0.75 fails", () => {
  const lesson = buildLesson();
  lesson.sections[0].segments[0].synthesisSpeed = 0.74;

  assert.throws(
    () => expandPlaybackInstances(lesson),
    (error) => error && error.code === "INVALID_SYNTHESIS_SPEED"
  );
});

test("synthesisSpeed above 1.25 fails", () => {
  const lesson = buildLesson();
  lesson.sections[0].segments[0].synthesisSpeed = 1.26;

  assert.throws(
    () => expandPlaybackInstances(lesson),
    (error) => error && error.code === "INVALID_SYNTHESIS_SPEED"
  );
});

test("string repeatCount fails", () => {
  const lesson = buildLesson();
  lesson.sections[0].segments[0].repeatCount = "2";

  assert.throws(
    () => expandPlaybackInstances(lesson),
    (error) => error && error.code === "INVALID_REPEAT_COUNT"
  );
});

test("string synthesisSpeed fails", () => {
  const lesson = buildLesson();
  lesson.sections[0].segments[0].synthesisSpeed = "0.9";

  assert.throws(
    () => expandPlaybackInstances(lesson),
    (error) => error && error.code === "INVALID_SYNTHESIS_SPEED"
  );
});