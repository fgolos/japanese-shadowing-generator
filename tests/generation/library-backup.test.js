"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fsp = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

const { createLibraryStore, resolveLibraryRoot } = require("../../server/generation/libraryStore");
const { createStudyContextStore, SEED_STUDY_CONTEXT } = require("../../server/studyContextStore");
const { createApprovalStore, resolvePublicationRoot } = require("../../server/publication/approvalStore");
const { approveEpisode } = require("../../server/publication/publicationPackage");
const {
  createBackup,
  inventory,
  verifySnapshot,
  restoreSnapshot,
  assertAbsolute
} = require("../../server/libraryBackup");

async function tempDir(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "jsg-library-backup-"));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  return root;
}

const SYNTHETIC_MP3 = Buffer.from(
  "//NExAASUG54H1gYAFZJbgF3rvWHVOmOoO09uhbA1tNrTWkzlAR0Aa63fjcYlkojEspKSxgD4Pg+D9QIOy5/gg6c6fOcv5zp5cEHSgDD+TBDl/d/hjpVMAhQwuHqsc1B//NExAkUSTJsAZyAAGY7ax7I/AxBnyxgYVQB8JAmcSAYbCiWNGmzOBZKDbULCfxSQlIQsQH/GZGVJoixAv/MSdIqZF4vf/mJdLqQNN/KhIGhKEv+DSo+hJWhwn6h8EAD//NExAoTgFosVd4AAJa0BAGmB6FkYVA+RgnBomEqIkeTr3BnvCHmFKFQYKoJxgtgTGAAAeWRL0q3ONIsd1aHamq+N/6Pu/9noR/Zv932ff/pLc1wlBnSQ21hL8AAgxCT//NExA8SaFIoVue0QM6H+wUrTBPFHPCL6ExtQqTkKjIiS0CY67Gdw/LD+Nayr7fdveruT/MIxYqq2n2/9L1FDG6709NmvGilsRdriYYKAAwZA8xaFo6qgIztFohCyDMn//NExBgTqFYYAO/0QN+AMG6Bejf+zDNAqXEQZCepg4kDzj7eVoi33EEJ2aBZ57RS6Kd3u8a9Va8J2p1IQLb+9dDbv1KXSZ71+JBiQSA4nznsNDO4fTAhAqMwN90ZMAuB//NExBwQmFYcAO/0QGMx/YwDUKlhQKn80uB4Oo3fUK/syP+hzv2fR/7P7EtpqRbR27v9NXlXOWfIQBDAUAiME4IQwcAOzE2ELMJsJMwmApjWY9yMTUe4xwg7DBsBcBwN//NExCwWUL4sAV5AAKYEoCpgDgFhgB6823n6SklEsvSsBQFhku/6Jy7vaC55/Lh9ByCHKbbetP//etXAACwRiwaiMSDAAAzBgSIvErr/NOVEcERAVVf80gR8lYWRf4H1//NExCUbiYKNvZqQAQXtAOMdQgsOLh5g+MZMZcmisQFfjfGYGGMoOAmS6YmpNfHQOwi40CBkTmReMjYx/Om6BuYGiq0Vsr/NJpHB84Ut8f//+Akw2j2qTEFNRTMuMTAw//NExAkAAANIAcAAAKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq",
  "base64"
);
const TEST_IMAGE = {
  mimeType: "image/png",
  dataUrl: `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString("base64")}`
};

function packageFor(label) {
  return {
    storageKind: "episode_real_package",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: {
      kind: "episode_v1_podcast_drill_real",
      formatVersion: "episode_v1",
      episode: {
        format: "podcast_drill",
        episode_type: "own_text_memorization",
        title: `Title ${label}`,
        topic: "自分の文章",
        language: "ja",
        sections: [{
          id: "section-1",
          type: "setup",
          steps: [{ id: "step-1", role: "narrator_en", text: `Read ${label}`, repeatCount: 1, pauseAfterMs: 0 }]
        }]
      }
    },
    sync: {
      sampleRate: 24000,
      durationMs: 150,
      instances: [{ sourceStepId: "step-1", startMs: 0, speechEndMs: 130, endMs: 150 }]
    },
    scriptText: `narrator_en: Read ${label}`,
    audioBuffer: SYNTHETIC_MP3,
    settings: { targetDurationSec: 180 },
    diagnostics: { generationMode: "real", speechMode: "azure" },
    validationMeta: { requestedTopic: "自分の文章", errorCodes: [] },
    requestId: `backup-${label}`,
    sourceInputs: {
      input: { text: "私は学生です。", images: [TEST_IMAGE] },
      practiceFormat: "own_text_memorization",
      practiceLength: "normal",
      ownTextConfirmation: {
        confirmed: true,
        titleMode: "first_block",
        title: "私の文章",
        meanings: { sentence1: "I am a student." },
        hints: { sentence1: "わたし" },
        sourceRevision: "a".repeat(64)
      }
    }
  };
}

