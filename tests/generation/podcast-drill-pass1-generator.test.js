const test = require("node:test");
const assert = require("node:assert/strict");

const { createPodcastDrillPass1Generator } = require("../../server/generation/podcastDrillPass1Generator");
const { buildPodcastDrillPass1Prompt } = require("../../server/generation/podcastDrillPass1PromptBuilder");
const { buildMockDialogueReviewAllValid } = require("../../server/generation/dialoguePracticeLinguisticReviewer");

function validLines(count = 8) {
  const seed = [
    { speaker: "A", englishMeaning: "Do you have plans for this weekend?", japaneseText: "今週末、何か予定ある？" },
    { speaker: "B", englishMeaning: "I am meeting a friend in the morning.", japaneseText: "朝は友だちに会う予定だよ。" },
    { speaker: "A", englishMeaning: "What about the afternoon?", japaneseText: "午後はどうするの？" },
    { speaker: "B", englishMeaning: "I might go to a cafe.", japaneseText: "カフェに行こうかな。" },
    { speaker: "A", englishMeaning: "Sounds good.", japaneseText: "いいね。" },
    { speaker: "B", englishMeaning: "How about you?", japaneseText: "そっちはどう？" },
    { speaker: "A", englishMeaning: "I will clean and cook.", japaneseText: "私は片づけして、ごはんを作るよ。" },
    { speaker: "B", englishMeaning: "Have a great weekend.", japaneseText: "いい週末を。" },
    { speaker: "A", englishMeaning: "Thanks, you too.", japaneseText: "ありがとう、そっちも。" },
    { speaker: "B", englishMeaning: "See you next week.", japaneseText: "また来週ね。" }
  ];
  return seed.slice(0, count);
}

test("Pass 1 prompt targets finalized dialogue practice structure", () => {
  const prompt = buildPodcastDrillPass1Prompt("weekend plans", "～たり～たりする", "keep it polite", ["slang"], 300);

  assert.ok(prompt.includes("dialogue_practice"));
  assert.ok(prompt.includes("speaker"));
  assert.ok(prompt.includes("englishMeaning"));
  assert.ok(prompt.includes("japaneseText"));
  assert.ok(prompt.includes("scenarioEn"));
  assert.ok(prompt.includes("scenarioJa"));
  assert.equal(prompt.includes("setup -> phrase_warmup"), false);
  assert.equal(prompt.includes("shadowing_marathon"), false);
});

test("Pass 1 validator accepts valid structured output", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });
  const validation = generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioEn: "checking into a hotel",
    scenarioJa: "ホテルでチェックインする会話",
    lines: validLines(8),
    diagnostics: [],
    warnings: []
  }));

  assert.equal(validation.valid, true);
  assert.equal(validation.parsed.lines.length, 8);
  assert.equal(validation.parsed.scenarioEn, "checking into a hotel");
  assert.equal(validation.parsed.scenarioJa, "ホテルでチェックインする会話");
});

test("Pass 1 validator rejects language mixing and meta language", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const badEnglish = generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioEn: "weekend plans",
    scenarioJa: "週末の予定を話す会話",
    lines: [{ speaker: "A", englishMeaning: "週末 plan", japaneseText: "今週末、何か予定ある？" }]
  }));
  assert.equal(badEnglish.valid, false);
  assert.equal(badEnglish.errorCode, "PODCAST_DRILL_PASS1_INVALID_ENGLISH_MEANING");

  const badJapanese = generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioEn: "weekend plans",
    scenarioJa: "週末の予定を話す会話",
    lines: [{ speaker: "A", englishMeaning: "Weekend plans?", japaneseText: "Weekend plans?" }]
  }));
  assert.equal(badJapanese.valid, false);
  assert.equal(badJapanese.errorCode, "PODCAST_DRILL_PASS1_INVALID_JAPANESE_TEXT");

  const metaJapanese = generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioEn: "weekend plans",
    scenarioJa: "週末の予定を話す会話",
    lines: [{ speaker: "A", englishMeaning: "Let's practice this sentence.", japaneseText: "次の例文を練習しましょう。" }]
  }));
  assert.equal(metaJapanese.valid, false);
  assert.equal(metaJapanese.errorCode, "PODCAST_DRILL_PASS1_META_LANGUAGE");
});

