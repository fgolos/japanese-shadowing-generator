const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  createLibraryStore,
  LIBRARY_ERROR_CODES,
  SOURCE_INPUTS_SCHEMA_VERSION
} = require("../../server/generation/libraryStore");

// Saved source inputs: the optional, versioned part of an episode package that
// keeps the request an episode was generated from. Every "reopen" below uses a
// NEW store instance over the same folder, which is what a server restart does.

const createdLibraryRoots = [];

function makeLibraryRoot() {
  const libraryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "library-source-inputs-"));
  createdLibraryRoots.push(libraryRoot);
  return libraryRoot;
}

test.after(() => {
  for (const libraryRoot of createdLibraryRoots) {
    fs.rmSync(libraryRoot, { recursive: true, force: true });
  }
});

function imageOf(mimeType, bytes) {
  const buffer = Buffer.from(bytes);
  return {
    image: { mimeType, dataUrl: `data:${mimeType};base64,${buffer.toString("base64")}` },
    buffer
  };
}

const PNG = imageOf("image/png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = imageOf("image/jpeg", [0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6, 5]);
const WEBP = imageOf("image/webp", [0x52, 0x49, 0x46, 0x46, 4, 4, 4, 4, 0x57, 0x45, 0x42, 0x50]);

const SOURCE_TEXT = "Practice ～といい for expressing hopes.\n買い物\n値段\nSOURCE-TEXT-MARKER";

function episode() {
  return {
    format: "podcast_drill",
    episode_type: "progressive_grammar_drill",
    title: "Generated title",
    topic: "generated topic",
    language: "ja",
    sections: [
      {
        id: "sec-1",
        type: "setup",
        steps: [{ id: "step-1", role: "narrator_en", text: "Listen and repeat.", repeatCount: 1, pauseAfterMs: 0 }]
      }
    ]
  };
}

function previewPackage(overrides) {
  return {
    storageKind: "episode_scaffold_preview",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: { kind: "episode_v1_scaffolding", formatVersion: "episode_v1", episode: episode() },
    settings: { targetDurationSec: 300 },
    diagnostics: { generationMode: "mock" },
    // The planner resolved Auto to a concrete format; that must not replace the
    // requested format in the saved source inputs.
    validationMeta: {
      requestedPracticeFormat: "auto",
      selectedPracticeFormat: "progressive_sentence_drill",
      errorCodes: []
    },
    requestId: "req-source-inputs",
    ...overrides
  };
}

function realPackage(overrides) {
  return previewPackage({
    storageKind: "episode_real_package",
    generationResult: { kind: "episode_v1_podcast_drill_real", formatVersion: "episode_v1", episode: episode() },
    sync: {
      sampleRate: 24000,
      durationMs: 1000,
      instances: [{ sourceStepId: "step-1", startMs: 0, speechEndMs: 900, endMs: 1000 }]
    },
    scriptText: "narrator_en: Listen and repeat.",
    audioBuffer: Buffer.from([1, 2, 3, 4]),
    diagnostics: { generationMode: "mock", speechMode: "mock" },
    ...overrides
  });
}

function sourceInputs(overrides) {
  return {
    input: { text: SOURCE_TEXT, images: [] },
    practiceFormat: "auto",
    practiceLength: "normal",
    ...overrides
  };
}

const ROUND_TRIP_CASES = [
  {
    name: "text-only",
    buildPackage: previewPackage,
    source: sourceInputs({ practiceLength: "short" }),
    imageBuffers: []
  },
  {
    name: "image-only",
    buildPackage: realPackage,
    source: sourceInputs({ input: { text: "", images: [PNG.image] }, practiceLength: "long" }),
    imageBuffers: [PNG.buffer]
  },
  {
    name: "combined text and ordered images",
    buildPackage: realPackage,
    source: sourceInputs({
      input: { text: SOURCE_TEXT, images: [JPEG.image, PNG.image, WEBP.image] },
      practiceFormat: "vocabulary_drill",
      practiceLength: "normal"
    }),
    imageBuffers: [JPEG.buffer, PNG.buffer, WEBP.buffer]
  }
];

for (const roundTripCase of ROUND_TRIP_CASES) {
  test(`${roundTripCase.name} source inputs survive a restart unchanged`, async () => {
    const libraryRoot = makeLibraryRoot();
    const saved = await createLibraryStore({ libraryRoot }).saveLessonPackage(
      roundTripCase.buildPackage({ sourceInputs: roundTripCase.source })
    );
    assert.equal(saved.hasSourceInputs, true);

    const reopened = createLibraryStore({ libraryRoot });
    const restored = await reopened.readLessonSourceInputs(saved.lessonId);

    assert.deepEqual(restored, {
      lessonId: saved.lessonId,
      schemaVersion: SOURCE_INPUTS_SCHEMA_VERSION,
      input: roundTripCase.source.input,
      practiceFormat: roundTripCase.source.practiceFormat,
      practiceLength: roundTripCase.source.practiceLength
    });

    // Images are kept as the original bytes, one file each, in request order.
    const sourceDir = path.join(libraryRoot, saved.lessonId, "source-inputs");
    const manifest = JSON.parse(await fsp.readFile(path.join(sourceDir, "manifest.json"), "utf8"));
    assert.equal(manifest.schemaVersion, SOURCE_INPUTS_SCHEMA_VERSION);
    assert.equal(manifest.input.images.length, roundTripCase.imageBuffers.length);
    for (let index = 0; index < roundTripCase.imageBuffers.length; index += 1) {
      const entry = manifest.input.images[index];
      assert.match(entry.fileName, new RegExp(`^image-00${index + 1}\\.`));
      assert.deepEqual(await fsp.readFile(path.join(sourceDir, entry.fileName)), roundTripCase.imageBuffers[index]);
    }
  });
}

test("a saved Auto request stays Auto instead of the format the planner selected", async () => {
  const libraryRoot = makeLibraryRoot();
  const pkg = previewPackage({ sourceInputs: sourceInputs({ practiceFormat: "auto", practiceLength: "long" }) });
  assert.equal(pkg.validationMeta.selectedPracticeFormat, "progressive_sentence_drill");

  const saved = await createLibraryStore({ libraryRoot }).saveLessonPackage(pkg);
  const restored = await createLibraryStore({ libraryRoot }).readLessonSourceInputs(saved.lessonId);

  assert.equal(restored.practiceFormat, "auto");
  assert.equal(restored.practiceLength, "long");
});

test("source inputs stay out of the library listing, the index, and the playback record", async () => {
  const libraryRoot = makeLibraryRoot();
  const store = createLibraryStore({ libraryRoot });
  const saved = await store.saveLessonPackage(
    realPackage({ sourceInputs: sourceInputs({ input: { text: SOURCE_TEXT, images: [PNG.image] } }) })
  );

  const reopened = createLibraryStore({ libraryRoot });
  const listing = JSON.stringify(await reopened.listLessons());
  const indexOnDisk = await fsp.readFile(path.join(libraryRoot, "index.json"), "utf8");
  const record = await reopened.readLesson(saved.lessonId);
  const playback = JSON.stringify({ ...record, audioBuffer: undefined });

  const imagePayload = PNG.buffer.toString("base64");
  for (const [label, serialized] of [["listing", listing], ["index", indexOnDisk], ["playback record", playback]]) {
    assert.equal(serialized.includes("SOURCE-TEXT-MARKER"), false, `${label} must not contain the source text`);
    assert.equal(serialized.includes(imagePayload), false, `${label} must not contain source image data`);
  }

  // Playback learns only whether inputs exist, so the UI can offer to fetch them.
  assert.equal(record.hasSourceInputs, true);
  assert.equal(Object.prototype.hasOwnProperty.call(record, "sourceInputs"), false);
});

test("an episode saved without source inputs still reads and plays", async () => {
  const libraryRoot = makeLibraryRoot();
  const saved = await createLibraryStore({ libraryRoot }).saveLessonPackage(realPackage());
  assert.equal(saved.hasSourceInputs, false);
  assert.equal(fs.existsSync(path.join(libraryRoot, saved.lessonId, "source-inputs")), false);

  const reopened = createLibraryStore({ libraryRoot });
  const record = await reopened.readLesson(saved.lessonId);
  assert.equal(record.hasSourceInputs, false);
  assert.equal(record.scriptText, "narrator_en: Listen and repeat.");
  assert.deepEqual(record.audioBuffer, Buffer.from([1, 2, 3, 4]));
  assert.equal((await reopened.listLessons()).length, 1);

  await assert.rejects(
    () => reopened.readLessonSourceInputs(saved.lessonId),
    (error) => error.code === LIBRARY_ERROR_CODES.SOURCE_INPUTS_NOT_FOUND
  );
});

test("deleting an episode removes its saved source inputs", async () => {
  const libraryRoot = makeLibraryRoot();
  const store = createLibraryStore({ libraryRoot });
  const saved = await store.saveLessonPackage(
    realPackage({ sourceInputs: sourceInputs({ input: { text: SOURCE_TEXT, images: [PNG.image, JPEG.image] } }) })
  );
  const lessonDir = path.join(libraryRoot, saved.lessonId);
  assert.equal(fs.existsSync(path.join(lessonDir, "source-inputs", "image-002.jpg")), true);

  await store.deleteLesson(saved.lessonId);

  assert.equal(fs.existsSync(lessonDir), false);
  assert.deepEqual(
    (await fsp.readdir(libraryRoot, { recursive: true })).sort(),
    ["index.json"],
    "no source text or image file may outlive the episode"
  );
  await assert.rejects(
    () => createLibraryStore({ libraryRoot }).readLessonSourceInputs(saved.lessonId),
    (error) => error.code === LIBRARY_ERROR_CODES.LESSON_NOT_FOUND
  );
});

test("malformed source inputs are rejected and leave nothing behind", async () => {
  const invalidCases = [
    { name: "not an object", value: "text" },
    { name: "missing input", value: { practiceFormat: "auto", practiceLength: "normal" } },
    { name: "non-string text", value: sourceInputs({ input: { text: 42, images: [] } }) },
    { name: "images not an array", value: sourceInputs({ input: { text: SOURCE_TEXT, images: PNG.image } }) },
    { name: "empty request", value: sourceInputs({ input: { text: "", images: [] } }) },
    { name: "missing practice format", value: sourceInputs({ practiceFormat: "" }) },
    { name: "missing practice length", value: sourceInputs({ practiceLength: undefined }) },
    {
      name: "invalid image",
      value: sourceInputs({ input: { text: SOURCE_TEXT, images: [{ mimeType: "image/png", dataUrl: "not-a-data-url" }] } })
    }
  ];

  for (const invalidCase of invalidCases) {
    const libraryRoot = makeLibraryRoot();
    const store = createLibraryStore({ libraryRoot });

    await assert.rejects(
      () => store.saveLessonPackage(previewPackage({ sourceInputs: invalidCase.value })),
      (error) => {
        assert.equal(error.code, LIBRARY_ERROR_CODES.INVALID_INPUT, invalidCase.name);
        assert.equal(error.message.includes("SOURCE-TEXT-MARKER"), false, "errors must not echo source text");
        return true;
      }
    );
    assert.deepEqual(await fsp.readdir(libraryRoot), [], `${invalidCase.name} must not leave files behind`);
  }
});

test("unreadable saved source inputs fail with distinct, content-free errors", async () => {
  const libraryRoot = makeLibraryRoot();
  const store = createLibraryStore({ libraryRoot });
  const saved = await store.saveLessonPackage(
    previewPackage({ sourceInputs: sourceInputs({ input: { text: SOURCE_TEXT, images: [PNG.image] } }) })
  );
  const sourceDir = path.join(libraryRoot, saved.lessonId, "source-inputs");
  const manifestPath = path.join(sourceDir, "manifest.json");
  const manifest = JSON.parse(await fsp.readFile(manifestPath, "utf8"));

  // A manifest written by a newer, incompatible version.
  await fsp.writeFile(manifestPath, JSON.stringify({ ...manifest, schemaVersion: SOURCE_INPUTS_SCHEMA_VERSION + 1 }));
  await assert.rejects(
    () => store.readLessonSourceInputs(saved.lessonId),
    (error) => error.code === LIBRARY_ERROR_CODES.SOURCE_INPUTS_UNSUPPORTED_VERSION
  );

  // A manifest pointing outside the package must never be followed.
  const escaping = JSON.parse(JSON.stringify(manifest));
  escaping.input.images[0].fileName = "../metadata.json";
  await fsp.writeFile(manifestPath, JSON.stringify(escaping));
  await assert.rejects(
    () => store.readLessonSourceInputs(saved.lessonId),
    (error) => error.code === LIBRARY_ERROR_CODES.SOURCE_INPUTS_READ_FAILED
  );

  // Truncated JSON: the parser's message would quote the text, so it is not passed on.
  await fsp.writeFile(manifestPath, JSON.stringify(manifest).slice(0, -20));
  await assert.rejects(
    () => store.readLessonSourceInputs(saved.lessonId),
    (error) => {
      assert.equal(error.code, LIBRARY_ERROR_CODES.SOURCE_INPUTS_READ_FAILED);
      assert.equal(error.message.includes("SOURCE-TEXT-MARKER"), false);
      return true;
    }
  );

  // The episode itself is unaffected by a damaged source-inputs folder.
  assert.equal((await store.readLesson(saved.lessonId)).lessonId, saved.lessonId);
});
