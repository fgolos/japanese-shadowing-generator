const test = require("node:test");
const assert = require("node:assert/strict");

const {
  extractReferenceImageFilesFromDataTransfer,
  resolveDownloadState,
  sanitizeMp3DownloadNameBase,
  resolveBulkDownloadTitle
} = require("../scripts/app.js");

test("extractReferenceImageFilesFromDataTransfer returns every image file in the order supplied", () => {
  const firstImage = { type: "image/png", name: "page-1.png", size: 1024 };
  const textFile = { type: "text/plain", name: "notes.txt", size: 15 };
  const secondImage = { type: "image/jpeg", name: "page-2.jpg", size: 2048 };

  const resolved = extractReferenceImageFilesFromDataTransfer({
    files: [firstImage, textFile, secondImage]
  });

  assert.deepEqual(resolved, [firstImage, secondImage]);
});

test("extractReferenceImageFilesFromDataTransfer falls back to the first dropped file when no image type is present", () => {
  const pdfFile = { type: "application/pdf", name: "worksheet.pdf", size: 2200 };
  const textFile = { type: "text/plain", name: "notes.txt", size: 15 };

  const resolved = extractReferenceImageFilesFromDataTransfer({
    files: [pdfFile, textFile]
  });

  // One file, so the form can explain why it was not accepted.
  assert.deepEqual(resolved, [pdfFile]);
});

test("extractReferenceImageFilesFromDataTransfer can read image clipboard items", () => {
  const clipboardImage = { type: "image/webp", name: "clip.webp", size: 3000 };

  const resolved = extractReferenceImageFilesFromDataTransfer({
    files: [],
    items: [
      { kind: "string", type: "text/plain" },
      {
        kind: "file",
        type: "image/webp",
        getAsFile() {
          return clipboardImage;
        }
      }
    ]
  });

  assert.deepEqual(resolved, [clipboardImage]);
});

test("extractReferenceImageFilesFromDataTransfer returns nothing for a text-only paste", () => {
  assert.deepEqual(extractReferenceImageFilesFromDataTransfer({ files: [], items: [{ kind: "string", type: "text/plain" }] }), []);
  assert.deepEqual(extractReferenceImageFilesFromDataTransfer(null), []);
});

test("resolveDownloadState exposes links for playback-ready episode payloads", () => {
  const state = resolveDownloadState(
    { src: "/artifacts/r1/lesson.mp3", downloadName: "lesson.mp3" },
    { src: "/artifacts/r1/lesson.txt", downloadName: "lesson.txt" }
  );

  assert.equal(state.audio.visible, true);
  assert.equal(state.audio.href, "/artifacts/r1/lesson.mp3");
  assert.equal(state.audio.downloadName, "lesson.mp3");
  assert.equal(state.script.visible, true);
  assert.equal(state.script.href, "/artifacts/r1/lesson.txt");
  assert.equal(state.script.downloadName, "lesson.txt");
});

test("resolveDownloadState clears stale links for transcript-only episodes", () => {
  const playbackReadyState = resolveDownloadState(
    { src: "/artifacts/r2/lesson.mp3", downloadName: "lesson.mp3" },
    { src: "/artifacts/r2/lesson.txt", downloadName: "lesson.txt" }
  );
  assert.equal(playbackReadyState.audio.visible, true);
  assert.equal(playbackReadyState.script.visible, true);

  const previewState = resolveDownloadState(null, null);
  assert.equal(previewState.audio.visible, false);
  assert.equal(previewState.audio.href, "");
  assert.equal(previewState.audio.downloadName, "");
  assert.equal(previewState.script.visible, false);
  assert.equal(previewState.script.href, "");
  assert.equal(previewState.script.downloadName, "");
});

test("bulk MP3 filename prefers saved title over requested topic", () => {
  const lessonEntry = {
    title: "Podcast Drill: Travel",
    requestedTopic: "travel"
  };

  const resolvedTitle = resolveBulkDownloadTitle(lessonEntry, {
    lesson: {
      topic: "travel"
    }
  }, "lesson-123");

  const filename = sanitizeMp3DownloadNameBase(resolvedTitle, "episode-lesson-123") + ".mp3";
  assert.equal(filename, "Podcast Drill Travel.mp3");
  assert.notEqual(filename, "travel.mp3");
});
