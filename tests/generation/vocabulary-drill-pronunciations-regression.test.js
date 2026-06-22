const test = require("node:test");
const assert = require("node:assert/strict");

const { createVocabularyDrillGenerator } = require("../../server/generation/vocabularyDrillGenerator");

function buildValidReview(items) {
  return items.map((item) => ({
    id: item.id,
    valid: true,
    checks: {
      fullReadingCorrect: true,
      latinPronunciationsCorrect: true,
      pronunciationsConsistent: true,
      meaningAccurate: true,
      collocationNatural: true,
      exampleUsesIntendedSense: true,
      exampleMeaningAligned: true,
      naturalJapanese: true,
      learnerLevelAppropriate: true,
      topicRelevant: true
    },
    reason: null
  }));
}

test("SNS広告 real generation uses reviewed pronunciation plan without mutation", async () => {
  const providerItems = [
    {
      id: "item-1",
      wordJa: "SNS広告",
      readingKana: "えすえぬえすこうこく",
      pronunciations: [{ surface: "SNS", readingKana: "えすえぬえす" }],
      meaningEn: "social media advertising",
      collocationJa: "SNS広告を見る。",
      collocationMeaningEn: "view social media ads.",
      exampleJa: "毎朝SNS広告を確認します。",
      exampleEn: "I check social media ads every morning."
    },
    {
      id: "item-2",
      wordJa: "宣伝",
      readingKana: "せんでん",
      pronunciations: [{ surface: "SNS", readingKana: "えすえぬえす" }],
      meaningEn: "promotion",
      collocationJa: "宣伝をする。",
      collocationMeaningEn: "do promotion.",
      exampleJa: "会社はSNSで宣伝しています。",
      exampleEn: "The company is promoting on SNS."
    },
    {
      id: "item-3",
      wordJa: "フォロワー",
      readingKana: "ふぉろわー",
      pronunciations: [],
      meaningEn: "followers",
      collocationJa: "フォロワーが増える。",
      collocationMeaningEn: "followers increase.",
      exampleJa: "面白い投稿でフォロワーが増えました。",
      exampleEn: "Followers increased with interesting posts."
    },
    {
      id: "item-4",
      wordJa: "クリック",
      readingKana: "くりっく",
      pronunciations: [{ surface: "SNS", readingKana: "えすえぬえす" }],
      meaningEn: "click",
      collocationJa: "クリックを増やす。",
      collocationMeaningEn: "increase clicks.",
      exampleJa: "SNS広告でクリックを増やしました。",
      exampleEn: "We increased clicks with SNS ads."
    },
    {
      id: "item-5",
      wordJa: "広告主",
      readingKana: "こうこくぬし",
      pronunciations: [],
      meaningEn: "advertiser",
      collocationJa: "広告主になる。",
      collocationMeaningEn: "become an advertiser.",
      exampleJa: "広告主は予算を管理します。",
      exampleEn: "Advertisers manage budgets."
    },
    {
      id: "item-6",
      wordJa: "配信",
      readingKana: "はいしん",
      pronunciations: [],
      meaningEn: "delivery",
      collocationJa: "広告を配信する。",
      collocationMeaningEn: "deliver ads.",
      exampleJa: "夜に広告を配信します。",
      exampleEn: "We deliver ads at night."
    },
    {
      id: "item-7",
      wordJa: "ターゲット",
      readingKana: "たーげっと",
      pronunciations: [],
      meaningEn: "target",
      collocationJa: "ターゲットを決める。",
      collocationMeaningEn: "decide a target.",
      exampleJa: "ターゲットを明確にします。",
      exampleEn: "We clarify the target."
    }
  ];
  const originalSnapshot = JSON.parse(JSON.stringify(providerItems));

  const adapter = {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items: providerItems }) };
    },
    async reviewVocabularyDrill(request) {
      return { rawOutput: JSON.stringify(buildValidReview(request.items)) };
    }
  };

  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "SNS advertising",
    contentSource: "free_topic",
    learnerLevel: "genki_16",
    targetDurationSec: 300
  });

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  const practice = result.episode.sections.find((s) => s.type === "vocabulary_practice").steps;

  assert.equal(practice.find((s) => s.id === "vp-item-1-word-clear").pronunciation_kana, "えすえぬえすこうこく");
  assert.equal(practice.find((s) => s.id === "vp-item-1-collocation-clear").speechText, "えすえぬえす広告を見る。");
  assert.equal(practice.find((s) => s.id === "vp-item-1-example-clear").speechText, "毎朝えすえぬえす広告を確認します。");

  assert.equal(practice.find((s) => s.id === "vp-item-1-collocation-clear").text, "SNS広告を見る。");
  assert.equal(practice.find((s) => s.id === "vp-item-1-example-clear").text, "毎朝SNS広告を確認します。");

  for (const step of practice) {
    if (step.speechText) {
      assert.equal(/[A-Za-z]/.test(step.speechText), false, `unresolved Latin in speechText: ${step.id}`);
    }
  }

  assert.deepEqual(providerItems, originalSnapshot, "provider pronunciation data was mutated");
});

