"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fsp = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

const {
  createBackup,
  verifySnapshot,
  restoreSnapshot
} = require("../../server/libraryBackup");

async function tempDir(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "jsg-library-backup-"));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  return root;
}

async function writeFixture(t) {
  const root = await tempDir(t);
  const libraryRoot = path.join(root, "library");
  const publicationRoot = path.join(root, "publication");
  const studyContextPath = path.join(root, "study-context.json");
  const artifactRoot = path.join(root, "artifacts");
  const episodeDir = path.join(libraryRoot, "11111111-1111-4111-8111-111111111111");
  await fsp.mkdir(path.join(episodeDir, "source-inputs"), { recursive: true });
  await fsp.mkdir(path.join(episodeDir, "versions", "22222222-2222-4222-8222-222222222222"), { recursive: true });
  await fsp.mkdir(path.join(episodeDir, "versions", "33333333-3333-4333-8333-333333333333"), { recursive: true });
  await fsp.mkdir(publicationRoot, { recursive: true });
  await fsp.mkdir(path.join(artifactRoot, "request123"), { recursive: true });

  await fsp.writeFile(path.join(libraryRoot, "index.json"), JSON.stringify({ schemaVersion: 1, lessons: [] }));
  await fsp.writeFile(path.join(episodeDir, "metadata.json"), JSON.stringify({ storageKind: "episode_real", lessonId: "11111111-1111-4111-8111-111111111111" }));
  await fsp.writeFile(path.join(episodeDir, "generation-result.json"), JSON.stringify({ episode: { episode_type: "dialogue_practice" } }));
  await fsp.writeFile(path.join(episodeDir, "audio.mp3"), Buffer.from("real-offline-audio"));
  await fsp.writeFile(path.join(episodeDir, "sync.json"), "{}");
  await fsp.writeFile(path.join(episodeDir, "script.txt"), "transcript");
  await fsp.writeFile(path.join(episodeDir, "source-inputs", "manifest.json"), JSON.stringify({ schemaVersion: 1, practiceFormat: "dialogue_practice" }));
  await fsp.writeFile(path.join(episodeDir, "source-inputs", "image-001.png"), Buffer.from("png"));
  await fsp.writeFile(path.join(episodeDir, "package-versions.json"), JSON.stringify({
    schemaVersion: 1,
    activeVersionId: "22222222-2222-4222-8222-222222222222",
    previousVersionId: "33333333-3333-4333-8333-333333333333"
  }));
  for (const [dirName, audio] of [
    ["22222222-2222-4222-8222-222222222222", "active-audio"],
    ["33333333-3333-4333-8333-333333333333", "previous-audio"]
  ]) {
    const activeDir = path.join(episodeDir, "versions", dirName);
    await fsp.writeFile(path.join(activeDir, "metadata.json"), JSON.stringify({ storageKind: "episode_real" }));
    await fsp.writeFile(path.join(activeDir, "generation-result.json"), "{}");
    await fsp.writeFile(path.join(activeDir, "audio.mp3"), Buffer.from(audio));
    await fsp.writeFile(path.join(activeDir, "sync.json"), "{}");
    await fsp.writeFile(path.join(activeDir, "script.txt"), "active transcript");
  }
  await fsp.writeFile(path.join(publicationRoot, "approvals.json"), JSON.stringify({
    schemaVersion: 1,
    approvals: {
      "11111111-1111-4111-8111-111111111111": { revision: "1234567890abcdef", approvedAt: "2026-11-29T00:00:00Z", metadata: null }
    }
  }));
  await fsp.writeFile(studyContextPath, JSON.stringify({ schemaVersion: 2, currentLesson: 25 }));
  await fsp.writeFile(path.join(artifactRoot, "request123", "lesson.mp3"), Buffer.from("artifact"));

  return { root, libraryRoot, publicationRoot, studyContextPath, artifactRoot };
}

