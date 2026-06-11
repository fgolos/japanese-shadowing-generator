const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { createTempWorkdir, cleanupTempWorkdir } = require("../../server/generation/tempWorkdir");

test("creates unique temp directories", async () => {
  const a = await createTempWorkdir();
  const b = await createTempWorkdir();

  try {
    assert.notEqual(a, b);
    assert.equal(fs.existsSync(a), true);
    assert.equal(fs.existsSync(b), true);
  } finally {
    await cleanupTempWorkdir(a, { keepTemp: false });
    await cleanupTempWorkdir(b, { keepTemp: false });
  }
});

test("cleanup removes directory after success", async () => {
  const dir = await createTempWorkdir();
  fs.writeFileSync(path.join(dir, "temp.txt"), "ok", "utf8");

  const res = await cleanupTempWorkdir(dir, { keepTemp: false });
  assert.equal(res.removed, true);
  assert.equal(fs.existsSync(dir), false);
});

test("cleanup in failure path still removes directory", async () => {
  const dir = await createTempWorkdir();

  try {
    throw new Error("simulated failure");
  } catch (_error) {
    const res = await cleanupTempWorkdir(dir, { keepTemp: false });
    assert.equal(res.removed, true);
    assert.equal(fs.existsSync(dir), false);
  }
});

test("debug keepTemp preserves directory", async () => {
  const dir = await createTempWorkdir();

  try {
    const res = await cleanupTempWorkdir(dir, { keepTemp: true });
    assert.equal(res.keepTemp, true);
    assert.equal(fs.existsSync(dir), true);
  } finally {
    await cleanupTempWorkdir(dir, { keepTemp: false });
  }
});
