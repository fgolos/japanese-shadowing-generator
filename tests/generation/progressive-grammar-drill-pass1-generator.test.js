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
  assert.ok(prompt.includes("Complexity stages are mandatory by index"));
});

test("progressive pass1 generator validates sentencePairs shape", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });

  const bad = generator.validateOutput(JSON.stringify({ sentencePairs: [{ englishMeaning: "a" }] }));
  assert.equal(bad.valid, false);

  const good = generator.validateOutput(JSON.stringify({
    sentencePairs: [
      { englishMeaning: "On weekends, I watch movies and read books.", japaneseSentence: "週末は映画を見たり、本を読んだりします。" },
      { englishMeaning: "In the morning, I walk and drink coffee before class.", japaneseSentence: "朝は散歩したり、授業の前にコーヒーを飲んだりします。" },
      { englishMeaning: "At night, I listen to music, write my diary, and review notes.", japaneseSentence: "夜は音楽を聞いたり、日記を書いたり、ノートを見直したりします。" },
      { englishMeaning: "On holidays, I cook and meet friends after shopping.", japaneseSentence: "休みの日は買い物したり、料理したり、友だちに会ったりします。" }
    ]
  }), 4, "～たり～たりする");

  assert.equal(good.valid, true);
  assert.equal(good.parsed.sentencePairs.length, 4);
});

test("progressive pass1 validateOutput accepts verb-stem ～ながら and rejects noun concessive (Part D)", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });

  const valid = generator.validateOutput(JSON.stringify({
    sentencePairs: [
      { englishMeaning: "I walk while listening to music.", japaneseSentence: "音楽を聞きながら歩く。" },
      { englishMeaning: "I read the newspaper while drinking coffee.", japaneseSentence: "コーヒーを飲みながら新聞を読む。" },
      { englishMeaning: "I eat dinner with my family while watching TV.", japaneseSentence: "テレビを見ながら家族と晩ご飯を食べる。" },
      { englishMeaning: "I slowly walked around the park while talking with my friend.", japaneseSentence: "友だちと話しながら、ゆっくり公園のまわりを散歩しました。" }
    ]
  }), 4, "～ながら");
  assert.equal(valid.valid, true, JSON.stringify(valid));

  const invalid = generator.validateOutput(JSON.stringify({
    sentencePairs: [
      { englishMeaning: "I walk while listening to music.", japaneseSentence: "音楽を聞きながら歩く。" },
      { englishMeaning: "I read the newspaper while drinking coffee.", japaneseSentence: "コーヒーを飲みながら新聞を読む。" },
      // Noun concessive ながら ("even as a child") must be rejected as missing the target.
      { englishMeaning: "Even as a child, he behaved admirably.", japaneseSentence: "子供ながら立派に振る舞う。" },
      { englishMeaning: "I slowly walked around the park while talking with my friend.", japaneseSentence: "友だちと話しながら、ゆっくり公園のまわりを散歩しました。" }
    ]
  }), 4, "～ながら");
  assert.equal(invalid.valid, false);
  assert.equal(invalid.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_MISSING_GRAMMAR_TARGET");
});