async function writeFixture(t) {
  const root = await tempDir(t);
  const libraryRoot = path.join(root, "library");
  const publicationRoot = path.join(root, "publication");
  const studyContextPath = path.join(root, "study-context.json");
  const artifactRoot = path.join(root, "artifacts");
  await fsp.mkdir(publicationRoot, { recursive: true });
  const libraryStore = createLibraryStore({ libraryRoot });
  const saved = await libraryStore.saveLessonPackage(packageFor("initial"));
  const approvalStore = createApprovalStore({ filePath: path.join(publicationRoot, "approvals.json") });
  await approveEpisode({ libraryStore, approvalStore, lessonId: saved.lessonId });
  await libraryStore.replaceLessonPackage(saved.lessonId, packageFor("active"));
  const studyContextStore = createStudyContextStore({ filePath: studyContextPath });
  await studyContextStore.save(SEED_STUDY_CONTEXT);
  const episodeDir = path.join(libraryRoot, saved.lessonId);
  const retainedPrevious = JSON.parse(await fsp.readFile(path.join(episodeDir, "package-versions.json"), "utf8"));
  assert.equal(retainedPrevious.previousVersionId, "initial");
  await fsp.mkdir(path.dirname(studyContextPath), { recursive: true });
  await fsp.mkdir(path.join(artifactRoot, "request123"), { recursive: true });
  await fsp.writeFile(path.join(artifactRoot, "request123", "lesson.mp3"), Buffer.from("artifact"));
  const studyContextBytes = await fsp.readFile(studyContextPath);
  return { root, libraryRoot, publicationRoot, studyContextPath, artifactRoot, studyContextBytes, lessonId: saved.lessonId };
}

async function activePackageDirectory(fixture) {
  const versionsPath = path.join(fixture.libraryRoot, fixture.lessonId, "package-versions.json");
  const versions = JSON.parse(await fsp.readFile(versionsPath, "utf8"));
  return versions.activeVersionId === "initial"
    ? path.join(fixture.libraryRoot, fixture.lessonId)
    : path.join(fixture.libraryRoot, fixture.lessonId, "versions", versions.activeVersionId);
}

