const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { createLibraryStore, LIBRARY_ERROR_CODES } = require("../../server/generation/libraryStore");
const { snapshotDirectory } = require("./support/mockEpisodeServer");

// Episode versions in the library store: replacing an episode's content in
// place, keeping exactly one previous version, and restoring it. Every "after a
// restart" check uses a NEW store instance over the same folder.

const createdLibraryRoots = [];

function makeLibraryRoot() {
  const libraryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "library-episode-versions-"));
  createdLibraryRoots.push(libraryRoot);
  return libraryRoot;
}

test.after(() => {
  for (const libraryRoot of createdLibraryRoots) {
    fs.rmSync(libraryRoot, { recursive: true, force: true });
  }
});

const PNG = { mimeType: "image/png", dataUrl: `data:image/png;base64,${Buffer.from([1, 2, 3, 4, 5, 6]).toString("base64")}` };
const JPEG = { mimeType: "image/jpeg", dataUrl: `data:image/jpeg;base64,${Buffer.from([9, 8, 7]).toString("base64")}` };

// A complete playable package whose every artifact carries the same label, so a
// read that mixed two versions is detectable.
function versionPackage(label, overrides) {
  return {
    storageKind: "episode_real_package",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: {
      kind: "episode_v1_podcast_drill_real",
      formatVersion: "episode_v1",
      episode: {
        format: "podcast_drill",
        episode_type: "vocabulary_drill",
        title: `Title ${label}`,
        topic: `topic ${label}`,
        language: "ja",
        sections: [
          {
            id: "sec-1",
            type: "setup",
            steps: [{ id: "step-1", role: "narrator_en", text: `Step ${label}`, repeatCount: 1, pauseAfterMs: 0 }]
          }
        ]
      }
    },
    sync: {
      sampleRate: 24000,
      durationMs: 1000,
      instances: [{ sourceStepId: "step-1", startMs: 0, speechEndMs: 900, endMs: 1000, label }]
    },
    scriptText: `narrator_en: Step ${label}`,
    audioBuffer: Buffer.from(`audio ${label}`),
    settings: { label },
    diagnostics: { generationMode: "mock", speechMode: "mock" },
    validationMeta: { requestedTopic: `requested ${label}`, errorCodes: [] },
    requestId: `request-${label}`,
    sourceInputs: {
      input: { text: `Source text ${label}`, images: label === "A" ? [PNG] : [JPEG, PNG] },
      practiceFormat: "auto",
      practiceLength: label === "A" ? "short" : "long"
    },
    ...overrides
  };
}

// The label each artifact of one read carries. One value means one version.
function labelsOf(record) {
  return new Set([
    record.generationResult.episode.title.replace("Title ", ""),
    record.scriptText.replace("narrator_en: Step ", ""),
    record.audioBuffer.toString("utf8").replace("audio ", ""),
    record.sync.instances[0].label,
    record.settings.label,
    record.metadata.generationRequestId.replace("request-", "")
  ]);
}

async function assertActiveVersion(store, lessonId, label) {
  const record = await store.readLesson(lessonId);
  assert.deepEqual([...labelsOf(record)], [label], `every artifact must come from version ${label}`);
  const source = await store.readLessonSourceInputs(lessonId);
  assert.equal(source.input.text, `Source text ${label}`, "saved inputs must switch with the content");
  return record;
}

async function listVersionFolders(libraryRoot, lessonId) {
  try {
    return (await fsp.readdir(path.join(libraryRoot, lessonId, "versions"))).sort();
  } catch (_error) {
    return [];
  }
}

