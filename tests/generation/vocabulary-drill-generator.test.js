const test = require("node:test");
const assert = require("node:assert/strict");

const { createVocabularyDrillGenerator } = require("../../server/generation/vocabularyDrillGenerator");

function buildFreeTopicItems() {
  return [
    {
      id: "item-1",
      wordJa: "週末",
      readingKana: "しゅうまつ",
      meaningEn: "weekend",
      collocationJa: "週末を過ごす。",
      collocationMeaningEn: "spend the weekend.",
      exampleJa: "週末は家でゆっくり過ごします。",
      exampleEn: "I spend the weekend relaxing at home."
    },
    {
      id: "item-2",
      wordJa: "朝寝坊",
      readingKana: "あさねぼう",
      meaningEn: "sleeping in",
      collocationJa: "朝寝坊をする。",
      collocationMeaningEn: "sleep in.",
      exampleJa: "日曜日は少し朝寝坊をします。",
      exampleEn: "I sleep in a little on Sundays."
    },
    {
      id: "item-3",
      wordJa: "散歩",
      readingKana: "さんぽ",
      meaningEn: "walk",
      collocationJa: "公園を散歩する。",
      collocationMeaningEn: "take a walk in the park.",
      exampleJa: "午後に公園を散歩します。",
      exampleEn: "I take a walk in the park in the afternoon."
    },
    {
      id: "item-4",
      wordJa: "昼寝",
      readingKana: "ひるね",
      meaningEn: "nap",
      collocationJa: "昼寝をする。",
      collocationMeaningEn: "take a nap.",
      exampleJa: "昼ごはんのあとに昼寝をします。",
      exampleEn: "I take a nap after lunch."
    },
    {
      id: "item-5",
      wordJa: "洗濯",
      readingKana: "せんたく",
      meaningEn: "laundry",
      collocationJa: "洗濯をする。",
      collocationMeaningEn: "do laundry.",
      exampleJa: "土曜日の朝に洗濯をします。",
      exampleEn: "I do laundry on Saturday morning."
    },
    {
      id: "item-6",
      wordJa: "料理",
      readingKana: "りょうり",
      meaningEn: "cooking",
      collocationJa: "夕食を料理する。",
      collocationMeaningEn: "cook dinner.",
      exampleJa: "週末の夜は家で夕食を料理します。",
      exampleEn: "I cook dinner at home on weekend nights."
    },
    {
      id: "item-7",
      wordJa: "掃除",
      readingKana: "そうじ",
      meaningEn: "cleaning",
      collocationJa: "部屋を掃除する。",
      collocationMeaningEn: "clean the room.",
      exampleJa: "週末に部屋を掃除して片づけます。",
      exampleEn: "I clean and tidy my room on the weekend."
    }
  ];
}

function buildReview(items, overrides) {
  const sourceOverrides = overrides && typeof overrides === "object" ? overrides : {};
  return items.map((item, index) => ({
    id: item.id,
    valid: sourceOverrides.valid === false && index === 0 ? false : true,
    checks: {
      readingCorrect: true,
      meaningAccurate: true,
      collocationNatural: true,
      exampleUsesIntendedSense: true,
      exampleMeaningAligned: true,
      naturalJapanese: true,
      learnerLevelAppropriate: true,
      ...(sourceOverrides.checks || {})
    },
    reason: sourceOverrides.valid === false && index === 0
      ? (sourceOverrides.reason || "rejected")
      : null
  }));
}

test("free-topic vocabulary drill rejects off-topic reviewed items", async () => {
  const items = buildFreeTopicItems();
  const adapter = {
    async generatePass1() {
      return {
        rawOutput: JSON.stringify({
          title: "irrelevant title",
          focusEn: "irrelevant",
          focusJa: "無関係です。",
          items
        })
      };
    },
    async reviewVocabularyDrill() {
      return {
        rawOutput: JSON.stringify(items.map((item, index) => ({
          id: item.id,
          valid: index !== 0,
          checks: {
            readingCorrect: true,
            meaningAccurate: true,
            collocationNatural: true,
            exampleUsesIntendedSense: true,
            exampleMeaningAligned: true,
            naturalJapanese: true,
            learnerLevelAppropriate: true,
            requestedTermPreserved: true,
            topicRelevant: index !== 0
          },
          reason: index === 0
            ? "items fit a different domain than the requested topic"
            : null
        })))
      };
    }
  };

  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "weekend routine",
    contentSource: "free_topic",
    targetDurationSec: 300,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("review rejected one or more items")));
  assert.ok((result.diagnostics || []).includes("content_rejection"));
});

