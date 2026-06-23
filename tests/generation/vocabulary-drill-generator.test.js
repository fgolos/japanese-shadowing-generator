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
      fullReadingCorrect: true,
      latinPronunciationsCorrect: true,
      pronunciationsConsistent: true,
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
            fullReadingCorrect: true,
            latinPronunciationsCorrect: true,
            pronunciationsConsistent: true,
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

test("free-topic vocabulary drill rejects responses when topicRelevant is missing", async () => {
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
            // topicRelevant intentionally omitted to verify strict check contract.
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
  assert.ok((result.diagnostics || []).includes("validation_error_max_attempts"));
});

test("manual vocabulary drill rejects responses when requestedTermPreserved is missing", async () => {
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

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  assert.ok((result.diagnostics || []).includes("validation_error_max_attempts"));
});

test("free-topic vocabulary drill allows zero lexical overlap with warning", async () => {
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

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.ok((result.diagnostics || []).includes("topic_relevance_lexical_warning"));
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("only 0/7 items contain topic tokens")));
});

test("semantically related vocabulary does not require literal topic-token overlap", async () => {
  const items = [
    {
      id: "item-1",
      wordJa: "土",
      readingKana: "つち",
      meaningEn: "soil",
      collocationJa: "土を耕す。",
      collocationMeaningEn: "till the soil.",
      exampleJa: "春になると畑の土を耕します。",
      exampleEn: "In spring, I till the field soil."
    },
    {
      id: "item-2",
      wordJa: "水やり",
      readingKana: "みずやり",
      meaningEn: "watering",
      collocationJa: "花に水やりをする。",
      collocationMeaningEn: "water the flowers.",
      exampleJa: "朝に花に水やりをします。",
      exampleEn: "I water the flowers in the morning."
    },
    {
      id: "item-3",
      wordJa: "剪定",
      readingKana: "せんてい",
      meaningEn: "pruning",
      collocationJa: "枝を剪定する。",
      collocationMeaningEn: "prune branches.",
      exampleJa: "冬に木の枝を剪定します。",
      exampleEn: "In winter, I prune tree branches."
    },
    {
      id: "item-4",
      wordJa: "苗",
      readingKana: "なえ",
      meaningEn: "seedling",
      collocationJa: "苗を植える。",
      collocationMeaningEn: "plant seedlings.",
      exampleJa: "新しい苗を花壇に植えました。",
      exampleEn: "I planted new seedlings in the flower bed."
    },
    {
      id: "item-5",
      wordJa: "肥料",
      readingKana: "ひりょう",
      meaningEn: "fertilizer",
      collocationJa: "肥料をまく。",
      collocationMeaningEn: "spread fertilizer.",
      exampleJa: "月に一度肥料をまきます。",
      exampleEn: "I spread fertilizer once a month."
    },
    {
      id: "item-6",
      wordJa: "雑草",
      readingKana: "ざっそう",
      meaningEn: "weed",
      collocationJa: "雑草を抜く。",
      collocationMeaningEn: "pull weeds.",
      exampleJa: "雨の後は雑草を抜きます。",
      exampleEn: "After rain, I pull weeds."
    },
    {
      id: "item-7",
      wordJa: "収穫",
      readingKana: "しゅうかく",
      meaningEn: "harvest",
      collocationJa: "野菜を収穫する。",
      collocationMeaningEn: "harvest vegetables.",
      exampleJa: "秋に野菜を収穫します。",
      exampleEn: "I harvest vegetables in autumn."
    }
  ];

  const adapter = {
    async generatePass1() {
      return {
        rawOutput: JSON.stringify({ items })
      };
    },
    async reviewVocabularyDrill(request) {
      return {
        rawOutput: JSON.stringify(buildReview(request.items, {
          checks: {
            topicRelevant: true
          }
        }))
      };
    }
  };

  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "gardening",
    contentSource: "free_topic",
    targetDurationSec: 300,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.ok((result.diagnostics || []).includes("topic_relevance_lexical_warning"));
});