test("progressive pass1 generator uses adapter in real mode", async () => {
  const adapter = {
    generatePass1: async ({ prompt }) => {
      assert.ok(prompt.includes("englishMeaning"));
      return {
        rawOutput: JSON.stringify({
          sentencePairs: [
            { englishMeaning: "On weekends, I watch movies and read books.", japaneseSentence: "週末は映画を見たり、本を読んだりします。" },
            { englishMeaning: "I walk and drink coffee.", japaneseSentence: "散歩したり、コーヒーを飲んだりします。" },
            { englishMeaning: "I review notes and repeat key phrases.", japaneseSentence: "ノートを見直したり、重要な表現を繰り返したりします。" },
            { englishMeaning: "I prepare questions and practice short responses.", japaneseSentence: "質問を準備したり、短い返事を練習したりします。" },
            { englishMeaning: "In the evening, I read and summarize articles.", japaneseSentence: "夕方は記事を読んだり、内容をまとめたり、要点をメモしたりします。" },
            { englishMeaning: "At home, I clean and organize my desk.", japaneseSentence: "家では掃除をしたり、机を片づけたり、次の日の教材を並べたりします。" },
            { englishMeaning: "On trains, I listen and shadow useful lines.", japaneseSentence: "電車では音声を聞いたり、使える文をシャドーイングしたり、言い回しを確認したりします。" },
            { englishMeaning: "Before bed, I write and review tomorrow's plan.", japaneseSentence: "寝る前に日記を書いたり、明日の予定を見直したり、やることを整理したりします。" },
            { englishMeaning: "On weekends, I cook and invite friends.", japaneseSentence: "週末は料理をしたり、友だちを呼んだり、一緒に会話の練習をしたりします。" },
            { englishMeaning: "When I have extra time, I check pronunciation and rework weak lines.", japaneseSentence: "時間があるときは発音を確認したり、つまずいた言い回しを自然に言えるように練習し直したりします。" },
            { englishMeaning: "At night, I review conversations and rewrite unclear expressions.", japaneseSentence: "夜は音楽を聞いたり、会話で詰まった表現を次の日に使えるように言い換えたりします。" },
            { englishMeaning: "After meeting friends, I reflect and prepare better phrases for next time.", japaneseSentence: "友だちに会ったあとは学んだ表現を録音で振り返ったり、次にもっと自然に話せるように準備したりします。" }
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
            { englishMeaning: "I watch movies and read books.", japaneseSentence: "映画を見たり、本を読んだりします。", estimatedJapaneseSpeechDurationMs: 2000 },
            { englishMeaning: "After school, I listen to music and relax.", japaneseSentence: "学校のあとで音楽を聞いたり、のんびりしたりします。", estimatedJapaneseSpeechDurationMs: 2200 },
            { englishMeaning: "At home, I cook dinner and clean.", japaneseSentence: "家では晩ご飯を作ったり、掃除したりします。", estimatedJapaneseSpeechDurationMs: 2400 },
            { englishMeaning: "During lunch break, coworkers chat and drink coffee.", japaneseSentence: "昼休みには同僚と話したり、コーヒーを飲んだりします。", estimatedJapaneseSpeechDurationMs: 2600 },
            { englishMeaning: "When I travel, I take photos and visit museums.", japaneseSentence: "旅行するときは写真を撮ったり、美術館に行ったりします。", estimatedJapaneseSpeechDurationMs: 2800 },
            { englishMeaning: "On rainy days, I stay home and watch old dramas.", japaneseSentence: "雨の日は家で過ごしたり、昔のドラマを見たりします。", estimatedJapaneseSpeechDurationMs: 2900 },
            { englishMeaning: "Before a presentation, I review notes and practice speaking.", japaneseSentence: "発表の前にはメモを見直したり、話す練習をしたりします。", estimatedJapaneseSpeechDurationMs: 3000 },
            { englishMeaning: "Before class, I check vocabulary and rewrite weak sentences.", japaneseSentence: "授業の前に単語を確認したり、うまく言えなかった文を書き直したりします。", estimatedJapaneseSpeechDurationMs: 3200 },
            { englishMeaning: "When planning a trip, we compare hotels and discuss transportation options.", japaneseSentence: "旅行を計画するときはホテルを比べたり、交通手段について相談したりします。", estimatedJapaneseSpeechDurationMs: 3400 },
            { englishMeaning: "After work, I summarize meetings so tomorrow's priorities stay clear.", japaneseSentence: "仕事のあとでは会議の内容をまとめたり、翌日の優先事項がぶれないように整理したりします。", estimatedJapaneseSpeechDurationMs: 3600 },
            { englishMeaning: "When projects are delayed, we revisit assumptions and renegotiate schedules.", japaneseSentence: "予定が遅れたときは前提を見直したり、関係者と日程を再調整できるように交渉したりします。", estimatedJapaneseSpeechDurationMs: 3800 },
            { englishMeaning: "Before a trip with friends, we compare routes and discuss backup plans in detail.", japaneseSentence: "友だちと旅行する前には移動ルートを比べたり、うまくいかない場合に備えて代替案まで相談したりします。", estimatedJapaneseSpeechDurationMs: 4000 }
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
  assert.equal(result.pass1Result.sentencePairs[0].englishMeaning, "I watch movies and read books.");
  assert.equal(result.pass1Result.diagnostics[0], "fenced");
});

test("progressive pass1 generator rejects Japanese meta-language in provider pairs", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });

  const result = generator.validateOutput(JSON.stringify({
    sentencePairs: [
      { englishMeaning: "First meaning.", japaneseSentence: "次の例文を練習したり、確認したりします。" },
      { englishMeaning: "Second meaning.", japaneseSentence: "二つ目を練習したり、音を確認したりします。" },
      { englishMeaning: "Third meaning.", japaneseSentence: "三つ目の文を読んだり、書いたりします。" },
      { englishMeaning: "Fourth meaning.", japaneseSentence: "四つ目の例を聞いたり、まねしたりします。" }
    ],
    warnings: []
  }), 4, "～たり～たりする");

  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_META_TALK");
});

test("progressive pass1 generator rejects flat noun-substitution progression", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });

  const result = generator.validateOutput(JSON.stringify({
    sentencePairs: [
      { englishMeaning: "I watch movies and read books.", japaneseSentence: "映画を見たり、本を読んだりします。" },
      { englishMeaning: "I drink coffee and read books.", japaneseSentence: "コーヒーを飲んだり、本を読んだりします。" },
      { englishMeaning: "I eat lunch and read books.", japaneseSentence: "昼ごはんを食べたり、本を読んだりします。" },
      { englishMeaning: "I call friends and read books.", japaneseSentence: "友だちに電話したり、本を読んだりします。" },
      { englishMeaning: "I clean my room and read books.", japaneseSentence: "部屋を掃除したり、本を読んだりします。" },
      { englishMeaning: "I go shopping and read books.", japaneseSentence: "買い物したり、本を読んだりします。" },
      { englishMeaning: "I make tea and read books.", japaneseSentence: "お茶を入れたり、本を読んだりします。" },
      { englishMeaning: "I take a walk and read books.", japaneseSentence: "散歩したり、本を読んだりします。" }
    ]
  }), 8, "～たり～たりする");

  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_WEAK_PROGRESSION");
});

