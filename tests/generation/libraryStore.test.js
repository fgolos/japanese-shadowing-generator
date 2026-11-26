const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { createLibraryStore, sanitizeDiagnostics, LIBRARY_ERROR_CODES } = require("../../server/generation/libraryStore");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}


function buildEpisodePreviewPackage(overrides) {
  return {
    storageKind: "episode_scaffold_preview",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: {
      kind: "episode_v1_scaffolding",
      formatVersion: "episode_v1",
      episode: {
        format: "podcast_drill",
        episode_type: "shadowing_marathon",
        title: "Podcast Drill: Travel",
        topic: "travel",
        language: "ja",
        sections: [
          {
            id: "sec-1",
            type: "setup",
            steps: [
              {
                id: "step-1",
                role: "narrator_en",
                text: "In this lesson, we will talk about travel.",
                repeatCount: 1,
                interaction: "listen"
              }
            ]
          },
          {
            id: "sec-2",
            type: "phrase_warmup",
            steps: [
              {
                id: "step-2",
                role: "speaker_female_ja",
                text: "旅行",
                repeatCount: 2,
                interaction: "repeat"
              }
            ]
          }
        ]
      },
      diagnostics: {
        playbackStepCount: 2,
        playbackInstanceCount: 3,
        uniqueSynthesisRequestCount: 2
      }
    },
    settings: {
      targetDurationSec: 300,
      learnerLevel: "genki_16"
    },
    diagnostics: {
      generationMode: "mock"
    },
    validationMeta: {
      requestedTopic: "travel",
      errorCodes: [],
      warningCodes: []
    },
    requestId: "req-episode-001",
    ...overrides
  };
}

function buildEpisodeRealPackage(overrides) {
  return {
    storageKind: "episode_real_package",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: {
      kind: "episode_v1_podcast_drill_real",
      formatVersion: "episode_v1",
      episode: {
        format: "podcast_drill",
        episode_type: "shadowing_marathon",
        title: "Podcast Drill: Travel (Real)",
        topic: "travel",
        language: "ja",
        sections: [
          {
            id: "sec-1",
            type: "setup",
            steps: [
              {
                id: "step-0",
                role: "narrator_en",
                text: "In this lesson, we will talk about travel.",
                repeatCount: 1,
                interaction: "listen",
                pauseAfterMs: 0
              }
            ]
          },
          {
            id: "sec-2",
            type: "phrase_warmup",
            steps: [
              {
                id: "step-1",
                role: "speaker_female_ja",
                text: "旅行",
                repeatCount: 1,
                interaction: "repeat",
                pauseAfterMs: 300
              }
            ]
          }
        ]
      }
    },
    sync: {
      sampleRate: 24000,
      durationMs: 1200,
      instances: [{
        sourceStepId: "step-1",
        startMs: 0,
        speechEndMs: 900,
        endMs: 1200,
        requestedPauseAfterMs: 300,
        actualPauseAfterMs: 300
      }]
    },
    scriptText: "narrator_en: In this lesson, we will talk about travel.\nspeaker_female_ja: 旅行",
    audioBuffer: Buffer.from([1, 2, 3, 4]),
    settings: {
      targetDurationSec: 300,
      learnerLevel: "genki_16"
    },
    diagnostics: {
      generationMode: "real",
      speechMode: "mock",
      provider: "mock",
      playbackInstanceCount: 1,
      uniqueSynthesisRequestCount: 1,
      mp3DurationMs: 1200,
      syncDurationMs: 1200,
      durationDeltaMs: 0
    },
    validationMeta: {
      requestedTopic: "travel",
      calculatedEstimatedDurationSec: 300,
      durationReview: {
        actualAudioDurationSec: 1,
        actualBand: "valid"
      },
      errorCodes: [],
      warningCodes: []
    },
    requestId: "req-episode-real-001",
    ...overrides
  };
}

test("library store: first save creates index and episode preview folder", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const pkg = buildEpisodePreviewPackage();
  const result = await store.saveLessonPackage(pkg);

  assert.ok(result.lessonId);
  assert.ok(result.savedAt);

  // Verify index exists
  const indexPath = path.join(tempDir, "index.json");
  assert.ok(fs.existsSync(indexPath));

  // Verify lesson folder exists
  const lessonDir = path.join(tempDir, result.lessonId);
  assert.ok(fs.existsSync(lessonDir));

  // Verify episode-specific files exist (no lesson.json, sync.json, script.txt, or audio.mp3 for preview)
  assert.ok(fs.existsSync(path.join(lessonDir, "generation-result.json")));
  assert.ok(!fs.existsSync(path.join(lessonDir, "lesson.json")));
  assert.ok(!fs.existsSync(path.join(lessonDir, "sync.json")));
  assert.ok(!fs.existsSync(path.join(lessonDir, "script.txt")));
  assert.ok(!fs.existsSync(path.join(lessonDir, "audio.mp3")));
  assert.ok(fs.existsSync(path.join(lessonDir, "metadata.json")));
  assert.ok(fs.existsSync(path.join(lessonDir, "settings.json")));
  assert.ok(fs.existsSync(path.join(lessonDir, "diagnostics.json")));
  assert.ok(fs.existsSync(path.join(lessonDir, "validation-meta.json")));

  // Verify index entry
  const indexContent = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  assert.equal(indexContent.version, 1);
  assert.equal(indexContent.lessons.length, 1);
  assert.equal(indexContent.lessons[0].lessonId, result.lessonId);
  assert.equal(indexContent.lessons[0].generationRequestId, pkg.requestId);
  assert.equal(indexContent.lessons[0].formatVersion, "episode_v1");
  assert.equal(indexContent.lessons[0].episodeType, "podcast_drill");
  assert.equal(indexContent.lessons[0].storageKind, "episode_scaffold_preview");
});

