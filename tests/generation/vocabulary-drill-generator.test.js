const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { createVocabularyDrillGenerator, validateManualTermPreservation } = require("../../server/generation/vocabularyDrillGenerator");
const { validateVocabularyDrillItems } = require("../../server/generation/vocabularyDrillStructuredValidator");
const { createGenerateLessonService } = require("../../server/generation/generateLessonService");
const { sanitizePlannedFailureDiagnostics } = require("../../server/generation/plannedFailureDiagnostics");
const { buildVocabularyReviewPrompt } = require("../../server/generation/vocabularyDrillLinguisticReviewer");

// Extract the JSON example block embedded in a review prompt and parse it. The
// example sits between the "strict JSON only" marker and the trailing "Return
// ONLY valid JSON" instruction.
function parseReviewPromptExample(prompt) {
  const startMarker = "Example response format (strict JSON only, no prose):";
  const endMarker = "Return ONLY valid JSON.";
  const startIdx = prompt.indexOf(startMarker);
  const endIdx = prompt.indexOf(endMarker);
  assert.notEqual(startIdx, -1, "prompt must contain the example marker");
  assert.notEqual(endIdx, -1, "prompt must contain the closing instruction");
  const exampleText = prompt.slice(startIdx + startMarker.length, endIdx).trim();
  return JSON.parse(exampleText);
}

test("manual review prompt example is strict, parseable JSON with mode-specific checks", () => {
  const prompt = buildVocabularyReviewPrompt(
    {
      source: "manual_vocabulary_list",
      topic: "cinema",
      learnerLevel: "intermediate",
      requestedItems: [
        { requestedValue: "切符", mode: "exact_term" },
        { requestedValue: "ticket", mode: "requested_concept" }
      ]
    },
    [
      { id: "item-1", wordJa: "切符", readingKana: "きっぷ", pronunciations: [], meaningEn: "ticket", collocationJa: "切符を買う。", collocationMeaningEn: "buy a ticket.", exampleJa: "駅で切符を買う。", exampleEn: "Buy a ticket at the station." },
      { id: "item-2", wordJa: "座席", readingKana: "ざせき", pronunciations: [], meaningEn: "seat", collocationJa: "座席に座る。", collocationMeaningEn: "sit in a seat.", exampleJa: "座席に座る。", exampleEn: "Sit in a seat." }
    ]
  );
  const parsed = parseReviewPromptExample(prompt);
  assert.ok(Array.isArray(parsed));
  // Two separate valid examples: one exact_term, one requested_concept; the
  // other mode's check never appears on the same item.
  assert.equal(Object.prototype.hasOwnProperty.call(parsed[0].checks, "exactTermPreserved"), true);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed[0].checks, "requestedConceptAligned"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed[1].checks, "requestedConceptAligned"), true);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed[1].checks, "exactTermPreserved"), false);
});

test("free-topic review prompt example is strict, parseable JSON with topicRelevant", () => {
  const prompt = buildVocabularyReviewPrompt(
    { source: "free_topic", topic: "weekend", learnerLevel: "intermediate" },
    [
      { id: "item-1", wordJa: "週末", readingKana: "しゅうまつ", pronunciations: [], meaningEn: "weekend", collocationJa: "週末を過ごす。", collocationMeaningEn: "spend the weekend.", exampleJa: "週末は休む。", exampleEn: "I rest on weekends." }
    ]
  );
  const parsed = parseReviewPromptExample(prompt);
  assert.ok(Array.isArray(parsed));
  assert.equal(Object.prototype.hasOwnProperty.call(parsed[0].checks, "topicRelevant"), true);
});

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

// Manual-mode review fixture: each item carries the source-specific check that
// matches its own requested mode (exact_term -> exactTermPreserved,
// requested_concept -> requestedConceptAligned), read from the review context.
function buildManualReview(request) {
  const itemModes = (request.context && Array.isArray(request.context.itemModes))
    ? request.context.itemModes
    : [];
  return request.items.map((item, index) => {
    const mode = itemModes[index] || "exact_term";
    const sourceCheck = mode === "requested_concept"
      ? { requestedConceptAligned: true }
      : { exactTermPreserved: true };
    return {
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
        ...sourceCheck
      },
      reason: null
    };
  });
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
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("vocabulary_review_rejected")));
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

test("manual vocabulary drill rejects responses when the per-item mode check is missing", async () => {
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
    vocabularyItemModes: ["exact_term", "exact_term"],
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
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("topic_relevance_lexical relevant=0 total=7")));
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
        rawOutput: JSON.stringify(buildManualReview(request))
      };
    }
  };

  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "週末",
    vocabularyItemModes: ["exact_term"],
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
    vocabularyItemModes: ["exact_term", "exact_term", "exact_term", "exact_term", "exact_term"],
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
    vocabularyItemModes: Array.from({ length: 8 }, () => "exact_term"),
    targetDurationSec: 300,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.ok((result.diagnostics || []).includes("item_count=8"));
});

test("long mode generates more unique vocabulary items without replay passes", async () => {
  // Content volume is chosen up front by practiceLength: long auto-generates
  // strictly more UNIQUE vocabulary items than normal, which generates more than
  // short. There is no replay-pass duplication — every item is a distinct term.
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "mock" }, {});
  const expected = { short: 5, normal: 7, long: 10 };
  const counts = {};
  for (const practiceLength of ["short", "normal", "long"]) {
    const result = await generator.generate({
      source: "free_topic",
      topic: "weekend routine",
      learnerLevel: "intermediate",
      practiceLength
    });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const section = result.episode.sections.find((s) => s.type === "vocabulary_practice");
    const words = section.steps
      .filter((step) => /^vp-item-\d+-word-clear$/.test(step.id))
      .map((step) => step.text);
    counts[practiceLength] = words.length;
    assert.equal(words.length, expected[practiceLength], `${practiceLength} must generate ${expected[practiceLength]} vocabulary items`);
    const uniqueWords = new Set(words);
    assert.equal(uniqueWords.size, words.length, `${practiceLength} vocabulary items must be unique (no replay passes)`);
  }
  assert.ok(counts.short < counts.normal, "short generates fewer items than normal");
  assert.ok(counts.normal < counts.long, "long generates more items than normal");
});