test("backup and restore preserve a complete synthetic preview package", async (t) => {
  const root = await tempDir(t);
  const libraryRoot = path.join(root, "library");
  const publicationRoot = path.join(root, "publication");
  const studyContextPath = path.join(root, "study-context.json");
  await fsp.mkdir(publicationRoot, { recursive: true });
  const libraryStore = createLibraryStore({ libraryRoot });
  const preview = packageFor("preview");
  preview.storageKind = "episode_scaffold_preview";
  preview.generationResult.kind = "episode_v1_podcast_drill_preview";
  preview.generationResult.episode.episode_type = "shadowing_marathon";
  delete preview.audioBuffer;
  delete preview.sync;
  delete preview.scriptText;
  delete preview.sourceInputs;
  const saved = await libraryStore.saveLessonPackage(preview);
  await createStudyContextStore({ filePath: studyContextPath }).save(SEED_STUDY_CONTEXT);

  const destination = path.join(root, "snapshot");
  const backup = await createBackup({
    libraryRoot,
    publicationRoot,
    studyContextPath,
    destination,
    confirmedWritersStopped: true,
    repoRoot: path.resolve(__dirname, "../..")
  });
  assert.equal(backup.verified.ok, true);
  assert.equal(backup.manifest.semanticSummary.library.episodes, 1);
  assert.equal(backup.manifest.semanticSummary.library.activePackages, 1);
  assert.equal(backup.manifest.entries.some((entry) => entry.relativePath.endsWith("/audio.mp3")), false);

  const target = path.join(root, "restore");
  await restoreSnapshot({
    snapshotRoot: destination,
    targetRoot: target,
    libraryRoot,
    publicationRoot,
    studyContextPath
  });
  const restoredStore = createLibraryStore({ libraryRoot: path.join(target, "library") });
  const restored = await restoredStore.readLesson(saved.lessonId);
  assert.equal(restored.storageKind, "episode_scaffold_preview");
  assert.equal(restored.generationResult.episode.title, "Title preview");
  assert.equal(restored.hasSourceInputs, false);
});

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
  assert.equal(backup.manifest.semanticSummary.approvals.stale.length, 1);
  const artifactsRoot = backup.manifest.roots.find((root) => root.alias === "artifacts");
  assert.equal(artifactsRoot.excluded, true);
  assert.equal(artifactsRoot.totals.files, 1);
  assert.equal(backup.manifest.entries.some((entry) => entry.alias === "artifacts"), false);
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
  const restoredStore = createLibraryStore({ libraryRoot: path.join(target, "library") });
  const restoredLessons = await restoredStore.listLessons();
  assert.equal(restoredLessons.length, 1);
  assert.equal(restoredLessons[0].lessonId, fixture.lessonId);
  const restoredLesson = await restoredStore.readLesson(fixture.lessonId);
  assert.deepEqual(restoredLesson.audioBuffer, SYNTHETIC_MP3);
  assert.equal(restoredLesson.scriptText, "narrator_en: Read active");
  const restoredTranscript = await restoredStore.readLessonTranscript(fixture.lessonId);
  assert.equal(restoredTranscript.episode.title, "Title active");
  const restoredSource = await restoredStore.readLessonSourceInputs(fixture.lessonId);
  assert.equal(restoredSource.input.text, "私は学生です。");
  assert.equal(restoredSource.input.images[0].dataUrl, TEST_IMAGE.dataUrl);
  assert.equal(restoredSource.ownTextConfirmation.title, "私の文章");
  await restoredStore.restorePreviousLessonVersion(fixture.lessonId);
  const rolledBackLesson = await restoredStore.readLesson(fixture.lessonId);
  assert.equal(rolledBackLesson.scriptText, "narrator_en: Read initial");
  assert.equal((await restoredStore.readLessonSourceInputs(fixture.lessonId)).ownTextConfirmation.title, "私の文章");
  assert.deepEqual(
    await fsp.readFile(path.join(target, "study-context", path.basename(fixture.studyContextPath))),
    fixture.studyContextBytes
  );

  const artifactSnapshot = path.join(fixture.root, "snapshot-with-artifacts");
  const artifactBackup = await createBackup({
    libraryRoot: fixture.libraryRoot,
    publicationRoot: fixture.publicationRoot,
    studyContextPath: fixture.studyContextPath,
    artifactRoot: fixture.artifactRoot,
    destination: artifactSnapshot,
    includeArtifacts: true,
    confirmedWritersStopped: true,
    repoRoot: path.resolve(__dirname, "../..")
  });
  assert.equal(artifactBackup.manifest.roots.find((root) => root.alias === "artifacts").excluded, false);
  assert.ok(artifactBackup.manifest.entries.some((entry) => entry.alias === "artifacts" && entry.relativePath === "request123/lesson.mp3"));

  const existingTarget = path.join(fixture.root, "existing-target");
  await fsp.mkdir(existingTarget);
  await fsp.writeFile(path.join(existingTarget, "keep.txt"), "owner data");
  await assert.rejects(
    () => restoreSnapshot({
      snapshotRoot: destination,
      targetRoot: existingTarget,
      libraryRoot: fixture.libraryRoot,
      publicationRoot: fixture.publicationRoot,
      studyContextPath: fixture.studyContextPath
    }),
    /destination already exists/i
  );
  assert.equal(await fsp.readFile(path.join(existingTarget, "keep.txt"), "utf8"), "owner data");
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

