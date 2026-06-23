"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createTextbookExerciseAnalyzer } = require("../../server/generation/textbookExerciseAnalyzer");
const { createTextbookExerciseDrillGenerator } = require("../../server/generation/textbookExerciseDrillGenerator");
const {
  assertEpisodeSourceTextPreserved
} = require("../../server/generation/transformationDrillStructuredValidator");
const {
  buildMockReviewAllValid
} = require("../../server/generation/transformationDrillLinguisticReviewer");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildImage() {
  return { mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" };
}

function objective(fromForm, toForm) {
  return {
    description: `Convert ${fromForm} to ${toForm}.`,
    fromForm,
    toForm,
    mustPreserve: ["meaning"]
  };
}

// Build an analyzer whose provider returns the supplied analysis object verbatim.
function analyzerReturning(analysisObject) {
  return createTextbookExerciseAnalyzer(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generateTextbookExerciseAnalysis: async () => ({
          rawOutput: JSON.stringify(analysisObject)
        })
      }
    }
  );
}

// A schema-valid analysis with controllable section/sourceIndex metadata.
// Defaults to a single section so tests can isolate the specific invalid aspect
// under test.
function buildAnalysis({ sections, items }) {
  const resolvedSections = sections || [{ id: "section-1", objective: objective("polite", "plain") }];
  return {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: objective("polite", "plain"),
    sections: resolvedSections,
    items,
    ambiguities: [],
    diagnostics: []
  };
}

function item(id, sourceIndex, extra) {
  return Object.assign(
    {
      id,
      englishMeaning: `meaning ${id}`,
      sourcePromptJa: "食べます。",
      answerJa: "食べる。",
      sectionId: "section-1"
    },
    typeof sourceIndex === "number" ? { sourceIndex } : {},
    extra || {}
  );
}

// Provenance stamping for generator-level fixtures (as the analyzer would emit).
function stampSection(items, sectionId, imageId) {
  return items.map((it, index) => ({
    ...it,
    sectionId,
    sourceIndex: index + 1,
    provenance: { imageId: imageId || "image-1", sectionId, sourceIndex: index + 1 }
  }));
}

// ===========================================================================
// Requirement 1: fail-closed provenance (image-derived analysis)
// ===========================================================================

test("valid 1..N source order passes provenance validation", async () => {
  const analyzer = analyzerReturning(
    buildAnalysis({
      items: [item("a", 1), item("b", 2), item("c", 3)]
    })
  );
  const result = await analyzer.analyze({ image: buildImage() });

  assert.equal(result.ok, true);
  result.analysis.items.forEach((it, index) => {
    assert.equal(it.sourceIndex, index + 1);
    assert.equal(it.provenance.sourceIndex, index + 1);
    assert.equal(it.provenance.imageId, "image-1");
  });
});

test("missing sourceIndex fails closed (no silent repair)", async () => {
  const analyzer = analyzerReturning(
    buildAnalysis({
      items: [item("a", 1), item("b") /* no sourceIndex */, item("c", 3)]
    })
  );
  const result = await analyzer.analyze({ image: buildImage() });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
  assert.ok(result.diagnostics.some((d) => /sourceIndex/.test(d)));
});

test("duplicate sourceIndex fails closed", async () => {
  const analyzer = analyzerReturning(
    buildAnalysis({
      items: [item("a", 1), item("b", 1), item("c", 3)]
    })
  );
  const result = await analyzer.analyze({ image: buildImage() });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
});

test("non-contiguous sourceIndex fails closed", async () => {
  const analyzer = analyzerReturning(
    buildAnalysis({
      items: [item("a", 1), item("b", 2), item("c", 4)]
    })
  );
  const result = await analyzer.analyze({ image: buildImage() });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
});

test("reordered sourceIndex fails closed", async () => {
  const analyzer = analyzerReturning(
    buildAnalysis({
      items: [item("a", 2), item("b", 1), item("c", 3)]
    })
  );
  const result = await analyzer.analyze({ image: buildImage() });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
});