test("manual list beyond the absolute safety cap remains a clear error", async () => {
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "mock" }, {});
  const vocabularyTerms = Array.from({ length: 51 }, (_, i) => `語${i}`).join("\n");
  const result = await generator.generate({
    contentSource: "manual_vocabulary_list",
    vocabularyTerms,
    vocabularyItemModes: Array.from({ length: 51 }, () => "exact_term"),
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
    vocabularyItemModes: ["exact_term"],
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
    vocabularyItemModes: ["exact_term", "exact_term", "exact_term", "exact_term"],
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
        rawOutput: JSON.stringify(buildManualReview(request))
      };
    }
  };

  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "weekend routine",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "週末\n散歩",
    vocabularyItemModes: ["exact_term", "exact_term"],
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
        rawOutput: JSON.stringify(buildManualReview(request))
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
    vocabularyItemModes: ["exact_term", "exact_term", "exact_term"],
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
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("manual_term_order_mismatch_at_position")));
  // The raw requested/generated terms must never be echoed into diagnostics.
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("週末"), false);
  assert.equal(serialized.includes("散歩"), false);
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
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("manual_item_count_mismatch")));
});

test("manual generation rejects provider output with an additional term", async () => {
  // [週末, 散歩, 料理, 掃除] vs requested [週末, 散歩, 料理] — count mismatch (4 vs 3).
  const result = await runManualGeneration(["週末", "散歩", "料理", "掃除"]);
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("manual_item_count_mismatch")));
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

// --- Part C: requested concepts (non-Japanese glosses) produce one JP item each ---

function buildConceptItem(id, wordJa, readingKana) {
  return {
    id,
    wordJa,
    readingKana,
    meaningEn: `meaning ${id}`,
    collocationJa: `${wordJa}を買う。`,
    collocationMeaningEn: `buy ${id}.`,
    exampleJa: `映画の${wordJa}を予約しました。`,
    exampleEn: `I reserved the cinema ${id}.`
  };
}

function buildConceptAdapter(generatedWords) {
  const items = generatedWords.map((wordJa, index) =>
    buildConceptItem(`item-${index + 1}`, wordJa, ["きっぷ", "がめん", "せき", "そら"][index] || "ご"));
  return {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items }) };
    },
    async reviewVocabularyDrill(request) {
      return { rawOutput: JSON.stringify(buildManualReview(request)) };
    }
  };
}

