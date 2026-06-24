const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildTextbookExerciseDrillEpisode,
  resolveItemProfile,
  SECTION_ORDER,
  calculatePauseMs
} = require("../../server/generation/textbookExerciseDrillEpisodeBuilder");
const { createTextbookExerciseDrillGenerator } = require("../../server/generation/textbookExerciseDrillGenerator");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");

function buildAnalysis(items) {
  const baseItems = Array.isArray(items) && items.length > 0
    ? items
    : [
      { id: "item-1", englishMeaning: "I eat sushi.", sourcePromptJa: "私は寿司を食べます。", answerJa: "私は寿司を食べる。" },
      { id: "item-2", englishMeaning: "I do not drink coffee.", sourcePromptJa: "私はコーヒーを飲みません。", answerJa: "私はコーヒーを飲まない。" },
      { id: "item-3", englishMeaning: "She reads a book.", sourcePromptJa: "彼女は本を読みます。", answerJa: "彼女は本を読む。" },
      { id: "item-4", englishMeaning: "He goes to school.", sourcePromptJa: "彼は学校へ行きます。", answerJa: "彼は学校へ行く。" },
      { id: "item-5", englishMeaning: "It is quiet.", sourcePromptJa: "ここは静かです。", answerJa: "ここは静かだ。" },
      { id: "item-6", englishMeaning: "The teacher is kind.", sourcePromptJa: "先生は親切です。", answerJa: "先生は親切だ。" },
      { id: "item-7", englishMeaning: "This town is near.", sourcePromptJa: "この町は近いです。", answerJa: "この町は近い。" },
      { id: "item-8", englishMeaning: "I studied yesterday.", sourcePromptJa: "昨日は勉強しました。", answerJa: "昨日は勉強した。" },
      { id: "item-9", englishMeaning: "I did not go yesterday.", sourcePromptJa: "昨日は行きませんでした。", answerJa: "昨日は行かなかった。" },
      { id: "item-10", englishMeaning: "He was a teacher.", sourcePromptJa: "彼は先生でした。", answerJa: "彼は先生だった。" },
      { id: "item-11", englishMeaning: "She was quiet.", sourcePromptJa: "彼女は静かでした。", answerJa: "彼女は静かだった。" },
      { id: "item-12", englishMeaning: "It was not close.", sourcePromptJa: "駅は近くありませんでした。", answerJa: "駅は近くなかった。" }
    ];

  return {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.96,
    objective: {
      description: "Convert polite to plain while preserving tense and polarity.",
      fromForm: "polite",
      toForm: "plain",
      mustPreserve: ["tense", "polarity", "meaning"]
    },
    items: baseItems,
    ambiguities: [],
    diagnostics: []
  };
}

function buildValidProviderItems() {
  return [
    { id: "item-1", englishMeaning: "He is a teacher.", sourcePromptJa: "先生です。", answerJa: "先生だ。" },
    { id: "item-2", englishMeaning: "It was quiet.", sourcePromptJa: "静かでした。", answerJa: "静かだった。" },
    { id: "item-3", englishMeaning: "He is not a teacher.", sourcePromptJa: "先生じゃありません。", answerJa: "先生じゃない。" },
    { id: "item-4", englishMeaning: "It was not quiet.", sourcePromptJa: "静かじゃありませんでした。", answerJa: "静かじゃなかった。" },
    { id: "item-5", englishMeaning: "It is near.", sourcePromptJa: "近いです。", answerJa: "近い。" },
    { id: "item-6", englishMeaning: "It was not near.", sourcePromptJa: "近くありませんでした。", answerJa: "近くなかった。" },
    { id: "item-7", englishMeaning: "I go.", sourcePromptJa: "行きます。", answerJa: "行く。" },
    { id: "item-8", englishMeaning: "I did not read yesterday.", sourcePromptJa: "昨日は読みませんでした。", answerJa: "昨日は読まなかった。" }
  ];
}

