"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const workflow = fs.readFileSync(path.join(__dirname, "../../.github/workflows/ci.yml"), "utf8");
const step = workflow.match(/- name: Ensure FFmpeg and MP3 encoding\r?\n        shell: bash\r?\n        run: \|\r?\n((?: {10}.+\r?\n)+)/);
assert.ok(step, "FFmpeg setup step must be executable by the regression test");
const setup = step[1].replace(/^ {10}/gm, "");

const bash = process.platform === "win32"
  ? path.resolve(path.dirname(execFileSync("where.exe", ["git"], { encoding: "utf8" }).trim().split(/\r?\n/)[0]), "../bin/bash.exe")
  : "bash";

function runSetup(scenario) {
  const mocks = `
installed=0
ffprobe() {
  [[ " $* " == *" -show_entries stream=codec_name "* ]] || return 1
  [[ "$scenario" != broken_probe ]] || return 1
  [[ ( "$scenario" != missing_probe && "$scenario" != install_fails ) || "$installed" == 1 ]] || return 1
  cat >/dev/null
  printf 'mp3\\n'
}
ffmpeg() {
  [[ " $* " == *" -f lavfi "* && " $* " == *" -c:a libmp3lame "* && " $* " == *" -f mp3 "* ]] || return 1
  [[ "$scenario" != broken_codec && ( "$scenario" != missing_encoder || "$installed" == 1 ) ]] || return 1
  if [[ "$scenario" == slow_encoder ]]; then sleep 0.1; fi
  printf audio
}
sudo() {
  echo "sudo $*"
  [[ "$scenario" != install_fails ]] || return 1
  if [[ "$*" == *"install "* ]]; then installed=1; fi
}
`;
  const result = spawnSync(bash, ["-c", mocks + setup], {
    encoding: "utf8",
    env: { ...process.env, scenario },
  });
  assert.ifError(result.error);
  return result;
}

test("FFmpeg setup reuses working tools and installs when the probe or encoder is missing", () => {
  for (const scenario of ["ready", "slow_encoder"]) {
    const result = runSetup(scenario);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /sudo apt-get/);
  }

  for (const scenario of ["missing_probe", "missing_encoder"]) {
    const result = runSetup(scenario);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /sudo apt-get update/);
    assert.match(result.stdout, /sudo apt-get install/);
    assert.match(result.stdout, /FFmpeg: ready/);
  }
});

test("FFmpeg setup fails closed when installation or MP3 encoding fails", () => {
  for (const scenario of ["install_fails", "broken_codec", "broken_probe"]) {
    const result = runSetup(scenario);
    assert.notEqual(result.status, 0, result.stdout);
    assert.doesNotMatch(result.stdout, /FFmpeg: ready/);
  }
});