test("regenerating replaces the content in place and keeps the episode's identity", async () => {
  const libraryRoot = makeLibraryRoot();
  let clock = Date.parse("2026-01-01T00:00:00.000Z");
  const store = createLibraryStore({ libraryRoot, now: () => clock });

  const saved = await store.saveLessonPackage(versionPackage("A"));
  clock += 60000;
  await store.updateLesson(saved.lessonId, { displayName: "My Genki chapter 3", isFavorite: true });
  await store.incrementLessonPlayCount(saved.lessonId);
  await store.incrementLessonPlayCount(saved.lessonId);
  const before = (await store.listLessons())[0];

  clock += 60000;
  const replaced = await store.replaceLessonPackage(saved.lessonId, versionPackage("B"));
  assert.equal(replaced.lessonId, saved.lessonId);
  assert.equal(replaced.hasPreviousVersion, true);
  assert.equal(replaced.hasSourceInputs, true);
  assert.equal(replaced.customDisplayName, "My Genki chapter 3");

  // After a restart: one entry, same identity, new content.
  const reopened = createLibraryStore({ libraryRoot });
  const listing = await reopened.listLessons();
  assert.equal(listing.length, 1, "regenerating must not add a library entry");
  const after = listing[0];
  assert.equal(after.lessonId, saved.lessonId);
  assert.equal(after.createdAt, before.createdAt);
  assert.equal(after.createdAt, "2026-01-01T00:00:00.000Z");
  assert.equal(after.displayName, "My Genki chapter 3");
  assert.equal(after.isFavorite, true);
  assert.equal(after.episodeStats.playCount, 2);
  assert.equal(after.title, "Title B");
  assert.equal(after.topic, "topic B");
  assert.equal(after.generationRequestId, "request-B");

  const record = await assertActiveVersion(reopened, saved.lessonId, "B");
  assert.equal(record.hasPreviousVersion, true);
  assert.equal(record.customDisplayName, "My Genki chapter 3");
  const source = await reopened.readLessonSourceInputs(saved.lessonId);
  assert.deepEqual(source.input.images, [JPEG, PNG]);
  assert.equal(source.practiceLength, "long");
});

test("a generated name follows the regenerated content when the user never renamed the episode", async () => {
  const libraryRoot = makeLibraryRoot();
  const store = createLibraryStore({ libraryRoot });
  const saved = await store.saveLessonPackage(versionPackage("A"));
  assert.equal((await store.listLessons())[0].displayName, "Title A - topic A");

  const replaced = await store.replaceLessonPackage(saved.lessonId, versionPackage("B"));
  assert.equal(replaced.customDisplayName, null);
  assert.equal((await store.listLessons())[0].displayName, "Title B - topic B");
  assert.equal((await store.readLesson(saved.lessonId)).customDisplayName, null);
});

test("a custom name survives listing and a restart", async () => {
  const libraryRoot = makeLibraryRoot();
  const store = createLibraryStore({ libraryRoot });
  const saved = await store.saveLessonPackage(versionPackage("A"));

  await store.updateLesson(saved.lessonId, { displayName: "  My own name  " });
  assert.equal((await store.listLessons())[0].displayName, "My own name");
  assert.equal((await store.listLessons())[0].displayName, "My own name");

  const reopened = createLibraryStore({ libraryRoot });
  assert.equal((await reopened.listLessons())[0].displayName, "My own name");
  await reopened.incrementLessonPlayCount(saved.lessonId);
  assert.equal((await reopened.listLessons())[0].displayName, "My own name");
});

test("only the immediately previous version is retained", async () => {
  const libraryRoot = makeLibraryRoot();
  const store = createLibraryStore({ libraryRoot });
  const saved = await store.saveLessonPackage(versionPackage("A"));
  const lessonDir = path.join(libraryRoot, saved.lessonId);

  // First regeneration: the initial version (top-level files) is the previous one.
  await store.replaceLessonPackage(saved.lessonId, versionPackage("B"));
  assert.equal((await listVersionFolders(libraryRoot, saved.lessonId)).length, 1);
  assert.equal(fs.existsSync(path.join(lessonDir, "audio.mp3")), true);

  // Second regeneration: B is the previous one, and A is gone from disk entirely.
  await store.replaceLessonPackage(saved.lessonId, versionPackage("C"));
  assert.equal((await listVersionFolders(libraryRoot, saved.lessonId)).length, 2);
  assert.deepEqual(
    (await fsp.readdir(lessonDir)).sort(),
    ["package-versions.json", "versions"],
    "the initial version's files must be removed once it is no longer the previous version"
  );
  for (const [relativePath] of Object.entries(await snapshotDirectory(lessonDir))) {
    const content = await fsp.readFile(path.join(lessonDir, relativePath));
    assert.equal(content.includes("Source text A"), false, `${relativePath} still holds version A's inputs`);
    assert.equal(content.includes("audio A"), false, `${relativePath} still holds version A's audio`);
  }

  // Third regeneration: still exactly two version folders.
  await store.replaceLessonPackage(saved.lessonId, versionPackage("D"));
  assert.equal((await listVersionFolders(libraryRoot, saved.lessonId)).length, 2);
  await assertActiveVersion(createLibraryStore({ libraryRoot }), saved.lessonId, "D");
});

