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

// The real analyzer assigns a single GLOBAL 1-based sourceIndex across the whole
// item array (it never resets per section). When fixtures concatenate several
// stampSection groups the per-group indexes must be re-stamped globally so the
// fixture matches authoritative analyzer output.
function withGlobalSourceIndex(items) {
  return items.map((item, index) => ({
    ...item,
    sourceIndex: index + 1,
    provenance: { ...item.provenance, sourceIndex: index + 1 }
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

test("analyzer analyzes every image instead of using only the first", async () => {
  const analyzer = createTextbookExerciseAnalyzer({ GENERATION_MODE: "mock" });
  const result = await analyzer.analyze({ images: [buildImage(), buildImage()] });

  assert.equal(result.ok, true);
  const imageIds = result.analysis.items.map((item) => item.provenance.imageId);
  assert.deepEqual([...new Set(imageIds)], ["image-1", "image-2"]);
  // Items stay in image order, and the multi-image analysis still satisfies the
  // same source-bound item rules as a single-image one.
  assert.deepEqual(imageIds, imageIds.slice().sort());
  assert.equal(validateSourceBoundDrillItems(result.analysis.items).ok, true);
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

  // Exactly five items, in the exact source order, with exact source text. A
  // single section cue precedes the items (source-bound announces every section).
  assert.equal(stepCount, sourceItems.length * 4 + 1);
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
    items: withGlobalSourceIndex([...polite, ...polarity, ...tense]),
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

test("same-form worksheet does not claim an X-to-X transformation in the title", async () => {
  // Politeness is preserved (polite -> polite); only polarity changes. The
  // title must describe the real change, not a misleading "polite to polite".
  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: {
      description: "Convert affirmative to negative while staying polite.",
      fromForm: "polite",
      toForm: "polite",
      mustPreserve: ["politeness", "tense"]
    },
    sections: [
      {
        id: "section-1",
        objective: {
          description: "Convert affirmative to negative while staying polite.",
          fromForm: "polite",
          toForm: "polite",
          mustPreserve: ["politeness", "tense"]
        }
      }
    ],
    items: stampSection(buildFiveSourceItems(), "section-1", "image-1"),
    ambiguities: [],
    diagnostics: []
  };
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({ analysis, topic: "Worksheet", targetDurationSec: 300, sourceBound: true });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics || []));
  assert.ok(!/polite to polite/.test(result.episode.title), result.episode.title);
  assert.match(result.episode.title, /affirmative to negative/);
});

test("multi-section worksheet inserts deterministic English section cues without dropping items", async () => {
  const a = stampSection(buildFiveSourceItems().slice(0, 2), "section-1", "image-1");
  const b = stampSection(buildFiveSourceItems().slice(2, 4), "section-2", "image-1");
  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: { description: "Mixed worksheet.", fromForm: "various", toForm: "various", mustPreserve: ["meaning"] },
    sections: [
      { id: "section-1", objective: { description: "polite to plain", fromForm: "polite", toForm: "plain", mustPreserve: ["tense"] } },
      { id: "section-2", objective: { description: "affirmative to negative", fromForm: "affirmative", toForm: "negative", mustPreserve: ["tense"] } }
    ],
    items: withGlobalSourceIndex([...a, ...b]),
    ambiguities: [],
    diagnostics: []
  };
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({ analysis, topic: "Worksheet", targetDurationSec: 300, sourceBound: true });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics || []));
  const section = result.episode.sections.find((s) => s.type === "transformation_practice");
  const cues = section.steps.filter((step) => step.id.startsWith("tp-section-"));
  assert.equal(cues.length, 2, "one cue per section");
  cues.forEach((cue) => assert.equal(cue.role, "narrator_en"));
  const { sources } = collectPracticeItems(result.episode);
  assert.deepEqual(sources, analysis.items.map((i) => i.sourcePromptJa));
});

