const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const repoRoot = path.resolve(__dirname, "..", "..");
const checkerPath = path.join(repoRoot, "scripts", "check-genericity.js");

function runChecker(scanPaths = [], options = {}) {
  const args = [checkerPath];
  const root = options.root || repoRoot;
  args.push("--root", root);

  for (const scanPath of scanPaths) {
    args.push("--path", scanPath);
  }

  return spawnSync(process.execPath, args, {
    cwd: repoRoot,
    encoding: "utf8"
  });
}

function expectFail(scanPath, rulePattern) {
  const result = runChecker([scanPath]);
  assert.equal(result.status, 1, `Expected failure for ${scanPath}`);
  assert.match(result.stdout, rulePattern);
}

function expectPass(scanPath) {
  const result = runChecker([scanPath]);
  assert.equal(result.status, 0, `Expected pass for ${scanPath}`);
  assert.match(result.stdout, /Genericity check passed/);
}

test("AST checker flags lexical equality and method/regex patterns", () => {
  expectFail("fixtures/genericity/fail-eq-sns.js", /lexical-equality/);
  expectFail("fixtures/genericity/fail-eq-chatgpt.js", /lexical-equality/);
  expectFail("fixtures/genericity/fail-eq-travel2.js", /lexical-equality/);
  expectFail("fixtures/genericity/fail-eq-topic-source-sns.js", /lexical-equality/);
  expectFail("fixtures/genericity/fail-eq-vocabulary-type-chatgpt.js", /lexical-equality/);
  expectFail("fixtures/genericity/fail-eq-lesson-kind-travel.js", /lexical-equality/);
  expectFail("fixtures/genericity/fail-eq-social-media.js", /lexical-equality/);
  expectFail("fixtures/genericity/fail-eq-multiline-travel.js", /lexical-equality/);
  expectFail("fixtures/genericity/fail-includes-travel.js", /lexical-string-method/);
  expectFail("fixtures/genericity/fail-includes-grammar-point-toii.js", /lexical-string-method/);
  expectFail("fixtures/genericity/fail-startswith-hotel.js", /lexical-string-method/);
  expectFail("fixtures/genericity/fail-endswith-sentence-masu.js", /lexical-string-method/);
  expectFail("fixtures/genericity/fail-regex-literal-travel.js", /lexical-regex-literal|lexical-regex-test/);
  expectFail("fixtures/genericity/fail-regex-literal-sns.js", /lexical-regex-literal|lexical-regex-test/);
  expectFail("fixtures/genericity/fail-regexp-constructor-chatgpt.js", /lexical-regexp-constructor/);
});

test("AST checker flags lexical collections regardless of variable names", () => {
  expectFail("fixtures/genericity/fail-array-travel.js", /lexical-collection-array/);
  expectFail("fixtures/genericity/fail-object-sns.js", /lexical-collection-object/);
  expectFail("fixtures/genericity/fail-object-freeze-chatgpt.js", /lexical-collection-object/);
  expectFail("fixtures/genericity/fail-exported-inline-array.js", /lexical-collection-array/);
  expectFail("fixtures/genericity/fail-vocabulary-map.js", /lexical-collection-object/);
  expectFail("fixtures/genericity/fail-array-five-elements.js", /lexical-collection-array/);
  expectFail("fixtures/genericity/fail-object-five-properties.js", /lexical-collection-object/);
  expectFail("fixtures/genericity/fail-array-spaced-strings.js", /lexical-collection-array/);
  expectFail("fixtures/genericity/fail-object-identifier-keys.js", /lexical-collection-object/);
  expectFail("fixtures/genericity/fail-return-array-travel.js", /lexical-collection-array/);
  expectFail("fixtures/genericity/fail-function-arg-array-travel.js", /lexical-collection-array/);
  expectFail("fixtures/genericity/fail-return-freeze-object.js", /lexical-collection-object/);
  expectFail("fixtures/genericity/fail-array-sns-chatgpt-nodejs.js", /lexical-collection-array/);
  expectFail("fixtures/genericity/fail-array-japanese-markers.js", /lexical-collection-array/);
  expectFail("fixtures/genericity/fail-array-openai-youtube.js", /lexical-collection-array/);
  expectFail("fixtures/genericity/fail-array-long-topic.js", /lexical-collection-array/);
  expectFail("fixtures/genericity/fail-object-lowercase-lookup.js", /lexical-collection-object/);
});

