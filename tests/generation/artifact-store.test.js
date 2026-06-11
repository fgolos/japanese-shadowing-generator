const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  createArtifactStore,
  DEFAULT_AUDIO_FALLBACK_NAME,
  DEFAULT_SCRIPT_FALLBACK_NAME
} = require("../../server/generation/artifactStore");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("artifact store creates per-request directory and writes mp3/txt", async () => {
  const root = makeTempDir("artifact-store-");
  const store = createArtifactStore({ artifactRoot: root, artifactTtlMs: 86_400_000 });

  const record = await store.writeArtifacts({
    requestId: "req12345678",
    mp3Buffer: Buffer.from([1, 2, 3, 4]),
    scriptBuffer: Buffer.from("こんにちは", "utf8"),
    lessonTitle: "週末の練習"
  });

  assert.equal(record.requestId, "req12345678");
  assert.equal(record.audioUrl, "/artifacts/req12345678/lesson.mp3");
  assert.equal(record.scriptUrl, "/artifacts/req12345678/lesson.txt");
  assert.equal(record.audioByteLength, 4);
  assert.ok(record.scriptByteLength > 0);

  const mp3Path = path.join(root, "req12345678", "lesson.mp3");
  const txtPath = path.join(root, "req12345678", "lesson.txt");
  assert.equal(fs.existsSync(mp3Path), true);
  assert.equal(fs.existsSync(txtPath), true);
});

test("artifact store rejects unsafe request ids", async () => {
  const root = makeTempDir("artifact-store-");
  const store = createArtifactStore({ artifactRoot: root });

  await assert.rejects(
    () => store.writeArtifacts({
      requestId: "../escape",
      mp3Buffer: Buffer.from([1]),
      scriptBuffer: Buffer.from("x", "utf8"),
      lessonTitle: "x"
    }),
    /invalid/i
  );
});

test("artifact store sanitizes download names and falls back when empty", async () => {
  const root = makeTempDir("artifact-store-");
  const store = createArtifactStore({ artifactRoot: root });

  const record1 = await store.writeArtifacts({
    requestId: "safe123456",
    mp3Buffer: Buffer.from([1]),
    scriptBuffer: Buffer.from("x", "utf8"),
    lessonTitle: " bad<>:\"/\\|?* name . "
  });
  assert.equal(record1.audioDownloadName.includes("/"), false);
  assert.equal(record1.audioDownloadName.includes("\\"), false);
  assert.equal(record1.scriptDownloadName.includes("\""), false);

  const record2 = await store.writeArtifacts({
    requestId: "safe123457",
    mp3Buffer: Buffer.from([1]),
    scriptBuffer: Buffer.from("x", "utf8"),
    lessonTitle: "   "
  });
  assert.equal(record2.audioDownloadName, DEFAULT_AUDIO_FALLBACK_NAME);
  assert.equal(record2.scriptDownloadName, DEFAULT_SCRIPT_FALLBACK_NAME);
});

test("artifact cleanup removes old directories and keeps fresh ones", async () => {
  const root = makeTempDir("artifact-store-");
  const ttlMs = 1_000;
  const store = createArtifactStore({ artifactRoot: root, artifactTtlMs: ttlMs });

  await store.writeArtifacts({
    requestId: "old0000001",
    mp3Buffer: Buffer.from([1]),
    scriptBuffer: Buffer.from("x", "utf8"),
    lessonTitle: "old"
  });
  await store.writeArtifacts({
    requestId: "new0000001",
    mp3Buffer: Buffer.from([2]),
    scriptBuffer: Buffer.from("y", "utf8"),
    lessonTitle: "new"
  });

  const oldDir = path.join(root, "old0000001");
  const oldTime = new Date(Date.now() - 10_000);
  fs.utimesSync(oldDir, oldTime, oldTime);

  const res = await store.cleanupExpiredArtifacts();
  assert.equal(res.ok, true);
  assert.equal(fs.existsSync(path.join(root, "old0000001")), false);
  assert.equal(fs.existsSync(path.join(root, "new0000001")), true);
});

test("artifact cleanup ignores unrelated files safely", async () => {
  const root = makeTempDir("artifact-store-");
  const store = createArtifactStore({ artifactRoot: root, artifactTtlMs: 1 });

  await fsp.mkdir(root, { recursive: true });
  await fsp.writeFile(path.join(root, "notes.txt"), "ignore me", "utf8");

  const res = await store.cleanupExpiredArtifacts();
  assert.equal(res.ok, true);
  assert.equal(fs.existsSync(path.join(root, "notes.txt")), true);
});