test("backup refuses incomplete packages and malformed saved-source references without publishing a snapshot", async (t) => {
  const incomplete = await writeFixture(t);
  const incompleteVersions = JSON.parse(await fsp.readFile(path.join(incomplete.libraryRoot, incomplete.lessonId, "package-versions.json"), "utf8"));
  const activeVersionDir = incompleteVersions.activeVersionId === "initial"
    ? path.join(incomplete.libraryRoot, incomplete.lessonId)
    : path.join(incomplete.libraryRoot, incomplete.lessonId, "versions", incompleteVersions.activeVersionId);
  await fsp.rm(path.join(activeVersionDir, "audio.mp3"));
  const incompleteDestination = path.join(incomplete.root, "incomplete-snapshot");
  await assert.rejects(
    () => createBackup({
      libraryRoot: incomplete.libraryRoot,
      publicationRoot: incomplete.publicationRoot,
      studyContextPath: incomplete.studyContextPath,
      destination: incompleteDestination,
      confirmedWritersStopped: true,
      repoRoot: path.resolve(__dirname, "../..")
    }),
    /ENOENT|audio|package/i
  );
  await assert.rejects(() => fsp.lstat(incompleteDestination), { code: "ENOENT" });

  const malformedSource = await writeFixture(t);
  const versions = JSON.parse(await fsp.readFile(path.join(malformedSource.libraryRoot, malformedSource.lessonId, "package-versions.json"), "utf8"));
  const currentPackage = versions.activeVersionId === "initial"
    ? path.join(malformedSource.libraryRoot, malformedSource.lessonId)
    : path.join(malformedSource.libraryRoot, malformedSource.lessonId, "versions", versions.activeVersionId);
  const sourceManifestPath = path.join(currentPackage, "source-inputs", "manifest.json");
  const sourceManifest = JSON.parse(await fsp.readFile(sourceManifestPath, "utf8"));
  sourceManifest.input.images[0].fileName = "../outside.png";
  await fsp.writeFile(sourceManifestPath, JSON.stringify(sourceManifest));
  const malformedDestination = path.join(malformedSource.root, "malformed-snapshot");
  await assert.rejects(
    () => createBackup({
      libraryRoot: malformedSource.libraryRoot,
      publicationRoot: malformedSource.publicationRoot,
      studyContextPath: malformedSource.studyContextPath,
      destination: malformedDestination,
      confirmedWritersStopped: true,
      repoRoot: path.resolve(__dirname, "../..")
    }),
    /source inputs|image|malformed|invalid/i
  );
  await assert.rejects(() => fsp.lstat(malformedDestination), { code: "ENOENT" });
});

test("backup rejects invalid sync, stale index facts, and source files without their manifest", async (t) => {
  const invalidSync = await writeFixture(t);
  const syncPath = path.join(await activePackageDirectory(invalidSync), "sync.json");
  const sync = JSON.parse(await fsp.readFile(syncPath, "utf8"));
  sync.instances[0].endMs = sync.durationMs + 1;
  await fsp.writeFile(syncPath, JSON.stringify(sync));
  await assert.rejects(
    () => createBackup({
      libraryRoot: invalidSync.libraryRoot,
      publicationRoot: invalidSync.publicationRoot,
      studyContextPath: invalidSync.studyContextPath,
      destination: path.join(invalidSync.root, "invalid-sync"),
      confirmedWritersStopped: true,
      repoRoot: path.resolve(__dirname, "../..")
    }),
    /invalid playback timing/i
  );

  const staleIndex = await writeFixture(t);
  const indexPath = path.join(staleIndex.libraryRoot, "index.json");
  const index = JSON.parse(await fsp.readFile(indexPath, "utf8"));
  index.lessons[0].title = "Stale title";
  await fsp.writeFile(indexPath, JSON.stringify(index));
  await assert.rejects(
    () => createBackup({
      libraryRoot: staleIndex.libraryRoot,
      publicationRoot: staleIndex.publicationRoot,
      studyContextPath: staleIndex.studyContextPath,
      destination: path.join(staleIndex.root, "stale-index"),
      confirmedWritersStopped: true,
      repoRoot: path.resolve(__dirname, "../..")
    }),
    /index title does not match/i
  );

  const missingSourceManifest = await writeFixture(t);
  const sourceManifestPath = path.join(
    await activePackageDirectory(missingSourceManifest),
    "source-inputs",
    "manifest.json"
  );
  await fsp.rm(sourceManifestPath);
  await assert.rejects(
    () => createBackup({
      libraryRoot: missingSourceManifest.libraryRoot,
      publicationRoot: missingSourceManifest.publicationRoot,
      studyContextPath: missingSourceManifest.studyContextPath,
      destination: path.join(missingSourceManifest.root, "missing-source-manifest"),
      confirmedWritersStopped: true,
      repoRoot: path.resolve(__dirname, "../..")
    }),
    /source-input files but no manifest/i
  );
});

