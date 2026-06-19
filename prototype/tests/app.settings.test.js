const test = require("node:test");
const assert = require("node:assert/strict");

const {
  GENERATION_FORMATS,
  CONTENT_SOURCES,
  PRACTICE_FORMATS,
  buildGenerationRequestPayload,
  extractTextbookImageFileFromDataTransfer,
  isGenerateRequestReady,
  resolveDownloadState,
  sanitizeMp3DownloadNameBase,
  resolveBulkDownloadTitle
} = require("../scripts/app.js");

test("buildGenerationRequestPayload builds canonical payload for free topic dialogue practice", () => {
  const payload = buildGenerationRequestPayload({
    contentSource: CONTENT_SOURCES.FREE_TOPIC,
    practiceFormat: PRACTICE_FORMATS.DIALOGUE_PRACTICE,
    topic: "週末"
  });

  assert.equal(payload.topic, "週末");
  assert.equal(payload.formatVersion, "episode_v1");
  assert.equal(payload.episodeType, "podcast_drill");
  assert.equal(payload.episodeGenerationMode, "real");
  assert.equal(payload.contentSource, "free_topic");
  assert.equal(payload.practiceFormat, "dialogue_practice");
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "settings"), false);
});

test("buildGenerationRequestPayload keeps deterministic mode for legacy deterministic caller", () => {
  const payload = buildGenerationRequestPayload("週末", GENERATION_FORMATS.PODCAST_DRILL_DETERMINISTIC);

  assert.equal(payload.episodeGenerationMode, "deterministic");
  assert.equal(payload.contentSource, "free_topic");
  assert.equal(payload.practiceFormat, "dialogue_practice");
});

test("buildGenerationRequestPayload supports legacy progressive grammar mapping", () => {
  const payload = buildGenerationRequestPayload("〜たり〜たりする", GENERATION_FORMATS.PROGRESSIVE_GRAMMAR_DRILL_REAL);

  assert.equal(payload.episodeGenerationMode, "real");
  assert.equal(payload.contentSource, "manual_grammar_point");
  assert.equal(payload.practiceFormat, "progressive_sentence_drill");
  assert.equal(payload.grammarTarget, "〜たり〜たりする");
});

test("buildGenerationRequestPayload supports canonical manual grammar request", () => {
  const payload = buildGenerationRequestPayload({
    contentSource: CONTENT_SOURCES.MANUAL_GRAMMAR_POINT,
    practiceFormat: PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL,
    grammarTarget: "〜たり〜たりする",
    targetDurationSec: 420
  });

  assert.equal(payload.contentSource, "manual_grammar_point");
  assert.equal(payload.practiceFormat, "progressive_sentence_drill");
  assert.equal(payload.grammarTarget, "〜たり〜たりする");
  assert.equal(payload.targetDurationSec, 420);
});

test("buildGenerationRequestPayload omits targetDurationSec when no duration supplied", () => {
  const payload = buildGenerationRequestPayload({
    contentSource: CONTENT_SOURCES.FREE_TOPIC,
    practiceFormat: PRACTICE_FORMATS.DIALOGUE_PRACTICE,
    topic: "週末"
  });

  assert.equal(Object.prototype.hasOwnProperty.call(payload, "targetDurationSec"), false);
});

test("buildGenerationRequestPayload sends targetDurationSec 180 for free topic", () => {
  const payload = buildGenerationRequestPayload({
    contentSource: CONTENT_SOURCES.FREE_TOPIC,
    practiceFormat: PRACTICE_FORMATS.DIALOGUE_PRACTICE,
    topic: "週末",
    targetDurationSec: 180
  });

  assert.equal(payload.targetDurationSec, 180);
  assert.equal(payload.episodeGenerationMode, "real");
});

test("buildGenerationRequestPayload sends targetDurationSec 300 for free topic", () => {
  const payload = buildGenerationRequestPayload({
    contentSource: CONTENT_SOURCES.FREE_TOPIC,
    practiceFormat: PRACTICE_FORMATS.DIALOGUE_PRACTICE,
    topic: "週末",
    targetDurationSec: 300
  });

  assert.equal(payload.targetDurationSec, 300);
});

test("buildGenerationRequestPayload sends targetDurationSec 420 for free topic", () => {
  const payload = buildGenerationRequestPayload({
    contentSource: CONTENT_SOURCES.FREE_TOPIC,
    practiceFormat: PRACTICE_FORMATS.DIALOGUE_PRACTICE,
    topic: "週末",
    targetDurationSec: 420
  });

  assert.equal(payload.targetDurationSec, 420);
});

