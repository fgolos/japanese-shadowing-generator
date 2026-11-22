const test = require("node:test");
const assert = require("node:assert/strict");

const { createPodcastDrillPass1Generator } = require("../../server/generation/podcastDrillPass1Generator");
const { buildPodcastDrillPass1Prompt } = require("../../server/generation/podcastDrillPass1PromptBuilder");
const { buildMockDialogueReviewAllValid } = require("../../server/generation/dialoguePracticeLinguisticReviewer");

function validLines(count = 8) {
  const seed = [
    { speaker: "A", russianMeaning: "У вас есть планы на эти выходные?", japaneseText: "今週末、何か予定ある？" },
    { speaker: "B", russianMeaning: "Утром я встречаюсь с другом.", japaneseText: "朝は友だちに会う予定だよ。" },
    { speaker: "A", russianMeaning: "А как насчёт второй половины дня?", japaneseText: "午後はどうするの？" },
    { speaker: "B", russianMeaning: "Может, схожу в кафе.", japaneseText: "カフェに行こうかな。" },
    { speaker: "A", russianMeaning: "Звучит неплохо.", japaneseText: "いいね。" },
    { speaker: "B", russianMeaning: "А у тебя?", japaneseText: "そっちはどう？" },
    { speaker: "A", russianMeaning: "Я уберусь и приготовлю еду.", japaneseText: "私は片づけして、ごはんを作るよ。" },
    { speaker: "B", russianMeaning: "Хороших выходных.", japaneseText: "いい週末を。" },
    { speaker: "A", russianMeaning: "Спасибо, и тебе.", japaneseText: "ありがとう、そっちも。" },
    { speaker: "B", russianMeaning: "До встречи на следующей неделе.", japaneseText: "また来週ね。" }
  ];
  return seed.slice(0, count);
}

test("Pass 1 prompt targets finalized dialogue practice structure", () => {
  const prompt = buildPodcastDrillPass1Prompt("weekend plans", "～たり～たりする", "keep it polite", ["slang"], [], 8);

  assert.ok(prompt.includes("dialogue_practice"));
  assert.ok(prompt.includes("speaker"));
  assert.ok(prompt.includes("russianMeaning"));
  assert.ok(prompt.includes("japaneseText"));
  assert.ok(prompt.includes("scenarioRu"));
  assert.equal(prompt.includes("setup -> phrase_warmup"), false);
  assert.equal(prompt.includes("shadowing_marathon"), false);
});

test("Pass 1 prompt asks for faithful Russian, allows short replies and no longer asks for English", () => {
  const prompt = buildPodcastDrillPass1Prompt("weekend plans", null, null, [], [], 8);

  assert.equal(prompt.includes("englishMeaning"), false);
  assert.equal(prompt.includes("scenarioEn"), false);
  assert.equal(prompt.includes("scenarioJa"), false);
  assert.equal(/English meaning|English only|natural English/.test(prompt), false);
  assert.ok(prompt.includes("same meaning, tense, polarity and nuance"));
  assert.ok(prompt.includes("Short replies are fine"));
  assert.ok(prompt.includes("Do not pad"));
});

test("Pass 1 prompt lets the Russian register follow the relationship, not the Japanese verb form", () => {
  const prompt = buildPodcastDrillPass1Prompt("weekend plans", null, null, [], [], 8);

  assert.ok(prompt.includes("natural Russian register (ты or вы"));
  assert.ok(prompt.includes("from the speakers' relationship and the situation, not from the Japanese verb form"));
  assert.ok(prompt.includes("です/ます speech between friends or acquaintances can be ты"));
  assert.ok(prompt.includes("can still call for вы"));
  assert.ok(prompt.includes("consistent through the dialogue"));
  // No one-to-one mapping from Japanese forms to Russian pronouns.
  assert.equal(prompt.includes("ты for casual"), false);
  assert.equal(prompt.includes("use ты for casual Japanese and вы for polite"), false);
  // English words are forbidden, names are explicitly allowed.
  assert.ok(prompt.includes("Wi-Fi, IKEA"));
});

