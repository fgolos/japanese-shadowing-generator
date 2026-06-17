const test = require("node:test");
const assert = require("node:assert/strict");

const { createProgressiveGrammarDrillPass1Generator } = require("../../server/generation/progressiveGrammarDrillPass1Generator");
const { buildProgressiveGrammarDrillPass1Prompt } = require("../../server/generation/progressiveGrammarDrillPass1PromptBuilder");

test("progressive pass1 prompt requires translation semantics and bans instruction phrases", () => {
  const prompt = buildProgressiveGrammarDrillPass1Prompt({
    topic: "週末",
    grammarTarget: "～たり～たりする",
    learnerLevel: "genki_16",
    targetDurationSec: 300,
    topicPreferences: ["weekend routine"]
  });

  assert.ok(prompt.includes("direct English meaning/translation"));
  assert.ok(prompt.includes("not instructions"));
  assert.ok(prompt.includes("Let's start"));
  assert.ok(prompt.includes("about grammar labels or study meta language"));
});

test("progressive pass1 generator validates sentencePairs shape", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });

  const bad = generator.validateOutput(JSON.stringify({ sentencePairs: [{ englishMeaning: "a" }] }));
  assert.equal(bad.valid, false);

  const good = generator.validateOutput(JSON.stringify({
    sentencePairs: [
      { englishMeaning: "On weekends, I watch movies and read books.", japaneseSentence: "週末は映画を見たり、本を読んだりします。" },
      { englishMeaning: "In the morning, I walk and drink coffee.", japaneseSentence: "朝は散歩したり、コーヒーを飲んだりします。" },
      { englishMeaning: "At night, I listen to music and write my diary.", japaneseSentence: "夜は音楽を聞いたり、日記を書いたりします。" },
      { englishMeaning: "On holidays, I cook and meet friends.", japaneseSentence: "休みの日は料理をしたり、友だちに会ったりします。" }
    ]
  }));

  assert.equal(good.valid, true);
  assert.equal(good.parsed.sentencePairs.length, 4);
});

test("progressive pass1 generator uses adapter in real mode", async () => {
  const adapter = {
    generatePass1: async ({ prompt }) => {
      assert.ok(prompt.includes("englishMeaning"));
      return {
        rawOutput: JSON.stringify({
          sentencePairs: [
            { englishMeaning: "On weekends, I watch movies and read books.", japaneseSentence: "週末は映画を見たり、本を読んだりします。" },
            { englishMeaning: "In the morning, I walk and drink coffee.", japaneseSentence: "朝は散歩したり、コーヒーを飲んだりします。" },
            { englishMeaning: "At night, I listen to music and write my diary.", japaneseSentence: "夜は音楽を聞いたり、日記を書いたりします。" },
            { englishMeaning: "On holidays, I cook and meet friends.", japaneseSentence: "休みの日は料理をしたり、友だちに会ったりします。" },
            { englishMeaning: "After lunch, I review notes and repeat key phrases.", japaneseSentence: "昼ごはんのあとでノートを見直したり、重要な表現を繰り返したりします。" },
            { englishMeaning: "Before class, I prepare questions and practice short responses.", japaneseSentence: "授業の前に質問を準備したり、短い返事を練習したりします。" },
            { englishMeaning: "In the evening, I read and summarize articles.", japaneseSentence: "夕方は記事を読んだり、内容をまとめたりします。" },
            { englishMeaning: "At home, I clean and organize my desk.", japaneseSentence: "家では掃除をしたり、机を片づけたりします。" },
            { englishMeaning: "On trains, I listen and shadow useful lines.", japaneseSentence: "電車では音声を聞いたり、使える文をシャドーイングしたりします。" },
            { englishMeaning: "Before bed, I write and review tomorrow's plan.", japaneseSentence: "寝る前に日記を書いたり、明日の予定を見直したりします。" },
            { englishMeaning: "On weekends, I cook and invite friends.", japaneseSentence: "週末は料理をしたり、友だちを呼んだりします。" },
            { englishMeaning: "In free time, I check pronunciation and repeat dialogues.", japaneseSentence: "時間があるときは発音を確認したり、会話を繰り返したりします。" }
          ],
          diagnostics: ["provider_ok"],
          warnings: []
        })
      };
    }
  };

  const generator = createProgressiveGrammarDrillPass1Generator(
    { GENERATION_MODE: "real" },
    { adapter }
  );

  const result = await generator.generatePass1({
    topic: "週末",
    grammarTarget: "～たり～たりする",
    learnerLevel: "genki_16",
    targetDurationSec: 300,
    topicPreferences: ["weekend routine"]
  });

  assert.equal(result.ok, true);
  assert.equal(result.pass1Result.sentencePairs.length, 12);
});

test("progressive pass1 generator accepts markdown-fenced JSON output", async () => {
  const adapter = {
    generatePass1: async () => ({
      rawOutput: [
        "```json",
        JSON.stringify({
          sentencePairs: [
            { englishMeaning: "First meaning.", japaneseSentence: "一つ目です。", estimatedJapaneseSpeechDurationMs: 2000 },
            { englishMeaning: "Second meaning.", japaneseSentence: "二つ目です。", estimatedJapaneseSpeechDurationMs: 2200 },
            { englishMeaning: "Third meaning.", japaneseSentence: "三つ目です。", estimatedJapaneseSpeechDurationMs: 2400 },
            { englishMeaning: "Fourth meaning.", japaneseSentence: "四つ目です。", estimatedJapaneseSpeechDurationMs: 2600 },
            { englishMeaning: "Fifth meaning.", japaneseSentence: "五つ目です。", estimatedJapaneseSpeechDurationMs: 2600 },
            { englishMeaning: "Sixth meaning.", japaneseSentence: "六つ目です。", estimatedJapaneseSpeechDurationMs: 2600 },
            { englishMeaning: "Seventh meaning.", japaneseSentence: "七つ目です。", estimatedJapaneseSpeechDurationMs: 2600 },
            { englishMeaning: "Eighth meaning.", japaneseSentence: "八つ目です。", estimatedJapaneseSpeechDurationMs: 2600 },
            { englishMeaning: "Ninth meaning.", japaneseSentence: "九つ目です。", estimatedJapaneseSpeechDurationMs: 2600 },
            { englishMeaning: "Tenth meaning.", japaneseSentence: "十個目です。", estimatedJapaneseSpeechDurationMs: 2600 },
            { englishMeaning: "Eleventh meaning.", japaneseSentence: "十一個目です。", estimatedJapaneseSpeechDurationMs: 2600 },
            { englishMeaning: "Twelfth meaning.", japaneseSentence: "十二個目です。", estimatedJapaneseSpeechDurationMs: 2600 }
          ],
          diagnostics: ["fenced"],
          warnings: []
        }),
        "```"
      ].join("\n")
    })
  };

  const generator = createProgressiveGrammarDrillPass1Generator(
    { GENERATION_MODE: "real" },
    { adapter }
  );

  const result = await generator.generatePass1({
    topic: "週末",
    grammarTarget: "～たり～たりする",
    learnerLevel: "genki_16",
    targetDurationSec: 300,
    topicPreferences: ["weekend routine"]
  });

  assert.equal(result.ok, true);
  assert.equal(result.pass1Result.sentencePairs.length, 12);
  assert.equal(result.pass1Result.sentencePairs[0].englishMeaning, "First meaning.");
  assert.equal(result.pass1Result.diagnostics[0], "fenced");
});