test("free-topic vocabulary drill accepts reviews when topicRelevant is omitted", async () => {
  const items = buildFreeTopicItems();
  const adapter = {
    async generatePass1() {
      return {
        rawOutput: JSON.stringify({
          title: "ignored",
          focusEn: "ignored",
          focusJa: "無関係です。",
          items
        })
      };
    },
    async reviewVocabularyDrill(request) {
      return {
        rawOutput: JSON.stringify(buildReview(request.items, {
          checks: {
            requestedTermPreserved: true,
            topicRelevant: true
          }
        }))
      };
    }
  };

  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "weekend routine",
    contentSource: "free_topic",
    targetDurationSec: 300,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.episode.title, "Vocabulary Drill: weekend routine");
});

test("manual vocabulary drill normalizes missing topicRelevant to true", async () => {
  const adapter = {
    async generatePass1() {
      return {
        rawOutput: JSON.stringify({
          title: "ignored",
          focusEn: "ignored",
          focusJa: "無関係です。",
          items: [
            {
              id: "item-1",
              wordJa: "週末",
              readingKana: "しゅうまつ",
              meaningEn: "weekend",
              collocationJa: "週末を過ごす。",
              collocationMeaningEn: "spend the weekend.",
              exampleJa: "週末は家でゆっくり過ごします。",
              exampleEn: "I spend the weekend relaxing at home."
            },
            {
              id: "item-2",
              wordJa: "散歩",
              readingKana: "さんぽ",
              meaningEn: "walk",
              collocationJa: "公園を散歩する。",
              collocationMeaningEn: "take a walk in the park.",
              exampleJa: "午後に公園を散歩します。",
              exampleEn: "I take a walk in the park in the afternoon."
            }
          ]
        })
      };
    },
    async reviewVocabularyDrill(request) {
      return {
        rawOutput: JSON.stringify(buildReview(request.items, {
          checks: {
            requestedTermPreserved: true,
            topicRelevant: true
          }
        }))
      };
    }
  };

  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "selected vocabulary",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "週末\n散歩",
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.episode.title, "Vocabulary Drill: selected vocabulary");
});

test("free-topic vocabulary drill rejects items with no topic token overlap", async () => {
  const items = [
    {
      id: "item-1",
      wordJa: "アルバイト",
      readingKana: "あるばいと",
      meaningEn: "part-time job",
      collocationJa: "アルバイトをする。",
      collocationMeaningEn: "work a part-time job.",
      exampleJa: "私はレストランでアルバイトをしています。",
      exampleEn: "I work at a restaurant as a part-time job."
    },
    {
      id: "item-2",
      wordJa: "プレゼン",
      readingKana: "ぷれぜん",
      meaningEn: "presentation",
      collocationJa: "プレゼンをする。",
      collocationMeaningEn: "give a presentation.",
      exampleJa: "明日プレゼンをします。",
      exampleEn: "I will give a presentation tomorrow."
    },
    {
      id: "item-3",
      wordJa: "給料",
      readingKana: "きゅうりょう",
      meaningEn: "salary",
      collocationJa: "給料をもらう。",
      collocationMeaningEn: "receive a salary.",
      exampleJa: "毎月給料をもらいます。",
      exampleEn: "I receive a salary every month."
    },
    {
      id: "item-4",
      wordJa: "残業",
      readingKana: "ざんぎょう",
      meaningEn: "overtime",
      collocationJa: "残業をする。",
      collocationMeaningEn: "work overtime.",
      exampleJa: "今日は残業があります。",
      exampleEn: "I have overtime today."
    },
    {
      id: "item-5",
      wordJa: "会議",
      readingKana: "かいぎ",
      meaningEn: "meeting",
      collocationJa: "会議をする。",
      collocationMeaningEn: "have a meeting.",
      exampleJa: "午前中に会議があります。",
      exampleEn: "There is a meeting in the morning."
    },
    {
      id: "item-6",
      wordJa: "提出",
      readingKana: "ていしゅつ",
      meaningEn: "submission",
      collocationJa: "報告書を提出する。",
      collocationMeaningEn: "submit a report.",
      exampleJa: "火曜日までに報告書を提出する必要があります。",
      exampleEn: "I need to submit the report by Tuesday."
    },
    {
      id: "item-7",
      wordJa: "締め切り",
      readingKana: "しめきり",
      meaningEn: "deadline",
      collocationJa: "締め切りを守る。",
      collocationMeaningEn: "meet a deadline.",
      exampleJa: "締め切りに間に合わないかもしれません。",
      exampleEn: "I might not make the deadline."
    }
  ];

  const adapter = {
    async generatePass1() {
      return {
        rawOutput: JSON.stringify({
          title: "ignored",
          focusEn: "ignored",
          focusJa: "無関係です。",
          items
        })
      };
    },
    async reviewVocabularyDrill(request) {
      return {
        rawOutput: JSON.stringify(buildReview(request.items, {
          checks: {
            requestedTermPreserved: true,
            topicRelevant: true
          }
        }))
      };
    }
  };

  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "weekend routine",
    contentSource: "free_topic",
    targetDurationSec: 300,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("content relevance")), `diagnostics: ${JSON.stringify(result.diagnostics)}`);
});