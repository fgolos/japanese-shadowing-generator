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
            { englishMeaning: "On holidays, I cook and meet friends.", japaneseSentence: "休みの日は料理をしたり、友だちに会ったりします。" }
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
  assert.equal(result.pass1Result.sentencePairs.length, 4);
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
            { englishMeaning: "Fourth meaning.", japaneseSentence: "四つ目です。", estimatedJapaneseSpeechDurationMs: 2600 }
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
  assert.equal(result.pass1Result.sentencePairs.length, 4);
  assert.equal(result.pass1Result.sentencePairs[0].englishMeaning, "First meaning.");
  assert.equal(result.pass1Result.diagnostics[0], "fenced");
});