test("progressive pass1 generator enforces staged complexity buckets for 12-pair outputs", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });

  const result = generator.validateOutput(JSON.stringify({
    sentencePairs: [
      { englishMeaning: "Line 1", japaneseSentence: "映画を見たり、本を読んだりします。" },
      { englishMeaning: "Line 2", japaneseSentence: "コーヒーを飲んだり、本を読んだりします。" },
      { englishMeaning: "Line 3", japaneseSentence: "散歩したり、本を読んだりします。" },
      { englishMeaning: "Line 4", japaneseSentence: "料理したり、本を読んだりします。" },
      { englishMeaning: "Line 5", japaneseSentence: "音楽を聞いたり、本を読んだりします。" },
      { englishMeaning: "Line 6", japaneseSentence: "買い物したり、本を読んだりします。" },
      { englishMeaning: "Line 7", japaneseSentence: "洗濯したり、本を読んだりします。" },
      { englishMeaning: "Line 8", japaneseSentence: "電話したり、本を読んだりします。" },
      { englishMeaning: "Line 9", japaneseSentence: "運動したり、本を読んだりします。" },
      { englishMeaning: "Line 10", japaneseSentence: "勉強したり、本を読んだりします。" },
      { englishMeaning: "Line 11", japaneseSentence: "掃除したり、本を読んだりします。" },
      { englishMeaning: "Line 12", japaneseSentence: "昼寝したり、本を読んだりします。" }
    ]
  }), 12, "～たり～たりする");

  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_WEAK_PROGRESSION");
});