test("reviewer topic rejection regenerates candidates", async () => {
  const firstItems = buildFreeTopicItems().map((item) => ({ ...item }));
  const secondItems = buildFreeTopicItems().map((item) => ({ ...item }));
  let generationCalls = 0;
  let reviewCalls = 0;

  const adapter = {
    async generatePass1() {
      generationCalls += 1;
      return {
        rawOutput: JSON.stringify({
          items: generationCalls === 1 ? firstItems : secondItems
        })
      };
    },
    async reviewVocabularyDrill(request) {
      reviewCalls += 1;
      if (reviewCalls === 1) {
        return {
          rawOutput: JSON.stringify(request.items.map((item, index) => ({
            id: item.id,
            valid: index !== 0,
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
              topicRelevant: index !== 0
            },
            reason: index === 0 ? "off-topic" : null
          })))
        };
      }
      return {
        rawOutput: JSON.stringify(buildReview(request.items, {
          checks: {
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
  assert.equal(generationCalls, 2);
  assert.equal(reviewCalls, 2);
});

test("manual short list remains valid and reports profile shortfall", async () => {
  const adapter = {
    async generatePass1() {
      return {
        rawOutput: JSON.stringify({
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
            }
          ]
        })
      };
    },
    async reviewVocabularyDrill(request) {
      return {
        rawOutput: JSON.stringify(buildReview(request.items, {
          checks: {
            requestedTermPreserved: true
          }
        }))
      };
    }
  };

  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "週末",
    targetDurationSec: 300,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("manual_list_short_of_profile")));
});

test("manual list above the old duration capacity now succeeds (5 terms at 180s)", async () => {
  // OLD CONTRACT (now corrected): the generator rejected a manual list whose
  // length exceeded the duration profile (180s -> 4 items). Supplied terms are
  // authoritative, so this Phase 6 case must now generate successfully.
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "mock" }, {});
  const result = await generator.generate({
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "一\n二\n三\n四\n五",
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.ok((result.diagnostics || []).includes("item_count=5"));
});

test("manual list of eight terms at 300s succeeds and preserves every term", async () => {
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "mock" }, {});
  const result = await generator.generate({
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "りんご\nみかん\nぶどう\nもも\nなし\nかき\nいちご\nメロン",
    targetDurationSec: 300,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.ok((result.diagnostics || []).includes("item_count=8"));
});

test("manual list beyond the absolute safety cap remains a clear error", async () => {
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "mock" }, {});
  const vocabularyTerms = Array.from({ length: 51 }, (_, i) => `語${i}`).join("\n");
  const result = await generator.generate({
    contentSource: "manual_vocabulary_list",
    vocabularyTerms,
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("maximum supported size")));
});

test("manual list accepts arbitrary English terms under unified vocabulary policy", async () => {
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "mock" }, {});
  const result = await generator.generate({
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "garden",
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });

  // Unified policy accepts arbitrary English terms at structural level.
  // Linguistic review process handles appropriateness.
  assert.equal(result.ok, true);
  assert.ok(result.episode);
});

test("manual list accepts supported Latin-script Japanese terms", async () => {
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "mock" }, {});
  const result = await generator.generate({
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "AI\nSNS\nWi-Fi\nTシャツ",
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.episode.title, "Vocabulary Drill");
});

test("manual vocabulary drill metadata is deterministic", async () => {
  const adapter = {
    async generatePass1() {
      return {
        rawOutput: JSON.stringify({
          title: "provider title should be ignored",
          focusEn: "provider focus should be ignored",
          focusJa: "無視されるべきです。",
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
            requestedTermPreserved: true
          }
        }))
      };
    }
  };

  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "weekend routine",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "週末\n散歩",
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.episode.title, "Vocabulary Drill");
  assert.equal(result.episode.sections[0].steps[0].text, "Review and practise your selected vocabulary items.");
  assert.equal(result.episode.sections[0].steps[1].text, "選んだ語彙を練習します。");
});

// --- Part B: generated manual items must match requested terms exactly-once and in order ---

const PART_B_ITEMS = {
  週末: {
    id: "item-week", wordJa: "週末", readingKana: "しゅうまつ", meaningEn: "weekend",
    collocationJa: "週末を過ごす。", collocationMeaningEn: "spend the weekend.",
    exampleJa: "週末は家でゆっくり過ごします。", exampleEn: "I spend the weekend relaxing at home."
  },
  散歩: {
    id: "item-walk", wordJa: "散歩", readingKana: "さんぽ", meaningEn: "walk",
    collocationJa: "公園を散歩する。", collocationMeaningEn: "take a walk in the park.",
    exampleJa: "午後に公園を散歩します。", exampleEn: "I take a walk in the park in the afternoon."
  },
  料理: {
    id: "item-cook", wordJa: "料理", readingKana: "りょうり", meaningEn: "cooking",
    collocationJa: "夕食を料理する。", collocationMeaningEn: "cook dinner.",
    exampleJa: "週末の夜は家で夕食を料理します。", exampleEn: "I cook dinner at home on weekend nights."
  },
  掃除: {
    id: "item-clean", wordJa: "掃除", readingKana: "そうじ", meaningEn: "cleaning",
    collocationJa: "部屋を掃除する。", collocationMeaningEn: "clean the room.",
    exampleJa: "週末に部屋を掃除して片づけます。", exampleEn: "I clean and tidy my room on the weekend."
  }
};

