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
function buildAnalysis({ sections, items }) {
  return {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: objective("polite", "plain"),
    ...(sections ? { sections } : {}),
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
      answerJa: "食べる。"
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
        item("b", 2) // missing sectionId in a multi-section worksheet
      ]
    })
  );
  const result = await analyzer.analyze({ image: buildImage() });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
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