test("unknown sectionId fails closed (no silent substitution with first section)", async () => {
  const analyzer = analyzerReturning(
    buildAnalysis({
      sections: [
        { id: "section-1", objective: objective("polite", "plain") },
        { id: "section-2", objective: objective("present", "past") }
      ],
      items: [
        item("a", 1, { sectionId: "section-1" }),
        item("b", 2, { sectionId: "ghost-section" })
      ]
    })
  );
  const result = await analyzer.analyze({ image: buildImage() });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
  assert.ok(result.diagnostics.some((d) => /does not reference an existing section/.test(d)));
});

test("duplicate section id fails closed", async () => {
  const analyzer = analyzerReturning(
    buildAnalysis({
      sections: [
        { id: "section-1", objective: objective("polite", "plain") },
        { id: "section-1", objective: objective("present", "past") }
      ],
      items: [
        item("a", 1, { sectionId: "section-1" }),
        item("b", 2, { sectionId: "section-1" })
      ]
    })
  );
  const result = await analyzer.analyze({ image: buildImage() });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
  assert.ok(result.diagnostics.some((d) => /duplicate section id/.test(d)));
});

test("multi-section worksheet requires every item to carry a sectionId", async () => {
  const analyzer = analyzerReturning(
    buildAnalysis({
      sections: [
        { id: "section-1", objective: objective("polite", "plain") },
        { id: "section-2", objective: objective("present", "past") }
      ],
      items: [
        item("a", 1, { sectionId: "section-1" }),
        item("b", 2, { sectionId: undefined }) // explicitly missing sectionId
      ]
    })
  );
  const result = await analyzer.analyze({ image: buildImage() });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
});

// Requirement (final): image-derived analysis must carry its own structure.

test("image analysis without a sections array fails closed", async () => {
  const analysis = buildAnalysis({
    items: [item("a", 1), item("b", 2)]
  });
  delete analysis.sections;
  const analyzer = analyzerReturning(analysis);
  const result = await analyzer.analyze({ image: buildImage() });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
  assert.ok(result.diagnostics.some((d) => /sections/.test(d)));
});

test("a single-section image item without sectionId fails closed", async () => {
  const analyzer = analyzerReturning(
    buildAnalysis({
      sections: [{ id: "section-1", objective: objective("polite", "plain") }],
      items: [
        item("a", 1, { sectionId: "section-1" }),
        item("b", 2, { sectionId: undefined }) // single section, but sectionId still required
      ]
    })
  );
  const result = await analyzer.analyze({ image: buildImage() });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
  assert.ok(result.diagnostics.some((d) => /sectionId/.test(d)));
});

test("a section without a valid objective fails closed", async () => {
  const analysis = buildAnalysis({
    sections: [{ id: "section-1" }], // no objective
    items: [item("a", 1, { sectionId: "section-1" })]
  });
  const analyzer = analyzerReturning(analysis);
  const result = await analyzer.analyze({ image: buildImage() });

  assert.equal(result.ok, false);
  // The schema rejects a section without an objective before stamping; either
  // way the pipeline fails closed and never emits unbound source content.
  assert.ok(
    result.errorCode === "TEXTBOOK_ANALYSIS_INVALID_JSON"
      || result.errorCode === "TEXTBOOK_SOURCE_BINDING_VIOLATION"
  );
  assert.ok(result.diagnostics.some((d) => /objective/.test(d)));
});

// Requirement 1 (conflicting images)

test("conflicting image + images inputs fail explicitly", async () => {
  const analyzer = createTextbookExerciseAnalyzer({ GENERATION_MODE: "mock" });
  const result = await analyzer.analyze({ image: buildImage(), images: [buildImage()] });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_MULTIPLE_IMAGES_UNSUPPORTED");
});

test("multiple images in the images array fail explicitly", async () => {
  const analyzer = createTextbookExerciseAnalyzer({ GENERATION_MODE: "mock" });
  const result = await analyzer.analyze({ images: [buildImage(), buildImage()] });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_MULTIPLE_IMAGES_UNSUPPORTED");
});

// ===========================================================================
// Requirement 2: section-aware linguistic review
// ===========================================================================