test("library store: second save appends distinct episode to index", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const pkg1 = buildEpisodePreviewPackage({ requestId: "req-1" });
  const pkg2 = buildEpisodePreviewPackage({ requestId: "req-2" });

  const result1 = await store.saveLessonPackage(pkg1);
  const result2 = await store.saveLessonPackage(pkg2);

  assert.notEqual(result1.lessonId, result2.lessonId);

  const indexContent = JSON.parse(fs.readFileSync(path.join(tempDir, "index.json"), "utf8"));
  assert.equal(indexContent.lessons.length, 2);
  assert.equal(indexContent.lessons[0].generationRequestId, pkg1.requestId);
  assert.equal(indexContent.lessons[1].generationRequestId, pkg2.requestId);
});

test("library store: list returns episodes sorted newest first", async () => {
  const tempDir = makeTempDir("lib-store-");
  let callCount = 0;
  const store = createLibraryStore({
    libraryRoot: tempDir,
    now: () => {
      // Simulate time progression
      callCount += 1;
      return Date.now() + (callCount * 1000);
    }
  });

  const pkg1 = buildEpisodePreviewPackage({ requestId: "req-1" });
  const pkg2 = buildEpisodePreviewPackage({ requestId: "req-2" });
  const pkg3 = buildEpisodePreviewPackage({ requestId: "req-3" });

  const result1 = await store.saveLessonPackage(pkg1);
  const result2 = await store.saveLessonPackage(pkg2);
  const result3 = await store.saveLessonPackage(pkg3);

  const list = await store.listLessons();
  assert.equal(list.length, 3);
  assert.equal(list[0].lessonId, result3.lessonId); // newest
  assert.equal(list[1].lessonId, result2.lessonId);
  assert.equal(list[2].lessonId, result1.lessonId); // oldest
});

test("library store: episode real displayName is concise when title is generic prefix plus grammar topic", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const pkg = buildEpisodeRealPackage({
    generationResult: {
      kind: "episode_v1_podcast_drill_real",
      formatVersion: "episode_v1",
      episode: {
        format: "podcast_drill",
        episode_type: "progressive_grammar_drill",
        title: "Progressive Sentence Drill: 文法：～といい｜01 ～といいですね — others, polite",
        topic: "文法：～といい｜01 ～といいですね — others, polite",
        language: "ja",
        sections: [
          {
            id: "sec-1",
            type: "brief_intro",
            steps: []
          },
          {
            id: "sec-2",
            type: "progressive_sentences",
            steps: []
          },
          {
            id: "sec-3",
            type: "brief_outro",
            steps: []
          }
        ]
      }
    },
    validationMeta: {
      requestedTopic: "文法：～といい｜01 ～といいですね — others, polite",
      calculatedEstimatedDurationSec: 300,
      durationReview: {
        actualAudioDurationSec: 1,
        actualBand: "valid"
      },
      errorCodes: [],
      warningCodes: []
    }
  });

  const saved = await store.saveLessonPackage(pkg);
  const indexContent = JSON.parse(fs.readFileSync(path.join(tempDir, "index.json"), "utf8"));
  const entry = indexContent.lessons.find((lesson) => lesson.lessonId === saved.lessonId);

  assert.equal(entry.displayName, "文法：～といい｜01 ～といいですね — others, polite");
});

test("library store: list normalizes stale duplicated displayName entries", async () => {
  const tempDir = makeTempDir("lib-store-");
  const lessonId = "11111111-1111-4111-8111-111111111111";
  fs.mkdirSync(path.join(tempDir, lessonId), { recursive: true });
  fs.writeFileSync(path.join(tempDir, "index.json"), JSON.stringify({
    version: 1,
    lastUpdatedAt: new Date().toISOString(),
    lessons: [
      {
        lessonId,
        generationRequestId: "req-dup",
        formatVersion: "episode_v1",
        episodeType: "podcast_drill",
        title: "Form Transformation: polite -> casual (丁寧形 -> 普通形)",
        topic: "Form Transformation: polite -> casual (丁寧形 -> 普通形)",
        estimatedDurationSec: 0,
        actualAudioDurationSec: 10,
        actualBand: null,
        canonicalEpisodeType: "transformation_drill",
        requestedTopic: "Textbook exercise",
        storageKind: "episode_real_package",
        displayName: "Form Transformation: polite -> casual (丁寧形 -> 普通形) - Form Transformation: polite -> casual (丁寧形 -> 普通形)",
        createdAt: "2026-06-18T10:32:25.148Z",
        savedAt: "2026-06-18T10:32:25.148Z",
        isFavorite: false,
        episodeStats: {
          type: "playback_ready",
          estimatedDurationSec: null,
          actualAudioDurationSec: 10,
          actualBand: null,
          approxSizeBytes: 100,
          transcriptSizeBytes: 50,
          generationMode: "real",
          speechMode: "real",
          playCount: 0
        },
        deletedAt: null
      }
    ]
  }, null, 2), "utf8");

  const store = createLibraryStore({ libraryRoot: tempDir });
  const list = await store.listLessons();

  assert.equal(list.length, 1);
  assert.equal(list[0].displayName, "Form Transformation: polite -> casual (丁寧形 -> 普通形)");

  const indexContent = JSON.parse(fs.readFileSync(path.join(tempDir, "index.json"), "utf8"));
  assert.equal(indexContent.lessons[0].displayName, "Form Transformation: polite -> casual (丁寧形 -> 普通形)");
});

