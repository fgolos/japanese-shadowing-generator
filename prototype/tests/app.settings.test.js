const test = require("node:test");
const assert = require("node:assert/strict");

const {
  GENERATION_FORMATS,
  buildGenerationRequestPayload,
  extractTextbookImageFileFromDataTransfer,
  isGenerateRequestReady,
  resolveDownloadState,
  sanitizeMp3DownloadNameBase,
  resolveBulkDownloadTitle
} = require("../scripts/app.js");

test("buildGenerationRequestPayload defaults to podcast drill real transcript request", () => {
  const payload = buildGenerationRequestPayload("週末");

  assert.equal(payload.topic, "週末");
  assert.equal(payload.formatVersion, "episode_v1");
  assert.equal(payload.episodeType, "podcast_drill");
  assert.equal(payload.episodeGenerationMode, "real");
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "settings"), false);
});

test("buildGenerationRequestPayload supports deterministic episode mode when explicitly selected", () => {
  const payload = buildGenerationRequestPayload("週末", GENERATION_FORMATS.PODCAST_DRILL_DETERMINISTIC);

  assert.equal(payload.episodeGenerationMode, "deterministic");
});

test("buildGenerationRequestPayload keeps real episode mode for explicit real selection", () => {
  const payload = buildGenerationRequestPayload("週末", GENERATION_FORMATS.PODCAST_DRILL_REAL);

  assert.equal(payload.episodeGenerationMode, "real");
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "settings"), false);
});

test("buildGenerationRequestPayload can select progressive_grammar_drill", () => {
  const payload = buildGenerationRequestPayload(
    "〜たり〜たりする",
    GENERATION_FORMATS.PROGRESSIVE_GRAMMAR_DRILL_REAL
  );

  assert.equal(payload.episodeGenerationMode, "real");
  assert.equal(payload.canonicalEpisodeType, "progressive_grammar_drill");
  assert.equal(payload.grammarTarget, "〜たり〜たりする");
});

test("buildGenerationRequestPayload omits targetDurationSec when no options supplied", () => {
  const payload = buildGenerationRequestPayload("週末");

  assert.equal(Object.prototype.hasOwnProperty.call(payload, "targetDurationSec"), false);
});

test("buildGenerationRequestPayload sends targetDurationSec 180 for podcast drill (3 min)", () => {
  const payload = buildGenerationRequestPayload("週末", GENERATION_FORMATS.PODCAST_DRILL_REAL, { targetDurationSec: 180 });

  assert.equal(payload.targetDurationSec, 180);
  assert.equal(payload.episodeGenerationMode, "real");
});

test("buildGenerationRequestPayload sends targetDurationSec 300 for podcast drill (5 min)", () => {
  const payload = buildGenerationRequestPayload("週末", GENERATION_FORMATS.PODCAST_DRILL_REAL, { targetDurationSec: 300 });

  assert.equal(payload.targetDurationSec, 300);
});

test("buildGenerationRequestPayload sends targetDurationSec 420 for podcast drill (7 min)", () => {
  const payload = buildGenerationRequestPayload("週末", GENERATION_FORMATS.PODCAST_DRILL_REAL, { targetDurationSec: 420 });

  assert.equal(payload.targetDurationSec, 420);
});

test("buildGenerationRequestPayload sends targetDurationSec for progressive grammar drill", () => {
  const payload = buildGenerationRequestPayload(
    "〜たり〜たりする",
    GENERATION_FORMATS.PROGRESSIVE_GRAMMAR_DRILL_REAL,
    { targetDurationSec: 420 }
  );

  assert.equal(payload.targetDurationSec, 420);
  assert.equal(payload.canonicalEpisodeType, "progressive_grammar_drill");
});

test("buildGenerationRequestPayload includes textbook image and optional instruction", () => {
  const payload = buildGenerationRequestPayload(
    "",
    GENERATION_FORMATS.TEXTBOOK_EXERCISE_DRILL_REAL,
    {
      targetDurationSec: 300,
      optionalInstruction: "focus on tense",
      image: {
        mimeType: "image/png",
        dataUrl: "data:image/png;base64,AAAA"
      }
    }
  );

  assert.equal(payload.episodeGenerationMode, "real");
  assert.equal(payload.canonicalEpisodeType, "textbook_exercise_drill");
  assert.equal(payload.generationFormat, "textbook_exercise_drill_real");
  assert.equal(payload.optionalInstruction, "focus on tense");
  assert.equal(payload.image.mimeType, "image/png");
  assert.equal(payload.image.dataUrl, "data:image/png;base64,AAAA");
  assert.equal(payload.targetDurationSec, 300);
});

test("extractTextbookImageFileFromDataTransfer prefers image files", () => {
  const imageFile = { type: "image/png", name: "page.png", size: 1024 };
  const textFile = { type: "text/plain", name: "notes.txt", size: 15 };

  const resolved = extractTextbookImageFileFromDataTransfer({
    files: [textFile, imageFile]
  });

  assert.equal(resolved, imageFile);
});

test("extractTextbookImageFileFromDataTransfer falls back to first dropped file when no image type is present", () => {
  const pdfFile = { type: "application/pdf", name: "worksheet.pdf", size: 2200 };

  const resolved = extractTextbookImageFileFromDataTransfer({
    files: [pdfFile]
  });

  assert.equal(resolved, pdfFile);
});

test("extractTextbookImageFileFromDataTransfer can read image clipboard items", () => {
  const clipboardImage = { type: "image/webp", name: "clip.webp", size: 3000 };

  const resolved = extractTextbookImageFileFromDataTransfer({
    files: [],
    items: [
      {
        kind: "file",
        type: "image/webp",
        getAsFile() {
          return clipboardImage;
        }
      }
    ]
  });

  assert.equal(resolved, clipboardImage);
});

test("isGenerateRequestReady allows textbook drill when optional instruction is present without image", () => {
  const ready = isGenerateRequestReady({
    generationFormat: GENERATION_FORMATS.TEXTBOOK_EXERCISE_DRILL_REAL,
    hasTextbookImage: false,
    textbookOptionalInstruction: "Use kabuki examples",
    isGenerating: false
  });

  assert.equal(ready, true);
});

test("isGenerateRequestReady blocks textbook drill when both screenshot and optional instruction are blank", () => {
  const ready = isGenerateRequestReady({
    generationFormat: GENERATION_FORMATS.TEXTBOOK_EXERCISE_DRILL_REAL,
    hasTextbookImage: false,
    textbookOptionalInstruction: "   ",
    isGenerating: false
  });

  assert.equal(ready, false);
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