function buildManualGeneratedAdapter(generatedTerms) {
  // The provider returns one item per requested generated term, in the given
  // order, each a distinct object so ids do not collide.
  const items = generatedTerms.map((term, index) => ({
    ...PART_B_ITEMS[term],
    id: `${PART_B_ITEMS[term].id}-${index}`
  }));
  return {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items }) };
    },
    async reviewVocabularyDrill(request) {
      return {
        rawOutput: JSON.stringify(buildReview(request.items, {
          checks: { requestedTermPreserved: true }
        }))
      };
    }
  };
}

async function runManualGeneration(generatedTerms) {
  const generator = createVocabularyDrillGenerator(
    { GENERATION_MODE: "real" },
    { adapter: buildManualGeneratedAdapter(generatedTerms) }
  );
  return generator.generate({
    topic: "selected vocabulary",
    contentSource: "manual_vocabulary_list",
    // Requested manual order: 週末, 散歩, 料理.
    vocabularyTerms: "週末\n散歩\n料理",
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });
}

test("manual generation accepts provider items matching requested terms exactly and in order", async () => {
  const result = await runManualGeneration(["週末", "散歩", "料理"]);
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.ok((result.diagnostics || []).includes("item_count=3"));
});

test("manual generation rejects reordered provider items", async () => {
  // [散歩, 週末, 料理] vs requested [週末, 散歩, 料理] — an order mismatch.
  const result = await runManualGeneration(["散歩", "週末", "料理"]);
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("order mismatch")));
});

test("manual generation rejects duplicated provider items", async () => {
  // [週末, 週末, 散歩, 料理] — duplicate term and a count mismatch (4 vs 3). A
  // duplicate surface is rejected (whether by structural or preservation checks),
  // so the generation fails after exhausting its retries.
  const result = await runManualGeneration(["週末", "週末", "散歩", "料理"]);
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("generation_failed_after_3_attempts")));
});

test("manual generation rejects provider output missing a requested term", async () => {
  // [週末, 散歩] vs requested [週末, 散歩, 料理] — count mismatch (2 vs 3).
  const result = await runManualGeneration(["週末", "散歩"]);
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("count mismatch")));
});

test("manual generation rejects provider output with an additional term", async () => {
  // [週末, 散歩, 料理, 掃除] vs requested [週末, 散歩, 料理] — count mismatch (4 vs 3).
  const result = await runManualGeneration(["週末", "散歩", "料理", "掃除"]);
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("count mismatch")));
});

test("free-topic mixed Japanese+Latin topic keeps intros contract-safe", async () => {
  const items = buildFreeTopicItems();
  const adapter = {
    async generatePass1() {
      return {
        rawOutput: JSON.stringify({
          title: "provider title should be ignored",
          focusEn: "provider focus should be ignored",
          focusJa: "無視されるべきです。",
          items
        })
      };
    },
    async reviewVocabularyDrill(request) {
      return {
        rawOutput: JSON.stringify(buildReview(request.items, {
          checks: {
            topicRelevant: true
          }
        }))
      };
    }
  };

  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "SNS広告",  // Japanese topic with Latin segment
    contentSource: "free_topic",
    targetDurationSec: 300,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.equal(result.episode.title, "Vocabulary Drill: SNS広告");
  // focusEn should be generic for Japanese topics
  assert.match(result.episode.sections[0].steps[0].text, /Learn and practise useful vocabulary for this topic\./);
  // Verify no Japanese characters in English narrator step
  assert.equal(/[\u4E00-\u9FFF\u3040-\u309F\u30A0-\u30FF]/.test(result.episode.sections[0].steps[0].text), false, "English narrator step must not contain Japanese characters");
  // Japanese intro must stay Japanese-only (no Latin letters)
  assert.equal(result.episode.sections[0].steps[1].text, "このテーマに関する語彙を練習します。");
  assert.equal(/[A-Za-z]/.test(result.episode.sections[0].steps[1].text), false, "Japanese speaker step must not contain English letters");
});

test("free-topic vocabulary drill metadata is deterministic", async () => {
  const items = buildFreeTopicItems();
  const adapter = {
    async generatePass1() {
      return {
        rawOutput: JSON.stringify({
          title: "provider title should be ignored",
          focusEn: "provider focus should be ignored",
          focusJa: "無視されるべきです。",
          items
        })
      };
    },
    async reviewVocabularyDrill(request) {
      return {
        rawOutput: JSON.stringify(buildReview(request.items, {
          checks: {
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
  assert.equal(result.episode.sections[0].steps[0].text, "Learn and practise useful vocabulary for weekend routine.");
  assert.equal(result.episode.sections[0].steps[1].text, "このテーマに関する語彙を練習します。");
});