test("multi-section cue ids are unique and increase in source-section order", async () => {
  const a = stampSection(buildFiveSourceItems().slice(0, 2), "section-1", "image-1");
  const b = stampSection(buildFiveSourceItems().slice(2, 4), "section-2", "image-1");
  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: { description: "Mixed worksheet.", fromForm: "various", toForm: "various", mustPreserve: ["meaning"] },
    sections: [
      { id: "section-1", objective: { description: "polite to plain", fromForm: "polite", toForm: "plain", mustPreserve: ["tense"] } },
      { id: "section-2", objective: { description: "affirmative to negative", fromForm: "affirmative", toForm: "negative", mustPreserve: ["tense"] } }
    ],
    items: withGlobalSourceIndex([...a, ...b]),
    ambiguities: [],
    diagnostics: []
  };
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({ analysis, topic: "Worksheet", targetDurationSec: 300, sourceBound: true });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics || []));
  const section = result.episode.sections.find((s) => s.type === "transformation_practice");
  const cueIds = section.steps.filter((step) => step.id.startsWith("tp-section-")).map((step) => step.id);
  // Unique ids, parseable ordinals, strictly increasing from 1.
  assert.equal(new Set(cueIds).size, cueIds.length, "cue ids must be unique");
  const ordinals = cueIds.map((id) => Number(id.replace("tp-section-", "")));
  assert.deepEqual(ordinals, [1, 2]);
  // The first practice step must be a cue so every source section is announced.
  assert.ok(section.steps[0].id.startsWith("tp-section-"));
});

test("non-contiguous repeated source section fails closed (A, B, A)", async () => {
  const a1 = stampSection(buildFiveSourceItems().slice(0, 1), "section-1", "image-1");
  const b = stampSection(buildFiveSourceItems().slice(1, 2), "section-2", "image-1");
  const a2 = stampSection(buildFiveSourceItems().slice(2, 3), "section-1", "image-1");
  // Re-stamp sourceIndex so the overall 1..N order is intact; only the section
  // layout is non-contiguous (section-1 recurs after section-2).
  const items = [...a1, ...b, ...a2].map((item, index) => ({
    ...item,
    sourceIndex: index + 1,
    provenance: { ...item.provenance, sourceIndex: index + 1 }
  }));
  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: { description: "Mixed worksheet.", fromForm: "various", toForm: "various", mustPreserve: ["meaning"] },
    sections: [
      { id: "section-1", objective: { description: "polite to plain", fromForm: "polite", toForm: "plain", mustPreserve: ["tense"] } },
      { id: "section-2", objective: { description: "affirmative to negative", fromForm: "affirmative", toForm: "negative", mustPreserve: ["tense"] } }
    ],
    items,
    ambiguities: [],
    diagnostics: []
  };
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({ analysis, topic: "Worksheet", targetDurationSec: 300, sourceBound: true });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
  assert.ok((result.diagnostics || []).some((d) => /source_section_non_contiguous_at_position/.test(d)));
});

// ---------------------------------------------------------------------------
// Authoritative source-section provenance (analysis.sections is the contract)
// ---------------------------------------------------------------------------

test("single-section source-bound worksheet emits exactly one section cue", async () => {
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({
    analysis: buildSourceBoundAnalysis(buildFiveSourceItems()),
    topic: "Worksheet",
    targetDurationSec: 300,
    sourceBound: true
  });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics || []));
  const section = result.episode.sections.find((s) => s.type === "transformation_practice");
  const cues = section.steps.filter((step) => step.id.startsWith("tp-section-"));
  assert.equal(cues.length, 1, "single section must still announce exactly one cue");
  // The cue precedes the first item and carries that item's provenance.
  assert.equal(section.steps[0].id, "tp-section-1");
  assert.equal(cues[0].sourceSectionId, "section-1");
  assert.equal(cues[0].sourceIndex, 1);
});