test("Pass 1 validator requires valid bilingual scenario metadata", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const missingScenarioEn = generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioJa: "ホテルでチェックインする会話",
    lines: validLines(8)
  }));
  assert.equal(missingScenarioEn.valid, false);
  assert.equal(missingScenarioEn.errorCode, "PODCAST_DRILL_PASS1_MISSING_SCENARIO_EN");

  const invalidScenarioJa = generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioEn: "checking into a hotel",
    scenarioJa: "次の例文を練習しましょう。",
    lines: validLines(8)
  }));
  assert.equal(invalidScenarioJa.valid, false);
  assert.equal(invalidScenarioJa.errorCode, "PODCAST_DRILL_PASS1_META_LANGUAGE");
});

test("Pass 1 validator rejects duplicates and no-speaker-switch conversation", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const duplicate = generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioEn: "weekend plans",
    scenarioJa: "週末の予定を話す会話",
    lines: [
      { speaker: "A", englishMeaning: "Line 1", japaneseText: "今日は予定ある？" },
      { speaker: "B", englishMeaning: "Line 2", japaneseText: "今日は予定ある？" }
    ]
  }));
  assert.equal(duplicate.valid, false);
  assert.equal(duplicate.errorCode, "PODCAST_DRILL_PASS1_DUPLICATE_DIALOGUE_LINE");

  const noSwitch = generator.validatePass1Output(JSON.stringify({
    topic: "weekend plans",
    scenarioEn: "weekend plans",
    scenarioJa: "週末の予定を話す会話",
    lines: [
      { speaker: "A", englishMeaning: "Line 1", japaneseText: "今日は予定ある？" },
      { speaker: "A", englishMeaning: "Line 2", japaneseText: "午後はどうする？" }
    ]
  }));
  assert.equal(noSwitch.valid, false);
  assert.equal(noSwitch.errorCode, "PODCAST_DRILL_PASS1_NO_SPEAKER_SWITCH");
});

test("Pass 1 validator rejects multi-sentence englishMeaning without splitting", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });
  const validation = generator.validatePass1Output(JSON.stringify({
    topic: "checking in",
    scenarioEn: "checking into a hotel",
    scenarioJa: "ホテルでチェックインする会話",
    lines: [
      {
        speaker: "A",
        englishMeaning: "Here is your room key. Breakfast is served on the first floor.",
        japaneseText: "こちらがお部屋の鍵です。朝食は一階でお召し上がりいただけます。"
      }
    ]
  }));

  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_MULTI_SENTENCE_ENGLISH_MEANING");
});

test("Pass 1 validator rejects multi-sentence japaneseText without splitting", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });
  const validation = generator.validatePass1Output(JSON.stringify({
    topic: "checking in",
    scenarioEn: "checking into a hotel",
    scenarioJa: "ホテルでチェックインする会話",
    lines: [
      {
        speaker: "A",
        englishMeaning: "Here is your room key.",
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
    scenarioEn: "asking about plans",
    scenarioJa: "予定について聞く会話",
    lines: [
      { speaker: "A", englishMeaning: "Do you have plans?", japaneseText: "予定はありますか。" },
      { speaker: "B", englishMeaning: "Yes, in the morning.", japaneseText: "はい、朝に予定があります。" },
      { speaker: "A", englishMeaning: "What time is breakfast?", japaneseText: "朝食は何時からですか。" }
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
                scenarioEn: "checking into a hotel",
                scenarioJa: "ホテルでチェックインする会話",
                lines: [{ speaker: "A", englishMeaning: "x", japaneseText: "x" }]
              })
            };
          }
          return {
            rawOutput: JSON.stringify({
              scenarioEn: "checking into a hotel",
              scenarioJa: "ホテルでチェックインする会話",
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