function buildEdgeCaseAcceptedItems() {
  return [
    { id: "item-1", englishMeaning: "I read a book.", sourcePromptJa: "本を読みました。", answerJa: "本を読んだ。" },
    { id: "item-2", englishMeaning: "I played in the park.", sourcePromptJa: "公園で遊びました。", answerJa: "公園で遊んだ。" },
    { id: "item-3", englishMeaning: "I swam in the sea.", sourcePromptJa: "海で泳ぎました。", answerJa: "海で泳いだ。" },
    { id: "item-4", englishMeaning: "The fish died.", sourcePromptJa: "魚が死にました。", answerJa: "魚が死んだ。" },
    { id: "item-5", englishMeaning: "It is not near.", sourcePromptJa: "近くないです。", answerJa: "近くない。" },
    { id: "item-6", englishMeaning: "It was not near.", sourcePromptJa: "近くなかったです。", answerJa: "近くなかった。" },
    { id: "item-7", englishMeaning: "It is not expensive.", sourcePromptJa: "高くないです。", answerJa: "高くない。" },
    { id: "item-8", englishMeaning: "It was not expensive.", sourcePromptJa: "高くなかったです。", answerJa: "高くなかった。" }
  ];
}

function buildMismatchItems(firstItem) {
  const pool = [
    ...buildValidProviderItems(),
    ...buildEdgeCaseAcceptedItems()
  ];

  const seenAnswer = new Set([firstItem.answerJa]);
  const seenPair = new Set([`${firstItem.sourcePromptJa}::${firstItem.answerJa}`]);
  const selected = [firstItem];

  for (const item of pool) {
    if (selected.length >= 8) {
      break;
    }
    const pairKey = `${item.sourcePromptJa}::${item.answerJa}`;
    if (seenAnswer.has(item.answerJa) || seenPair.has(pairKey)) {
      continue;
    }
    seenAnswer.add(item.answerJa);
    seenPair.add(pairKey);
    selected.push({ ...item, id: `item-${selected.length + 1}` });
  }

  return selected;
}

test("transformation drill builder emits canonical section order", () => {
  const episode = buildTextbookExerciseDrillEpisode({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 300,
    items: buildAnalysis().items
  });

  assert.equal(episode.episode_type, "transformation_drill");
  assert.deepEqual(episode.sections.map((section) => section.type), SECTION_ORDER);
});

test("transformation drill core item count is stable across target durations", () => {
  // Stage 4: the creative path's unique core set no longer scales with duration.
  assert.deepEqual(resolveItemProfile(180), { practice: 8 });
  assert.deepEqual(resolveItemProfile(300), { practice: 8 });
  assert.deepEqual(resolveItemProfile(420), { practice: 8 });
});

test("transformation drill uses four-step practice groups with clear/natural answer identity", () => {
  const episode = buildTextbookExerciseDrillEpisode({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 180,
    items: buildAnalysis().items.slice(0, 8)
  });

  const section = episode.sections[1];
  assert.equal(section.type, "transformation_practice");
  assert.equal(section.steps.length % 4, 0);

  for (let index = 0; index < section.steps.length; index += 4) {
    const meaning = section.steps[index];
    const source = section.steps[index + 1];
    const answerClear = section.steps[index + 2];
    const answerNatural = section.steps[index + 3];

    assert.equal(meaning.role, "narrator_en");
    assert.equal(meaning.interaction, "listen");
    assert.equal(meaning.pauseAfterMs, 0);

    assert.match(source.role, /^speaker_(male|female)_ja$/);
    assert.equal(source.interaction, "answer");
    assert.equal(source.expectsLearnerResponse, true);
    assert.equal(source.pauseAfterMs > 0, true);

    assert.equal(answerClear.interaction, "repeat");
    assert.equal(answerNatural.interaction, "shadow");
    assert.equal(answerClear.text, answerNatural.text);
    assert.equal(answerClear.synthesisSpeed < answerNatural.synthesisSpeed, true);
    assert.equal(answerClear.repeatCount, 1);
    assert.equal(answerNatural.repeatCount, 1);
  }
});

test("transformation drill dynamic pause scaling grows with sentence length", () => {
  const shortThink = calculatePauseMs("行きます。", "think");
  const longThink = calculatePauseMs("私は来週の予定について詳しく話します。", "think");
  const shortShadow = calculatePauseMs("行く。", "shadow");
  const longShadow = calculatePauseMs("私は来週の予定について詳しく話す。", "shadow");

  assert.equal(longThink > shortThink, true);
  assert.equal(longShadow > shortShadow, true);
});