test("A/B/C source-bound worksheet emits exactly three section cues", async () => {
  const a = stampSection(buildFiveSourceItems().slice(0, 2), "section-1", "image-1");
  const b = stampSection(buildFiveSourceItems().slice(2, 4), "section-2", "image-1");
  const c = stampSection(buildFiveSourceItems().slice(4, 5), "section-3", "image-1");
  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: { description: "Mixed worksheet.", fromForm: "various", toForm: "various", mustPreserve: ["meaning"] },
    sections: [
      { id: "section-1", objective: { description: "polite to plain", fromForm: "polite", toForm: "plain", mustPreserve: ["tense"] } },
      { id: "section-2", objective: { description: "affirmative to negative", fromForm: "affirmative", toForm: "negative", mustPreserve: ["tense"] } },
      { id: "section-3", objective: { description: "present to past", fromForm: "present", toForm: "past", mustPreserve: ["polarity"] } }
    ],
    items: withGlobalSourceIndex([...a, ...b, ...c]),
    ambiguities: [],
    diagnostics: []
  };
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({ analysis, topic: "Worksheet", targetDurationSec: 300, sourceBound: true });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics || []));
  const section = result.episode.sections.find((s) => s.type === "transformation_practice");
  const cues = section.steps.filter((step) => step.id.startsWith("tp-section-"));
  assert.equal(cues.length, 3);
});

test("section ids and objective descriptions survive byte-identically", async () => {
  // Objective descriptions carry incidental whitespace that must round-trip exactly.
  const objectiveA = "  Convert polite to plain.  ";
  const objectiveB = "Convert affirmative\tto negative.";
  const a = stampSection(buildFiveSourceItems().slice(0, 2), "section-α", "image-1");
  const b = stampSection(buildFiveSourceItems().slice(2, 4), "section-β", "image-1");
  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: { description: "Mixed worksheet.", fromForm: "various", toForm: "various", mustPreserve: ["meaning"] },
    sections: [
      { id: "section-α", objective: { description: objectiveA, fromForm: "polite", toForm: "plain", mustPreserve: ["tense"] } },
      { id: "section-β", objective: { description: objectiveB, fromForm: "affirmative", toForm: "negative", mustPreserve: ["tense"] } }
    ],
    items: withGlobalSourceIndex([...a, ...b]),
    ambiguities: [],
    diagnostics: []
  };
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({ analysis, topic: "Worksheet", targetDurationSec: 300, sourceBound: true });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics || []));
  const section = result.episode.sections.find((s) => s.type === "transformation_practice");
  const cues = section.steps.filter((step) => step.id.startsWith("tp-section-"));
  // Section ids and objective text preserved byte-for-byte (no trimming/collapse).
  assert.equal(cues[0].sourceSectionId, "section-α");
  assert.equal(cues[1].sourceSectionId, "section-β");
  assert.equal(cues[0].sourceSectionObjective, objectiveA);
  assert.equal(cues[1].sourceSectionObjective, objectiveB);
});

test("source-bound item referencing an unknown section fails closed", async () => {
  const items = withGlobalSourceIndex(stampSection(buildFiveSourceItems().slice(0, 2), "section-1", "image-1"));
  // Re-point the second item at a section that was never declared.
  items[1].sectionId = "ghost-section";
  items[1].provenance = { ...items[1].provenance, sectionId: "ghost-section" };
  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: { description: "Worksheet.", fromForm: "polite", toForm: "plain", mustPreserve: ["meaning"] },
    sections: [
      { id: "section-1", objective: { description: "polite to plain", fromForm: "polite", toForm: "plain", mustPreserve: ["tense"] } }
    ],
    items,
    ambiguities: [],
    diagnostics: []
  };
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({ analysis, topic: "Worksheet", targetDurationSec: 300, sourceBound: true });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
  assert.ok((result.diagnostics || []).some((d) => /source_item_unknown_section_at_position/.test(d)));
});