test("restore cleans its private staging directory when copied data changes after verification", async (t) => {
  const fixture = await writeFixture(t);
  const destination = path.join(fixture.root, "snapshot");
  await createBackup({
    libraryRoot: fixture.libraryRoot,
    publicationRoot: fixture.publicationRoot,
    studyContextPath: fixture.studyContextPath,
    destination,
    confirmedWritersStopped: true,
    repoRoot: path.resolve(__dirname, "../..")
  });
  const manifest = JSON.parse(await fsp.readFile(path.join(destination, "manifest.json"), "utf8"));
  const firstEntry = manifest.entries[0];
  const payloadPath = path.join(destination, "payload", firstEntry.alias, ...firstEntry.relativePath.split("/"));
  const target = path.join(fixture.root, "restore");
  const originalReadFile = fsp.readFile;
  let payloadReads = 0;
  let restoreError = null;
  fsp.readFile = async function (filePath, ...args) {
    if (path.resolve(filePath) === path.resolve(payloadPath)) {
      payloadReads += 1;
      if (payloadReads === 3) return Buffer.from("changed after snapshot verification");
    }
    return originalReadFile.call(this, filePath, ...args);
  };
  try {
    await restoreSnapshot({
        snapshotRoot: destination,
        targetRoot: target,
        libraryRoot: fixture.libraryRoot,
        publicationRoot: fixture.publicationRoot,
        studyContextPath: fixture.studyContextPath
      });
  } catch (error) {
    restoreError = error;
  } finally {
    fsp.readFile = originalReadFile;
  }
  assert.equal(payloadReads, 3, `intercepted ${payloadReads} reads of ${payloadPath}`);
  assert.match(restoreError && restoreError.message || "", /failed hash verification/i);
  await assert.rejects(() => fsp.lstat(target), { code: "ENOENT" });
  assert.equal((await fsp.readdir(fixture.root)).some((name) => name.startsWith(".restore.restore-")), false);
});

test("path validation rejects relative and repository-contained backup roots", async (t) => {
  assert.throws(() => assertAbsolute("root", "relative\\path"), /absolute path/i);
  if (process.platform === "win32") {
    assert.throws(() => assertAbsolute("root", "\\root-relative"), /drive-rooted or UNC/i);
    assert.throws(() => assertAbsolute("root", "\\\\?\\C:\\device-path"), /device path/i);
    assert.doesNotThrow(() => assertAbsolute("root", "C:\\absolute\\path"));
  }

  const root = await tempDir(t);
  await assert.rejects(
    () => createBackup({
      libraryRoot: path.resolve(__dirname, "../.."),
      publicationRoot: path.join(root, "publication"),
      studyContextPath: path.join(root, "study-context.json"),
      destination: path.join(root, "snapshot"),
      confirmedWritersStopped: true,
      repoRoot: path.resolve(__dirname, "../..")
    }),
    /repository and source roots must be disjoint/i
  );
});

test("inventory and backup accept default runtime roots from a separate synthetic checkout", async (t) => {
  const root = await tempDir(t);
  const sourceCheckout = path.join(root, "owner-checkout");
  const toolCheckout = path.resolve(__dirname, "../..");
  const libraryRoot = resolveLibraryRoot({ repoRoot: sourceCheckout });
  const publicationRoot = resolvePublicationRoot({ libraryRoot, env: {} });
  const studyContextPath = path.join(sourceCheckout, "runtime", "study-context.json");
  await fsp.mkdir(path.dirname(publicationRoot), { recursive: true });
  await fsp.mkdir(publicationRoot, { recursive: true });
  const libraryStore = createLibraryStore({ libraryRoot });
  await libraryStore.saveLessonPackage(packageFor("separate-checkout"));
  await createStudyContextStore({ filePath: studyContextPath }).save(SEED_STUDY_CONTEXT);

  const inventoryOptions = {
    libraryRoot,
    publicationRoot,
    studyContextPath,
    repoRoot: toolCheckout
  };
  const inventoryResult = await inventory(inventoryOptions);
  assert.equal(inventoryResult.roots.find((item) => item.alias === "library").exists, true);
  assert.equal(inventoryResult.roots.find((item) => item.alias === "study-context").entries.length, 1);

  const destination = path.join(root, "external-snapshot");
  const backup = await createBackup({
    ...inventoryOptions,
    destination,
    confirmedWritersStopped: true
  });
  assert.equal(backup.verified.ok, true);
  assert.equal(backup.manifest.semanticSummary.library.episodes, 1);

  for (const invalidLibraryRoot of [
    toolCheckout,
    path.join(toolCheckout, "server"),
    path.dirname(toolCheckout)
  ]) {
    await assert.rejects(
      () => inventory({
        libraryRoot: invalidLibraryRoot,
        publicationRoot: path.join(root, "outside-publication"),
        studyContextPath: path.join(root, "outside-study-context.json"),
        repoRoot: toolCheckout
      }),
      /repository and source roots must be disjoint/i
    );
  }
});