test("transformation drill episode passes episode_v1 contract", () => {
  const episode = buildTextbookExerciseDrillEpisode({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 300,
    items: buildAnalysis().items
  });

  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, true, result.diagnostics.join(" | "));
});

test("transformation drill generator in mock mode succeeds with sufficient unique items", async () => {
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 300
  });

  assert.equal(result.ok, true);
  assert.equal(result.episode.episode_type, "transformation_drill");
});

test("transformation drill generator fails on insufficient unique items instead of cycling", async () => {
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const analysis = buildAnalysis([
    { id: "item-1", englishMeaning: "I go.", sourcePromptJa: "行きます。", answerJa: "行く。" },
    { id: "item-2", englishMeaning: "I go.", sourcePromptJa: "行きます。", answerJa: "行く。" }
  ]);

  const result = await generator.generate({
    analysis,
    topic: "Textbook exercise",
    targetDurationSec: 180
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_DRILL_GENERATION_INVALID");
  assert.ok(result.diagnostics.some((line) => String(line).includes("insufficient unique valid items")));
});

test("transformation drill real mode rejects incorrect i-adjective negative family", async () => {
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            items: [
              { id: "item-1", englishMeaning: "It was not close.", sourcePromptJa: "駅は近くじゃありませんでした。", answerJa: "駅は近くじゃなかった。" },
              { id: "item-2", englishMeaning: "I go.", sourcePromptJa: "行きます。", answerJa: "行く。" },
              { id: "item-3", englishMeaning: "I did not go.", sourcePromptJa: "行きませんでした。", answerJa: "行かなかった。" },
              { id: "item-4", englishMeaning: "He is a teacher.", sourcePromptJa: "彼は先生です。", answerJa: "彼は先生だ。" },
              { id: "item-5", englishMeaning: "She was quiet.", sourcePromptJa: "彼女は静かでした。", answerJa: "彼女は静かだった。" },
              { id: "item-6", englishMeaning: "It is near.", sourcePromptJa: "この町は近いです。", answerJa: "この町は近い。" },
              { id: "item-7", englishMeaning: "He was not a teacher.", sourcePromptJa: "彼は先生じゃありませんでした。", answerJa: "彼は先生じゃなかった。" },
              { id: "item-8", englishMeaning: "I study.", sourcePromptJa: "勉強します。", answerJa: "勉強する。" }
            ]
          })
        })
      }
    }
  );

  const result = await generator.generate({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 180
  });

  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((line) => String(line).includes("invalid i-adjective negative family")));
});

test("transformation drill accepts regression transformation families", async () => {
  const { buildMockReviewAllValid } = require("../../server/generation/transformationDrillLinguisticReviewer");
  
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            items: [
              { id: "item-1", englishMeaning: "He is a teacher.", sourcePromptJa: "先生です。", answerJa: "先生だ。" },
              { id: "item-2", englishMeaning: "It was quiet.", sourcePromptJa: "静かでした。", answerJa: "静かだった。" },
              { id: "item-3", englishMeaning: "He is not a teacher.", sourcePromptJa: "先生じゃありません。", answerJa: "先生じゃない。" },
              { id: "item-4", englishMeaning: "It was not quiet.", sourcePromptJa: "静かじゃありませんでした。", answerJa: "静かじゃなかった。" },
              { id: "item-5", englishMeaning: "It is near.", sourcePromptJa: "近いです。", answerJa: "近い。" },
              { id: "item-6", englishMeaning: "It was not near.", sourcePromptJa: "近くありませんでした。", answerJa: "近くなかった。" },
              { id: "item-7", englishMeaning: "I go.", sourcePromptJa: "行きます。", answerJa: "行く。" },
              { id: "item-8", englishMeaning: "I did not go.", sourcePromptJa: "行きませんでした。", answerJa: "行かなかった。" }
            ]
          })
        }),
        reviewTransformationDrill: async (input) => ({
          rawOutput: JSON.stringify(buildMockReviewAllValid(input.items || []))
        })
      }
    }
  );

  const result = await generator.generate({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 180
  });

  assert.equal(result.ok, true);
  assert.equal(result.episode.sections[1].steps.length, 32);
});