test("requested concepts ticket/screen/seat produce three Japanese items in order", async () => {
  const generator = createVocabularyDrillGenerator(
    { GENERATION_MODE: "real" },
    { adapter: buildConceptAdapter(["切符", "画面", "座席"]) }
  );
  const result = await generator.generate({
    topic: "cinema",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "ticket\nscreen\nseat",
    vocabularyItemModes: ["requested_concept", "requested_concept", "requested_concept"],
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.ok((result.diagnostics || []).includes("item_count=3"));
  assert.ok((result.diagnostics || []).some((d) => String(d).includes("requested_concept_count=3")));
});

test("requested concepts do not require wordJa to equal the English concept", async () => {
  const generator = createVocabularyDrillGenerator(
    { GENERATION_MODE: "real" },
    { adapter: buildConceptAdapter(["切符", "画面", "座席"]) }
  );
  const result = await generator.generate({
    topic: "travel",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "airport\nticket\nreservation",
    vocabularyItemModes: ["requested_concept", "requested_concept", "requested_concept"],
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
});

test("mixed exact terms are preserved byte-identically while concepts are realized", async () => {
  const generator = createVocabularyDrillGenerator(
    { GENERATION_MODE: "real" },
    { adapter: buildConceptAdapter(["晴れ", "画面"]) }
  );
  const result = await generator.generate({
    topic: "weather",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "晴れ\ncloud",
    vocabularyItemModes: ["exact_term", "requested_concept"],
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
});

test("concept count mismatch fails closed", async () => {
  const generator = createVocabularyDrillGenerator(
    { GENERATION_MODE: "real" },
    { adapter: buildConceptAdapter(["切符", "画面"]) }
  );
  const result = await generator.generate({
    topic: "cinema",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "ticket\nscreen\nseat",
    vocabularyItemModes: ["requested_concept", "requested_concept", "requested_concept"],
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
});

// --- Part 1: the generator independently rejects missing/misaligned modes ---

test("manual list with missing vocabularyItemModes fails closed (no silent exact_term default)", async () => {
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "mock" }, {});
  const result = await generator.generate({
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "ticket\nseat",
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  assert.ok((result.diagnostics || []).includes("vocabulary_item_modes_invalid"));
});

test("manual list with misaligned vocabularyItemModes fails closed", async () => {
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "mock" }, {});
  const shortResult = await generator.generate({
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "ticket\nseat\nscreen",
    vocabularyItemModes: ["exact_term", "exact_term"],
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });
  assert.equal(shortResult.ok, false);
  assert.ok((shortResult.diagnostics || []).includes("vocabulary_item_modes_invalid"));

  const unknownResult = await generator.generate({
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "ticket\nseat",
    vocabularyItemModes: ["exact_term", "not_a_mode"],
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });
  assert.equal(unknownResult.ok, false);
  assert.ok((unknownResult.diagnostics || []).includes("vocabulary_item_modes_invalid"));
});

test("free_topic with non-empty vocabularyItemModes fails closed", async () => {
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "mock" }, {});
  const result = await generator.generate({
    topic: "weekend routine",
    contentSource: "free_topic",
    vocabularyItemModes: ["exact_term"],
    targetDurationSec: 300,
    learnerLevel: "intermediate"
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  assert.ok((result.diagnostics || []).includes("vocabulary_item_modes_unexpected_for_free_topic"));
});

// --- Part 2: provenance diagnostics never leak raw supplied concepts ---

test("requested_concept diagnostics never echo the raw supplied concept or generated word", async () => {
  const generator = createVocabularyDrillGenerator(
    { GENERATION_MODE: "real" },
    { adapter: buildConceptAdapter(["切符", "画面", "座席"]) }
  );
  const result = await generator.generate({
    topic: "cinema",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "ticket\nscreen\nseat",
    vocabularyItemModes: ["requested_concept", "requested_concept", "requested_concept"],
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  const diagnosticsText = (result.diagnostics || []).join("\n");
  // No raw requested value (English concept) and no generated Japanese word.
  for (const raw of ["ticket", "screen", "seat", "切符", "画面", "座席"]) {
    assert.equal(diagnosticsText.includes(raw), false, `diagnostics leaked: ${raw}`);
  }
  // The old leaky provenance form must be gone; the safe count remains.
  assert.equal(diagnosticsText.includes("concept_provenance="), false);
  assert.ok((result.diagnostics || []).includes("requested_concept_count=3"));
});

// --- Part 3: sentinel secrets never appear in any returned diagnostics ---
//
// Each test plants a unique sentinel in a different untrusted location (an exact
// requested term, a requested concept, a generated wordJa, a reviewer reason,
// and raw provider output) and asserts that the sentinel never appears anywhere
// in the COMPLETE serialized returned object (not just one diagnostics array).
// This proves raw vocabulary/provider/reviewer values are not echoed into public
// diagnostics, logs, orchestration failures, or evaluation-safe metadata.

const SECRET_EXACT_TERM_91 = "SECRET_EXACT_TERM_91";
const SECRET_CONCEPT_92 = "SECRET_CONCEPT_92";
const SECRET_GENERATED_WORD_93 = "SECRET_GENERATED_WORD_93";
const SECRET_REVIEW_REASON_94 = "SECRET_REVIEW_REASON_94";
const SECRET_PROVIDER_OUTPUT_95 = "SECRET_PROVIDER_OUTPUT_95";

const UNSAFE_DIAGNOSTIC_FORMS = [
  "raw_sample=",
  "rejected_items=",
  "duplicate generated manual term",
  "missing requested manual term",
  "manual term order mismatch"
];

function assertNoUnsafeForms(serialized) {
  for (const form of UNSAFE_DIAGNOSTIC_FORMS) {
    assert.equal(serialized.includes(form), false, `serialized result contained unsafe form: ${form}`);
  }
}

test("sentinel: raw provider output is never echoed on a parse failure", async () => {
  const adapter = {
    async generatePass1() {
      // Non-JSON output carrying a sentinel secret triggers the parse-error path.
      return { rawOutput: `not valid json ${SECRET_PROVIDER_OUTPUT_95} {{` };
    },
    async reviewVocabularyDrill(request) {
      return { rawOutput: JSON.stringify(buildReview(request.items, { checks: { topicRelevant: true } })) };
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
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(SECRET_PROVIDER_OUTPUT_95), false);
  assertNoUnsafeForms(serialized);
  // A stable parse-error code with safe length metadata is surfaced instead.
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("vocabulary_provider_parse_error")));
});

test("sentinel: reviewer rejection reasons are never echoed into public diagnostics", async () => {
  // Provider returns items that match the requested terms exactly, so the run
  // reaches the reviewer; the reviewer rejects item-1 with a reason carrying a
  // sentinel secret. The old diagnostics echoed reviewer reasons and the
  // provider-controlled item ID; the sanitized form exposes only a numeric
  // generated-item position.
  const providerItems = [
    { ...PART_B_ITEMS["週末"], id: "item-1" },
    { ...PART_B_ITEMS["散歩"], id: "item-2" }
  ];
  const adapter = {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items: providerItems }) };
    },
    async reviewVocabularyDrill(request) {
      const reviews = buildManualReview(request);
      reviews[0] = {
        ...reviews[0],
        valid: false,
        reason: SECRET_REVIEW_REASON_94,
        checks: { ...reviews[0].checks, exactTermPreserved: false }
      };
      return { rawOutput: JSON.stringify(reviews) };
    }
  };
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "selected vocabulary",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "週末\n散歩",
    vocabularyItemModes: ["exact_term", "exact_term"],
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(SECRET_REVIEW_REASON_94), false);
  assertNoUnsafeForms(serialized);
  // Public diagnostics expose only stable codes, a count, and numeric
  // generated-item positions — never the provider-controlled item ID.
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("vocabulary_review_rejected")));
  assert.ok((result.diagnostics || []).some((entry) => /vocabulary_review_rejected_at_position=\d+/.test(String(entry))));
  assert.equal((result.diagnostics || []).some((entry) => /item_id=/.test(String(entry))), false);
});