test("library store: temporary old-format index keeps title favorite and play metadata", async () => {
  const tempDir = makeTempDir("lib-store-old-format-");
  const lessonId = "22222222-2222-4222-8222-222222222222";
  fs.mkdirSync(path.join(tempDir, lessonId), { recursive: true });
  fs.writeFileSync(path.join(tempDir, "index.json"), JSON.stringify({
    version: 1,
    lastUpdatedAt: "2026-11-26T21:00:00.000Z",
    lessons: [{
      lessonId,
      generationRequestId: "req-old-format",
      formatVersion: "episode_v1",
      episodeType: "podcast_drill",
      title: "Старое название занятия",
      topic: "travel",
      estimatedDurationSec: 300,
      actualAudioDurationSec: 12,
      storageKind: "episode_real_package",
      isFavorite: true,
      episodeStats: {
        type: "playback_ready",
        estimatedDurationSec: 300,
        actualAudioDurationSec: 12,
        playCount: 3
      },
      createdAt: "2026-11-26T20:00:00.000Z",
      savedAt: "2026-11-26T21:00:00.000Z"
    }]
  }, null, 2), "utf8");

  const store = createLibraryStore({ libraryRoot: tempDir });
  const [entry] = await store.listLessons();

  assert.equal(entry.title, "Старое название занятия");
  assert.equal(entry.displayName, "Старое название занятия - travel");
  assert.equal(entry.topic, "travel");
  assert.equal(entry.isFavorite, true);
  assert.equal(entry.episodeStats.estimatedDurationSec, 300);
  assert.equal(entry.episodeStats.actualAudioDurationSec, 12);
  assert.equal(entry.episodeStats.playCount, 3);
});

test("library store: read returns complete episode preview data", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const pkg = buildEpisodePreviewPackage();

  const saveResult = await store.saveLessonPackage(pkg);
  const readResult = await store.readLesson(saveResult.lessonId);

  assert.equal(readResult.lessonId, saveResult.lessonId);
  assert.equal(readResult.formatVersion, "episode_v1");
  assert.equal(readResult.episodeType, "podcast_drill");
  assert.equal(readResult.storageKind, "episode_scaffold_preview");
  assert.ok(readResult.generationResult);
  assert.ok(readResult.generationResult.episode);
});

test("library store: delete removes lesson and list no longer includes it", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const pkg = buildEpisodePreviewPackage();
  const result = await store.saveLessonPackage(pkg);
  const lessonId = result.lessonId;

  const listBefore = await store.listLessons();
  assert.equal(listBefore.length, 1);

  await store.deleteLesson(lessonId);

  const listAfter = await store.listLessons();
  assert.equal(listAfter.length, 0);

  // Verify folder is deleted
  const lessonDir = path.join(tempDir, lessonId);
  assert.equal(fs.existsSync(lessonDir), false);
});

test("library store: rejects path traversal in lesson id", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const invalidIds = [
    "../../../etc/passwd",
    "..\\..\\windows\\system32",
    "abc/../../etc",
    ""
  ];

  for (const invalidId of invalidIds) {
    try {
      await store.readLesson(invalidId);
      assert.fail(`Should have rejected lessonId: ${invalidId}`);
    } catch (error) {
      assert.ok(error.code === LIBRARY_ERROR_CODES.INVALID_LESSON_ID || error.code === LIBRARY_ERROR_CODES.PATH_TRAVERSAL_DETECTED);
    }
  }
});

test("library store: rejects invalid package input", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  // Missing storageKind is invalid
  const invalidTests = [
    { input: null, desc: "null input" },
    { input: {}, desc: "missing storageKind" },
    { input: { storageKind: "", formatVersion: "episode_v1", episodeType: "podcast_drill" }, desc: "empty storageKind" },
    { input: buildEpisodePreviewPackage({ formatVersion: null }), desc: "missing formatVersion" },
    { input: buildEpisodePreviewPackage({ episodeType: null }), desc: "missing episodeType" },
    { input: buildEpisodePreviewPackage({ generationResult: null }), desc: "missing generationResult" },
    { input: buildEpisodePreviewPackage({ formatVersion: "episode_v2" }), desc: "wrong formatVersion" },
    { input: buildEpisodePreviewPackage({ episodeType: "legacy" }), desc: "wrong episodeType" }
  ];

  for (const test of invalidTests) {
    try {
      await store.saveLessonPackage(test.input);
      assert.fail(`Should have rejected: ${test.desc}`);
    } catch (error) {
      assert.ok(error.code === LIBRARY_ERROR_CODES.INVALID_INPUT, `${test.desc} should fail with INVALID_INPUT, got ${error.code}`);
    }
  }
});

test("library store: does not mutate input package", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const pkg = buildEpisodePreviewPackage();
  const generationResultBefore = JSON.stringify(pkg.generationResult);
  const settingsBefore = JSON.stringify(pkg.settings);

  await store.saveLessonPackage(pkg);

  assert.equal(JSON.stringify(pkg.generationResult), generationResultBefore);
  assert.equal(JSON.stringify(pkg.settings), settingsBefore);
});