test("Pass 1 validator accepts valid structured output", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });
  const validation = generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioRu: "заселение в гостиницу",
    lines: validLines(8),
    diagnostics: [],
    warnings: []
  }));

  assert.equal(validation.valid, true);
  assert.equal(validation.parsed.lines.length, 8);
  assert.equal(validation.parsed.scenarioRu, "заселение в гостиницу");
  assert.equal(validation.parsed.lines[0].russianMeaning, "У вас есть планы на эти выходные?");
  assert.equal("englishMeaning" in validation.parsed.lines[0], false);
});

function validateOneLine(russianMeaning, japaneseText = "今週末、何か予定ある？") {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });
  return generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioRu: "планы на выходные",
    lines: [
      { speaker: "A", russianMeaning, japaneseText },
      { speaker: "B", russianMeaning: "Да.", japaneseText: "はい。" }
    ]
  }));
}

test("Pass 1 validator rejects an English cue and Japanese text inside the Russian meaning", () => {
  const english = validateOneLine("Do you have plans for this weekend?");
  assert.equal(english.valid, false);
  assert.equal(english.errorCode, "PODCAST_DRILL_PASS1_INVALID_RUSSIAN_MEANING");

  const mixed = validateOneLine("У тебя есть 予定?");
  assert.equal(mixed.valid, false);
  assert.equal(mixed.errorCode, "PODCAST_DRILL_PASS1_INVALID_RUSSIAN_MEANING");

  // The retired English field is not read, so an old-shape line is rejected too.
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });
  const legacy = generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioRu: "планы на выходные",
    lines: [{ speaker: "A", englishMeaning: "Weekend plans?", japaneseText: "今週末、何か予定ある？" }]
  }));
  assert.equal(legacy.valid, false);
  assert.equal(legacy.errorCode, "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_LINE");
});

test("Pass 1 validator rejects English clauses inside a Russian meaning", () => {
  for (const mixed of [
    "Да, I'll come tomorrow.",
    "Да, maybe.",
    "Спасибо, thank you.",
    "Да, come tomorrow evening.",
    "Nice to meet you, очень приятно."
  ]) {
    const result = validateOneLine(mixed);
    assert.equal(result.valid, false, mixed);
    assert.equal(result.errorCode, "PODCAST_DRILL_PASS1_INVALID_RUSSIAN_MEANING", mixed);
  }
});

test("Pass 1 validator keeps legitimate names and established terms written in Latin letters", () => {
  for (const reply of [
    "Здесь есть Wi-Fi?",
    "Встретимся у IKEA.",
    "Я иду в Apple Store.",
    "Купил новый iPhone.",
    "Пришлите PDF, пожалуйста.",
    "Вышлю по e-mail."
  ]) {
    const result = validateOneLine(reply);
    assert.equal(result.valid, true, `${reply}: ${JSON.stringify(result)}`);
  }
});

test("Pass 1 validator rejects study narration posing as a meaning", () => {
  for (const narration of ["Повторяй за мной.", "Теперь послушай диалог.", "В этом упражнении мы учим грамматику."]) {
    const result = validateOneLine(narration);
    assert.equal(result.valid, false, narration);
    assert.equal(result.errorCode, "PODCAST_DRILL_PASS1_INSTRUCTION_AS_MEANING", narration);
  }
});

test("Pass 1 validator allows very short and ordinary Russian replies", () => {
  // The lexical guard is narrow: legitimate dialogue must not be mistaken for narration.
  for (const reply of ["Да.", "Нет.", "Конечно.", "Ну... хорошо.", "Что?!", "Повторите, пожалуйста.", "Давайте начнём."]) {
    const result = validateOneLine(reply);
    assert.equal(result.valid, true, `${reply}: ${JSON.stringify(result)}`);
  }
});

