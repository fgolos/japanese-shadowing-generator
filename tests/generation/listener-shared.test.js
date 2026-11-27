"use strict";

// The iPhone listener (listener/) is deployed as a folder of its own, so the two scripts it shares with the
// Learning App are copies. A copy that differs from its original would make the phone and the desktop disagree about
// what is safe to draw and where a line is, so this fails the moment they drift. Fix it with
// `node scripts/sync-listener-shared.js`.

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const { SHARED, outOfSync } = require("../../scripts/sync-listener-shared");

test("the scripts shared with the Learning App are byte-identical copies in listener/js/", () => {
  assert.deepEqual([...SHARED].sort(), ["episode-cover.js", "sync.js", "transcript-core.js"]);
  assert.deepEqual(outOfSync(), [], "run: node scripts/sync-listener-shared.js");
});

test("the check command agrees, and exits non-zero only when a copy is out of date", () => {
  const script = path.join(__dirname, "..", "..", "scripts", "sync-listener-shared.js");
  assert.doesNotThrow(() => execFileSync(process.execPath, [script, "--check"], { stdio: "pipe" }));
});