test("runtime file outside server/generation is scanned by default server scope", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "genericity-runtime-scope-"));
  const runtimeFile = path.join(tempRoot, "server", "config", "route.js");

  try {
    fs.mkdirSync(path.dirname(runtimeFile), { recursive: true });
    fs.writeFileSync(runtimeFile, `"use strict";\nfunction pick(topic) {\n  return topic === "travel";\n}\nmodule.exports = { pick };\n`, "utf8");

    const result = runChecker([], { root: tempRoot });

    assert.equal(result.status, 1);
    assert.match(result.stdout, /server\/config\/route\.js/);
    assert.match(result.stdout, /lexical-equality/);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("structural enums and protocol constants pass", () => {
  expectPass("fixtures/genericity/pass-content-source-enums.js");
  expectPass("fixtures/genericity/pass-practice-format-enums.js");
  expectPass("fixtures/genericity/pass-generation-modes.js");
  expectPass("fixtures/genericity/pass-eq-content-source-free-topic-2.js");
  expectPass("fixtures/genericity/pass-eq-practice-format-vocabulary-drill.js");
  expectPass("fixtures/genericity/pass-eq-generation-mode-real.js");
  expectPass("fixtures/genericity/pass-eq-role-speaker-male-ja-2.js");
  expectPass("fixtures/genericity/pass-speaker-roles.js");
  expectPass("fixtures/genericity/pass-source-format-enum-comparison.js");
  expectPass("fixtures/genericity/pass-schema-field-names.js");
  expectPass("fixtures/genericity/pass-eq-content-source-free-topic.js");
  expectPass("fixtures/genericity/pass-eq-role-speaker-male-ja.js");
});

test("semantic lexical literals and regex tokens are not globally exempt", () => {
  expectFail("fixtures/genericity/fail-eq-grammar-point-toi.js", /lexical-equality/);
  expectFail("fixtures/genericity/fail-eq-wordja-masu.js", /lexical-equality/);
  expectFail("fixtures/genericity/fail-regex-openai-topic.js", /lexical-regex-literal|lexical-regex-test/);
  expectFail("fixtures/genericity/fail-eq-wordja-repair.js", /lexical-equality/);
});

test("const-bound lexical values are resolved for comparisons, methods, and regex", () => {
  expectFail("fixtures/genericity/fail-const-eq-sns.js", /lexical-equality/);
  expectFail("fixtures/genericity/fail-const-includes-travel.js", /lexical-string-method/);
  expectFail("fixtures/genericity/fail-const-regexp-openai.js", /lexical-regexp-constructor|lexical-regex-test/);
  expectFail("fixtures/genericity/fail-const-alias-chain.js", /lexical-equality/);
});

test("context-only structural values are allowed only for recognized fields", () => {
  expectPass("fixtures/genericity/pass-eq-content-source-free-topic.js");
  expectFail("fixtures/genericity/fail-eq-topic-free-topic.js", /lexical-equality/);
  expectFail("fixtures/genericity/fail-eq-topic-shadowing.js", /lexical-equality/);
});

test("filename patterns do not bypass runtime decision checks", () => {
  expectFail("fixtures/genericity/server/generation/specialTopicValidator.js", /lexical-equality/);
});

test("structural Unicode and token-boundary regexes pass", () => {
  expectPass("fixtures/genericity/pass-regex-unicode-script.js");
  expectPass("fixtures/genericity/pass-regex-punctuation-boundary.js");
  expectPass("fixtures/genericity/pass-unicode-token-rule.js");
});

test("provider prompt text examples pass without file-name based exemptions", () => {
  expectPass("fixtures/genericity/pass-provider-prompt-text.js");
  expectPass("fixtures/genericity/provider-prompt-example.js");
});

test("formatting and line breaks do not change equality violation results", () => {
  const singleLine = runChecker(["fixtures/genericity/fail-topic-specific-condition.js"]);
  const multiLine = runChecker(["fixtures/genericity/fail-eq-multiline-travel.js"]);

  assert.equal(singleLine.status, 1);
  assert.equal(multiLine.status, 1);
  assert.match(singleLine.stdout, /lexical-equality/);
  assert.match(multiLine.stdout, /lexical-equality/);
});

test("camelCase, uppercase, digits, and punctuation do not bypass checks", () => {
  expectFail("fixtures/genericity/fail-eq-sns.js", /lexical-equality/);
  expectFail("fixtures/genericity/fail-eq-chatgpt.js", /lexical-equality/);
  expectFail("fixtures/genericity/fail-eq-travel2.js", /lexical-equality/);
  expectFail("fixtures/genericity/fail-eq-nodejs-punctuation.js", /lexical-equality/);
});

test("valid suppression on same or previous line suppresses exactly one violation", () => {
  expectPass("fixtures/genericity/pass-suppression-valid.js");

  const oneForMany = runChecker(["fixtures/genericity/fail-suppression-one-for-many.js"]);
  assert.equal(oneForMany.status, 1);
  assert.match(oneForMany.stdout, /lexical-equality/);
});

test("empty, short, detached, and unused suppressions fail", () => {
  expectFail("fixtures/genericity/fail-suppression-empty.js", /invalid-suppression/);
  expectFail("fixtures/genericity/fail-suppression-short.js", /invalid-suppression/);
  expectFail("fixtures/genericity/fail-suppression-unused.js", /unused-suppression/);
  expectFail("fixtures/genericity/fail-empty-suppression-reason.js", /invalid-suppression/);
});

test("test fixture remains exempt", () => {
  const result = runChecker(["tests/fixtures/genericity/test-fixture-ignored.test.js"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Genericity check passed/);
});