test("progressive pass1 mock generation produces valid pairs for たり grammar at every duration", async () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });

  for (const [targetDurationSec, expectedPairCount] of [[180, 8], [300, 12], [420, 17]]) {
    const result = await generator.generatePass1({
      topic: "週末",
      grammarTarget: "～たり～たりする",
      learnerLevel: "genki_16",
      targetDurationSec
    });

    assert.equal(result.ok, true, `expected ok for duration ${targetDurationSec}`);
    assert.equal(result.pass1Result.sentencePairs.length, expectedPairCount);
  }
});

test("progressive pass1 mock generation emits the exact curated たり fixture sentences", async () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });

  const result = await generator.generatePass1({
    topic: "週末",
    grammarTarget: "～たり～たりする",
    learnerLevel: "genki_16",
    targetDurationSec: 180
  });

  assert.equal(result.ok, true);
  const sentences = result.pass1Result.sentencePairs.map((pair) => pair.japaneseSentence);
  // 8 pairs => 2 simple, 4 medium, 2 complex (resolveStageBucketProfile). The
  // pairs are emitted from the curated fixed pools (not synthesized from a
  // grammar label). Compare as a set, since the progression sorter reorders
  // sentences for difficulty.
  assert.deepEqual([...sentences].sort(), [
    "朝は走ったり、歌ったりします。",
    "昼は休んだり、話したりします。",
    "週末は買い物をしたり、店で昼ごはんを食べたりします。",
    "休みの日は部屋を片づけたり、服を洗ったりします。",
    "午前中は公園で散歩をしたり、写真をとったりします。",
    "夕方は台所で料理をしたり、音楽を聞いたりします。",
    "時間があるときは、料理をしたり、写真をとったり、友だちを家に呼んだりします。",
    "疲れたときは、温かいお茶を飲んだり、好きな音楽を聞いたり、少し体を休めたりします。"
  ].sort());
  // Every fixture sentence uses the target structure and is meta-language free.
  assert.ok(sentences.every((sentence) => sentence.includes("たり")));
});

test("progressive pass1 mock generation fails honestly for unsupported direct grammar targets", async () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });

  const result = await generator.generatePass1({
    topic: "希望を伝える",
    grammarTarget: "～といい",
    learnerLevel: "genki_16",
    targetDurationSec: 300
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_MOCK_UNSUPPORTED_TARGET");
  assert.equal(result.pass1Result, undefined);
});

// Integration: the canonical matcher governs grammar-target acceptance inside the
// generator's validateOutput. A valid INFLECTED ～たことがある target is accepted
// even though no sentence contains the literal display form, and a sentence that
// genuinely omits the target is rejected with a stable error code.
test("progressive pass1 validateOutput accepts valid inflected ～たことがある sentences", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });

  const result = generator.validateOutput(JSON.stringify({
    sentencePairs: [
      { englishMeaning: "I have been to Japan.", japaneseSentence: "日本へ行ったことがあります。" },
      { englishMeaning: "I have never eaten that dish.", japaneseSentence: "その料理を食べたことがない。" },
      { englishMeaning: "I had met that teacher once before.", japaneseSentence: "その先生に一度だけ会ったことがあった。" },
      { englishMeaning: "I have never climbed such a tall mountain alone.", japaneseSentence: "そんなに高い山に一人で登ったことがありません。" }
    ]
  }), 4, "～たことがある");

  assert.equal(result.valid, true, JSON.stringify(result));
  assert.equal(result.parsed.sentencePairs.length, 4);
});

test("progressive pass1 validateOutput rejects a sentence omitting ～たことがある with a stable error", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });

  const result = generator.validateOutput(JSON.stringify({
    sentencePairs: [
      { englishMeaning: "I have been to Japan.", japaneseSentence: "日本へ行ったことがあります。" },
      { englishMeaning: "I have never eaten that dish.", japaneseSentence: "その料理を食べたことがない。" },
      // This line genuinely omits the experience construction.
      { englishMeaning: "I went to Japan last year.", japaneseSentence: "去年、日本へ行きました。" },
      { englishMeaning: "I have never climbed such a tall mountain alone.", japaneseSentence: "そんなに高い山に一人で登ったことがありません。" }
    ]
  }), 4, "～たことがある");

  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_MISSING_GRAMMAR_TARGET");
});