test("sentinel: a generated wordJa value is never echoed on a preservation failure", async () => {
  // A fully-valid Latin-script vocabulary item whose wordJa carries the sentinel.
  // It passes structural validation (single covered pronunciation), then fails
  // manual preservation because it does not match the requested exact term at
  // its position. The old preservation diagnostic echoed this generated word.
  const sentinelItem = {
    id: "item-1",
    wordJa: SECRET_GENERATED_WORD_93,
    readingKana: "せ",
    pronunciations: [{ surface: SECRET_GENERATED_WORD_93, readingKana: "せ" }],
    meaningEn: "sentinel word",
    collocationJa: "これはテストです。",
    collocationMeaningEn: "This is a test.",
    exampleJa: "これは少し長いテストの文です。",
    exampleEn: "This is a slightly longer test sentence."
  };
  const providerItems = [sentinelItem, { ...PART_B_ITEMS["散歩"], id: "item-2" }];
  const adapter = {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items: providerItems }) };
    },
    async reviewVocabularyDrill(request) {
      return { rawOutput: JSON.stringify(buildManualReview(request)) };
    }
  };
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "selected vocabulary",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "週末\n散歩",
    vocabularyItemModes: ["exact_term", "exact_term"],
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(SECRET_GENERATED_WORD_93), false);
  assertNoUnsafeForms(serialized);
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("manual_term_order_mismatch_at_position")));
});

test("sentinel: an exact requested term is never echoed on an order-mismatch failure", async () => {
  // The requested exact term carries a sentinel. The provider returns a
  // different word at that position, triggering the preservation order-mismatch
  // path that previously echoed the raw expected/generated terms.
  const providerItems = [
    { ...PART_B_ITEMS["週末"], id: "item-1" },
    { ...PART_B_ITEMS["散歩"], id: "item-2" }
  ];
  const adapter = {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items: providerItems }) };
    },
    async reviewVocabularyDrill(request) {
      return { rawOutput: JSON.stringify(buildManualReview(request)) };
    }
  };
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "selected vocabulary",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: `${SECRET_EXACT_TERM_91}\n散歩`,
    vocabularyItemModes: ["exact_term", "exact_term"],
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(SECRET_EXACT_TERM_91), false);
  assertNoUnsafeForms(serialized);
  // The safe position-based code is surfaced instead of the raw terms.
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("manual_term_order_mismatch_at_position")));
});

test("sentinel: a requested concept value is never echoed on a reviewer rejection", async () => {
  // The concept is realized as the Japanese word 散歩; the exact term 週末 is
  // preserved verbatim. The reviewer then rejects, producing a failure result
  // whose serialized form must not contain the raw concept sentinel.
  const realizedItems = [
    { ...PART_B_ITEMS["散歩"], id: "item-1" },
    { ...PART_B_ITEMS["週末"], id: "item-2" }
  ];
  const adapter = {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items: realizedItems }) };
    },
    async reviewVocabularyDrill(request) {
      const reviews = buildManualReview(request);
      reviews[0] = {
        ...reviews[0],
        valid: false,
        reason: "rejected for test",
        checks: { ...reviews[0].checks, requestedConceptAligned: false }
      };
      return { rawOutput: JSON.stringify(reviews) };
    }
  };
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "selected vocabulary",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: `${SECRET_CONCEPT_92}\n週末`,
    vocabularyItemModes: ["requested_concept", "exact_term"],
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(SECRET_CONCEPT_92), false);
  assertNoUnsafeForms(serialized);
});

// --- Correction 1: exact_term preservation is byte-identical ---
//
// validateManualTermPreservation compares the generated wordJa against the
// canonical requested value using JavaScript exact string equality. It must NOT
// normalize case, whitespace, punctuation, hyphens, or Unicode compatibility
// forms, and it must NOT trim the generated value. These tests drive the
// deterministic comparator directly with the requested/adapter contract shape
// (requestedTermJa is the immutable canonical value; mode selects the rule).

function exactEntry(requestedTermJa) {
  return { requestedTermJa, mode: "exact_term" };
}

function conceptEntry(requestedTermJa) {
  return { requestedTermJa, mode: "requested_concept" };
}

const EXACT_TERM_MUTATIONS = [
  { name: "case fold (Chat-GPT -> CHATGPT)", canonical: "Chat-GPT", generated: "CHATGPT" },
  { name: "fullwidth to halfwidth (SNS)", canonical: "ＳＮＳ", generated: "SNS" },
  { name: "internal whitespace inserted (お茶 -> お 茶)", canonical: "お茶", generated: "お 茶" },
  { name: "katakana middot removed (データ・ベース -> データベース)", canonical: "データ・ベース", generated: "データベース" },
  { name: "trailing character added", canonical: "散歩", generated: "散歩。" },
  { name: "leading character added", canonical: "散歩", generated: "お散歩" },
  { name: "internal punctuation changed (・ -> /)", canonical: "東京・大阪", generated: "東京/大阪" },
  // Composed (U+30AC) vs decomposed (U+30AB U+3099) "ガ": visually identical,
  // distinct Unicode code-point sequences. NFC/NFKC would collapse them; exact
  // equality must keep them distinct.
  { name: "look-alike Unicode codepoints (NFC vs NFD ガ)", canonical: "\u30AC\u30E0", generated: "\u30AB\u3099\u30E0" }
];

for (const mutation of EXACT_TERM_MUTATIONS) {
  test(`Correction 1: exact_term rejects mutation - ${mutation.name}`, () => {
    const result = validateManualTermPreservation(
      [{ wordJa: mutation.generated }],
      [exactEntry(mutation.canonical)]
    );
    assert.equal(result.valid, false);
    // Safe diagnostic: stable code + 1-based position only.
    assert.equal(result.reason, "manual_term_order_mismatch_at_position=1");
    // Neither the raw canonical nor the raw generated value may leak.
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes(mutation.canonical), false);
    assert.equal(serialized.includes(mutation.generated), false);
  });
}