function buildMixedAnalysis() {
  const polite = stampSection(
    [
      { id: "item-1", englishMeaning: "I eat sushi.", sourcePromptJa: "私は寿司を食べます。", answerJa: "私は寿司を食べる。" },
      { id: "item-2", englishMeaning: "She reads.", sourcePromptJa: "彼女は本を読みます。", answerJa: "彼女は本を読む。" }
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

  return {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: objective("various", "various"),
    sections: [
      { id: "section-1", objective: objective("polite", "plain") },
      { id: "section-2", objective: objective("affirmative", "negative") },
      { id: "section-3", objective: objective("present", "past") }
    ],
    items: [...polite, ...polarity, ...tense],
    ambiguities: [],
    diagnostics: []
  };
}

test("mixed-section reviewer receives each item's own section objective (not the global one)", async () => {
  const calls = [];
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        reviewTransformationDrill: async (input) => {
          calls.push({
            fromForm: input.context && input.context.fromForm,
            toForm: input.context && input.context.toForm,
            itemIds: (input.items || []).map((it) => it.id),
            prompt: input.prompt
          });
          return { rawOutput: JSON.stringify(buildMockReviewAllValid(input.items || [])) };
        }
      }
    }
  );

  const result = await generator.generate({
    analysis: buildMixedAnalysis(),
    topic: "Worksheet",
    targetDurationSec: 300,
    sourceBound: true
  });

  assert.equal(result.ok, true, JSON.stringify(result.diagnostics || []));

  // The global objective (various -> various) must NEVER be used as the per-item
  // transformation contract.
  assert.ok(calls.every((c) => !(c.fromForm === "various" && c.toForm === "various")));

  // One review call per section, each carrying that section's own objective.
  const byKey = new Map(calls.map((c) => [`${c.fromForm}->${c.toForm}`, c]));
  assert.ok(byKey.has("polite->plain"));
  assert.ok(byKey.has("affirmative->negative"));
  assert.ok(byKey.has("present->past"));

  // The prompt the reviewer saw must reflect the section objective.
  assert.match(byKey.get("polite->plain").prompt, /polite/);
  assert.match(byKey.get("present->past").prompt, /past/);
});

test("each mixed item is judged against its own section objective", async () => {
  const objectiveByItem = new Map();
  const generator = createTextbookExerciseDrillGenerator(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        reviewTransformationDrill: async (input) => {
          for (const it of input.items || []) {
            objectiveByItem.set(it.id, `${input.context.fromForm}->${input.context.toForm}`);
          }
          return { rawOutput: JSON.stringify(buildMockReviewAllValid(input.items || [])) };
        }
      }
    }
  );

  const result = await generator.generate({
    analysis: buildMixedAnalysis(),
    topic: "Worksheet",
    targetDurationSec: 300,
    sourceBound: true
  });

  assert.equal(result.ok, true);
  assert.equal(objectiveByItem.get("item-1"), "polite->plain");
  assert.equal(objectiveByItem.get("item-2"), "polite->plain");
  assert.equal(objectiveByItem.get("item-3"), "affirmative->negative");
  assert.equal(objectiveByItem.get("item-4"), "affirmative->negative");
  assert.equal(objectiveByItem.get("item-5"), "present->past");
  assert.equal(objectiveByItem.get("item-6"), "present->past");
});

// ===========================================================================
// Requirement 3: exact text preservation in the episode
// ===========================================================================

function buildWhitespaceItems() {
  // Leading space + double internal spaces: normalization WOULD change these,
  // so they prove that source-bound rendering preserves the exact source text.
  return [
    { id: "item-1", englishMeaning: "I eat sushi.", sourcePromptJa: " 私は  寿司を食べます。", answerJa: "私は  寿司を食べる。 " },
    { id: "item-2", englishMeaning: "She reads.", sourcePromptJa: "彼女は  本を読みます。", answerJa: " 彼女は本を読む。" }
  ];
}