test("backup rejects a Windows junction in a source tree", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows junction behavior is platform-specific");
    return;
  }
  const fixture = await writeFixture(t);
  await fsp.symlink(fixture.libraryRoot, path.join(fixture.publicationRoot, "library-junction"), "junction");
  await assert.rejects(
    () => createBackup({
      libraryRoot: fixture.libraryRoot,
      publicationRoot: fixture.publicationRoot,
      studyContextPath: fixture.studyContextPath,
      destination: path.join(fixture.root, "junction-snapshot"),
      confirmedWritersStopped: true,
      repoRoot: path.resolve(__dirname, "../..")
    }),
    /reparse point|symlink/i
  );
});

test("snapshot verification rejects unsafe manifest paths and inconsistent totals", async (t) => {
  const fixture = await writeFixture(t);
  const destination = path.join(fixture.root, "snapshot");
  await createBackup({
    libraryRoot: fixture.libraryRoot,
    publicationRoot: fixture.publicationRoot,
    studyContextPath: fixture.studyContextPath,
    destination,
    confirmedWritersStopped: true,
    repoRoot: path.resolve(__dirname, "../..")
  });
  const manifestPath = path.join(destination, "manifest.json");
  const manifest = JSON.parse(await fsp.readFile(manifestPath, "utf8"));
  manifest.entries[0].relativePath = "../outside";
  await fsp.writeFile(manifestPath, JSON.stringify(manifest));
  const unsafePathResult = await verifySnapshot(destination);
  assert.equal(unsafePathResult.ok, false);
  assert.ok(unsafePathResult.problems.some((problem) => /unsafe snapshot relative path/i.test(problem)));

  manifest.entries[0].relativePath = "index.json";
  manifest.totals.bytes += 1;
  await fsp.writeFile(manifestPath, JSON.stringify(manifest));
  const totalsResult = await verifySnapshot(destination);
  assert.equal(totalsResult.ok, false);
  assert.ok(totalsResult.problems.some((problem) => /totals do not match/i.test(problem)));
});

test("snapshot preserves the corrupt study-context sibling and validates provenance exceptions", async (t) => {
  const fixture = await writeFixture(t);
  const corruptPath = path.join(path.dirname(fixture.studyContextPath), "study-context.corrupt.json");
  const corruptBytes = Buffer.from("{ definitely not valid study context\n");
  await fsp.writeFile(corruptPath, corruptBytes);
  const destination = path.join(fixture.root, "snapshot");
  const backup = await createBackup({
    libraryRoot: fixture.libraryRoot,
    publicationRoot: fixture.publicationRoot,
    studyContextPath: fixture.studyContextPath,
    destination,
    confirmedWritersStopped: true,
    repoRoot: path.resolve(__dirname, "../..")
  });
  assert.equal(backup.verified.ok, true);
  assert.ok(backup.manifest.exceptions.includes("study-context-corrupt: preserved for manual recovery"));
  const corruptRoot = backup.manifest.roots.find((root) => root.alias === "study-context-corrupt");
  assert.equal(corruptRoot.exists, true);
  assert.equal(corruptRoot.totals.files, 1);

  const target = path.join(fixture.root, "restore");
  await restoreSnapshot({
    snapshotRoot: destination,
    targetRoot: target,
    libraryRoot: fixture.libraryRoot,
    publicationRoot: fixture.publicationRoot,
    studyContextPath: fixture.studyContextPath,
    studyContextCorruptPath: corruptPath
  });
  assert.deepEqual(
    await fsp.readFile(path.join(target, "study-context-corrupt", "study-context.corrupt.json")),
    corruptBytes
  );

  const manifestPath = path.join(destination, "manifest.json");
  const manifest = JSON.parse(await fsp.readFile(manifestPath, "utf8"));
  manifest.exceptions[0] = "forged exception";
  await fsp.writeFile(manifestPath, JSON.stringify(manifest));
  const exceptionsResult = await verifySnapshot(destination);
  assert.equal(exceptionsResult.ok, false);
  assert.ok(exceptionsResult.problems.some((problem) => /exception inventory does not match/i.test(problem)));

  manifest.exceptions = backup.manifest.exceptions;
  manifest.formatVersions.studyContext = 1;
  await fsp.writeFile(manifestPath, JSON.stringify(manifest));
  const provenanceResult = await verifySnapshot(destination);
  assert.equal(provenanceResult.ok, false);
  assert.ok(provenanceResult.problems.some((problem) => /schema provenance does not match/i.test(problem)));
});