test("arbitrary new term ChatGPT活用法 works without source-code changes", async () => {
  const items = [
    {
      id: "item-1",
      wordJa: "ChatGPT活用法",
      readingKana: "ちゃっとじーぴーてぃーかつようほう",
      pronunciations: [{ surface: "ChatGPT", readingKana: "ちゃっとじーぴーてぃー" }],
      meaningEn: "ChatGPT usage methods",
      collocationJa: "ChatGPT活用法を学ぶ。",
      collocationMeaningEn: "learn ChatGPT usage methods.",
      exampleJa: "授業でChatGPT活用法を試した。",
      exampleEn: "I tried ChatGPT usage methods in class."
    },
    {
      id: "item-2",
      wordJa: "要点",
      readingKana: "ようてん",
      pronunciations: [],
      meaningEn: "key point",
      collocationJa: "要点をまとめる。",
      collocationMeaningEn: "summarize key points.",
      exampleJa: "要点を簡潔にまとめます。",
      exampleEn: "I summarize key points concisely."
    },
    {
      id: "item-3",
      wordJa: "復習",
      readingKana: "ふくしゅう",
      pronunciations: [],
      meaningEn: "review",
      collocationJa: "復習をする。",
      collocationMeaningEn: "do review.",
      exampleJa: "毎日復習を続けます。",
      exampleEn: "I continue review every day."
    },
    {
      id: "item-4",
      wordJa: "理解",
      readingKana: "りかい",
      pronunciations: [],
      meaningEn: "understanding",
      collocationJa: "理解を深める。",
      collocationMeaningEn: "deepen understanding.",
      exampleJa: "練習で理解を深めます。",
      exampleEn: "Practice deepens understanding."
    },
    {
      id: "item-5",
      wordJa: "説明",
      readingKana: "せつめい",
      pronunciations: [],
      meaningEn: "explanation",
      collocationJa: "説明を聞く。",
      collocationMeaningEn: "listen to an explanation.",
      exampleJa: "先生の説明をよく聞きます。",
      exampleEn: "I listen carefully to the teacher's explanation."
    },
    {
      id: "item-6",
      wordJa: "改善",
      readingKana: "かいぜん",
      pronunciations: [],
      meaningEn: "improvement",
      collocationJa: "改善を続ける。",
      collocationMeaningEn: "continue improvements.",
      exampleJa: "少しずつ改善を続けます。",
      exampleEn: "I keep improving little by little."
    },
    {
      id: "item-7",
      wordJa: "実践",
      readingKana: "じっせん",
      pronunciations: [],
      meaningEn: "practice",
      collocationJa: "実践に移す。",
      collocationMeaningEn: "put into practice.",
      exampleJa: "学んだことを実践に移します。",
      exampleEn: "I put what I learned into practice."
    }
  ];

  const adapter = {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items }) };
    },
    async reviewVocabularyDrill(request) {
      return { rawOutput: JSON.stringify(buildValidReview(request.items)) };
    }
  };

  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "study methods",
    contentSource: "free_topic",
    learnerLevel: "intermediate",
    targetDurationSec: 300
  });

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  const practice = result.episode.sections.find((s) => s.type === "vocabulary_practice").steps;
  assert.equal(practice.find((s) => s.id === "vp-item-1-collocation-clear").speechText, "ちゃっとじーぴーてぃー活用法を学ぶ。");
});