test("source-bound episode steps preserve exact whitespace and text", async () => {
  const rawItems = buildWhitespaceItems();
  const stamped = stampSection(rawItems, "section-1", "image-1");
  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: objective("polite", "plain"),
    sections: [{ id: "section-1", objective: objective("polite", "plain") }],
    items: stamped,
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

  const section = result.episode.sections.find((s) => s.type === "transformation_practice");
  const stepText = (id) => section.steps.find((s) => s.id === id).text;

  rawItems.forEach((it, index) => {
    const base = `tp-item-${index + 1}`;
    // Byte-for-byte equality with the analyzed source text.
    assert.equal(stepText(`${base}-source`), it.sourcePromptJa);
    assert.equal(stepText(`${base}-answer-clear`), it.answerJa);
    assert.equal(stepText(`${base}-answer-natural`), it.answerJa);
    // And the preserved text is genuinely different from a normalized version,
    // proving normalization was bypassed.
    assert.notEqual(it.sourcePromptJa, it.sourcePromptJa.replace(/\s+/g, " ").trim());
  });

  // The post-build integrity helper agrees.
  assert.equal(assertEpisodeSourceTextPreserved(result.episode, stamped).ok, true);
});

test("assertEpisodeSourceTextPreserved detects rendered text drift", () => {
  const stamped = stampSection(
    [{ id: "item-1", englishMeaning: "x", sourcePromptJa: "あ。", answerJa: "い。" }],
    "section-1",
    "image-1"
  );
  const goodEpisode = {
    sections: [
      {
        type: "transformation_practice",
        steps: [
          { id: "tp-item-1-source", text: "あ。" },
          { id: "tp-item-1-answer-clear", text: "い。" },
          { id: "tp-item-1-answer-natural", text: "い。" }
        ]
      }
    ]
  };
  assert.equal(assertEpisodeSourceTextPreserved(goodEpisode, stamped).ok, true);

  const driftedEpisode = {
    sections: [
      {
        type: "transformation_practice",
        steps: [
          { id: "tp-item-1-source", text: "あ" }, // dropped punctuation
          { id: "tp-item-1-answer-clear", text: "い。" },
          { id: "tp-item-1-answer-natural", text: "い。" }
        ]
      }
    ]
  };
  assert.equal(assertEpisodeSourceTextPreserved(driftedEpisode, stamped).ok, false);
});

// ===========================================================================
// Requirement 7: unresolved section objective fails closed in generation
// ===========================================================================

test("unresolved section objective fails closed in source-bound generation (no global fallback)", async () => {
  // The stamped item references section-99, which has no objective in sections.
  // Source-bound generation must fail closed rather than fall back to the global
  // objective.
  const items = [
    {
      id: "item-1",
      englishMeaning: "I eat sushi.",
      sourcePromptJa: "私は寿司を食べます。",
      answerJa: "私は寿司を食べる。",
      sectionId: "section-99",
      sourceIndex: 1,
      provenance: { imageId: "image-1", sectionId: "section-99", sourceIndex: 1 }
    }
  ];
  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: objective("polite", "plain"),
    sections: [{ id: "section-1", objective: objective("polite", "plain") }],
    items,
    ambiguities: [],
    diagnostics: []
  };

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
    analysis,
    topic: "Worksheet",
    targetDurationSec: 180,
    sourceBound: true
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
  assert.ok(result.diagnostics.some((d) => /objective/.test(d)));
});

// ===========================================================================
// Instruction-only mode still synthesizes valid provenance
// ===========================================================================

test("instruction-only mode synthesizes a valid single section and provenance", async () => {
  const analyzer = createTextbookExerciseAnalyzer({ GENERATION_MODE: "mock" });
  const result = await analyzer.analyze({ optionalInstruction: "practice polite to plain" });

  assert.equal(result.ok, true);
  assert.ok(result.diagnostics.includes("TEXTBOOK_ANALYSIS_FROM_INSTRUCTION_ONLY"));
  assert.ok(Array.isArray(result.analysis.sections) && result.analysis.sections.length === 1);
  const sectionId = result.analysis.sections[0].id;
  result.analysis.items.forEach((it, index) => {
    assert.equal(it.sectionId, sectionId);
    assert.equal(it.sourceIndex, index + 1);
    assert.equal(it.provenance.imageId, "instruction-1");
    assert.equal(it.provenance.sectionId, sectionId);
    assert.equal(it.provenance.sourceIndex, index + 1);
  });
});

