const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { describeReferenceImageLimits } = require("../scripts/app.js");

function readIndexHtml() {
  const filePath = path.join(__dirname, "..", "index.html");
  return fs.readFileSync(filePath, "utf8");
}

test("universal text, image, and practice format controls are visible", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"universalTextInput\""));
  assert.ok(html.includes("id=\"universalImageInput\""));
  assert.ok(html.includes("id=\"practiceFormatSelect\""));
  assert.ok(html.includes("Что будем практиковать?"));
  assert.ok(html.includes("Способ практики"));
  assert.ok(html.includes("Создать занятие"));
  // The legacy content-source selector must be gone from the universal form.
  assert.equal(html.includes("id=\"contentSourceSelect\""), false);
});

test("practice length selector exposes short, normal, and long options with normal as default", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"practiceLengthSelect\""));
  assert.ok(html.includes("Объём занятия"));
  assert.ok(html.includes("value=\"short\""));
  assert.ok(html.includes("value=\"normal\" selected"));
  assert.ok(html.includes("value=\"long\""));
  assert.ok(html.includes(">Короткое<"));
  assert.ok(html.includes(">Обычное<"));
  assert.ok(html.includes(">Длинное<"));
  // The retired minute-duration selector must be gone.
  assert.equal(html.includes("id=\"durationSelect\""), false);
});

test("mode selector and removed static regression option are not exposed", () => {
  const html = readIndexHtml();

  assert.equal(html.includes("id=\"modeSelect\""), false);
  assert.equal(html.includes("Milestone 1 static regression"), false);
  assert.equal(html.includes("id=\"modeHelp\""), false);
});

test("obsolete generated-lesson option is not exposed in generation format control", () => {
  const html = readIndexHtml();

  assert.equal(html.includes("Legacy generated lesson (audio + sync)"), false);
});

test("auto is the default practice format and content-source controls are removed", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"practiceFormatSelect\""));
  assert.equal(html.includes("id=\"contentSourceSelect\""), false);
  assert.equal(html.includes("id=\"topicField\""), false);
  assert.equal(html.includes("id=\"manualGrammarField\""), false);
  assert.equal(html.includes("value=\"textbook_screenshot\" selected"), false);
  assert.equal(html.includes("value=\"manual_grammar_point\""), false);
  assert.equal(html.includes("value=\"free_topic\""), false);
  assert.equal(html.includes("value=\"manual_vocabulary_list\""), false);
  assert.ok(html.includes("value=\"auto\" selected"));
  assert.equal(html.includes("value=\"transformation_drill\""), false);
  assert.ok(html.includes("value=\"progressive_sentence_drill\""));
  assert.ok(html.includes("value=\"dialogue_practice\""));
  assert.equal(html.includes("value=\"vocabulary_drill\""), false);
  assert.ok(html.includes("value=\"guided_grammar_lesson\""));
  assert.ok(html.includes("value=\"active_production_drill\""));
  assert.ok(html.includes("Сохранённые занятия"));
  assert.ok(html.includes("id=\"lessonTitle\""));
  assert.equal(html.includes("id=\"lessonTopicLine\""), false);
  assert.equal(html.includes("Episode topic:"), false);
  assert.ok(html.includes("id=\"progressPanel\""));
  assert.ok(html.includes("Занятие создаётся"));
  assert.ok(html.includes("id=\"progressElapsedTimer\""));
  assert.ok(html.includes("id=\"progressMilestoneLog\""));
});

test("the universal reference image control accepts several images", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"universalImageDropZone\""));
  assert.ok(html.includes("id=\"universalImageInput\""));
  assert.ok(html.includes("id=\"universalImageList\""));
  assert.ok(html.includes("id=\"universalImageSelectBtn\""));
  assert.ok(html.includes("id=\"universalImageRemoveBtn\""));
  assert.ok(html.includes("Изображения из учебника"));
  assert.match(html, /<input id="universalImageInput"[^>]*accept="image\/png,image\/jpeg,image\/webp"[^>]*\smultiple[\s>]/);
  // The limits are stated up front, in the same words the form uses at runtime.
  assert.ok(html.includes(describeReferenceImageLimits()));
  // Legacy textbook-specific controls and labels must be gone.
  assert.equal(html.includes("id=\"textbookExerciseControls\""), false);
  assert.equal(html.includes("id=\"textbookImageInput\""), false);
  assert.equal(html.includes("id=\"textbookOptionalInstruction\""), false);
  assert.equal(html.includes("Textbook screenshot"), false);
  assert.equal(html.includes("Instruction for AI"), false);
});

test("legacy manual grammar, vocabulary, and free topic controls are removed", () => {
  const html = readIndexHtml();

  assert.equal(html.includes("id=\"manualGrammarInput\""), false);
  assert.equal(html.includes("id=\"manualVocabularyInput\""), false);
  assert.equal(html.includes("id=\"topicInput\""), false);
});

test("only Auto and the four approved practice formats are listed", () => {
  const html = readIndexHtml();

  assert.match(html, /value="auto" selected/);
  assert.doesNotMatch(html, /value="transformation_drill"/);
  assert.match(html, /value="progressive_sentence_drill"/);
  assert.match(html, /value="dialogue_practice"/);
  assert.doesNotMatch(html, /value="vocabulary_drill"/);
  assert.match(html, /value="guided_grammar_lesson"/);
  assert.match(html, /value="active_production_drill"/);
  // No disabled "coming later" fictional formats remain.
  assert.equal(html.includes("value=\"common_phrase_drill\""), false);
  assert.equal(html.includes("value=\"word_mastery_drill\""), false);
  assert.equal(html.includes("value=\"contrast_drill\""), false);
  assert.equal(html.includes("Coming later"), false);
});

test("playback controls use compact speed button", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"speedBtn\""));
  assert.ok(html.includes("id=\"autoplayToggle\""));
  assert.ok(html.includes(">Автовоспроизведение<"));
  assert.equal(html.includes("id=\"speedSelect\""), false);
});

test("library and episode headers expose New actions", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"generateNewBtn\""));
  assert.ok(html.includes("id=\"playNewBtn\""));
});

test("library footer exposes bulk MP3 download action", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"bulkDownloadMp3Btn\""));
  assert.ok(html.includes(">Скачать MP3<"));
});

test("create and episode headers expose Episodes list actions", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"backToLibraryFromGenBtn\""));
  assert.ok(html.includes("id=\"backToLibraryFromPlayBtn\""));
  assert.ok(html.includes(">Занятия<"));
});

test("progressive sentence drill option is visible", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("value=\"progressive_sentence_drill\""));
  assert.ok(html.includes(">Слушаю и повторяю<"));
});

test("removed settings controls are not exposed", () => {
  const html = readIndexHtml();

  assert.equal(html.includes("id=\"targetDurationSelect\""), false);
  assert.equal(html.includes("id=\"learnerLevelSelect\""), false);
  assert.equal(html.includes("id=\"lessonFocusSelect\""), false);
  assert.equal(html.includes("id=\"repetitionIntensitySelect\""), false);
  assert.equal(html.includes("id=\"pauseStyleSelect\""), false);
  assert.equal(html.includes("Advanced settings (optional)"), false);
});
