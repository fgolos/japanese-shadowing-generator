"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createTextbookExerciseAnalyzer } = require("../../server/generation/textbookExerciseAnalyzer");
const { createTextbookExerciseDrillGenerator } = require("../../server/generation/textbookExerciseDrillGenerator");
const {
  validateSourceBoundDrillItems,
  assertSourceBoundIntegrity
} = require("../../server/generation/transformationDrillStructuredValidator");
const {
  buildMockReviewAllValid,
  buildMockReviewOneInvalid
} = require("../../server/generation/transformationDrillLinguisticReviewer");

// ---------------------------------------------------------------------------
// Helpers: build fake analysis results (as if produced by the image analyzer)
// with full source provenance. No production transformation rules are used;
// every fixture is expressed purely as fake analysis data.
// ---------------------------------------------------------------------------

function stampSection(items, sectionId, imageId) {
  return items.map((item, index) => ({
    ...item,
    sectionId,
    sourceIndex: index + 1,
    provenance: { imageId: imageId || "image-1", sectionId, sourceIndex: index + 1 }
  }));
}

function buildSourceBoundAnalysis(items) {
  return {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: {
      description: "Convert polite to plain while preserving tense and polarity.",
      fromForm: "polite",
      toForm: "plain",
      mustPreserve: ["tense", "polarity", "meaning"]
    },
    sections: [
      {
        id: "section-1",
        objective: {
          description: "Convert polite to plain while preserving tense and polarity.",
          fromForm: "polite",
          toForm: "plain",
          mustPreserve: ["tense", "polarity", "meaning"]
        }
      }
    ],
    items: stampSection(items, "section-1", "image-1"),
    ambiguities: [],
    diagnostics: []
  };
}

function buildFiveSourceItems() {
  return [
    { id: "item-1", englishMeaning: "I eat sushi.", sourcePromptJa: "私は寿司を食べます。", answerJa: "私は寿司を食べる。" },
    { id: "item-2", englishMeaning: "She reads a book.", sourcePromptJa: "彼女は本を読みます。", answerJa: "彼女は本を読む。" },
    { id: "item-3", englishMeaning: "He goes to school.", sourcePromptJa: "彼は学校へ行きます。", answerJa: "彼は学校へ行く。" },
    { id: "item-4", englishMeaning: "I did not go yesterday.", sourcePromptJa: "昨日は行きませんでした。", answerJa: "昨日は行かなかった。" },
    { id: "item-5", englishMeaning: "The teacher is kind.", sourcePromptJa: "先生は親切です。", answerJa: "先生は親切だ。" }
  ];
}

function collectPracticeItems(episode) {
  const section = episode.sections.find((s) => s.type === "transformation_practice");
  const sources = section.steps.filter((step) => step.interaction === "answer").map((step) => step.text);
  // answer-clear steps carry the answer text; take one per group of four.
  const answers = section.steps.filter((step) => step.id.endsWith("-answer-clear")).map((step) => step.text);
  return { sources, answers, stepCount: section.steps.length };
}