test("Correction 1: an untouched exact value passes", () => {
  const result = validateManualTermPreservation(
    [{ wordJa: "週末" }],
    [exactEntry("週末")]
  );
  assert.equal(result.valid, true);
});

test("Correction 1: a Latin exact value with internal hyphen passes byte-identically", () => {
  const result = validateManualTermPreservation(
    [{ wordJa: "Chat-GPT" }],
    [exactEntry("Chat-GPT")]
  );
  assert.equal(result.valid, true);
});

test("Correction 1: requested_concept permits a Japanese realization different from the English concept", () => {
  const result = validateManualTermPreservation(
    [{ wordJa: "切符" }],
    [conceptEntry("ticket")]
  );
  assert.equal(result.valid, true);
});

test("Correction 1: mixed exact/concept/exact order is accepted when exacts are byte-identical and in order", () => {
  const result = validateManualTermPreservation(
    [{ wordJa: "週末" }, { wordJa: "切符" }, { wordJa: "散歩" }],
    [exactEntry("週末"), conceptEntry("ticket"), exactEntry("散歩")]
  );
  assert.equal(result.valid, true);
});

test("Correction 1: mixed exact/concept/exact rejects a reordered exact term", () => {
  // Exacts requested at positions 1 and 3 are swapped; the concept slot is
  // unaffected. The first positional exact mismatch fails closed.
  const result = validateManualTermPreservation(
    [{ wordJa: "散歩" }, { wordJa: "切符" }, { wordJa: "週末" }],
    [exactEntry("週末"), conceptEntry("ticket"), exactEntry("散歩")]
  );
  assert.equal(result.valid, false);
  assert.equal(result.reason, "manual_term_order_mismatch_at_position=1");
});

test("Correction 1: duplicate detection and exact preservation are separate operations", () => {
  // Two generated items that normalize to the same duplicate surface (case fold)
  // are rejected as a duplicate (normalization-based), NOT silently treated as an
  // exact match. Exact preservation itself never case-folds.
  const result = validateManualTermPreservation(
    [{ wordJa: "SNS" }, { wordJa: "sns" }],
    [exactEntry("SNS"), exactEntry("sns")]
  );
  assert.equal(result.valid, false);
  assert.equal(result.reason, "manual_term_duplicate_at_position=2");
});

test("Correction 1: the reviewer cannot override a deterministic exact-term mismatch", async () => {
  // The provider returns reordered exact items, but the reviewer marks every item
  // valid. Preservation runs BEFORE review, so the deterministic mismatch still
  // fails the generation regardless of the all-valid review.
  const realizedItems = [
    { ...PART_B_ITEMS["散歩"], id: "item-1" },
    { ...PART_B_ITEMS["週末"], id: "item-2" },
    { ...PART_B_ITEMS["料理"], id: "item-3" }
  ];
  const adapter = {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items: realizedItems }) };
    },
    async reviewVocabularyDrill(request) {
      return { rawOutput: JSON.stringify(buildManualReview(request)) };
    }
  };
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "selected vocabulary",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "週末\n散歩\n料理",
    vocabularyItemModes: ["exact_term", "exact_term", "exact_term"],
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("manual_term_order_mismatch_at_position")));
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("週末"), false);
  assert.equal(serialized.includes("散歩"), false);
});

// ===========================================================================
// Section 1: exact-term identity is enforced on the RAW provider items BEFORE
// any structural normalization, through the REAL generator path (not only the
// exported comparator). These tests drive createVocabularyDrillGenerator().
// generate() end-to-end and additionally prove the deterministic exact-term
// binding runs before the linguistic reviewer.
// ===========================================================================

const VOCAB_SYNTH_OPTIONS = {
  defaults: {
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm",
    synthesisSettingsVersion: 1
  },
  roleVoiceMap: {
    narrator_en: { voice: "en-US-JennyNeural", locale: "en-US" },
    speaker_male_ja: { voice: "ja-JP-KeitaNeural" },
    speaker_female_ja: { voice: "ja-JP-NanamiNeural" }
  }
};

const VALID_JA_ITEMS = {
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
  切符: {
    id: "item-ticket", wordJa: "切符", readingKana: "きっぷ", meaningEn: "ticket",
    collocationJa: "切符を買う。", collocationMeaningEn: "buy a ticket.",
    exampleJa: "駅で新しい切符を買います。", exampleEn: "I buy a new ticket at the station."
  }
};

// A manual-mode adapter that returns the supplied provider items verbatim and
// counts reviewer invocations so tests can prove the raw exact-term binding runs
// BEFORE the linguistic reviewer.
function trackedManualAdapter(providerItems) {
  const state = { reviewCalled: 0 };
  const adapter = {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items: providerItems }) };
    },
    async reviewVocabularyDrill(request) {
      state.reviewCalled += 1;
      return { rawOutput: JSON.stringify(buildManualReview(request)) };
    }
  };
  return { adapter, state };
}

async function runManualThroughGenerator(providerItems, terms, modes) {
  const { adapter, state } = trackedManualAdapter(providerItems);
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "selected vocabulary",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: terms.join("\n"),
    vocabularyItemModes: modes,
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });
  return { result, state };
}

test("Section 1 (real path): exact term 週末 with provider wordJa 週末 passes", async () => {
  const { result, state } = await runManualThroughGenerator(
    [{ ...VALID_JA_ITEMS["週末"], id: "item-1" }],
    ["週末"],
    ["exact_term"]
  );
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
  assert.ok(state.reviewCalled >= 1, "reviewer runs only after raw binding succeeds");
});