function buildValidatingReviewAdapter(objective) {
  // Test-only adapter that simulates a reviewer with tense mismatch detection for testing purposes
  // This is NOT the runtime heuristic; it's an explicit test fixture
  const { buildMockReviewAllValid } = require("../../server/generation/transformationDrillLinguisticReviewer");
  
  return {
    reviewTransformationDrill: async (input) => {
      const items = input.items || [];
      const mustPreserve = Array.isArray(objective && objective.mustPreserve)
        ? objective.mustPreserve.map((v) => String(v).trim().toLowerCase())
        : [];

      // Test-only: simulate tense preservation check (not used in runtime mock mode)
      const reviews = items.map((item) => {
        let checkTense = true;

        if (mustPreserve.includes("tense")) {
          // Test fixture: detect mismatch between source and answer tense
          const source = item.sourcePromptJa;
          const answer = item.answerJa;
          
          // Helper: determine if a Japanese sentence is in past tense
          const isPastTense = (text) => {
            // Past polite: ました, ませんでした, ませんでした
            if (/ました|ませんでした/.test(text)) return true;
            // Past plain: た, だった, かった, なかった, んだ endings
            if (/た$|だった|かった|なかった|んだ|いだ/.test(text)) return true;
            // Past negative polite: なかったです
            if (/なかったです/.test(text)) return true;
            return false;
          };
          
          // Helper: determine if a Japanese sentence is in present tense
          const isPresentTense = (text) => {
            // Present polite: ます, ません, です endings (but not ました/ませんでした)
            if (/ます$|ません$|です$/.test(text) && !/ました|ませんでした|なかったです/.test(text)) return true;
            // Present plain without past marker
            if (!/ました|ませんでした|た$|だった|かった|なかった|んだ|いだ|ます$|ません$|です$|ました|ませんでした|なかったです/.test(text)) return true;
            return false;
          };
          
          const sourcePast = isPastTense(source);
          const answerPast = isPastTense(answer);
          
          // Tense mismatch: source and answer have different tenses
          if (sourcePast !== answerPast) {
            checkTense = false;
          }
        }


        return {
          id: item.id,
          valid: checkTense,
          checks: {
            sourceFormCorrect: true,
            targetFormCorrect: true,
            tensePreserved: checkTense,
            polarityPreserved: true,
            meaningPreserved: true,
            naturalJapanese: true
          },
          reason: checkTense ? null : "tense mismatch (test fixture)"
        };
      });

      return {
        rawOutput: JSON.stringify(reviews)
      };
    }
  };
}

test("transformation drill rejects tense mismatch when preserve includes tense", async () => {
  const analysis = buildAnalysis();
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        ...buildValidatingReviewAdapter(analysis.objective),
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            items: [
              { id: "item-1", englishMeaning: "I did not go.", sourcePromptJa: "行きませんでした。", answerJa: "行かない。" },
              ...buildValidProviderItems().slice(1)
            ]
          })
        })
      }
    }
  );

  const result = await generator.generate({
    analysis,
    topic: "Textbook exercise",
    targetDurationSec: 180
  });

  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((line) => String(line).includes("tense mismatch")));
});

test("transformation drill accepts verb da-endings and polite i-adjective negative forms", async () => {
  const { buildMockReviewAllValid } = require("../../server/generation/transformationDrillLinguisticReviewer");
  
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            items: buildEdgeCaseAcceptedItems()
          })
        }),
        reviewTransformationDrill: async (input) => ({
          rawOutput: JSON.stringify(buildMockReviewAllValid(input.items || []))
        })
      }
    }
  );

  const result = await generator.generate({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 180
  });

  assert.equal(result.ok, true);
});

