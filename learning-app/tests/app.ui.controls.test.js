const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  describeReferenceImageLimits,
  splitJapaneseSentences,
  buildOwnTextMemorizationPreview,
  buildUniversalEpisodeRequestPayload,
  buildReusedInputsFormModel
} = require("../scripts/app.js");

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

test("memorization preview and explicit audio-confirmation surface are present", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("value=\"own_text_memorization\""));
  assert.ok(html.includes("Выучить свой текст"));
  assert.ok(html.includes("id=\"memorizationPreview\""));
  assert.ok(html.includes("id=\"memorizationConfirmBtn\""));
  assert.equal(html.includes("Создание аудио по этому плану пока недоступно"), false);
  assert.ok(html.includes("не создают перевод автоматически"));
});

test("memorization title assignment is explicit and no title text is hardcoded in app logic", () => {
  const html = readIndexHtml();
  const source = fs.readFileSync(path.join(__dirname, "..", "scripts", "app.js"), "utf8");

  assert.ok(html.includes("id=\"memorizationTitleMode\""));
  assert.match(html, /value="pending" selected>Выберите, есть ли название/);
  assert.match(html, /value="none">Без названия/);
  assert.match(html, /value="first_block"[^>]*>Первый блок является названием/);
  assert.equal(source.includes('first.text === "私が一番欲しい物"'), false);
  assert.equal(source.includes("canonicalHints"), false);
});

test("optional manual memorization preview retains confirmation safeguards", () => {
  const html = readIndexHtml();
  const sourcePath = path.join(__dirname, "..", "scripts", "app.js");
  const source = fs.readFileSync(sourcePath, "utf8");

  assert.ok(source.includes("memorization-original"));
  assert.ok(source.includes("Неподтверждено / не заполнено"));
  assert.equal(source.includes("Неподтверждено / не заполнено</span><input"), false);
  assert.ok(html.includes("Перетащите или вставьте картинки"));
  assert.equal(source.includes("три абзаца"), false);
  assert.ok(source.includes("originalBlock.textContent = preview.original"));
  assert.ok(source.includes("hideRegenerateConfirmModal();"));
  assert.doesNotMatch(source, /function applyOwnTextMemorizationMode[\s\S]*?clearReferenceImageState\(\);/);
});

