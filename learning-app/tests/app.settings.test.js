const test = require("node:test");
const assert = require("node:assert/strict");

const {
  extractReferenceImageFilesFromDataTransfer,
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