test("transformation drill rejects 読みました -> 読む tense mismatch", async () => {
  const analysis = buildAnalysis(
    buildMismatchItems({
      id: "item-1",
      englishMeaning: "I read a book.",
      sourcePromptJa: "本を読みました。",
      answerJa: "本を読む。"
    })
  );
  
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        ...buildValidatingReviewAdapter(analysis.objective),
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            items: analysis.items
          })
        })
      }
    }
  );

  const result = await generator.generate({ analysis, topic: "Textbook exercise", targetDurationSec: 180 });
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((line) => String(line).includes("tense mismatch")));
});

test("transformation drill rejects 読みます -> 読んだ tense mismatch", async () => {
  const analysis = buildAnalysis(
    buildMismatchItems({
      id: "item-1",
      englishMeaning: "I read books.",
      sourcePromptJa: "本を読みます。",
      answerJa: "本を読んだ。"
    })
  );
  
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        ...buildValidatingReviewAdapter(analysis.objective),
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            items: analysis.items
          })
        })
      }
    }
  );

  const result = await generator.generate({ analysis, topic: "Textbook exercise", targetDurationSec: 180 });
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((line) => String(line).includes("tense mismatch")));
});

test("transformation drill rejects 近くないです -> 近くなかった tense mismatch", async () => {
  const analysis = buildAnalysis(
    buildMismatchItems({
      id: "item-1",
      englishMeaning: "It is not near.",
      sourcePromptJa: "近くないです。",
      answerJa: "近くなかった。"
    })
  );
  
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        ...buildValidatingReviewAdapter(analysis.objective),
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            items: analysis.items
          })
        })
      }
    }
  );

  const result = await generator.generate({ analysis, topic: "Textbook exercise", targetDurationSec: 180 });
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((line) => String(line).includes("tense mismatch")));
});

test("transformation drill rejects 近くなかったです -> 近くない tense mismatch", async () => {
  const analysis = buildAnalysis(
    buildMismatchItems({
      id: "item-1",
      englishMeaning: "It was not near.",
      sourcePromptJa: "近くなかったです。",
      answerJa: "近くない。"
    })
  );
  
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        ...buildValidatingReviewAdapter(analysis.objective),
        generatePass1: async () => ({
          rawOutput: JSON.stringify({
            items: analysis.items
          })
        })
      }
    }
  );

  const result = await generator.generate({ analysis, topic: "Textbook exercise", targetDurationSec: 180 });
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((line) => String(line).includes("tense mismatch")));
});

test("transformation drill retries and succeeds after initial invalid provider output", async () => {
  const { buildMockReviewAllValid } = require("../../server/generation/transformationDrillLinguisticReviewer");
  
  let callCount = 0;
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => {
          callCount += 1;
          if (callCount === 1) {
            return { rawOutput: JSON.stringify({ items: [{ id: "bad-1", englishMeaning: "x", sourcePromptJa: "近くじゃありませんでした。", answerJa: "近くじゃなかった。" }] }) };
          }
          return { rawOutput: JSON.stringify({ items: buildValidProviderItems() }) };
        },
        reviewTransformationDrill: async (input) => ({
          rawOutput: JSON.stringify(buildMockReviewAllValid(input.items || []))
        })
      }
    }
  );

  const result = await generator.generate({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 180
  });

  assert.equal(result.ok, true);
  assert.equal(callCount, 2);
});

test("transformation drill fails after three invalid provider attempts", async () => {
  let callCount = 0;
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => {
          callCount += 1;
          return { rawOutput: JSON.stringify({ items: [{ id: `bad-${callCount}`, englishMeaning: "bad", sourcePromptJa: "食べます。", answerJa: "食べます。" }] }) };
        }
      }
    }
  );

  const result = await generator.generate({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 180
  });

  assert.equal(result.ok, false);
  assert.equal(callCount, 3);
  assert.ok(result.diagnostics.some((line) => String(line).includes("attempt 3")));
});

test("transformation drill retries when first output is malformed JSON then succeeds", async () => {
  const { buildMockReviewAllValid } = require("../../server/generation/transformationDrillLinguisticReviewer");
  
  let callCount = 0;
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => {
          callCount += 1;
          if (callCount === 1) {
            return { rawOutput: '{"items":[{"id":"x"' };
          }
          return { rawOutput: JSON.stringify({ items: buildValidProviderItems() }) };
        },
        reviewTransformationDrill: async (input) => ({
          rawOutput: JSON.stringify(buildMockReviewAllValid(input.items || []))
        })
      }
    }
  );

  const result = await generator.generate({ analysis: buildAnalysis(), topic: "Textbook exercise", targetDurationSec: 180 });
  assert.equal(result.ok, true);
  assert.equal(callCount, 2);
});