test("backup, verify and restore preserve a complete synthetic library byte-for-byte", async (t) => {
  const fixture = await writeFixture(t);
  const destination = path.join(fixture.root, "snapshots", "snapshot-1");
  const backup = await createBackup({
    libraryRoot: fixture.libraryRoot,
    publicationRoot: fixture.publicationRoot,
    studyContextPath: fixture.studyContextPath,
    artifactRoot: fixture.artifactRoot,
    destination,
    confirmedWritersStopped: true,
    repoRoot: path.resolve(__dirname, "../..")
  });
  assert.equal(backup.verified.ok, true);
  const verification = await verifySnapshot(destination);
  assert.equal(verification.ok, true);

  await assert.rejects(
    () => restoreSnapshot({
      snapshotRoot: destination,
      targetRoot: path.join(fixture.libraryRoot, "restore"),
      libraryRoot: fixture.libraryRoot,
      publicationRoot: fixture.publicationRoot,
      studyContextPath: fixture.studyContextPath,
      artifactRoot: fixture.artifactRoot
    }),
    /overlaps a source root/
  );

  const target = path.join(fixture.root, "restore");
  const restore = await restoreSnapshot({
    snapshotRoot: destination,
    targetRoot: target,
    libraryRoot: fixture.libraryRoot,
    publicationRoot: fixture.publicationRoot,
    studyContextPath: fixture.studyContextPath,
    artifactRoot: fixture.artifactRoot
  });
  assert.equal(restore.mapping.length, verification.totals.files);
  assert.equal(await fsp.readFile(path.join(target, "library", "11111111-1111-4111-8111-111111111111", "audio.mp3"), "utf8"), "real-offline-audio");
  assert.equal(await fsp.readFile(path.join(target, "study-context", path.basename(fixture.studyContextPath)), "utf8"), JSON.stringify({ schemaVersion: 2, currentLesson: 25 }));
});

test("verify detects corruption and restore refuses an existing or overlapping target", async (t) => {
  const fixture = await writeFixture(t);
  const destination = path.join(fixture.root, "snapshot");
  await createBackup({
    libraryRoot: fixture.libraryRoot,
    publicationRoot: fixture.publicationRoot,
    studyContextPath: fixture.studyContextPath,
    artifactRoot: fixture.artifactRoot,
    destination,
    confirmedWritersStopped: true,
    repoRoot: path.resolve(__dirname, "../..")
  });
  await fsp.writeFile(path.join(destination, "payload", "library", "index.json"), "{}");
  const verification = await verifySnapshot(destination);
  assert.equal(verification.ok, false);
  assert.ok(verification.problems.some((problem) => /SHA-256 mismatch|Size mismatch/.test(problem)));

  await assert.rejects(
    () => restoreSnapshot({
      snapshotRoot: destination,
      targetRoot: path.join(fixture.libraryRoot, "restore"),
      libraryRoot: fixture.libraryRoot,
      publicationRoot: fixture.publicationRoot,
      studyContextPath: fixture.studyContextPath,
      artifactRoot: fixture.artifactRoot
    }),
    /Snapshot verification failed|overlaps|already exists/
  );
});

test("backup refuses without a writer fence or when destination overlaps source", async (t) => {
  const fixture = await writeFixture(t);
  await assert.rejects(
    () => createBackup({
      libraryRoot: fixture.libraryRoot,
      publicationRoot: fixture.publicationRoot,
      studyContextPath: fixture.studyContextPath,
      destination: path.join(fixture.root, "snapshot"),
      confirmedWritersStopped: false
    }),
    /writers are stopped/
  );
  await assert.rejects(
    () => createBackup({
      libraryRoot: fixture.libraryRoot,
      publicationRoot: fixture.publicationRoot,
      studyContextPath: fixture.studyContextPath,
      destination: fixture.libraryRoot,
      confirmedWritersStopped: true
    }),
    /overlaps a source root|already exists/
  );
});