test("source-bound duplicate declared section ids fail closed", async () => {
  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: { description: "Worksheet.", fromForm: "polite", toForm: "plain", mustPreserve: ["meaning"] },
    sections: [
      { id: "section-1", objective: { description: "polite to plain", fromForm: "polite", toForm: "plain", mustPreserve: ["tense"] } },
      { id: "section-1", objective: { description: "duplicate id", fromForm: "polite", toForm: "plain", mustPreserve: ["tense"] } }
    ],
    items: withGlobalSourceIndex(stampSection(buildFiveSourceItems().slice(0, 2), "section-1", "image-1")),
    ambiguities: [],
    diagnostics: []
  };
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({ analysis, topic: "Worksheet", targetDurationSec: 300, sourceBound: true });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
  assert.ok((result.diagnostics || []).some((d) => /source_section_duplicate_at_position/.test(d)));
});

test("source-bound declared section with no items fails closed", async () => {
  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: { description: "Worksheet.", fromForm: "polite", toForm: "plain", mustPreserve: ["meaning"] },
    sections: [
      { id: "section-1", objective: { description: "polite to plain", fromForm: "polite", toForm: "plain", mustPreserve: ["tense"] } },
      { id: "section-2", objective: { description: "affirmative to negative", fromForm: "affirmative", toForm: "negative", mustPreserve: ["tense"] } }
    ],
    // Every item belongs to section-1; section-2 has no items.
    items: withGlobalSourceIndex(stampSection(buildFiveSourceItems().slice(0, 2), "section-1", "image-1")),
    ambiguities: [],
    diagnostics: []
  };
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({ analysis, topic: "Worksheet", targetDurationSec: 300, sourceBound: true });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
  assert.ok((result.diagnostics || []).some((d) => /source_section_empty_at_position=2/.test(d)));
});

test("source-bound missing sourceIndex fails closed rather than inventing a fallback", async () => {
  const items = withGlobalSourceIndex(stampSection(buildFiveSourceItems().slice(0, 2), "section-1", "image-1"));
  // Remove the integer sourceIndex from the second item's provenance.
  delete items[1].sourceIndex;
  delete items[1].provenance.sourceIndex;
  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: { description: "Worksheet.", fromForm: "polite", toForm: "plain", mustPreserve: ["meaning"] },
    sections: [
      { id: "section-1", objective: { description: "polite to plain", fromForm: "polite", toForm: "plain", mustPreserve: ["tense"] } }
    ],
    items,
    ambiguities: [],
    diagnostics: []
  };
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({ analysis, topic: "Worksheet", targetDurationSec: 300, sourceBound: true });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
  assert.ok((result.diagnostics || []).some((d) => /source_item_missing_source_index_at_position/.test(d)));
});

test("source-bound sourcePromptJa and answerJa remain byte-identical through the cue path", async () => {
  const sourceItems = buildFiveSourceItems();
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({
    analysis: buildSourceBoundAnalysis(sourceItems),
    topic: "Worksheet",
    targetDurationSec: 300,
    sourceBound: true
  });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics || []));
  const { sources, answers } = collectPracticeItems(result.episode);
  assert.deepEqual(sources, sourceItems.map((i) => i.sourcePromptJa));
  assert.deepEqual(answers, sourceItems.map((i) => i.answerJa));
});

// ---------------------------------------------------------------------------
// Instruction-only generative mode remains separate
// ---------------------------------------------------------------------------