test("missing pronunciation coverage fails instead of guessing", async () => {
  const invalidItems = [
    {
      id: "item-1",
      wordJa: "SNS広告",
      readingKana: "えすえぬえすこうこく",
      pronunciations: [],
      meaningEn: "social media advertising",
      collocationJa: "SNS広告を見る。",
      collocationMeaningEn: "view social media ads.",
      exampleJa: "毎朝SNS広告を確認します。",
      exampleEn: "I check social media ads every morning."
    },
    {
      id: "item-2",
      wordJa: "宣伝",
      readingKana: "せんでん",
      pronunciations: [],
      meaningEn: "promotion",
      collocationJa: "宣伝をする。",
      collocationMeaningEn: "do promotion.",
      exampleJa: "宣伝が重要です。",
      exampleEn: "Promotion is important."
    },
    {
      id: "item-3",
      wordJa: "配信",
      readingKana: "はいしん",
      pronunciations: [],
      meaningEn: "delivery",
      collocationJa: "広告を配信する。",
      collocationMeaningEn: "deliver ads.",
      exampleJa: "夜に広告を配信します。",
      exampleEn: "We deliver ads at night."
    },
    {
      id: "item-4",
      wordJa: "クリック",
      readingKana: "くりっく",
      pronunciations: [],
      meaningEn: "click",
      collocationJa: "クリックを増やす。",
      collocationMeaningEn: "increase clicks.",
      exampleJa: "クリックを増やしたいです。",
      exampleEn: "We want to increase clicks."
    },
    {
      id: "item-5",
      wordJa: "予算",
      readingKana: "よさん",
      pronunciations: [],
      meaningEn: "budget",
      collocationJa: "予算を決める。",
      collocationMeaningEn: "set a budget.",
      exampleJa: "今月の予算を決めます。",
      exampleEn: "I set this month's budget."
    },
    {
      id: "item-6",
      wordJa: "成果",
      readingKana: "せいか",
      pronunciations: [],
      meaningEn: "result",
      collocationJa: "成果を測る。",
      collocationMeaningEn: "measure results.",
      exampleJa: "成果を毎週確認します。",
      exampleEn: "I check results every week."
    },
    {
      id: "item-7",
      wordJa: "分析",
      readingKana: "ぶんせき",
      pronunciations: [],
      meaningEn: "analysis",
      collocationJa: "分析を行う。",
      collocationMeaningEn: "conduct analysis.",
      exampleJa: "毎日データ分析を行います。",
      exampleEn: "I analyze data every day."
    }
  ];

  const adapter = {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items: invalidItems }) };
    },
    async reviewVocabularyDrill(request) {
      return { rawOutput: JSON.stringify(buildValidReview(request.items)) };
    }
  };

  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "SNS advertising",
    contentSource: "free_topic",
    learnerLevel: "intermediate",
    targetDurationSec: 300
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  assert.ok((result.diagnostics || []).some((d) => String(d).includes("missing pronunciation")));
});

test("reuses batch pronunciation for repeated SNS segment across items", async () => {
  const items = [
    {
      id: "item-1",
      wordJa: "SNS広告",
      readingKana: "えすえぬえすこうこく",
      pronunciations: [{ surface: "SNS", readingKana: "えすえぬえす" }],
      meaningEn: "social media advertising",
      collocationJa: "SNS広告を見る。",
      collocationMeaningEn: "view social media ads.",
      exampleJa: "毎朝SNS広告を確認します。",
      exampleEn: "I check social media ads every morning."
    },
    {
      id: "item-2",
      wordJa: "宣伝",
      readingKana: "せんでん",
      pronunciations: [],
      meaningEn: "promotion",
      collocationJa: "宣伝をする。",
      collocationMeaningEn: "do promotion.",
      exampleJa: "会社はSNSで宣伝しています。",
      exampleEn: "The company promotes on SNS."
    },
    {
      id: "item-3",
      wordJa: "配信",
      readingKana: "はいしん",
      pronunciations: [],
      meaningEn: "delivery",
      collocationJa: "広告を配信する。",
      collocationMeaningEn: "deliver ads.",
      exampleJa: "夜に広告を配信します。",
      exampleEn: "We deliver ads at night."
    },
    {
      id: "item-4",
      wordJa: "分析",
      readingKana: "ぶんせき",
      pronunciations: [],
      meaningEn: "analysis",
      collocationJa: "分析を行う。",
      collocationMeaningEn: "conduct analysis.",
      exampleJa: "毎日データ分析を行います。",
      exampleEn: "I analyze data every day."
    },
    {
      id: "item-5",
      wordJa: "予算",
      readingKana: "よさん",
      pronunciations: [],
      meaningEn: "budget",
      collocationJa: "予算を決める。",
      collocationMeaningEn: "set a budget.",
      exampleJa: "今月の予算を決めます。",
      exampleEn: "I set this month's budget."
    },
    {
      id: "item-6",
      wordJa: "クリック",
      readingKana: "くりっく",
      pronunciations: [{ surface: "SNS", readingKana: "えすえぬえす" }],
      meaningEn: "click",
      collocationJa: "クリックを増やす。",
      collocationMeaningEn: "increase clicks.",
      exampleJa: "SNS広告でクリックを増やしました。",
      exampleEn: "We increased clicks with SNS ads."
    },
    {
      id: "item-7",
      wordJa: "成果",
      readingKana: "せいか",
      pronunciations: [],
      meaningEn: "result",
      collocationJa: "成果を測る。",
      collocationMeaningEn: "measure results.",
      exampleJa: "成果を毎週確認します。",
      exampleEn: "I check results every week."
    }
  ];

  const adapter = {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items }) };
    },
    async reviewVocabularyDrill(request) {
      return { rawOutput: JSON.stringify(buildValidReview(request.items)) };
    }
  };

  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "SNS advertising",
    contentSource: "free_topic",
    learnerLevel: "intermediate",
    targetDurationSec: 300
  });

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  const practice = result.episode.sections.find((s) => s.type === "vocabulary_practice").steps;
  assert.equal(
    practice.find((s) => s.id === "vp-item-2-example-clear").speechText,
    "会社はえすえぬえすで宣伝しています。"
  );
});