function buildImage() {
  return { mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" };
}

// ---------------------------------------------------------------------------
// Analyzer: provenance stamping and multi-image handling
// ---------------------------------------------------------------------------

test("analyzer stamps deterministic source provenance and sections", async () => {
  const analyzer = createTextbookExerciseAnalyzer({ GENERATION_MODE: "mock" });
  const result = await analyzer.analyze({ image: buildImage() });

  assert.equal(result.ok, true);
  assert.ok(Array.isArray(result.analysis.sections) && result.analysis.sections.length >= 1);
  result.analysis.items.forEach((item, index) => {
    assert.ok(item.provenance, `item ${index} must carry provenance`);
    assert.equal(item.provenance.imageId, "image-1");
    assert.equal(item.provenance.sourceIndex, index + 1);
    assert.equal(item.sectionId, item.provenance.sectionId);
    // Base64 image data must never be persisted in the analysis artifact.
    assert.ok(!JSON.stringify(item.provenance).includes("AAAA"));
  });
});

test("analyzer fails explicitly on multiple images instead of using the first", async () => {
  const analyzer = createTextbookExerciseAnalyzer({ GENERATION_MODE: "mock" });
  const result = await analyzer.analyze({ images: [buildImage(), buildImage()] });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_MULTIPLE_IMAGES_UNSUPPORTED");
});

test("analyzer accepts a single-element images array", async () => {
  const analyzer = createTextbookExerciseAnalyzer({ GENERATION_MODE: "mock" });
  const result = await analyzer.analyze({ images: [buildImage()] });

  assert.equal(result.ok, true);
  assert.ok(result.analysis.items.length >= 1);
  assert.equal(result.analysis.items[0].provenance.imageId, "image-1");
});

// ---------------------------------------------------------------------------
// Generator: strict source binding
// ---------------------------------------------------------------------------

test("source-bound mode preserves exactly the analyzed items (no invention/omission/mutation/reorder)", async () => {
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const sourceItems = buildFiveSourceItems();
  const analysis = buildSourceBoundAnalysis(sourceItems);

  const result = await generator.generate({
    analysis,
    topic: "Worksheet",
    targetDurationSec: 300,
    sourceBound: true
  });

  assert.equal(result.ok, true, JSON.stringify(result.diagnostics || []));
  const { sources, answers, stepCount } = collectPracticeItems(result.episode);

  // Exactly five items, in the exact source order, with exact source text.
  assert.equal(stepCount, sourceItems.length * 4);
  assert.deepEqual(sources, sourceItems.map((i) => i.sourcePromptJa));
  assert.deepEqual(answers, sourceItems.map((i) => i.answerJa));
});

test("source-bound item set is unaffected by target duration", async () => {
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const sourceItems = buildFiveSourceItems();

  const counts = [];
  for (const duration of [180, 300, 420]) {
    const result = await generator.generate({
      analysis: buildSourceBoundAnalysis(sourceItems),
      topic: "Worksheet",
      targetDurationSec: duration,
      sourceBound: true
    });
    assert.equal(result.ok, true);
    const { sources } = collectPracticeItems(result.episode);
    counts.push(sources.length);
    // Unique source set is identical regardless of duration.
    assert.deepEqual(sources, sourceItems.map((i) => i.sourcePromptJa));
  }
  assert.deepEqual(counts, [5, 5, 5]);
});

test("source-bound mode fails closed when the reviewer rejects an item (no rewrite, no regeneration)", async () => {
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        reviewTransformationDrill: async (input) => ({
          rawOutput: JSON.stringify(buildMockReviewOneInvalid(input.items || []))
        })
      }
    }
  );

  const result = await generator.generate({
    analysis: buildSourceBoundAnalysis(buildFiveSourceItems()),
    topic: "Worksheet",
    targetDurationSec: 180,
    sourceBound: true
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_DRILL_GENERATION_INVALID");
});

test("source-bound mode fails closed when the reviewer is unavailable in real mode", async () => {
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    { adapter: {} }
  );

  const result = await generator.generate({
    analysis: buildSourceBoundAnalysis(buildFiveSourceItems()),
    topic: "Worksheet",
    targetDurationSec: 180,
    sourceBound: true
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TRANSFORMATION_REVIEWER_UNAVAILABLE");
});

test("an approving reviewer cannot rewrite the source text", async () => {
  // Even when the reviewer approves everything, the rendered items must be the
  // analyzed source verbatim — the reviewer only validates, it never supplies
  // replacement content.
  const sourceItems = buildFiveSourceItems();
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        reviewTransformationDrill: async (input) => ({
          rawOutput: JSON.stringify(buildMockReviewAllValid(input.items || []))
        })
      }
    }
  );

  const result = await generator.generate({
    analysis: buildSourceBoundAnalysis(sourceItems),
    topic: "Worksheet",
    targetDurationSec: 300,
    sourceBound: true
  });

  assert.equal(result.ok, true);
  const { sources, answers } = collectPracticeItems(result.episode);
  assert.deepEqual(sources, sourceItems.map((i) => i.sourcePromptJa));
  assert.deepEqual(answers, sourceItems.map((i) => i.answerJa));
});

// ---------------------------------------------------------------------------
// Mixed worksheets and labels
// ---------------------------------------------------------------------------