test("transformation drill retries when first output is non-JSON prose then succeeds", async () => {
  const { buildMockReviewAllValid } = require("../../server/generation/transformationDrillLinguisticReviewer");
  
  let callCount = 0;
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => {
          callCount += 1;
          if (callCount === 1) {
            return { rawOutput: "Here is your answer in prose format, no JSON provided." };
          }
          return { rawOutput: JSON.stringify({ items: buildValidProviderItems() }) };
        },
        reviewTransformationDrill: async (input) => ({
          rawOutput: JSON.stringify(buildMockReviewAllValid(input.items || []))
        })
      }
    }
  );

  const result = await generator.generate({ analysis: buildAnalysis(), topic: "Textbook exercise", targetDurationSec: 180 });
  assert.equal(result.ok, true);
  assert.equal(callCount, 2);
});

test("transformation drill fails after three malformed outputs", async () => {
  let callCount = 0;
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => {
          callCount += 1;
          return { rawOutput: '{"items":[{"id":"broken"' };
        }
      }
    }
  );

  const result = await generator.generate({ analysis: buildAnalysis(), topic: "Textbook exercise", targetDurationSec: 180 });
  assert.equal(result.ok, false);
  assert.equal(callCount, 3);
  assert.ok(result.diagnostics.some((line) => String(line).includes("attempt 3")));
  assert.ok(result.diagnostics.some((line) => String(line).includes("parse invalid")));
});

test("transformation drill retries when first attempt has insufficient unique items", async () => {
  const { buildMockReviewAllValid } = require("../../server/generation/transformationDrillLinguisticReviewer");
  
  let callCount = 0;
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => {
          callCount += 1;
          if (callCount === 1) {
            return {
              rawOutput: JSON.stringify({
                items: [
                  { id: "item-1", englishMeaning: "I go.", sourcePromptJa: "行きます。", answerJa: "行く。" },
                  { id: "item-2", englishMeaning: "I go.", sourcePromptJa: "行きます。", answerJa: "行く。" }
                ]
              })
            };
          }
          return { rawOutput: JSON.stringify({ items: buildValidProviderItems() }) };
        },
        reviewTransformationDrill: async (input) => ({
          rawOutput: JSON.stringify(buildMockReviewAllValid(input.items || []))
        })
      }
    }
  );

  const result = await generator.generate({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 180
  });

  assert.equal(result.ok, true);
  assert.equal(callCount, 2);
});

test("transformation drill does not retry when provider throws transport error", async () => {
  let callCount = 0;
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => {
          callCount += 1;
          throw new Error("transport timeout");
        }
      }
    }
  );

  const result = await generator.generate({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 180
  });

  assert.equal(result.ok, false);
  assert.equal(callCount, 1);
  assert.ok(result.diagnostics.some((line) => String(line).includes("provider drill generation failed")));
});

test("transformation drill preserves provider error code when provider throws", async () => {
  let callCount = 0;
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generatePass1: async () => {
          callCount += 1;
          const error = new Error("provider exploded");
          error.errorCode = "PROVIDER_PASS1_TIMEOUT";
          throw error;
        }
      }
    }
  );

  const result = await generator.generate({
    analysis: buildAnalysis(),
    topic: "Textbook exercise",
    targetDurationSec: 180
  });

  assert.equal(result.ok, false);
  assert.equal(callCount, 1);
  assert.equal(result.errorCode, "PROVIDER_PASS1_TIMEOUT");
});

test("transformation drill rejects unsupported analyzer exercise kind", async () => {
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const analysis = {
    ...buildAnalysis(),
    exerciseKind: "vocabulary_match"
  };

  const result = await generator.generate({
    analysis,
    topic: "Textbook exercise",
    targetDurationSec: 180
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_EXERCISE_UNSUPPORTED");
});