test("library store: collision detection preserves existing lesson folder", async () => {
  const tempDir = makeTempDir("lib-store-");
  
  // Create a store with a fixed lessonId so we can cause collision
  const fixedLessonId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const store = createLibraryStore({
    libraryRoot: tempDir,
    generateId: () => fixedLessonId
  });

  const pkg = buildEpisodePreviewPackage();
  
  // First save succeeds
  const result1 = await store.saveLessonPackage(pkg);
  assert.equal(result1.lessonId, fixedLessonId);

  // Verify folder exists
  const lessonDir = path.join(tempDir, fixedLessonId);
  assert.ok(fs.existsSync(lessonDir));

  // Second save with same ID should fail (collision)
  try {
    await store.saveLessonPackage(pkg);
    assert.fail("Should have thrown collision error");
  } catch (error) {
    assert.equal(error.code, LIBRARY_ERROR_CODES.LESSON_SAVE_FAILED);
    assert.ok(error.message.includes("already exists"));
  }

  // Verify index still has only one entry
  const indexContent = JSON.parse(fs.readFileSync(path.join(tempDir, "index.json"), "utf8"));
  assert.equal(indexContent.lessons.length, 1);

  // Verify original lesson folder is intact
  assert.ok(fs.existsSync(lessonDir));
  assert.ok(fs.existsSync(path.join(lessonDir, "generation-result.json")));

  // Verify temp folders are cleaned up (no .tmp- folders remain)
  const files = fs.readdirSync(tempDir);
  for (const file of files) {
    assert.ok(!file.startsWith(".tmp-"), `Temp folder not cleaned: ${file}`);
  }
});

test("library store: partial write cleanup removes temp folder and no final folder", async () => {
  const tempDir = makeTempDir("lib-store-");
  const fixedLessonId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
  
  // Store with test hook that injects failure after tempDir creation
  // This simulates a failure during file write operations
  const store = createLibraryStore({
    libraryRoot: tempDir,
    generateId: () => fixedLessonId,
    onTempDirCreated: async (tempDir, lessonDir) => {
      // Inject failure immediately after temp dir is created
      // This happens after mkdir but before any file writes
      throw new Error("Injected write failure for testing");
    }
  });

  const pkg = buildEpisodePreviewPackage();

  // Attempt save should fail
  try {
    await store.saveLessonPackage(pkg);
    assert.fail("Should have thrown injected error");
  } catch (error) {
    assert.equal(error.code, LIBRARY_ERROR_CODES.LESSON_SAVE_FAILED);
  }

  // Verify no index entry was added
  const indexPath = path.join(tempDir, "index.json");
  let indexContent = {};
  if (fs.existsSync(indexPath)) {
    indexContent = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  }
  assert.equal((indexContent.lessons || []).length, 0, "No index entry should be added on failure");

  // Verify no final lesson folder was created
  const lessonDir = path.join(tempDir, fixedLessonId);
  assert.ok(!fs.existsSync(lessonDir), `Final lesson folder should not exist, but found: ${lessonDir}`);

  // Verify no temp folders remain (cleanup happened)
  const files = fs.readdirSync(tempDir);
  for (const file of files) {
    assert.ok(!file.startsWith(".tmp-"), `Temp folder should be cleaned up but found: ${file}`);
  }
});

test("library store: rename failure cleanup removes temp folder only", async () => {
  const tempDir = makeTempDir("lib-store-");
  const fixedLessonId = "cccccccc-cccc-cccc-cccc-cccccccccccc";
  
  // Store with test hook that injects failure before rename
  const store = createLibraryStore({
    libraryRoot: tempDir,
    generateId: () => fixedLessonId,
    onBeforeRename: async (tempDir, lessonDir) => {
      // Inject failure right before rename operation
      throw new Error("Injected rename-stage failure for testing");
    }
  });

  const pkg = buildEpisodePreviewPackage();

  // Attempt save should fail
  try {
    await store.saveLessonPackage(pkg);
    assert.fail("Should have thrown injected error");
  } catch (error) {
    assert.equal(error.code, LIBRARY_ERROR_CODES.LESSON_SAVE_FAILED);
  }

  // Verify no index entry was added
  const indexPath = path.join(tempDir, "index.json");
  let indexContent = {};
  if (fs.existsSync(indexPath)) {
    indexContent = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  }
  assert.equal((indexContent.lessons || []).length, 0, "No index entry should be added on rename failure");

  // Verify no final lesson folder was created
  const lessonDir = path.join(tempDir, fixedLessonId);
  assert.ok(!fs.existsSync(lessonDir), `Final lesson folder should not exist after rename failure, but found: ${lessonDir}`);

  // Verify no temp folders remain (cleanup happened)
  const files = fs.readdirSync(tempDir);
  for (const file of files) {
    assert.ok(!file.startsWith(".tmp-"), `Temp folder should be cleaned up after rename failure but found: ${file}`);
  }
});