// Each mutation must fail through the real generator, BEFORE the reviewer runs,
// and must never echo the raw requested or generated value.
const REAL_PATH_EXACT_MUTATIONS = [
  { name: "trailing space (週末 )", canonical: "週末", generated: "週末 " },
  { name: "leading space ( 週末)", canonical: "週末", generated: " 週末" },
  { name: "trailing newline (週末\\n)", canonical: "週末", generated: "週末\n" },
  { name: "case fold (Chat-GPT -> CHATGPT)", canonical: "Chat-GPT", generated: "CHATGPT" },
  { name: "fullwidth to halfwidth (ＳＮＳ -> SNS)", canonical: "ＳＮＳ", generated: "SNS" },
  { name: "internal whitespace (お茶 -> お 茶)", canonical: "お茶", generated: "お 茶" },
  { name: "middot removed (データ・ベース -> データベース)", canonical: "データ・ベース", generated: "データベース" },
  { name: "NFC canonical vs NFD generated (ガ)", canonical: "\u30AC\u30E0", generated: "\u30AB\u3099\u30E0" },
  { name: "NFD canonical vs NFC generated (ガ)", canonical: "\u30AB\u3099\u30E0", generated: "\u30AC\u30E0" }
];

for (const mutation of REAL_PATH_EXACT_MUTATIONS) {
  test(`Section 1 (real path): exact-term mutation fails before review - ${mutation.name}`, async () => {
    const { result, state } = await runManualThroughGenerator(
      [{ id: "item-1", wordJa: mutation.generated }],
      [mutation.canonical],
      ["exact_term"]
    );
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
    // The deterministic raw-binding mismatch fails closed BEFORE the reviewer.
    assert.equal(state.reviewCalled, 0, "reviewer must not run after a raw exact-term mismatch");
    assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("vocabulary_manual_binding_failed")));
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes(mutation.canonical), false, "raw requested value leaked");
    assert.equal(serialized.includes(mutation.generated.trim() || mutation.generated), false, "raw generated value leaked");
  });
}

test("Section 1 (real path): a non-string provider wordJa fails closed before review", async () => {
  const { result, state } = await runManualThroughGenerator(
    [{ id: "item-1", wordJa: 12345 }],
    ["週末"],
    ["exact_term"]
  );
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "VOCABULARY_DRILL_GENERATION_INVALID");
  assert.equal(state.reviewCalled, 0);
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("vocabulary_manual_binding_failed")));
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("12345"), false);
});

test("Section 1 (real path): requested_concept ticket realized as 切符 passes", async () => {
  const { result } = await runManualThroughGenerator(
    [{ ...VALID_JA_ITEMS["切符"], id: "item-1" }],
    ["ticket"],
    ["requested_concept"]
  );
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
});

test("Section 1 (real path): mixed exact/concept/exact order stays correct", async () => {
  const { result } = await runManualThroughGenerator(
    [
      { ...VALID_JA_ITEMS["週末"], id: "item-1" },
      { ...VALID_JA_ITEMS["切符"], id: "item-2" },
      { ...VALID_JA_ITEMS["散歩"], id: "item-3" }
    ],
    ["週末", "ticket", "散歩"],
    ["exact_term", "requested_concept", "exact_term"]
  );
  assert.equal(result.ok, true, JSON.stringify(result, null, 2));
});

test("Section 1 (real path): an all-valid reviewer is never called after a raw exact-term mismatch", async () => {
  // Provider reorders the two exact items; the reviewer (if reached) would mark
  // everything valid. Raw binding runs first and fails closed, so the reviewer
  // is never invoked.
  const { result, state } = await runManualThroughGenerator(
    [
      { ...VALID_JA_ITEMS["散歩"], id: "item-1" },
      { ...VALID_JA_ITEMS["週末"], id: "item-2" }
    ],
    ["週末", "散歩"],
    ["exact_term", "exact_term"]
  );
  assert.equal(result.ok, false);
  assert.equal(state.reviewCalled, 0);
  assert.ok((result.diagnostics || []).some((entry) => String(entry).includes("manual_term_order_mismatch_at_position")));
});

test("Section 1 (integration): generateLessonService rejects a whitespace mutation end-to-end", async () => {
  // planned input -> generateLessonService -> vocabulary generator -> raw binding
  // -> structural validation. The provider mutates the requested exact term with
  // a trailing space; the whole service path must reject it.
  const adapter = {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items: [{ ...VALID_JA_ITEMS["週末"], id: "item-1", wordJa: "週末 " }] }) };
    },
    async reviewVocabularyDrill(request) {
      return { rawOutput: JSON.stringify(buildManualReview(request)) };
    }
  };
  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    { adapter, episodeMode: "podcast_drill_real", episodeSynthesisOptions: VOCAB_SYNTH_OPTIONS }
  );
  const res = await service.generateLesson({
    topic: "selected vocabulary",
    contentSource: "manual_vocabulary_list",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    vocabularyTerms: "週末",
    vocabularyItemModes: ["exact_term"],
    targetDurationSec: 180
  });
  assert.equal(res.status, "error", JSON.stringify(res, null, 2));
  assert.ok((res.errorCodes || []).includes("VOCABULARY_DRILL_GENERATION_INVALID"));
});

// ===========================================================================
// Section 5: sentinel + full-serialization safety. Each failure path plants a
// unique sentinel in an untrusted location and asserts it never appears in the
// direct validator result, the generator result, the generateLessonService
// (orchestration-safe) result, or the evaluation-safe sanitized record.
// ===========================================================================

const SECRET_ITEM_ID_202 = "SECRET_ITEM_ID_202";
const SECRET_SURFACE_204 = "SECRET_SURFACE_204";
const SECRET_PROVIDER_ERROR_206 = "SECRET_PROVIDER_ERROR_206";
const SECRET_EXACT_WHITESPACE_207 = "SECRET_EXACT_WHITESPACE_207";