test("restoring after a restart brings back the previous content and inputs, and restoring again switches back", async () => {
  const libraryRoot = makeLibraryRoot();
  const firstRun = createLibraryStore({ libraryRoot });
  const saved = await firstRun.saveLessonPackage(versionPackage("A"));
  await firstRun.updateLesson(saved.lessonId, { displayName: "Kept name", isFavorite: true });
  const createdAt = (await firstRun.listLessons())[0].createdAt;
  await firstRun.replaceLessonPackage(saved.lessonId, versionPackage("B"));
  const filesBeforeRestore = await snapshotDirectory(path.join(libraryRoot, saved.lessonId));

  const secondRun = createLibraryStore({ libraryRoot });
  const restored = await secondRun.restorePreviousLessonVersion(saved.lessonId);
  assert.equal(restored.lessonId, saved.lessonId);
  assert.equal(restored.hasPreviousVersion, true);
  assert.equal(restored.hasSourceInputs, true);

  const record = await assertActiveVersion(secondRun, saved.lessonId, "A");
  assert.equal(record.hasPreviousVersion, true);
  const source = await secondRun.readLessonSourceInputs(saved.lessonId);
  assert.deepEqual(source.input.images, [PNG]);
  assert.equal(source.practiceLength, "short");

  const entry = (await secondRun.listLessons())[0];
  assert.equal(entry.title, "Title A");
  assert.equal(entry.generationRequestId, "request-A");
  assert.equal(entry.displayName, "Kept name");
  assert.equal(entry.isFavorite, true);
  assert.equal(entry.createdAt, createdAt);
  assert.equal((await secondRun.listLessons()).length, 1);

  // Restore only moves the pointer: no package file was rewritten or removed.
  const filesAfterRestore = await snapshotDirectory(path.join(libraryRoot, saved.lessonId));
  delete filesBeforeRestore["package-versions.json"];
  delete filesAfterRestore["package-versions.json"];
  assert.deepEqual(filesAfterRestore, filesBeforeRestore);

  // The version just left is the retained one, so restoring again returns to it.
  const thirdRun = createLibraryStore({ libraryRoot });
  await thirdRun.restorePreviousLessonVersion(saved.lessonId);
  await assertActiveVersion(thirdRun, saved.lessonId, "B");
  assert.equal((await thirdRun.listLessons())[0].title, "Title B");
});

test("an episode saved without inputs can be regenerated and restored", async () => {
  const libraryRoot = makeLibraryRoot();
  const store = createLibraryStore({ libraryRoot });
  const saved = await store.saveLessonPackage(versionPackage("A", { sourceInputs: undefined }));
  assert.equal((await store.readLesson(saved.lessonId)).hasPreviousVersion, false);

  await store.replaceLessonPackage(saved.lessonId, versionPackage("B"));
  assert.equal((await store.readLesson(saved.lessonId)).hasSourceInputs, true);

  const restored = await createLibraryStore({ libraryRoot }).restorePreviousLessonVersion(saved.lessonId);
  assert.equal(restored.hasSourceInputs, false);
  const record = await store.readLesson(saved.lessonId);
  assert.deepEqual([...labelsOf(record)], ["A"]);
  assert.equal(record.hasSourceInputs, false);
  await assert.rejects(
    () => store.readLessonSourceInputs(saved.lessonId),
    (error) => error.code === LIBRARY_ERROR_CODES.SOURCE_INPUTS_NOT_FOUND
  );
});