test("library store: diagnostics do not include secrets", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const pkg = buildEpisodePreviewPackage({
    diagnostics: {
      generationMode: "real",
      speechMode: "azure",
      provider: "azure_speech_rest",
      playbackInstanceCount: 12,
      uniqueSynthesisRequestCount: 8,
      mp3DurationMs: 60000,
      syncDurationMs: 60000,
      durationDeltaMs: 0,
      // These secret fields should be filtered out
      azureSubscriptionKey: "super-secret-key-12345",
      azureRegion: "eastus",
      apiKey: "another-secret",
      endpoint: "https://hidden.openai.com/v1",
      deploymentId: "gpt-4-test",
      credentials: "classified",
      token: "bearer-secret-token"
    }
  });

  const result = await store.saveLessonPackage(pkg);
  const read = await store.readLesson(result.lessonId);

  // Verify allowed fields are present
  assert.equal(read.diagnostics.generationMode, "real");
  assert.equal(read.diagnostics.speechMode, "azure");
  assert.equal(read.diagnostics.provider, "azure_speech_rest");
  assert.equal(read.diagnostics.playbackInstanceCount, 12);
  assert.equal(read.diagnostics.uniqueSynthesisRequestCount, 8);
  assert.equal(read.diagnostics.mp3DurationMs, 60000);
  assert.equal(read.diagnostics.syncDurationMs, 60000);
  assert.equal(read.diagnostics.durationDeltaMs, 0);

  // Verify secret fields are NOT in saved diagnostics
  assert.ok(!read.diagnostics.azureSubscriptionKey);
  assert.ok(!read.diagnostics.azureRegion);
  assert.ok(!read.diagnostics.apiKey);
  assert.ok(!read.diagnostics.endpoint);
  assert.ok(!read.diagnostics.deploymentId);
  assert.ok(!read.diagnostics.credentials);
  assert.ok(!read.diagnostics.token);

  // Verify exactly 8 fields are present (the allowed ones)
  const keys = Object.keys(read.diagnostics);
  assert.equal(keys.length, 8, `Expected 8 fields, got ${keys.length}: ${keys.join(", ")}`);
});

test("library store: list handles missing index gracefully", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  // No saves yet, index doesn't exist
  const list = await store.listLessons();
  assert.equal(list.length, 0);
});

test("library store: read nonexistent lesson returns clear error", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  try {
    await store.readLesson("00000000-0000-0000-0000-000000000099");
    assert.fail("Should have thrown");
  } catch (error) {
    assert.equal(error.code, LIBRARY_ERROR_CODES.LESSON_NOT_FOUND);
  }
});

test("library store: delete nonexistent lesson returns error", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  try {
    await store.deleteLesson("00000000-0000-0000-0000-000000000099");
    assert.fail("Should have thrown");
  } catch (error) {
    assert.ok(error.code === LIBRARY_ERROR_CODES.LESSON_NOT_FOUND || error.code === LIBRARY_ERROR_CODES.LESSON_DELETE_FAILED);
  }
});

test("library store: rejects invalid generated ID", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({
    libraryRoot: tempDir,
    generateId: () => "not-a-uuid"  // Invalid format
  });

  const pkg = buildEpisodePreviewPackage();

  try {
    await store.saveLessonPackage(pkg);
    assert.fail("Should have thrown on invalid generated ID");
  } catch (error) {
    assert.equal(error.code, LIBRARY_ERROR_CODES.INVALID_LESSON_ID);
  }
});

test("library store: sanitizeDiagnostics filters secrets", () => {
  const input = {
    generationMode: "real",
    speechMode: "azure",
    provider: "azure_speech_rest",
    playbackInstanceCount: 12,
    uniqueSynthesisRequestCount: 8,
    mp3DurationMs: 60000,
    syncDurationMs: 60000,
    durationDeltaMs: 0,
    // These should be filtered out
    apiKey: "secret",
    azureSubscriptionKey: "secret",
    endpoint: "https://secret.com",
    region: "eastus",
    deploymentId: "gpt-4",
    credentials: "secret",
    token: "secret",
    organization: "secret"
  };

  const sanitized = sanitizeDiagnostics(input);

  // Verify allowed fields are present
  assert.equal(Object.keys(sanitized).length, 8);
  assert.equal(sanitized.generationMode, "real");
  assert.equal(sanitized.speechMode, "azure");
  assert.equal(sanitized.provider, "azure_speech_rest");
  assert.equal(sanitized.playbackInstanceCount, 12);
  assert.equal(sanitized.uniqueSynthesisRequestCount, 8);
  assert.equal(sanitized.mp3DurationMs, 60000);
  assert.equal(sanitized.syncDurationMs, 60000);
  assert.equal(sanitized.durationDeltaMs, 0);

  // Verify secrets are filtered out
  assert.ok(!sanitized.apiKey);
  assert.ok(!sanitized.azureSubscriptionKey);
  assert.ok(!sanitized.endpoint);
  assert.ok(!sanitized.region);
  assert.ok(!sanitized.deploymentId);
  assert.ok(!sanitized.credentials);
  assert.ok(!sanitized.token);
  assert.ok(!sanitized.organization);
});

test("library store: saved metadata includes requestId for traceability", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const pkg = buildEpisodePreviewPackage({ requestId: "req-trace-123" });
  const result = await store.saveLessonPackage(pkg);

  const metadataPath = path.join(tempDir, result.lessonId, "metadata.json");
  const metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8"));

  assert.equal(metadata.generationRequestId, "req-trace-123");
  assert.equal(metadata.lessonId, result.lessonId);
  assert.equal(metadata.formatVersion, "episode_v1");
  assert.equal(metadata.episodeType, "podcast_drill");
});

test("library store: episode preview save writes transcript-only package and indexed metadata", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const pkg = buildEpisodePreviewPackage();
  const result = await store.saveLessonPackage(pkg);
  const lessonDir = path.join(tempDir, result.lessonId);

  assert.ok(fs.existsSync(path.join(lessonDir, "generation-result.json")));
  assert.ok(!fs.existsSync(path.join(lessonDir, "lesson.json")));
  assert.ok(!fs.existsSync(path.join(lessonDir, "sync.json")));
  assert.ok(!fs.existsSync(path.join(lessonDir, "script.txt")));
  assert.ok(!fs.existsSync(path.join(lessonDir, "audio.mp3")));

  const metadata = JSON.parse(fs.readFileSync(path.join(lessonDir, "metadata.json"), "utf8"));
  assert.equal(metadata.storageKind, "episode_scaffold_preview");
  assert.equal(metadata.formatVersion, "episode_v1");
  assert.equal(metadata.episodeType, "podcast_drill");

  const index = JSON.parse(fs.readFileSync(path.join(tempDir, "index.json"), "utf8"));
  assert.equal(index.lessons.length, 1);
  assert.equal(index.lessons[0].storageKind, "episode_scaffold_preview");
  assert.equal(index.lessons[0].formatVersion, "episode_v1");
  assert.equal(index.lessons[0].episodeType, "podcast_drill");
  assert.equal(index.lessons[0].title, "Podcast Drill: Travel");
  assert.equal(index.lessons[0].topic, "travel");
});