test("buildGenerationRequestPayload includes textbook image and optional instruction", () => {
  const payload = buildGenerationRequestPayload({
    contentSource: CONTENT_SOURCES.TEXTBOOK_SCREENSHOT,
    practiceFormat: PRACTICE_FORMATS.TRANSFORMATION_DRILL,
    targetDurationSec: 300,
    optionalInstruction: "focus on tense",
    image: {
      mimeType: "image/png",
      dataUrl: "data:image/png;base64,AAAA"
    }
  });

  assert.equal(payload.episodeGenerationMode, "real");
  assert.equal(payload.contentSource, "textbook_screenshot");
  assert.equal(payload.practiceFormat, "transformation_drill");
  assert.equal(payload.optionalInstruction, "focus on tense");
  assert.equal(payload.image.mimeType, "image/png");
  assert.equal(payload.image.dataUrl, "data:image/png;base64,AAAA");
  assert.equal(payload.targetDurationSec, 300);
});

test("buildGenerationRequestPayload includes requestedPracticeFormat when provided", () => {
  const payload = buildGenerationRequestPayload({
    contentSource: CONTENT_SOURCES.TEXTBOOK_SCREENSHOT,
    practiceFormat: PRACTICE_FORMATS.TRANSFORMATION_DRILL,
    requestedPracticeFormat: PRACTICE_FORMATS.AUTO,
    image: {
      mimeType: "image/png",
      dataUrl: "data:image/png;base64,AAAA"
    }
  });

  assert.equal(payload.requestedPracticeFormat, "auto");
});

test("buildGenerationRequestPayload supports canonical manual vocabulary request", () => {
  const payload = buildGenerationRequestPayload({
    contentSource: CONTENT_SOURCES.MANUAL_VOCABULARY_LIST,
    practiceFormat: PRACTICE_FORMATS.VOCABULARY_DRILL,
    vocabularyTerms: "買い物\n値段\n支払う",
    targetDurationSec: 300
  });

  assert.equal(payload.contentSource, "manual_vocabulary_list");
  assert.equal(payload.practiceFormat, "vocabulary_drill");
  assert.equal(payload.vocabularyTerms, "買い物\n値段\n支払う");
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

test("isGenerateRequestReady requires textbook image for textbook screenshot source", () => {
  const ready = isGenerateRequestReady({
    contentSource: CONTENT_SOURCES.TEXTBOOK_SCREENSHOT,
    practiceFormat: PRACTICE_FORMATS.TRANSFORMATION_DRILL,
    hasTextbookImage: false,
    textbookOptionalInstruction: "Use kabuki examples",
    isGenerating: false
  });

  assert.equal(ready, false);
});

test("isGenerateRequestReady blocks textbook when screenshot is missing", () => {
  const ready = isGenerateRequestReady({
    contentSource: CONTENT_SOURCES.TEXTBOOK_SCREENSHOT,
    practiceFormat: PRACTICE_FORMATS.TRANSFORMATION_DRILL,
    hasTextbookImage: false,
    textbookOptionalInstruction: "   ",
    isGenerating: false
  });

  assert.equal(ready, false);
});

test("isGenerateRequestReady requires grammar point for manual grammar source", () => {
  const missing = isGenerateRequestReady({
    contentSource: CONTENT_SOURCES.MANUAL_GRAMMAR_POINT,
    practiceFormat: PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL,
    grammarTarget: "",
    isGenerating: false
  });
  assert.equal(missing, false);

  const present = isGenerateRequestReady({
    contentSource: CONTENT_SOURCES.MANUAL_GRAMMAR_POINT,
    practiceFormat: PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL,
    grammarTarget: "〜たい",
    isGenerating: false
  });
  assert.equal(present, true);
});

test("isGenerateRequestReady requires topic for free topic source", () => {
  const missing = isGenerateRequestReady({
    contentSource: CONTENT_SOURCES.FREE_TOPIC,
    practiceFormat: PRACTICE_FORMATS.DIALOGUE_PRACTICE,
    topic: "",
    isGenerating: false
  });
  assert.equal(missing, false);

  const present = isGenerateRequestReady({
    contentSource: CONTENT_SOURCES.FREE_TOPIC,
    practiceFormat: PRACTICE_FORMATS.DIALOGUE_PRACTICE,
    topic: "daily routines",
    isGenerating: false
  });
  assert.equal(present, true);
});

test("isGenerateRequestReady requires terms for manual vocabulary source", () => {
  const missing = isGenerateRequestReady({
    contentSource: CONTENT_SOURCES.MANUAL_VOCABULARY_LIST,
    practiceFormat: PRACTICE_FORMATS.VOCABULARY_DRILL,
    vocabularyTerms: "",
    isGenerating: false
  });
  assert.equal(missing, false);

  const present = isGenerateRequestReady({
    contentSource: CONTENT_SOURCES.MANUAL_VOCABULARY_LIST,
    practiceFormat: PRACTICE_FORMATS.VOCABULARY_DRILL,
    vocabularyTerms: "買い物\n値段",
    isGenerating: false
  });
  assert.equal(present, true);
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