test("a failure while staging the new version leaves the episode exactly as it was", async () => {
  const libraryRoot = makeLibraryRoot();
  let failStaging = false;
  const store = createLibraryStore({
    libraryRoot,
    onVersionStaged: async (stagingDir) => {
      if (failStaging) {
        // The complete new version is on disk at this point, and must be discarded.
        assert.equal(fs.existsSync(path.join(stagingDir, "audio.mp3")), true);
        throw new Error("disk full");
      }
    }
  });
  const saved = await store.saveLessonPackage(versionPackage("A"));
  await store.replaceLessonPackage(saved.lessonId, versionPackage("B"));
  const libraryBefore = await snapshotDirectory(libraryRoot);

  failStaging = true;
  await assert.rejects(
    () => store.replaceLessonPackage(saved.lessonId, versionPackage("C")),
    (error) => error.code === LIBRARY_ERROR_CODES.LESSON_REPLACE_FAILED
  );

  assert.deepEqual(await snapshotDirectory(libraryRoot), libraryBefore, "nothing may be added, changed, or removed");
  assert.equal((await listVersionFolders(libraryRoot, saved.lessonId)).length, 1);
  const reopened = createLibraryStore({ libraryRoot });
  await assertActiveVersion(reopened, saved.lessonId, "B");
  // The retained previous version is still there to restore.
  await reopened.restorePreviousLessonVersion(saved.lessonId);
  await assertActiveVersion(reopened, saved.lessonId, "A");
});

test("a failure right after the switch puts the episode back on the version it had", async () => {
  for (const withEarlierRegeneration of [false, true]) {
    const libraryRoot = makeLibraryRoot();
    let failAfterSwitch = false;
    const store = createLibraryStore({
      libraryRoot,
      onVersionSwitched: async () => {
        if (failAfterSwitch) {
          throw new Error("index could not be updated");
        }
      }
    });
    const saved = await store.saveLessonPackage(versionPackage("A"));
    let activeLabel = "A";
    if (withEarlierRegeneration) {
      await store.replaceLessonPackage(saved.lessonId, versionPackage("B"));
      activeLabel = "B";
    }
    const libraryBefore = await snapshotDirectory(libraryRoot);

    failAfterSwitch = true;
    await assert.rejects(
      () => store.replaceLessonPackage(saved.lessonId, versionPackage("C")),
      (error) => error.code === LIBRARY_ERROR_CODES.LESSON_REPLACE_FAILED
    );
    assert.deepEqual(await snapshotDirectory(libraryRoot), libraryBefore);
    await assertActiveVersion(createLibraryStore({ libraryRoot }), saved.lessonId, activeLabel);

    if (withEarlierRegeneration) {
      await assert.rejects(
        () => store.restorePreviousLessonVersion(saved.lessonId),
        (error) => error.code === LIBRARY_ERROR_CODES.LESSON_RESTORE_FAILED
      );
      assert.deepEqual(await snapshotDirectory(libraryRoot), libraryBefore);
      await assertActiveVersion(createLibraryStore({ libraryRoot }), saved.lessonId, "B");
    }
  }
});

test("a read during regeneration returns one whole version, never a mix", async () => {
  const libraryRoot = makeLibraryRoot();
  const store = createLibraryStore({ libraryRoot });
  const saved = await store.saveLessonPackage(versionPackage("A"));

  const seen = new Set();
  let label = "A";
  for (const next of ["B", "C", "D", "E"]) {
    const reads = [];
    reads.push(store.readLesson(saved.lessonId));
    const replacing = store.replaceLessonPackage(saved.lessonId, versionPackage(next));
    for (let index = 0; index < 6; index += 1) {
      reads.push(store.readLesson(saved.lessonId));
      reads.push(store.readLessonSourceInputs(saved.lessonId));
    }
    const [results] = await Promise.all([Promise.all(reads), replacing]);

    for (const result of results) {
      if (result.generationResult) {
        const labels = [...labelsOf(result)];
        assert.equal(labels.length, 1, `a read mixed versions: ${labels.join(", ")}`);
        assert.ok([label, next].includes(labels[0]));
        seen.add(labels[0]);
      } else {
        assert.ok([`Source text ${label}`, `Source text ${next}`].includes(result.input.text));
      }
    }
    label = next;
  }
  assert.ok(seen.has("A") && seen.has("E"), "reads must have observed both old and new versions");
});