test("library store: episode preview read returns generationResult without legacy artifact fields", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const pkg = buildEpisodePreviewPackage();
  const result = await store.saveLessonPackage(pkg);
  const readResult = await store.readLesson(result.lessonId);

  assert.equal(readResult.storageKind, "episode_scaffold_preview");
  assert.equal(readResult.formatVersion, "episode_v1");
  assert.equal(readResult.episodeType, "podcast_drill");
  assert.ok(readResult.generationResult);
  assert.equal(readResult.generationResult.episode.title, "Podcast Drill: Travel");

  assert.equal(readResult.lesson, undefined);
  assert.equal(readResult.sync, undefined);
  assert.equal(readResult.scriptText, undefined);
  assert.equal(readResult.audioBuffer, undefined);
  assert.equal(readResult.audioByteLength, undefined);
});

test("library store: episode preview entries are listable and deletable", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const saved = await store.saveLessonPackage(buildEpisodePreviewPackage());
  const listBeforeDelete = await store.listLessons();
  assert.equal(listBeforeDelete.length, 1);
  assert.equal(listBeforeDelete[0].lessonId, saved.lessonId);
  assert.equal(listBeforeDelete[0].storageKind, "episode_scaffold_preview");

  await store.deleteLesson(saved.lessonId);
  const listAfterDelete = await store.listLessons();
  assert.equal(listAfterDelete.length, 0);
});

test("library store: malformed episode preview package is rejected", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const badPackages = [
    buildEpisodePreviewPackage({ generationResult: null }),
    buildEpisodePreviewPackage({ generationResult: { episode: {} } }),
    buildEpisodePreviewPackage({ formatVersion: "episode_v2" }),
    buildEpisodePreviewPackage({ episodeType: "shadowing" }),
    buildEpisodePreviewPackage({ audioBuffer: Buffer.from([1, 2, 3]) }),
    buildEpisodePreviewPackage({ scriptText: "should not exist" }),
    buildEpisodePreviewPackage({ sync: { instances: [] } })
  ];

  for (const badPackage of badPackages) {
    await assert.rejects(
      () => store.saveLessonPackage(badPackage),
      (error) => error && error.code === LIBRARY_ERROR_CODES.INVALID_INPUT
    );
  }
});

test("library store: episode preview rejects wrong canonical format", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const wrongFormat = buildEpisodePreviewPackage();
  wrongFormat.generationResult.episode.format = "shadowing_marathon";
  await assert.rejects(
    () => store.saveLessonPackage(wrongFormat),
    (error) => error && error.code === LIBRARY_ERROR_CODES.INVALID_INPUT && error.message.includes("format must be 'podcast_drill'")
  );
});

test("library store: episode preview rejects wrong canonical episode_type", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const wrongType = buildEpisodePreviewPackage();
  wrongType.generationResult.episode.episode_type = "podcast_drill";
  await assert.rejects(
    () => store.saveLessonPackage(wrongType),
    (error) => error
      && error.code === LIBRARY_ERROR_CODES.INVALID_INPUT
      && error.message.includes("episode_type must be 'dialogue_practice', 'shadowing_marathon', 'progressive_grammar_drill', 'transformation_drill', 'textbook_exercise_drill', 'vocabulary_drill', 'guided_grammar_lesson', or 'active_production_drill'")
  );
});

test("library store: episode real rejects wrong canonical format", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const wrongFormat = buildEpisodeRealPackage();
  wrongFormat.generationResult.episode.format = "shadowing_marathon";
  await assert.rejects(
    () => store.saveLessonPackage(wrongFormat),
    (error) => error && error.code === LIBRARY_ERROR_CODES.INVALID_INPUT && error.message.includes("format must be 'podcast_drill'")
  );
});

test("library store: episode real rejects wrong canonical episode_type", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const wrongType = buildEpisodeRealPackage();
  wrongType.generationResult.episode.episode_type = "podcast_drill";
  await assert.rejects(
    () => store.saveLessonPackage(wrongType),
    (error) => error
      && error.code === LIBRARY_ERROR_CODES.INVALID_INPUT
      && error.message.includes("episode_type must be 'dialogue_practice', 'shadowing_marathon', 'progressive_grammar_drill', 'transformation_drill', 'textbook_exercise_drill', 'vocabulary_drill', 'guided_grammar_lesson', or 'active_production_drill'")
  );
});