// Assert a sentinel never appears in the evaluation-safe sanitized record built
// from a set of diagnostics.
function assertSanitizedRecordSafe(marker, diagnostics) {
  const sanitized = sanitizePlannedFailureDiagnostics({
    component: "vocabulary_drill_generation",
    stage: "vocabulary_drill_generation",
    canonicalEpisodeType: "vocabulary_drill",
    errorCodes: ["VOCABULARY_DRILL_GENERATION_INVALID"],
    validationCodes: Array.isArray(diagnostics) ? diagnostics : [],
    validationErrors: Array.isArray(diagnostics) ? diagnostics : []
  });
  assert.equal(JSON.stringify(sanitized || {}).includes(marker), false, `sanitized evaluation record leaked ${marker}`);
}

test("Section 5 sentinel: duplicate item ID never echoes the provider ID (direct validator)", () => {
  const marker = SECRET_ITEM_ID_202;
  const items = [
    { ...VALID_JA_ITEMS["週末"], id: marker },
    { ...VALID_JA_ITEMS["散歩"], id: marker }
  ];
  const result = validateVocabularyDrillItems(items);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((d) => /vocabulary_item_duplicate_id item=\d+/.test(String(d))));
  assert.equal(JSON.stringify(result).includes(marker), false);
  assertSanitizedRecordSafe(marker, result.diagnostics);
});

test("Section 5 sentinel: duplicate wordJa never echoes the word (direct validator)", () => {
  const marker = "週末"; // valid Japanese term used as the duplicated word
  const items = [
    { ...VALID_JA_ITEMS["週末"], id: "item-1" },
    { ...VALID_JA_ITEMS["週末"], id: "item-2", exampleJa: "週末はゆっくり本を読みます。" }
  ];
  const result = validateVocabularyDrillItems(items);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((d) => /vocabulary_word_duplicate item=\d+/.test(String(d))));
  assert.equal(JSON.stringify(result.diagnostics).includes(marker), false);
  assertSanitizedRecordSafe(marker, result.diagnostics);
});

test("Section 5 sentinel: duplicate exampleJa never echoes the example (direct validator)", () => {
  const sharedExample = "毎朝公園でコーヒーをゆっくり飲みます。";
  const marker = "コーヒー";
  const items = [
    { ...VALID_JA_ITEMS["週末"], id: "item-1", exampleJa: sharedExample },
    { ...VALID_JA_ITEMS["散歩"], id: "item-2", exampleJa: sharedExample }
  ];
  const result = validateVocabularyDrillItems(items);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((d) => /vocabulary_example_duplicate item=\d+/.test(String(d))));
  assert.equal(JSON.stringify(result.diagnostics).includes(marker), false);
  assertSanitizedRecordSafe(marker, result.diagnostics);
});

test("Section 5 sentinel: conflicting pronunciation readings never echo surface/reading (direct validator)", () => {
  const item = {
    id: "item-1", wordJa: "AI技術", readingKana: "えーあいぎじゅつ", meaningEn: "AI technology",
    collocationJa: "AI技術を学ぶ。", collocationMeaningEn: "study AI technology.",
    exampleJa: "会社でAI技術を毎日学びます。", exampleEn: "I study AI technology every day at work.",
    pronunciations: [
      { surface: "AI", readingKana: "えーあい" },
      { surface: "AI", readingKana: "びーびーしー" }
    ]
  };
  const result = validateVocabularyDrillItems([item]);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((d) => /vocabulary_pronunciation_conflict item=\d+ pronunciation=\d+/.test(String(d))));
  const serialized = JSON.stringify(result.diagnostics);
  assert.equal(serialized.includes("びーびーしー"), false);
  assert.equal(serialized.includes("えーあい"), false);
  assertSanitizedRecordSafe("びーびーしー", result.diagnostics);
});

test("Section 5 sentinel: duplicate pronunciation surface never echoes the surface (direct validator)", () => {
  const item = {
    id: "item-1", wordJa: "AI技術", readingKana: "えーあいぎじゅつ", meaningEn: "AI technology",
    collocationJa: "AI技術を学ぶ。", collocationMeaningEn: "study AI technology.",
    exampleJa: "会社でAI技術を毎日学びます。", exampleEn: "I study AI technology every day at work.",
    pronunciations: [
      { surface: "AI", readingKana: "えーあい" },
      { surface: "AI", readingKana: "えーあい" }
    ]
  };
  const result = validateVocabularyDrillItems([item]);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((d) => /vocabulary_pronunciation_duplicate item=\d+ pronunciation=\d+/.test(String(d))));
  assertSanitizedRecordSafe("えーあい", result.diagnostics);
});

test("Section 5 sentinel: absent pronunciation surface never echoes the surface (direct validator)", () => {
  const marker = SECRET_SURFACE_204;
  const item = {
    id: "item-1", wordJa: "散歩", readingKana: "さんぽ", meaningEn: "walk",
    collocationJa: "公園を散歩する。", collocationMeaningEn: "take a walk.",
    exampleJa: "午後に公園を散歩します。", exampleEn: "I take a walk in the afternoon.",
    pronunciations: [{ surface: marker, readingKana: "せんてぃねる" }]
  };
  const result = validateVocabularyDrillItems([item]);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((d) => /vocabulary_pronunciation_surface_absent item=\d+ pronunciation=\d+/.test(String(d))));
  assert.equal(JSON.stringify(result).includes(marker), false);
  assertSanitizedRecordSafe(marker, result.diagnostics);
});