test("a rename racing a regeneration is not lost", async () => {
  const libraryRoot = makeLibraryRoot();
  const store = createLibraryStore({ libraryRoot });
  const saved = await store.saveLessonPackage(versionPackage("A"));

  await Promise.all([
    store.replaceLessonPackage(saved.lessonId, versionPackage("B")),
    store.updateLesson(saved.lessonId, { displayName: "Renamed meanwhile", isFavorite: true }),
    store.incrementLessonPlayCount(saved.lessonId),
    store.listLessons()
  ]);

  const entry = (await createLibraryStore({ libraryRoot }).listLessons())[0];
  assert.equal(entry.displayName, "Renamed meanwhile");
  assert.equal(entry.isFavorite, true);
  assert.equal(entry.episodeStats.playCount, 1);
  assert.equal(entry.title, "Title B");
});

test("deleting an episode removes every retained version and its inputs", async () => {
  const libraryRoot = makeLibraryRoot();
  const store = createLibraryStore({ libraryRoot });
  const saved = await store.saveLessonPackage(versionPackage("A"));
  const other = await store.saveLessonPackage(versionPackage("Z"));
  await store.replaceLessonPackage(saved.lessonId, versionPackage("B"));
  await store.replaceLessonPackage(saved.lessonId, versionPackage("C"));
  assert.equal((await listVersionFolders(libraryRoot, saved.lessonId)).length, 2);

  await store.deleteLesson(saved.lessonId);

  assert.equal(fs.existsSync(path.join(libraryRoot, saved.lessonId)), false);
  assert.deepEqual((await fsp.readdir(libraryRoot)).sort(), [other.lessonId, "index.json"].sort());
  const reopened = createLibraryStore({ libraryRoot });
  assert.deepEqual((await reopened.listLessons()).map((lesson) => lesson.lessonId), [other.lessonId]);
  await assert.rejects(
    () => reopened.restorePreviousLessonVersion(saved.lessonId),
    (error) => error.code === LIBRARY_ERROR_CODES.LESSON_NOT_FOUND
  );
});

test("version operations fail clearly instead of guessing", async () => {
  const libraryRoot = makeLibraryRoot();
  const store = createLibraryStore({ libraryRoot });
  const saved = await store.saveLessonPackage(versionPackage("A"));
  const missingId = "00000000-0000-4000-8000-000000000000";

  assert.deepEqual(await store.getLessonVersionState(saved.lessonId), {
    lessonId: saved.lessonId,
    hasPreviousVersion: false
  });
  await assert.rejects(
    () => store.restorePreviousLessonVersion(saved.lessonId),
    (error) => error.code === LIBRARY_ERROR_CODES.PREVIOUS_VERSION_NOT_FOUND
  );
  for (const operation of [
    () => store.getLessonVersionState(missingId),
    () => store.replaceLessonPackage(missingId, versionPackage("B")),
    () => store.restorePreviousLessonVersion(missingId)
  ]) {
    await assert.rejects(operation, (error) => error.code === LIBRARY_ERROR_CODES.LESSON_NOT_FOUND);
  }
  await assert.rejects(
    () => store.replaceLessonPackage(saved.lessonId, versionPackage("B", { scriptText: "" })),
    (error) => error.code === LIBRARY_ERROR_CODES.INVALID_INPUT
  );
  await assert.rejects(
    () => store.replaceLessonPackage("../escape", versionPackage("B")),
    (error) => error.code === LIBRARY_ERROR_CODES.INVALID_LESSON_ID
  );
  assert.deepEqual(await listVersionFolders(libraryRoot, saved.lessonId), []);

  // A pointer naming a folder outside the episode is rejected, not followed.
  await store.replaceLessonPackage(saved.lessonId, versionPackage("B"));
  await fsp.writeFile(
    path.join(libraryRoot, saved.lessonId, "package-versions.json"),
    JSON.stringify({ schemaVersion: 1, activeVersionId: "../../index.json", previousVersionId: null })
  );
  await assert.rejects(
    () => store.readLesson(saved.lessonId),
    (error) => error.code === LIBRARY_ERROR_CODES.LESSON_READ_FAILED
  );
});
