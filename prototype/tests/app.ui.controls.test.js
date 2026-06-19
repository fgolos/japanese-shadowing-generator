const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function readIndexHtml() {
  const filePath = path.join(__dirname, "..", "index.html");
  return fs.readFileSync(filePath, "utf8");
}

test("content source and practice format controls are visible", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"contentSourceSelect\""));
  assert.ok(html.includes("id=\"practiceFormatSelect\""));
  assert.ok(html.includes("What are you studying?"));
  assert.ok(html.includes("How would you like to practise?"));
  assert.ok(html.includes("Generate Episode"));
});

test("duration selector exposes 3, 5, and 7 minute options with 5 as default", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"durationSelect\""));
  assert.ok(html.includes("Target duration"));
  assert.ok(html.includes("value=\"180\""));
  assert.ok(html.includes("value=\"300\" selected"));
  assert.ok(html.includes("value=\"420\""));
  assert.ok(html.includes(">3 minutes<"));
  assert.ok(html.includes(">5 minutes<"));
  assert.ok(html.includes(">7 minutes<"));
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

test("textbook screenshot and auto are default selected options", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"contentSourceSelect\""));
  assert.ok(html.includes("id=\"practiceFormatSelect\""));
  assert.ok(html.includes("id=\"topicField\""));
  assert.ok(html.includes("id=\"manualGrammarField\""));
  assert.ok(html.includes("value=\"textbook_screenshot\" selected"));
  assert.ok(html.includes("value=\"manual_grammar_point\""));
  assert.ok(html.includes("value=\"free_topic\""));
  assert.ok(html.includes("value=\"manual_vocabulary_list\""));
  assert.ok(html.includes("value=\"auto\" selected"));
  assert.ok(html.includes("value=\"transformation_drill\""));
  assert.ok(html.includes("value=\"progressive_sentence_drill\""));
  assert.ok(html.includes("value=\"dialogue_practice\""));
  assert.ok(html.includes("value=\"vocabulary_drill\""));
  assert.ok(html.includes("Saved episodes"));
  assert.ok(html.includes("id=\"lessonTitle\""));
  assert.equal(html.includes("id=\"lessonTopicLine\""), false);
  assert.equal(html.includes("Episode topic:"), false);
  assert.ok(html.includes("id=\"progressPanel\""));
  assert.ok(html.includes("Generation in progress"));
  assert.ok(html.includes("id=\"progressElapsedTimer\""));
  assert.ok(html.includes("id=\"progressMilestoneLog\""));
});

test("textbook controls are present for screenshot upload flow", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"textbookExerciseControls\""));
  assert.ok(html.includes("id=\"textbookImageDropZone\""));
  assert.ok(html.includes("id=\"textbookImageInput\""));
  assert.ok(html.includes("id=\"textbookImagePreview\""));
  assert.ok(html.includes("id=\"textbookImageSelectBtn\""));
  assert.ok(html.includes("id=\"textbookImageRemoveBtn\""));
  assert.ok(html.includes("id=\"textbookOptionalInstruction\""));
  assert.ok(html.includes("id=\"textbookRequirementHint\""));
  assert.ok(html.includes("Drop or paste screenshot"));
  assert.ok(html.includes("Textbook screenshot"));
  assert.equal(html.includes("Provide screenshot, instruction, or both."), false);
  assert.ok(html.includes("Instruction for AI"));
  assert.ok(html.includes("Upload Screenshot"));
  assert.ok(html.includes("Required: add a screenshot."));
});

test("manual grammar, manual vocabulary, and free topic controls are present", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"manualGrammarInput\""));
  assert.ok(html.includes("id=\"manualGrammarHelp\""));
  assert.ok(html.includes("id=\"manualVocabularyInput\""));
  assert.ok(html.includes("id=\"manualVocabularyHelp\""));
  assert.ok(html.includes("id=\"topicInput\""));
  assert.ok(html.includes("id=\"topicHelp\""));
});

test("coming-later practice formats are listed as disabled", () => {
  const html = readIndexHtml();

  assert.equal(/value="vocabulary_drill" disabled/.test(html), false);
  assert.match(html, /value="common_phrase_drill" disabled/);
  assert.match(html, /value="word_mastery_drill" disabled/);
  assert.match(html, /value="contrast_drill" disabled/);
  assert.ok(html.includes("Coming later"));
});

test("playback controls use compact speed button", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"speedBtn\""));
  assert.ok(html.includes("id=\"autoplayToggle\""));
  assert.ok(html.includes(">Autoplay<"));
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
  assert.ok(html.includes(">Download MP3<"));
});

test("create and episode headers expose Episodes list actions", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"backToLibraryFromGenBtn\""));
  assert.ok(html.includes("id=\"backToLibraryFromPlayBtn\""));
  assert.ok(html.includes(">Episodes<"));
});

test("progressive sentence drill option is visible", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("value=\"progressive_sentence_drill\""));
  assert.ok(html.includes(">Progressive sentence drill<"));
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
