const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const repoRoot = path.resolve(__dirname, "..", "..");
const checkerPath = path.join(repoRoot, "scripts", "check-genericity.js");

function runChecker(...scanPaths) {
  const args = [checkerPath];
  for (const scanPath of scanPaths) {
    args.push("--path", scanPath);
  }

  return spawnSync(process.execPath, args, {
    cwd: repoRoot,
    encoding: "utf8"
  });
}

test("topic-specific condition fails", () => {
  const result = runChecker("fixtures/genericity/fail-topic-specific-condition.js");
  assert.equal(result.status, 1);
  assert.match(result.stdout, /lexical-equality/);
});

test("vocabulary-specific map fails", () => {
  const result = runChecker("fixtures/genericity/fail-vocabulary-map.js");
  assert.equal(result.status, 1);
  assert.match(result.stdout, /lexical-hardcoded-object/);
});

test("generic Unicode token rule passes", () => {
  const result = runChecker("fixtures/genericity/pass-unicode-token-rule.js");
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Genericity check passed/);
});

test("source/format enum comparison passes", () => {
  const result = runChecker("fixtures/genericity/pass-source-format-enum-comparison.js");
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Genericity check passed/);
});

test("provider prompt example does not fail", () => {
  const result = runChecker("fixtures/genericity/provider-prompt-example.js");
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Genericity check passed/);
});

test("test fixture does not fail", () => {
  const result = runChecker("tests/fixtures/genericity/test-fixture-ignored.test.js");
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Genericity check passed/);
});

test("suppression without reason fails", () => {
  const result = runChecker("fixtures/genericity/fail-empty-suppression-reason.js");
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Suppression requires a non-empty reason/);
});
