"use strict";

// The iPhone listener (listener/) is deployed as a folder of its own, so it cannot reach files elsewhere in the
// repository. The two scripts it shares with the Learning App (the furigana-safe text drawing and the timing
// lookups) are therefore copied here, byte for byte. A test (tests/generation/listener-shared.test.js) fails when a
// copy differs from its original, so the two can never drift apart.
//
//   node scripts/sync-listener-shared.js           copy the originals into listener/js/
//   node scripts/sync-listener-shared.js --check   exit 1 if a copy is missing or differs (no changes)

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const SHARED = Object.freeze(["episode-cover.js", "sync.js", "transcript-core.js"]);
const FROM = path.join(ROOT, "learning-app", "scripts");
const TO = path.join(ROOT, "listener", "js");

const same = (a, b) => fs.existsSync(a) && fs.existsSync(b) && fs.readFileSync(a).equals(fs.readFileSync(b));

// -> the names of the copies that are missing or differ from their original.
function outOfSync() {
  return SHARED.filter((name) => !same(path.join(FROM, name), path.join(TO, name)));
}

function main(args) {
  if (args.includes("--check")) {
    const stale = outOfSync();
    if (stale.length > 0) {
      console.error(`Out of date in listener/js/: ${stale.join(", ")}. Run: node scripts/sync-listener-shared.js`);
      return 1;
    }
    return 0;
  }
  for (const name of SHARED) fs.copyFileSync(path.join(FROM, name), path.join(TO, name));
  console.log(`Copied ${SHARED.join(", ")} into listener/js/.`);
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { SHARED, outOfSync };
