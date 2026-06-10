const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("Milestone 2 plan documents playback-instance expansion model", () => {
  const doc = fs.readFileSync(path.join(__dirname, "..", "..", "docs", "MILESTONE_2_PLAN.md"), "utf8");
  assert.ok(doc.includes("instanceId"));
  assert.ok(doc.includes("sourceSegmentId"));
  assert.ok(doc.includes("occurrence"));
});