test("instruction-only generative path is unaffected by source binding", async () => {
  // No sourceBound flag (and no image-derived analysis): the legacy generative
  // path still applies the content-volume item profile for the practiceLength.
  const generator = createTextbookExerciseDrillGenerator({ GENERATION_MODE: "mock" });
  const result = await generator.generate({
    analysis: buildSourceBoundAnalysis([
      ...buildFiveSourceItems(),
      { id: "item-6", englishMeaning: "It was quiet.", sourcePromptJa: "静かでした。", answerJa: "静かだった。" },
      { id: "item-7", englishMeaning: "It is near.", sourcePromptJa: "近いです。", answerJa: "近い。" },
      { id: "item-8", englishMeaning: "It was not near.", sourcePromptJa: "近くありませんでした。", answerJa: "近くなかった。" }
    ]),
    topic: "Worksheet",
    practiceLength: "normal"
    // sourceBound omitted -> generative/legacy path
  });

  assert.equal(result.ok, true);
  const section = result.episode.sections.find((s) => s.type === "transformation_practice");
  // Legacy path applies the normal (8-item) profile.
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
    { id: "item-1", englishMeaning: "x", sourcePromptJa: "あ。", answerJa: "い。", sectionId: "section-1", sourceIndex: 1, provenance: { imageId: "image-1", sectionId: "section-1", sourceIndex: 1 } },
    { id: "item-2", englishMeaning: "y", sourcePromptJa: "う。", answerJa: "え。", sectionId: "section-1", sourceIndex: 1, provenance: { imageId: "image-1", sectionId: "section-1", sourceIndex: 1 } }
  ];
  const result = validateSourceBoundDrillItems(items);
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((d) => /source_item_duplicate_provenance_at_position/.test(d)));
});

test("validateSourceBoundDrillItems rejects empty input", () => {
  const result = validateSourceBoundDrillItems([]);
  assert.equal(result.ok, false);
});

// ---------------------------------------------------------------------------
// Correction 3: top-level and nested provenance must agree exactly
// ---------------------------------------------------------------------------

function validSourceBoundItem(overrides) {
  const base = {
    id: "item-1",
    englishMeaning: "I eat sushi.",
    sourcePromptJa: "私は寿司を食べます。",
    answerJa: "私は寿司を食べる。",
    sectionId: "section-1",
    sourceIndex: 1,
    provenance: { imageId: "image-1", sectionId: "section-1", sourceIndex: 1 }
  };
  return { ...base, ...(overrides || {}) };
}

const PROVENANCE_FAILURE_CASES = [
  {
    name: "missing top-level sectionId",
    item: validSourceBoundItem({ sectionId: undefined }),
    expected: /source_item_missing_top_level_section_at_position=1/
  },
  {
    name: "missing top-level sourceIndex",
    item: validSourceBoundItem({ sourceIndex: undefined }),
    expected: /source_item_missing_top_level_source_index_at_position=1/
  },
  {
    name: "missing nested sectionId",
    item: validSourceBoundItem({ provenance: { imageId: "image-1", sourceIndex: 1 } }),
    expected: /source_item_incomplete_provenance_at_position=1/
  },
  {
    name: "missing nested sourceIndex",
    item: validSourceBoundItem({ provenance: { imageId: "image-1", sectionId: "section-1" } }),
    expected: /source_item_incomplete_provenance_at_position=1/
  },
  {
    name: "top-level section A with nested section B",
    item: validSourceBoundItem({ sectionId: "section-A", provenance: { imageId: "image-1", sectionId: "section-B", sourceIndex: 1 } }),
    expected: /source_item_provenance_mismatch_at_position=1/
  },
  {
    name: "top-level sourceIndex 1 with nested 2",
    item: validSourceBoundItem({ sourceIndex: 1, provenance: { imageId: "image-1", sectionId: "section-1", sourceIndex: 2 } }),
    expected: /source_item_provenance_mismatch_at_position=1/
  },
  {
    name: "section ids differ only by surrounding whitespace",
    item: validSourceBoundItem({ sectionId: "section-1", provenance: { imageId: "image-1", sectionId: "section-1 ", sourceIndex: 1 } }),
    expected: /source_item_provenance_mismatch_at_position=1/
  },
  {
    name: "section ids differ only by case",
    item: validSourceBoundItem({ sectionId: "section-1", provenance: { imageId: "image-1", sectionId: "Section-1", sourceIndex: 1 } }),
    expected: /source_item_provenance_mismatch_at_position=1/
  }
];