test("library store: episode real save persists media and read returns playback-ready payload", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const saved = await store.saveLessonPackage(buildEpisodeRealPackage());
  const lessonDir = path.join(tempDir, saved.lessonId);
  assert.ok(fs.existsSync(path.join(lessonDir, "generation-result.json")));
  assert.ok(fs.existsSync(path.join(lessonDir, "sync.json")));
  assert.ok(fs.existsSync(path.join(lessonDir, "script.txt")));
  assert.ok(fs.existsSync(path.join(lessonDir, "audio.mp3")));

  const index = JSON.parse(fs.readFileSync(path.join(tempDir, "index.json"), "utf8"));
  assert.equal(index.lessons.length, 1);
  assert.equal(index.lessons[0].storageKind, "episode_real_package");
  assert.equal(index.lessons[0].formatVersion, "episode_v1");
  assert.equal(index.lessons[0].episodeType, "podcast_drill");

  const readResult = await store.readLesson(saved.lessonId);
  assert.equal(readResult.storageKind, "episode_real_package");
  assert.equal(readResult.formatVersion, "episode_v1");
  assert.equal(readResult.episodeType, "podcast_drill");
  assert.ok(readResult.generationResult);
  assert.ok(readResult.sync);
  assert.equal(readResult.sync.instances[0].requestedPauseAfterMs, 300);
  assert.equal(readResult.sync.instances[0].actualPauseAfterMs, 300);
  assert.ok(readResult.scriptText.includes("speaker_female_ja"));
  assert.ok(readResult.scriptText.includes("旅行"));
  assert.ok(Buffer.isBuffer(readResult.audioBuffer));
  assert.equal(readResult.audioByteLength, 4);
  assert.equal(readResult.lesson, undefined);
});

test("library store: episode real derives actualAudioDurationSec from sync endMs when validation duration is missing", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const pkg = buildEpisodeRealPackage({
    diagnostics: {
      generationMode: "real",
      speechMode: "mock",
      provider: "mock",
      playbackInstanceCount: 2,
      uniqueSynthesisRequestCount: 2,
      mp3DurationMs: 0,
      syncDurationMs: 2400,
      durationDeltaMs: 0
    },
    sync: {
      sampleRate: 24000,
      durationMs: 2400,
      instances: [
        {
          sourceStepId: "step-1",
          startMs: 0,
          speechEndMs: 900,
          endMs: 1200,
          requestedPauseAfterMs: 300,
          actualPauseAfterMs: 300
        },
        {
          sourceStepId: "step-2",
          startMs: 1200,
          speechEndMs: 2000,
          endMs: 2400,
          requestedPauseAfterMs: 400,
          actualPauseAfterMs: 400
        }
      ]
    },
    validationMeta: {
      requestedTopic: "travel",
      calculatedEstimatedDurationSec: 300,
      durationReview: {
        actualAudioDurationSec: null,
        actualBand: "valid"
      },
      errorCodes: [],
      warningCodes: []
    }
  });

  const saved = await store.saveLessonPackage(pkg);
  const index = JSON.parse(fs.readFileSync(path.join(tempDir, "index.json"), "utf8"));
  assert.equal(index.lessons.length, 1);
  assert.equal(index.lessons[0].actualAudioDurationSec, 2.4);
  assert.equal(index.lessons[0].episodeStats.actualAudioDurationSec, 2.4);

  const readResult = await store.readLesson(saved.lessonId);
  assert.equal(readResult.metadata.lessonId, saved.lessonId);
});

test("library store: progressive drill save/reload preserves speaker and pause data", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const progressive = buildEpisodePreviewPackage();
  progressive.generationResult.episode.episode_type = "progressive_grammar_drill";
  progressive.generationResult.episode.sections = [
    {
      id: "sec-1",
      type: "brief_intro",
      steps: [
        {
          id: "bi-step-1-en",
          role: "narrator_en",
          text: "Today we will practise listing multiple actions naturally.",
          repeatCount: 1,
          interaction: "listen",
          pauseAfterMs: 0
        },
        {
          id: "bi-step-1-ja",
          role: "speaker_female_ja",
          text: "今日は〜たり〜たりするを使って練習します。",
          repeatCount: 1,
          interaction: "listen",
          pauseAfterMs: 0
        }
      ]
    },
    {
      id: "sec-2",
      type: "progressive_sentences",
      steps: [
        {
          id: "ps-step-1-en",
          role: "narrator_en",
          text: "I do two actions on weekends.",
          repeatCount: 1,
          interaction: "listen",
          pauseAfterMs: 0
        },
        {
          id: "ps-step-1-ja-clear",
          role: "speaker_male_ja",
          text: "週末は映画を見たり、本を読んだりします。",
          repeatCount: 1,
          interaction: "repeat",
          pauseAfterMs: 3400
        },
        {
          id: "ps-step-1-ja-natural",
          role: "speaker_male_ja",
          text: "週末は映画を見たり、本を読んだりします。",
          repeatCount: 1,
          interaction: "shadow",
          pauseAfterMs: 3000
        }
      ]
    },
    {
      id: "sec-3",
      type: "brief_outro",
      steps: [
        {
          id: "bo-step-1-en",
          role: "narrator_en",
          text: "Great work. You practised this target in progressively longer sentences.",
          repeatCount: 1,
          interaction: "listen",
          pauseAfterMs: 0
        },
        {
          id: "bo-step-1-ja",
          role: "speaker_male_ja",
          text: "短い文から長い文まで練習できました。",
          repeatCount: 1,
          interaction: "listen",
          pauseAfterMs: 0
        }
      ]
    }
  ];

  const saved = await store.saveLessonPackage(progressive);
  const readResult = await store.readLesson(saved.lessonId);

  const sentenceStep = readResult.generationResult.episode.sections[1].steps[1];
  const sentenceNaturalStep = readResult.generationResult.episode.sections[1].steps[2];
  assert.equal(readResult.generationResult.episode.episode_type, "progressive_grammar_drill");
  assert.equal(sentenceStep.role, "speaker_male_ja");
  assert.equal(sentenceStep.repeatCount, 1);
  assert.equal(sentenceStep.pauseAfterMs, 3400);
  assert.equal(sentenceStep.text, "週末は映画を見たり、本を読んだりします。");
  assert.equal(sentenceNaturalStep.interaction, "shadow");
  assert.equal(sentenceNaturalStep.text, sentenceStep.text);
});