test("Section 5 sentinel: missing pronunciation coverage never echoes the segment (direct validator)", () => {
  const item = {
    id: "item-1", wordJa: "SNS広告", readingKana: "えすえぬえすこうこく", meaningEn: "social media advertising",
    collocationJa: "SNS広告を見る。", collocationMeaningEn: "view social media ads.",
    exampleJa: "毎朝SNS広告を確認します。", exampleEn: "I check social media ads every morning.",
    pronunciations: []
  };
  const result = validateVocabularyDrillItems([item]);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((d) => /vocabulary_pronunciation_missing item=\d+ segment=\d+/.test(String(d))));
  assert.equal(JSON.stringify(result.diagnostics).includes("SNS"), false);
  assertSanitizedRecordSafe("SNS", result.diagnostics);
});

test("Section 5 sentinel: review rejection with a sentinel provider ID exposes only a position", async () => {
  const marker = SECRET_ITEM_ID_202;
  const adapter = {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items: [{ ...VALID_JA_ITEMS["週末"], id: marker }] }) };
    },
    async reviewVocabularyDrill(request) {
      const reviews = buildManualReview(request);
      reviews[0] = { ...reviews[0], valid: false, reason: "rejected", checks: { ...reviews[0].checks, exactTermPreserved: false } };
      return { rawOutput: JSON.stringify(reviews) };
    }
  };
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const result = await generator.generate({
    topic: "selected vocabulary",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: "週末",
    vocabularyItemModes: ["exact_term"],
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });
  assert.equal(result.ok, false);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(marker), false);
  assert.ok((result.diagnostics || []).some((d) => /vocabulary_review_rejected_at_position=\d+/.test(String(d))));
  assertSanitizedRecordSafe(marker, result.diagnostics);
});

test("Section 5 sentinel: provider transport exception message is never serialized", async () => {
  const marker = SECRET_PROVIDER_ERROR_206;
  const adapter = {
    async generatePass1() {
      throw new Error(marker);
    },
    async reviewVocabularyDrill(request) {
      return { rawOutput: JSON.stringify(buildManualReview(request)) };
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
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(marker), false);
  assert.ok((result.diagnostics || []).some((d) => String(d).includes("vocabulary_provider_transport_error")));
  assertSanitizedRecordSafe(marker, result.diagnostics);
});

test("Section 5 sentinel: exact-term whitespace mutation is safe across all surfaces", async () => {
  // The generated wordJa carries a whitespace mutation plus a sentinel token; the
  // raw binding rejects it and no surface (generator, service, sanitizer) leaks
  // either the sentinel or the mutated value.
  const marker = SECRET_EXACT_WHITESPACE_207;
  const mutated = `${marker} `; // trailing space mutation
  const adapter = {
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items: [{ ...VALID_JA_ITEMS["週末"], id: "item-1", wordJa: mutated }] }) };
    },
    async reviewVocabularyDrill(request) {
      return { rawOutput: JSON.stringify(buildManualReview(request)) };
    }
  };
  const generator = createVocabularyDrillGenerator({ GENERATION_MODE: "real" }, { adapter });
  const generatorResult = await generator.generate({
    topic: "selected vocabulary",
    contentSource: "manual_vocabulary_list",
    vocabularyTerms: marker,
    vocabularyItemModes: ["exact_term"],
    targetDurationSec: 180,
    learnerLevel: "intermediate"
  });
  assert.equal(generatorResult.ok, false);
  assert.equal(JSON.stringify(generatorResult).includes(marker), false);

  const service = createGenerateLessonService(
    { GENERATION_MODE: "real" },
    { adapter, episodeMode: "podcast_drill_real", episodeSynthesisOptions: VOCAB_SYNTH_OPTIONS }
  );
  const serviceResult = await service.generateLesson({
    topic: "selected vocabulary",
    contentSource: "manual_vocabulary_list",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    vocabularyTerms: marker,
    vocabularyItemModes: ["exact_term"],
    targetDurationSec: 180
  });
  assert.equal(serviceResult.status, "error");
  assert.equal(JSON.stringify(serviceResult).includes(marker), false);
  assertSanitizedRecordSafe(marker, generatorResult.diagnostics);
});

// ===========================================================================
// Section 5: source audit. Prove the production vocabulary diagnostic templates
// never interpolate raw provider or learner values. This is a generic static
// assertion on the diagnostic-construction source, not a ban on Japanese text.
// ===========================================================================

test("Section 5 source audit: production vocabulary diagnostics never interpolate raw content", () => {
  const generatorSrc = fs.readFileSync(
    path.join(__dirname, "../../server/generation/vocabularyDrillGenerator.js"),
    "utf8"
  );
  const validatorSrc = fs.readFileSync(
    path.join(__dirname, "../../server/generation/vocabularyDrillStructuredValidator.js"),
    "utf8"
  );

  const forbiddenInGenerator = [
    /error\.message/,
    /error\.stack/,
    /item_id=/,
    /concept_realized index=/,
    /id=\$\{finalItems/,
    /provider_output_length=/
  ];
  for (const pattern of forbiddenInGenerator) {
    assert.equal(pattern.test(generatorSrc), false, `generator source contains forbidden diagnostic construction: ${pattern}`);
  }

  const forbiddenInValidator = [
    /\$\{surface\}/,
    /\$\{reading\}/,
    /\$\{existingReading\}/,
    /\$\{normalizedWord\}/,
    /\$\{itemId\}/,
    /\$\{segment\.surface\}/,
    /duplicate normalized wordJa/,
    /duplicate exampleJa/,
    /duplicate item id/,
    /conflicting readings for surface/,
    /absent from item text/,
    /missing pronunciation for Latin segment/
  ];
  for (const pattern of forbiddenInValidator) {
    assert.equal(pattern.test(validatorSrc), false, `validator source contains forbidden diagnostic construction: ${pattern}`);
  }
});