test("Pass 1 validator rejects language mixing and meta language", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const badJapanese = generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioRu: "планы на выходные",
    lines: [{ speaker: "A", russianMeaning: "Планы на выходные?", japaneseText: "Weekend plans?" }]
  }));
  assert.equal(badJapanese.valid, false);
  assert.equal(badJapanese.errorCode, "PODCAST_DRILL_PASS1_INVALID_JAPANESE_TEXT");

  const metaJapanese = generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioRu: "планы на выходные",
    lines: [{ speaker: "A", russianMeaning: "Давайте потренируем это предложение.", japaneseText: "次の例文を練習しましょう。" }]
  }));
  assert.equal(metaJapanese.valid, false);
  assert.equal(metaJapanese.errorCode, "PODCAST_DRILL_PASS1_META_LANGUAGE");
});

test("Pass 1 validator requires a short Russian scenario", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });
  const build = (scenarioRu) => generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    ...(scenarioRu === undefined ? {} : { scenarioRu }),
    lines: validLines(8)
  }));

  assert.equal(build(undefined).errorCode, "PODCAST_DRILL_PASS1_MISSING_SCENARIO_RU");
  assert.equal(build("заселение в гостиницу").valid, true);

  // Not Russian at all: nothing to repair, and the reason says why.
  const english = build("checking into a hotel");
  assert.equal(english.errorCode, "PODCAST_DRILL_PASS1_INVALID_SCENARIO_RU");
  assert.equal(english.reason, "scenario_not_russian");
  const japaneseOnly = build("ホテルのチェックイン");
  assert.equal(japaneseOnly.errorCode, "PODCAST_DRILL_PASS1_INVALID_SCENARIO_RU");
  assert.equal(japaneseOnly.reason, "scenario_not_russian");
});

test("Pass 1 validator shortens an unsuitable scenario label instead of failing the dialogue", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });
  const build = (scenarioRu) => generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioRu,
    lines: validLines(8)
  }));
  const LONG = "Двое друзей вместе готовят японский ужин, обсуждают, что будет, если не хватит продуктов, и решают, что купить дополнительно";

  const cases = [
    ["заселение в гостиницу ホテル", "заселение в гостиницу"],
    ["Готовим 天ぷら (てんぷら) вместе", "Готовим вместе"],
    ["Мы разговариваем. Потом мы прощаемся.", "Мы разговариваем"],
    ["Готовим ужин\nи обсуждаем рецепт", "Готовим ужин и обсуждаем рецепт"],
    ["один два три четыре пять шесть семь восемь девять десять одиннадцать двенадцать тринадцать", "один два три четыре пять шесть семь восемь девять десять одиннадцать двенадцать"]
  ];
  for (const [input, expected] of cases) {
    const result = build(input);
    assert.equal(result.valid, true, input);
    assert.equal(result.parsed.scenarioRu, expected, input);
    assert.ok(result.parsed.diagnostics.includes("scenario_ru_repaired"), input);
  }

  const longResult = build(LONG);
  assert.equal(longResult.valid, true);
  assert.ok(LONG.startsWith(longResult.parsed.scenarioRu), "the label is a prefix of the original: text is only removed");
  assert.ok(longResult.parsed.scenarioRu.length <= 80);
  assert.ok(longResult.parsed.scenarioRu.split(" ").length <= 12);
  assert.doesNotMatch(longResult.parsed.scenarioRu, /[\s,]$/);

  // A good label is left exactly as it was.
  const untouched = build("заселение в гостиницу");
  assert.equal(untouched.parsed.scenarioRu, "заселение в гостиницу");
  assert.equal(untouched.parsed.diagnostics.includes("scenario_ru_repaired"), false);
});