for (const failureCase of PROVENANCE_FAILURE_CASES) {
  test(`Correction 3: provenance disagreement fails closed - ${failureCase.name}`, () => {
    const result = validateSourceBoundDrillItems([failureCase.item]);
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.some((d) => failureCase.expected.test(d)), JSON.stringify(result.diagnostics));
  });
}

test("Correction 3: an otherwise-valid A/B/C set with one conflicting item fails closed at that position", () => {
  const items = [
    { id: "item-1", englishMeaning: "x", sourcePromptJa: "あ。", answerJa: "い。", sectionId: "section-1", sourceIndex: 1, provenance: { imageId: "image-1", sectionId: "section-1", sourceIndex: 1 } },
    // Conflicting item: top-level sourceIndex 2 vs nested 3.
    { id: "item-2", englishMeaning: "y", sourcePromptJa: "う。", answerJa: "え。", sectionId: "section-2", sourceIndex: 2, provenance: { imageId: "image-1", sectionId: "section-2", sourceIndex: 3 } },
    { id: "item-3", englishMeaning: "z", sourcePromptJa: "お。", answerJa: "か。", sectionId: "section-3", sourceIndex: 3, provenance: { imageId: "image-1", sectionId: "section-3", sourceIndex: 3 } }
  ];
  const result = validateSourceBoundDrillItems(items);
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((d) => /source_item_provenance_mismatch_at_position=2/.test(d)));
});

test("Correction 3: matching dual provenance survives unchanged, byte-identical, in order", () => {
  const items = [
    { id: "item-1", englishMeaning: "I eat sushi.", sourcePromptJa: "私は寿司を食べます。", answerJa: "私は寿司を食べる。", sectionId: "section-1", sourceIndex: 1, provenance: { imageId: "image-1", sectionId: "section-1", sourceIndex: 1 } },
    { id: "item-2", englishMeaning: "She reads a book.", sourcePromptJa: "彼女は本を読みます。", answerJa: "彼女は本を読む。", sectionId: "section-1", sourceIndex: 2, provenance: { imageId: "image-1", sectionId: "section-1", sourceIndex: 2 } }
  ];
  const result = validateSourceBoundDrillItems(items);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.equal(result.items.length, 2);
  result.items.forEach((selected, index) => {
    assert.equal(selected.id, items[index].id);
    assert.equal(selected.sourcePromptJa, items[index].sourcePromptJa);
    assert.equal(selected.answerJa, items[index].answerJa);
    assert.equal(selected.sectionId, items[index].sectionId);
    assert.equal(selected.sourceIndex, items[index].sourceIndex);
    assert.equal(selected.provenance.sectionId, items[index].provenance.sectionId);
    assert.equal(selected.provenance.sourceIndex, items[index].provenance.sourceIndex);
    assert.equal(selected.sectionId, selected.provenance.sectionId);
    assert.equal(selected.sourceIndex, selected.provenance.sourceIndex);
  });
});

test("Correction 3: no reviewer or builder call occurs after a provenance mismatch", async () => {
  let reviewCalls = 0;
  const analysis = buildSourceBoundAnalysis(buildFiveSourceItems());
  // Inject a top-level vs nested sourceIndex conflict on the second item.
  analysis.items[1] = { ...analysis.items[1], sourceIndex: 99 };

  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        reviewTransformationDrill: async (input) => {
          reviewCalls += 1;
          return { rawOutput: JSON.stringify(buildMockReviewAllValid(input.items || [])) };
        }
      }
    }
  );

  const result = await generator.generate({
    analysis,
    topic: "Worksheet",
    targetDurationSec: 180,
    sourceBound: true
  });

  assert.equal(result.ok, false);
  assert.equal(reviewCalls, 0);
  assert.ok((result.diagnostics || []).some((d) => /source_item_provenance_mismatch_at_position/.test(String(d))));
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
