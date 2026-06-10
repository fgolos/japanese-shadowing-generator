const test = require("node:test");
const assert = require("node:assert/strict");
const { validateSyncData } = require("../scripts/sync.js");

const baseLesson = {
  segments: [
    { id: "s1", text: "A" },
    { id: "s2", text: "B" },
    { id: "s3", text: "C" }
  ]
};

test("valid sync data passes", () => {
  const sync = {
    segments: [
      { id: "s1", startMs: 0, endMs: 1000 },
      { id: "s2", startMs: 1000, endMs: 2000 },
      { id: "s3", startMs: 2000, endMs: 3000 }
    ]
  };
  const result = validateSyncData(baseLesson, sync, 4);
  assert.equal(result.valid, true);
  assert.equal(result.errors.length, 0);
});

test("unknown segment id fails", () => {
  const sync = {
    segments: [
      { id: "sx", startMs: 0, endMs: 1000 }
    ]
  };
  const result = validateSyncData(baseLesson, sync, 4);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((msg) => msg.includes("not found")));
});

test("overlap fails", () => {
  const sync = {
    segments: [
      { id: "s1", startMs: 0, endMs: 1200 },
      { id: "s2", startMs: 1100, endMs: 2000 }
    ]
  };
  const result = validateSyncData(baseLesson, sync, 4);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((msg) => msg.includes("overlaps")));
});

test("startMs >= endMs fails", () => {
  const sync = {
    segments: [
      { id: "s1", startMs: 1000, endMs: 1000 }
    ]
  };
  const result = validateSyncData(baseLesson, sync, 4);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((msg) => msg.includes("startMs < endMs")));
});

test("timestamp beyond audio duration fails", () => {
  const sync = {
    segments: [
      { id: "s1", startMs: 0, endMs: 5000 }
    ]
  };
  const result = validateSyncData(baseLesson, sync, 4);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((msg) => msg.includes("exceeds")));
});

test("coverage substantially shorter than audio duration fails", () => {
  const sync = {
    segments: [
      { id: "s1", startMs: 0, endMs: 1000 },
      { id: "s2", startMs: 1000, endMs: 2000 }
    ]
  };
  const result = validateSyncData(baseLesson, sync, 12);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((msg) => msg.includes("ends too early")));
});

test("acceptable short trailing silence passes", () => {
  const sync = {
    segments: [
      { id: "s1", startMs: 0, endMs: 1000 },
      { id: "s2", startMs: 1000, endMs: 2400 },
      { id: "s3", startMs: 2400, endMs: 3100 }
    ]
  };
  const result = validateSyncData(baseLesson, sync, 5);
  assert.equal(result.valid, true);
  assert.equal(result.errors.length, 0);
});

test("final sync end beyond audio duration fails", () => {
  const sync = {
    segments: [
      { id: "s1", startMs: 0, endMs: 1000 },
      { id: "s2", startMs: 1000, endMs: 2000 },
      { id: "s3", startMs: 2000, endMs: 6100 }
    ]
  };
  const result = validateSyncData(baseLesson, sync, 6);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((msg) => msg.includes("exceeds")));
});
