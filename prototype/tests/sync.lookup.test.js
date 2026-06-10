const test = require("node:test");
const assert = require("node:assert/strict");
const { findActiveSegmentId, findActiveSegmentIndex } = require("../scripts/sync.js");

const segments = [
  { id: "a", startMs: 0, endMs: 1000 },
  { id: "b", startMs: 1000, endMs: 2000 },
  { id: "c", startMs: 2000, endMs: 3500 }
];

test("findActiveSegmentIndex returns -1 before first segment", () => {
  assert.equal(findActiveSegmentIndex(segments, -1), -1);
});

test("findActiveSegmentId returns first segment inside first range", () => {
  assert.equal(findActiveSegmentId(segments, 500), "a");
});

test("boundary at endMs maps to next segment", () => {
  assert.equal(findActiveSegmentId(segments, 1000), "b");
  assert.equal(findActiveSegmentId(segments, 2000), "c");
});

test("returns null after last segment", () => {
  assert.equal(findActiveSegmentId(segments, 3600), null);
});

test("handles seek jump to middle correctly", () => {
  const jumpMs = 2500;
  assert.equal(findActiveSegmentId(segments, jumpMs), "c");
});