test("repairing the scenario label never relaxes the checks on the dialogue itself", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });
  const lines = validLines(8);
  lines[2] = { ...lines[2], russianMeaning: "Да, I'll come tomorrow." };
  const result = generator.validatePass1Output(JSON.stringify({
    topic: "dinner",
    scenarioRu: "Готовим ужин. Потом едим. Потом моем посуду.",
    lines
  }));
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "PODCAST_DRILL_PASS1_INVALID_RUSSIAN_MEANING");
});

test("a malformed scenario label no longer costs three paid attempts", async () => {
  let attempts = 0;
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: {
        generatePass1: async () => {
          attempts += 1;
          return {
            rawOutput: JSON.stringify({
              scenarioRu: "Два друга готовят японский ужин.\nОни обсуждают 天ぷら и ～たら／～ても. Потом едят вместе, и всё заканчивается хорошо.",
              lines: validLines(8),
              diagnostics: [],
              warnings: []
            })
          };
        },
        reviewDialoguePractice: async ({ items }) => ({
          rawOutput: JSON.stringify(buildMockDialogueReviewAllValid(items))
        }),
        reviewDialogueConversation: async () => ({
          rawOutput: JSON.stringify({
            valid: true,
            checks: {
              openingNatural: true,
              turnSequenceCoherent: true,
              noUnexplainedTopicJump: true,
              speakerRolesConsistent: true,
              registerConsistentAcrossDialogue: true,
              communicativeObjectiveAchieved: true,
              endingResolved: true,
              overallNaturalConversation: true
            },
            reasonCode: null
          })
        })
      }
    }
  );

  const result = await generator.generatePass1({ topic: "dinner", targetDurationSec: 300 });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(attempts, 1);
  assert.equal(result.pass1Result.scenarioRu, "Два друга готовят японский ужин");
  assert.ok(result.pass1Result.diagnostics.includes("scenario_ru_repaired"));
});

test("an unrepairable scenario label is reported with its concrete reason", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: {
        generatePass1: async () => ({
          rawOutput: JSON.stringify({ scenarioRu: "cooking dinner together", lines: validLines(8) })
        })
      }
    }
  );
  const result = await generator.generatePass1({ topic: "dinner", targetDurationSec: 300 });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PODCAST_DRILL_PASS1_INVALID_SCENARIO_RU");
  assert.ok(result.diagnostics.includes("scenario_not_russian"));
  assert.ok(result.diagnostics.includes("attempt_3_outcome=structural:PODCAST_DRILL_PASS1_INVALID_SCENARIO_RU:scenario_not_russian"));
});
test("Pass 1 validator rejects duplicates and no-speaker-switch conversation", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const duplicate = generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioRu: "планы на выходные",
    lines: [
      { speaker: "A", russianMeaning: "Фраза один", japaneseText: "今日は予定ある？" },
      { speaker: "B", russianMeaning: "Фраза два", japaneseText: "今日は予定ある？" }
    ]
  }));
  assert.equal(duplicate.valid, false);
  assert.equal(duplicate.errorCode, "PODCAST_DRILL_PASS1_DUPLICATE_DIALOGUE_LINE");

  const noSwitch = generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioRu: "планы на выходные",
    lines: [
      { speaker: "A", russianMeaning: "Фраза один", japaneseText: "今日は予定ある？" },
      { speaker: "A", russianMeaning: "Фраза два", japaneseText: "午後はどうする？" }
    ]
  }));
  assert.equal(noSwitch.valid, false);
  assert.equal(noSwitch.errorCode, "PODCAST_DRILL_PASS1_NO_SPEAKER_SWITCH");
});

test("Pass 1 validator rejects multi-sentence russianMeaning without splitting", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });
  const validation = generator.validatePass1Output(JSON.stringify({
    topic: "checking in",
    scenarioRu: "заселение в гостиницу",
    lines: [
      {
        speaker: "A",
        russianMeaning: "Вот ключ от номера. Завтрак подают на первом этаже.",
        japaneseText: "こちらがお部屋の鍵です。朝食は一階でお召し上がりいただけます。"
      }
    ]
  }));

  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_MULTI_SENTENCE_RUSSIAN_MEANING");
});