test("mixed-transformation worksheet uses a neutral overall title and preserves every item", async () => {
  // Three distinct transformation families, expressed entirely as fake analysis
  // data: polite->plain, affirmative->negative, present->past.
  const polite = stampSection(
    [
      { id: "item-1", englishMeaning: "I eat sushi.", sourcePromptJa: "私は寿司を食べます。", answerJa: "私は寿司を食べる。" },
      { id: "item-2", englishMeaning: "She reads a book.", sourcePromptJa: "彼女は本を読みます。", answerJa: "彼女は本を読む。" }
    ],
    "section-1",
    "image-1"
  );
  const polarity = stampSection(
    [
      { id: "item-3", englishMeaning: "I drink coffee.", sourcePromptJa: "コーヒーを飲む。", answerJa: "コーヒーを飲まない。" },
      { id: "item-4", englishMeaning: "He runs.", sourcePromptJa: "彼は走る。", answerJa: "彼は走らない。" }
    ],
    "section-2",
    "image-1"
  );
  const tense = stampSection(
    [
      { id: "item-5", englishMeaning: "I study.", sourcePromptJa: "勉強する。", answerJa: "勉強した。" },
      { id: "item-6", englishMeaning: "It rains.", sourcePromptJa: "雨が降る。", answerJa: "雨が降った。" }
    ],
    "section-3",
    "image-1"
  );

  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: {
      description: "Mixed transformation worksheet.",
      fromForm: "various",
      toForm: "various",
      mustPreserve: ["meaning"]
    },
    sections: [
      { id: "section-1", objective: { description: "polite to plain", fromForm: "polite", toForm: "plain", mustPreserve: ["tense"] } },
      { id: "section-2", objective: { description: "affirmative to negative", fromForm: "affirmative", toForm: "negative", mustPreserve: ["tense"] } },
      { id: "section-3", objective: { description: "present to past", fromForm: "present", toForm: "past", mustPreserve: ["polarity"] } }
    ],
    items: [...polite, ...polarity, ...tense],
    ambiguities: [],
    diagnostics: []
  };

  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({
    analysis,
    topic: "Worksheet",
    targetDurationSec: 300,
    sourceBound: true
  });

  assert.equal(result.ok, true, JSON.stringify(result.diagnostics || []));
  // Neutral overall title — must NOT claim a single global transformation.
  assert.equal(result.episode.title, "Transformation Drill: Mixed transformations (混合変換)");
  assert.ok(!/polite to plain/.test(result.episode.title));

  const { sources } = collectPracticeItems(result.episode);
  assert.deepEqual(sources, analysis.items.map((i) => i.sourcePromptJa));
});

test("uniform worksheet keeps an accurate specific title", async () => {
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({
    analysis: buildSourceBoundAnalysis(buildFiveSourceItems()),
    topic: "Worksheet",
    targetDurationSec: 300,
    sourceBound: true
  });

  assert.equal(result.ok, true);
  assert.match(result.episode.title, /polite to plain/);
});

// ---------------------------------------------------------------------------
// Instruction-only generative mode remains separate
// ---------------------------------------------------------------------------

test("instruction-only generative path is unaffected by source binding", async () => {
  // No sourceBound flag (and no image-derived analysis): the legacy generative
  // path still applies duration-based item profiles.
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({
    analysis: buildSourceBoundAnalysis([
      ...buildFiveSourceItems(),
      { id: "item-6", englishMeaning: "It was quiet.", sourcePromptJa: "静かでした。", answerJa: "静かだった。" },
      { id: "item-7", englishMeaning: "It is near.", sourcePromptJa: "近いです。", answerJa: "近い。" },
      { id: "item-8", englishMeaning: "It was not near.", sourcePromptJa: "近くありませんでした。", answerJa: "近くなかった。" }
    ]),
    topic: "Worksheet",
    targetDurationSec: 180
    // sourceBound omitted -> generative/legacy path
  });

  assert.equal(result.ok, true);
  const section = result.episode.sections.find((s) => s.type === "transformation_practice");
  // Legacy path applies the 8-item profile for 180s.
  assert.equal(section.steps.length, 8 * 4);
});

// ---------------------------------------------------------------------------
// Validator units
// ---------------------------------------------------------------------------

test("validateSourceBoundDrillItems rejects missing provenance", () => {
  const result = validateSourceBoundDrillItems([
    { id: "item-1", englishMeaning: "x", sourcePromptJa: "あ。", answerJa: "い。" }
  ]);
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((d) => d.includes("provenance")));
});

test("validateSourceBoundDrillItems rejects duplicate provenance", () => {
  const items = [
    { id: "item-1", englishMeaning: "x", sourcePromptJa: "あ。", answerJa: "い。", provenance: { imageId: "image-1", sectionId: "section-1", sourceIndex: 1 } },
    { id: "item-2", englishMeaning: "y", sourcePromptJa: "う。", answerJa: "え。", provenance: { imageId: "image-1", sectionId: "section-1", sourceIndex: 1 } }
  ];
  const result = validateSourceBoundDrillItems(items);
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((d) => d.includes("duplicate provenance")));
});

test("validateSourceBoundDrillItems rejects empty input", () => {
  const result = validateSourceBoundDrillItems([]);
  assert.equal(result.ok, false);
});

test("assertSourceBoundIntegrity detects count, order, and text drift", () => {
  const source = stampSection(buildFiveSourceItems(), "section-1", "image-1");

  assert.equal(assertSourceBoundIntegrity(source, source).ok, true);

  // Dropped item.
  assert.equal(assertSourceBoundIntegrity(source.slice(0, 4), source).ok, false);

  // Reordered.
  const reordered = [source[1], source[0], source[2], source[3], source[4]];
  assert.equal(assertSourceBoundIntegrity(reordered, source).ok, false);

  // Rewritten source text.
  const rewritten = source.map((item, index) =>
    index === 0 ? { ...item, sourcePromptJa: item.sourcePromptJa + "！" } : item
  );
  assert.equal(assertSourceBoundIntegrity(rewritten, source).ok, false);
});