test("library store: saved episode preserves duration budget, measured budget and duration review", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const pkg = buildEpisodeRealPackage({
    diagnostics: {
      generationMode: "real",
      speechMode: "mock",
      provider: "mock",
      playbackInstanceCount: 1,
      uniqueSynthesisRequestCount: 1,
      mp3DurationMs: 1200,
      syncDurationMs: 1200,
      durationDeltaMs: 0,
      durationBudget: {
        schemaVersion: "duration_budget_v1",
        basis: "estimated",
        status: "applied",
        targetDurationSec: 300,
        estimatedAfterSec: 292
      },
      measuredDurationBudget: {
        schemaVersion: "duration_budget_v1",
        basis: "measured_synthesis",
        status: "applied",
        targetDurationSec: 300,
        projectedAfterSec: 301,
        replanApplied: true,
        missingMeasurementCount: 0
      },
      durationReview: {
        targetDurationSec: 300,
        estimatedDurationSec: 292,
        actualAudioDurationSec: 301,
        actualBand: "valid",
        calibrationApplied: true,
        calibrationStatus: "applied"
      }
    },
    validationMeta: {
      requestedTopic: "travel",
      calculatedEstimatedDurationSec: 300,
      durationReview: {
        targetDurationSec: 300,
        targetMinSec: 270,
        targetMaxSec: 330,
        estimatedDurationSec: 292,
        actualAudioDurationSec: 301,
        actualBand: "valid",
        estimateToActualDeltaSec: 9,
        calibrationApplied: true,
        calibrationStatus: "applied"
      },
      errorCodes: [],
      warningCodes: []
    }
  });

  const saved = await store.saveLessonPackage(pkg);
  const read = await store.readLesson(saved.lessonId);

  // Estimated and measured budgets survive the diagnostics whitelist.
  assert.ok(read.diagnostics.durationBudget, "durationBudget preserved");
  assert.equal(read.diagnostics.durationBudget.basis, "estimated");
  assert.ok(read.diagnostics.measuredDurationBudget, "measuredDurationBudget preserved");
  assert.equal(read.diagnostics.measuredDurationBudget.basis, "measured_synthesis");
  assert.equal(read.diagnostics.measuredDurationBudget.replanApplied, true);
  assert.ok(read.diagnostics.durationReview, "durationReview preserved in diagnostics");
  assert.equal(read.diagnostics.durationReview.calibrationStatus, "applied");

  // The duration review used by the UI survives in validation meta.
  assert.equal(read.validationMeta.durationReview.calibrationApplied, true);
  assert.equal(read.validationMeta.durationReview.calibrationStatus, "applied");
  assert.equal(read.validationMeta.durationReview.estimateToActualDeltaSec, 9);
});

test("library store: older saved episodes without duration diagnostics normalize safely", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  // A pre-Stage-B2 package: diagnostics and validationMeta carry no duration
  // budget / measured budget / calibration fields.
  const pkg = buildEpisodeRealPackage();

  const saved = await store.saveLessonPackage(pkg);
  const read = await store.readLesson(saved.lessonId);

  // Loads without error and simply lacks the new fields.
  assert.equal(read.diagnostics.durationBudget, undefined);
  assert.equal(read.diagnostics.measuredDurationBudget, undefined);
  assert.equal(read.diagnostics.durationReview, undefined);
  assert.equal(read.validationMeta.durationReview.calibrationApplied, undefined);
  assert.equal(read.validationMeta.durationReview.actualBand, "valid");
});

test("library store: duration diagnostics carry no secrets when whitelisted", async () => {
  const tempDir = makeTempDir("lib-store-");
  const store = createLibraryStore({ libraryRoot: tempDir });

  const pkg = buildEpisodeRealPackage({
    diagnostics: {
      generationMode: "real",
      speechMode: "azure",
      provider: "azure_speech_rest",
      playbackInstanceCount: 1,
      uniqueSynthesisRequestCount: 1,
      mp3DurationMs: 1200,
      syncDurationMs: 1200,
      durationDeltaMs: 0,
      durationBudget: { schemaVersion: "duration_budget_v1", basis: "estimated", status: "applied" },
      measuredDurationBudget: { schemaVersion: "duration_budget_v1", basis: "measured_synthesis", status: "applied" },
      durationReview: { calibrationStatus: "applied", calibrationApplied: true },
      // Secrets must still be filtered even alongside whitelisted duration fields.
      azureSubscriptionKey: "super-secret-key",
      apiKey: "another-secret",
      endpoint: "https://hidden.openai.com/v1",
      token: "bearer-secret"
    }
  });

  const saved = await store.saveLessonPackage(pkg);
  const read = await store.readLesson(saved.lessonId);

  assert.ok(read.diagnostics.durationBudget, "whitelisted duration budget preserved");
  assert.ok(read.diagnostics.measuredDurationBudget, "whitelisted measured budget preserved");
  assert.ok(read.diagnostics.durationReview, "whitelisted duration review preserved");
  assert.equal(read.diagnostics.azureSubscriptionKey, undefined, "subscription key filtered");
  assert.equal(read.diagnostics.apiKey, undefined, "api key filtered");
  assert.equal(read.diagnostics.endpoint, undefined, "endpoint filtered");
  assert.equal(read.diagnostics.token, undefined, "token filtered");
});