test("Pass 1 validator rejects multi-sentence japaneseText without splitting", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });
  const validation = generator.validatePass1Output(JSON.stringify({
    topic: "checking in",
    scenarioRu: "заселение в гостиницу",
    lines: [
      {
        speaker: "A",
        russianMeaning: "Вот ключ от номера.",
        japaneseText: "こちらがお部屋の鍵です。朝食は一階でお召し上がりいただけます。"
      }
    ]
  }));

  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_MULTI_SENTENCE_JAPANESE_TEXT");
});

test("Pass 1 validator rejects dialogue that ends on unanswered question", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });
  const validation = generator.validatePass1Output(JSON.stringify({
    topic: "asking about plans",
    scenarioRu: "вопрос о планах",
    lines: [
      { speaker: "A", russianMeaning: "У тебя есть планы?", japaneseText: "予定はありますか。" },
      { speaker: "B", russianMeaning: "Да, утром.", japaneseText: "はい、朝に予定があります。" },
      { speaker: "A", russianMeaning: "Во сколько завтрак?", japaneseText: "朝食は何時からですか。" }
    ]
  }));

  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_UNANSWERED_FINAL_QUESTION");
});

test("long mode generates more unique dialogue lines without replay passes", async () => {
  // Content volume is chosen up front by practiceLength: long generates strictly
  // more UNIQUE dialogue lines than normal, which generates more than short. There
  // is no replay-pass duplication — every generated line is distinct.
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const expected = { short: 6, normal: 8, long: 12 };
  const counts = {};
  for (const practiceLength of ["short", "normal", "long"]) {
    const result = await generator.generatePass1({ topic: "weekend", practiceLength });
    assert.equal(result.ok, true);
    assert.ok(Array.isArray(result.pass1Result.lines));
    const lines = result.pass1Result.lines;
    counts[practiceLength] = lines.length;
    assert.equal(lines.length, expected[practiceLength], `${practiceLength} must generate ${expected[practiceLength]} lines`);
    const uniqueLines = new Set(lines.map((line) => JSON.stringify(line)));
    assert.equal(uniqueLines.size, lines.length, `${practiceLength} lines must all be unique (no replay passes)`);
  }
  assert.ok(counts.short < counts.normal, "short generates fewer lines than normal");
  assert.ok(counts.normal < counts.long, "long generates more lines than normal");
});

test("Pass 1 generator performs bounded retries for invalid provider output", async () => {
  let attempts = 0;
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: {
        generatePass1: async () => {
          attempts += 1;
          if (attempts < 3) {
            return {
              rawOutput: JSON.stringify({
                scenarioRu: "заселение в гостиницу",
                lines: [{ speaker: "A", englishMeaning: "x", japaneseText: "x" }]
              })
            };
          }
          return {
            rawOutput: JSON.stringify({
              scenarioRu: "заселение в гостиницу",
              lines: validLines(8),
              diagnostics: [],
              warnings: []
            })
          };
        },
        reviewDialoguePractice: async ({ items }) => ({
          rawOutput: JSON.stringify(buildMockDialogueReviewAllValid(items))
        }),
        reviewDialogueConversation: async () => ({
          rawOutput: JSON.stringify({
            valid: true,
            checks: {
              openingNatural: true,
              turnSequenceCoherent: true,
              noUnexplainedTopicJump: true,
              speakerRolesConsistent: true,
              registerConsistentAcrossDialogue: true,
              communicativeObjectiveAchieved: true,
              endingResolved: true,
              overallNaturalConversation: true
            },
            reasonCode: null
          })
        })
      }
    }
  );

  const result = await generator.generatePass1({ topic: "weekend", targetDurationSec: 300 });
  assert.equal(result.ok, true);
  assert.equal(attempts, 3);
});
