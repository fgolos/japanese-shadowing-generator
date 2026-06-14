const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const repoRoot = path.resolve(__dirname, "..", "..");
const checkerPath = path.join(repoRoot, "scripts", "check-mojibake.js");

function runChecker(cwd) {
  return spawnSync(process.execPath, [checkerPath], {
    cwd,
    encoding: "utf8"
  });
}

test("mojibake checker flags the second marker family with line and column details", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mojibake-checker-"));
  const filePath = path.join(tempDir, "sample.md");

  try {
    const suspiciousMarker = "\u0420\u0456\u0420\u0453";
    fs.writeFileSync(filePath, `First line\nThis line has ${suspiciousMarker} text\n`, "utf8");

    const result = runChecker(tempDir);

    assert.equal(result.status, 1);
    assert.match(result.stdout, /sample\.md:2:\d+/);
    assert.match(result.stdout, /marker=/);
    assert.match(result.stdout, /excerpt=/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("mojibake checker passes on clean UTF-8 text", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mojibake-checker-clean-"));
  const filePath = path.join(tempDir, "sample.md");

  try {
    fs.writeFileSync(filePath, "First line\nこれはきれいなUTF-8です。\n", "utf8");

    const result = runChecker(tempDir);

    assert.equal(result.status, 0);
    assert.match(result.stdout, /No suspicious mojibake markers found\./);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("mojibake checker flags the Japanese mojibake family fixture", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mojibake-checker-jp-"));
  const filePath = path.join(tempDir, "sample.md");

  try {
    const suspiciousMarker = "\u0433\u0403\u0433\u0402\u043f\u0405\u0436\u2014";
    fs.writeFileSync(filePath, `First line\nThis line has ${suspiciousMarker} text\n`, "utf8");

    const result = runChecker(tempDir);

    assert.equal(result.status, 1);
    assert.match(result.stdout, /sample\.md:2:\d+/);
    assert.match(result.stdout, /marker=/);
    assert.match(result.stdout, /excerpt=/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("mojibake checker passes on legitimate Russian text", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mojibake-checker-ru-"));
  const filePath = path.join(tempDir, "sample.md");

  try {
    fs.writeFileSync(filePath, "Перевод текста на русский язык.\nЭто обычный документ без mojibake.\n", "utf8");

    const result = runChecker(tempDir);

    assert.equal(result.status, 0);
    assert.match(result.stdout, /No suspicious mojibake markers found\./);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