test("own-text request payload preserves the literal source and excludes hidden images", () => {
  const source = "\n  京都へ行きます。  \n";
  const payload = buildUniversalEpisodeRequestPayload({
    text: source,
    images: [{ mimeType: "image/png", dataUrl: "data:image/png;base64,abc" }],
    studySelection: { lessonNumber: 25, topicIds: ["mn-25-tara"] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: {
      titleMode: "none",
      title: "",
      meanings: { S1: "Я еду в Киото." },
      hints: { P1: "京都へ" },
      sourceRevision: "a".repeat(64)
    }
  });

  assert.equal(payload.input.text, source);
  assert.deepEqual(payload.input.images, []);
  assert.equal("studySelection" in payload, false);
  assert.equal(payload.ownTextConfirmation.title, "");
});

test("reused own-text inputs restore the title, meanings, and confirmed hints", () => {
  const confirmation = {
    titleMode: "first_block",
    title: "私の週末",
    meanings: { S1: "Я поеду в Киото." },
    hints: { P1: "京都へ" },
    sourceRevision: "b".repeat(64)
  };
  const model = buildReusedInputsFormModel({
    input: { text: "私の週末\n\n京都へ行きます。", images: [] },
    practiceFormat: "own_text_memorization",
    practiceLength: "long",
    ownTextConfirmation: confirmation
  }, {
    availablePracticeFormats: ["auto", "own_text_memorization"]
  });

  assert.deepEqual(model.ownTextConfirmation, confirmation);
  assert.equal(model.practiceFormat, "own_text_memorization");
});

test("memorization preview preserves title, 8 sentences and 3 paragraph boundaries", () => {
  const original = "私が一番欲しい物\n\n"
    + "私が今一番欲しい物はドラえもんの「どこでもドア」です。\n"
    + "日本が大好きですが、リトアニアからとても遠いです。\n"
    + "それに、飛行機のチケットは高いです。\n\n"
    + "このドアがあったら、毎日日本へ行くことができます。\n"
    + "仕事が終わったら、京都に行って、そこで晩ご飯を食べたいです。\n"
    + "暇な時間が一時間だけでも、日本人の友だちと会うことができます。\n\n"
    + "日本人とたくさん話したいです。\n"
    + "そうしたら、日本語も上手になると思います。";
  const preview = buildOwnTextMemorizationPreview(original, { titleMode: "first_block" });

  assert.equal(preview.original, original);
  assert.equal(preview.title, "私が一番欲しい物");
  assert.equal(preview.sentences.length, 8);
  assert.equal(preview.paragraphs.length, 3);
  assert.deepEqual(preview.sentences.map((sentence) => sentence.id), ["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8"]);
  assert.deepEqual(preview.stages.map((stage) => stage.id), [
    "full-read",
    "sentence-drill",
    "self-recall",
    "paragraph-recall",
    "full-performance"
  ]);
  assert.deepEqual(preview.paragraphs.map((paragraph) => paragraph.sentences.length), [3, 3, 2]);
  assert.equal(preview.warnings.length, 0);
});

test("memorization sentence splitting keeps Japanese punctuation and warns on unclear blocks", () => {
  assert.deepEqual(splitJapaneseSentences("私は学生です。日本語を勉強しています！"), [
    "私は学生です。",
    "日本語を勉強しています！"
  ]);
  const preview = buildOwnTextMemorizationPreview("私の文章です");
  assert.equal(preview.sentences.length, 1);
  assert.equal(preview.original, "私の文章です");
  assert.ok(preview.warnings.length > 0);
});

test("memorization preview recognizes CRLF title and paragraph separators", () => {
  const preview = buildOwnTextMemorizationPreview(
    "私が一番欲しい物\r\n\r\n私が今一番欲しい物は欲しいです。\r\n日本語を勉強します。\r\n\r\nこのドアがあったら、毎日行きます。",
    { titleMode: "first_block" }
  );

  assert.equal(preview.title, "私が一番欲しい物");
  assert.equal(preview.paragraphs.length, 2);
  assert.equal(preview.sentences.length, 3);
  assert.equal(preview.warnings.length, 0);
});

test("memorization preview does not split punctuation inside Japanese quotes and exposes ranges", () => {
  const original = "私が一番欲しい物\n\n彼は「行こう！」と言いました。本当！？";
  const preview = buildOwnTextMemorizationPreview(original, { titleMode: "first_block" });

  assert.equal(preview.sentences.length, 2);
  assert.equal(preview.sentences[0].text, "彼は「行こう！」と言いました。");
  assert.equal(preview.sentences[1].text, "本当！？");
  assert.equal(preview.original.slice(preview.sentences[0].start, preview.sentences[0].end), preview.sentences[0].text);
  assert.ok(preview.paragraphs[0].start >= 0);
  assert.ok(preview.warnings.some((warning) => /Повторные знаки|границ/i.test(warning)));
});

test("memorization quote boundaries warn and sentence ranges exclude separator whitespace", () => {
  const original = "彼は言った。「本当です。」次の文です。";
  const preview = buildOwnTextMemorizationPreview(original);
  assert.ok(preview.warnings.some((warning) => /кавыч/i.test(warning)));

  const spaced = buildOwnTextMemorizationPreview("私は学生です。 二つ目です。");
  assert.equal(spaced.sentences.length, 2);
  assert.equal(spaced.original.slice(spaced.sentences[1].start, spaced.sentences[1].end), spaced.sentences[1].text);
  assert.equal(spaced.sentences[1].text, "二つ目です。");
});

test("a short unmarked first block is not falsely promoted to a title", () => {
  const preview = buildOwnTextMemorizationPreview("私は学生です\n\n明日も来ます。", { titleMode: "pending" });
  assert.equal(preview.title, "");
  assert.equal(preview.paragraphs[0].text, "私は学生です");
  assert.ok(preview.warnings.some((warning) => /название/i.test(warning)));
});

test("another independent title and hint use the same generic mechanism", () => {
  const original = "私の趣味\n\n毎日音楽を聞きます。\n\n週末は本を読みます。";
  const preview = buildOwnTextMemorizationPreview(original, {
    titleMode: "first_block",
    hints: { P1: "毎日", P2: "週末" }
  });

  assert.equal(preview.title, "私の趣味");
  assert.equal(preview.titleRange.start, 0);
  assert.equal(preview.paragraphs.length, 2);
  assert.deepEqual(preview.stages.find((stage) => stage.id === "paragraph-recall").items.map((item) => item.hint), ["毎日", "週末"]);
});

test("explicit title assignment overrides the recommendation heuristic", () => {
  const original = "日本へ行こう！\n\n京都へ行きます。\n\n友達に会います。";
  const explicitTitle = buildOwnTextMemorizationPreview(original, { titleMode: "first_block" });
  assert.equal(explicitTitle.title, "日本へ行こう！");
  assert.equal(explicitTitle.paragraphs.length, 2);
  assert.equal(original.slice(explicitTitle.titleRange.start, explicitTitle.titleRange.end), explicitTitle.title);

  const longTitleText = "これは長くて三十文字を大きく超えるので明示的に選べる必要があります\n\n京都へ行きます。\n\n友達に会います。";
  const longTitle = buildOwnTextMemorizationPreview(longTitleText, { titleMode: "first_block" });
  assert.equal(longTitle.title, "これは長くて三十文字を大きく超えるので明示的に選べる必要があります");

  const pending = buildOwnTextMemorizationPreview(original, { titleMode: "pending" });
  assert.equal(pending.title, "");
  assert.ok(pending.warnings.some((warning) => /подтвердите|выберите/i.test(warning)));

  const noTitle = buildOwnTextMemorizationPreview(original, { titleMode: "none" });
  assert.equal(noTitle.title, "");
  assert.equal(noTitle.warnings.some((warning) => /Название не назначено/.test(warning)), false);

  const singleBlock = buildOwnTextMemorizationPreview("京都へ行きます。", { titleMode: "first_block" });
  assert.equal(singleBlock.title, "");
  assert.equal(singleBlock.paragraphs[0].text, "京都へ行きます。");
  assert.ok(singleBlock.warnings.some((warning) => /назван/i.test(warning)));
});

test("paragraph hints must be strict prefixes within the first sentence", () => {
  const original = "毎日音楽を聞きます。週末は本を読みます。";
  const tooLong = buildOwnTextMemorizationPreview(original, {
    hints: { P1: "毎日音楽を聞きます。週末" }
  });
  assert.equal(tooLong.paragraphs[0].hintVerified, false);

  const unrelated = buildOwnTextMemorizationPreview(original, { hints: { P1: "週末" } });
  assert.equal(unrelated.paragraphs[0].hintVerified, false);

  const valid = buildOwnTextMemorizationPreview(original, { hints: { P1: "毎日音楽" } });
  assert.equal(valid.paragraphs[0].hintVerified, true);

  const shortSentence = buildOwnTextMemorizationPreview("京都へ行きます。");
  assert.ok(shortSentence.paragraphs[0].hint);
  assert.equal(shortSentence.paragraphs[0].hintVerified, true);
});

test("memorization preview validates paragraph hints and never adds a fake title", () => {
  const original = "私が一番欲しい物\n\n私が今一番欲しい物はドラえもんです。\n\nこのドアがあったら、毎日行きます。\n\n日本人とたくさん話したいです。";
  const preview = buildOwnTextMemorizationPreview(original, {
    titleMode: "first_block",
    hints: {
      P1: "私が今一番欲しい物は",
      P2: "このドアがあったら、",
      P3: "日本人とたくさん"
    }
  });

  test("own-text preview shows approximate adaptive windows instead of fixed sentence pauses", () => {
    const { buildOwnTextMemorizationPreview } = require("../scripts/app");
    const preview = buildOwnTextMemorizationPreview("京都へ行きます。週末は本を読みます。", {
      titleMode: "none",
      hints: { P1: "京都へ" },
      meanings: { S1: "Я еду в Киото.", S2: "По выходным читаю книги." }
    });
    const drill = preview.stages.find((stage) => stage.id === "sentence-drill");
    const recall = preview.stages.find((stage) => stage.id === "self-recall");
    const paragraph = preview.stages.find((stage) => stage.id === "paragraph-recall");
    const performance = preview.stages.find((stage) => stage.id === "full-performance");

    assert.match(drill.items[0].steps[1], /пауза ≈\d+,\d с \+ сигнал 0,06 с/);
    assert.match(drill.items[0].steps[2], /пауза ≈\d+,\d с \+ сигнал 0,06 с/);
    assert.match(recall.items[0].steps[1], /Пауза ≈\d+,\d с \+ сигнал 0,06 с/);
    assert.match(paragraph.items[0].steps[1], /Пауза ≈\d+,\d с \+ сигнал 0,06 с/);
    assert.match(performance.items.find((item) => item.id === "pause").text, /Пауза ≈\d+,\d с для выступления, без сигнала/);
    assert.equal(performance.items.at(-1).text, "На этом занятие закончено. До следующей встречи!");
    assert.equal(drill.items.some((item) => item.steps.some((step) => /пауза (12|10) с/u.test(step))), false);
    assert.ok(preview.approximatePauseMs < 90000, "short v2 plans no longer carry fixed 30/90-second pauses");
  });
  const paragraphRecall = preview.stages.find((stage) => stage.id === "paragraph-recall");

  assert.deepEqual(paragraphRecall.items.map((item) => item.hint), [
    "私が今一番欲しい物は",
    "このドアがあったら、",
    "日本人とたくさん"
  ]);
  assert.deepEqual(paragraphRecall.items.map((item) => item.hintVerified), [true, true, true]);

  const withoutTitle = buildOwnTextMemorizationPreview("私が学生です。\n\n明日も来ます。");
  const fullPerformance = withoutTitle.stages.find((stage) => stage.id === "full-performance");
  assert.equal(fullPerformance.items.some((item) => item.id === "T"), false);
  assert.match(fullPerformance.items.find((item) => item.id === "pause").text, /без сигнала/);
  assert.equal(fullPerformance.items.at(-1).text, "На этом занятие закончено. До следующей встречи!");
  assert.ok(withoutTitle.warnings.some((warning) => /Название/.test(warning)));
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
  assert.equal(html.includes("id=\"lessonTitle\""), false);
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

test("only Auto, the four accepted practice formats and the experimental preview are listed", () => {
  const html = readIndexHtml();

  assert.match(html, /value="auto" selected>Авто</);
  assert.match(html, /value="active_production_drill">Говорю сам</);
  assert.match(html, /value="guided_grammar_lesson">Разбираю грамматику</);
  assert.match(html, /value="progressive_sentence_drill">Слушаю и повторяю</);
  assert.match(html, /value="dialogue_practice">Диалоги</);
  assert.match(html, /value="own_text_memorization">Выучить свой текст</);
  assert.equal((html.match(/<select id="practiceFormatSelect"[\s\S]*?<\/select>/)[0].match(/<option value="[a-z_]+"/g) || []).length, 6);
  // The two retired formats keep their generators but are not offered.
  assert.equal(html.includes("value=\"transformation_drill\""), false);
  assert.equal(html.includes("value=\"vocabulary_drill\""), false);
  // No disabled "coming later" fictional formats remain.
  assert.equal(html.includes("value=\"common_phrase_drill\""), false);
  assert.equal(html.includes("value=\"word_mastery_drill\""), false);
  assert.equal(html.includes("value=\"contrast_drill\""), false);
  assert.equal(html.includes("Coming later"), false);
});

test("the generator shell does not include a second episode player", () => {
  const html = readIndexHtml();

  for (const id of ["lessonAudio", "playerWrap", "speedBtn", "autoplayToggle", "speedSelect"]) {
    assert.equal(html.includes(`id="${id}"`), false, id);
  }
});

test("the library keeps its Create action and has no standalone episode header", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"generateNewBtn\""));
  assert.equal(html.includes("id=\"playNewBtn\""), false);
});

test("library footer exposes bulk MP3 download action", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"bulkDownloadMp3Btn\""));
  assert.ok(html.includes(">Скачать MP3<"));
});

test("the create header links to the table; the retired episode header is absent", () => {
  const html = readIndexHtml();

  assert.ok(html.includes("id=\"backToLibraryFromGenBtn\""));
  assert.equal(html.includes("id=\"backToLibraryFromPlayBtn\""), false);
  assert.equal((html.match(/id="backToLibraryFromGenBtn"[^>]*>Таблица занятий</g) || []).length, 1);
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
