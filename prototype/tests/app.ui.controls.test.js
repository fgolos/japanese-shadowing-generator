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
  assert.ok(html.includes("Что вы хотите потренировать?"));
  assert.ok(html.includes("Формат занятия"));
  assert.ok(html.includes("Создать занятие"));
  // The legacy content-source selector must be gone from the universal form.
  assert.equal(html.includes("id=\"contentSourceSelect\""), false);
});

test("practice length selector is gone: every new episode is created long (issue #82)", () => {
  const html = readIndexHtml();

  assert.equal(html.includes("id=\"practiceLengthSelect\""), false);
  assert.equal(html.includes("Длина занятия"), false);
  // The retired minute-duration selector must also stay gone.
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
  assert.ok(html.includes("value=\"progressive_sentence_drill\""));
  assert.ok(html.includes("value=\"dialogue_practice\""));
  assert.ok(html.includes("value=\"guided_grammar_lesson\""));
  assert.ok(html.includes("value=\"active_production_drill\""));
  assert.ok(html.includes("Таблица занятий"));
  assert.ok(html.includes("id=\"lessonTitle\""));
  assert.equal(html.includes("id=\"lessonTopicLine\""), false);
  assert.equal(html.includes("Episode topic:"), false);
  assert.ok(html.includes("id=\"progressPanel\""));
  assert.ok(html.includes("Занятие создаётся"));
  assert.ok(html.includes("id=\"progressElapsedTimer\""));
  assert.ok(html.includes("id=\"progressPhaseLabel\""));
  assert.ok(html.includes("id=\"progressDetails\""));
  assert.ok(html.includes("id=\"progressMilestoneLog\""));
  assert.ok(html.includes("class=\"progress-activity\""));
  assert.ok(html.includes("id=\"generationRequestFields\""));
  assert.ok(html.includes("id=\"retryGenerateBtn\""));
  assert.ok(html.includes("id=\"errorDetails\""));
  assert.equal(html.includes("role=\"progressbar\""), false);
});

test("the generation timer polls without setInterval", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "scripts", "app.js"), "utf8");

  assert.equal(source.includes("setInterval"), false);
  assert.match(source, /function scheduleProgressElapsedTimer\(\)[\s\S]*globalScope\.setTimeout/);
});

test("the universal reference image control accepts several images", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"universalImageDropZone\""));
  assert.ok(html.includes("id=\"universalImageInput\""));
  assert.ok(html.includes("id=\"universalImageList\""));
  assert.ok(html.includes("id=\"universalImageSelectBtn\""));
  assert.ok(html.includes("id=\"universalImageRemoveBtn\""));
  assert.ok(html.includes("Картинки-образцы"));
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

test("only Auto and the four accepted practice formats are listed, by their Russian names", () => {
  const html = readIndexHtml();

  assert.match(html, /value="auto" selected>Авто</);
  assert.match(html, /value="active_production_drill">Говорю сам</);
  assert.match(html, /value="guided_grammar_lesson">Разбираю грамматику</);
  assert.match(html, /value="progressive_sentence_drill">Слушаю и повторяю</);
  assert.match(html, /value="dialogue_practice">Диалоги</);
  assert.equal((html.match(/<option value="[a-z_]+"/g) || []).filter((option) => !/short|normal|long|auto/.test(option)).length, 4);
  // The two retired formats keep their generators but are not offered.
  assert.equal(html.includes("value=\"transformation_drill\""), false);
  assert.equal(html.includes("value=\"vocabulary_drill\""), false);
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
  assert.ok(html.includes(">Автозапуск<"));
  assert.equal(html.includes("id=\"speedSelect\""), false);
});

test("library and episode headers expose Create actions", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"generateNewBtn\""));
  assert.ok(html.includes("id=\"playNewBtn\""));
});

test("library footer exposes bulk MP3 download action", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"bulkDownloadMp3Btn\""));
  assert.ok(html.includes(">Скачать MP3<"));
});

test("create and episode headers expose the saved-episodes list action", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"backToLibraryFromGenBtn\""));
  assert.ok(html.includes("id=\"backToLibraryFromPlayBtn\""));
  // Named like the sidebar section they lead to.
  assert.equal((html.match(/id="backToLibraryFrom(?:Gen|Play)Btn"[^>]*>Таблица занятий</g) || []).length, 2);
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

test("Windows UI audit keeps the cloud switch visible and progress indeterminate", () => {
  const auditPath = path.join(__dirname, "..", "..", "docs", "WINDOWS_UI_AUDIT.md");
  const audit = fs.readFileSync(auditPath, "utf8");

  assert.match(audit, /основной переключатель «В облаке» остаётся видимым/);
  assert.match(audit, /«Обновить» .*явного подтверждения/);
  assert.match(audit, /«Проверить остатки в облаке» остаётся явной недеструктивной проверкой/);
  assert.match(audit, /Полоса в макете обозначает только активность, не процент/);
  assert.doesNotMatch(audit, /████████████████/);
  assert.match(audit, /Сопоставимые макеты до и после/);
  assert.match(audit, /схемы для обсуждения, а не снимки рабочего UI/);
});
