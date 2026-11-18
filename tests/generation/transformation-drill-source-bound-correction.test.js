"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createTextbookExerciseAnalyzer } = require("../../server/generation/textbookExerciseAnalyzer");
const { createTextbookExerciseDrillGenerator } = require("../../server/generation/textbookExerciseDrillGenerator");
const {
  assertEpisodeSourceTextPreserved,
  validateSourceBoundSections,
  validateSourceBoundDrillItems
} = require("../../server/generation/transformationDrillStructuredValidator");
const {
  buildTextbookExerciseDrillEpisode
} = require("../../server/generation/textbookExerciseDrillEpisodeBuilder");
const {
  sanitizePlannedFailureDiagnostics
} = require("../../server/generation/plannedFailureDiagnostics");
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

// The analyzer assigns a single GLOBAL 1-based sourceIndex across the whole item
// array (never resetting per section). Fixtures that concatenate several
// stampSection groups must re-stamp the indexes globally to match.
function withGlobalSourceIndex(items) {
  return items.map((it, index) => ({
    ...it,
    sourceIndex: index + 1,
    provenance: { ...it.provenance, sourceIndex: index + 1 }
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

// Requirement 1 (several images)

function imageOf(seed, mimeType) {
  const type = mimeType || "image/png";
  return { mimeType: type, dataUrl: `data:${type};base64,${seed}` };
}

// An analyzer that records every provider request and answers with the supplied
// analysis object.
function recordingAnalyzer(analysisObject) {
  const requests = [];
  const analyzer = createTextbookExerciseAnalyzer(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generateTextbookExerciseAnalysis: async (request) => {
          requests.push(request);
          return { rawOutput: JSON.stringify(analysisObject) };
        }
      }
    }
  );
  return { analyzer, requests };
}

test("several images are analyzed together in order and every item is bound to its image", async () => {
  const { analyzer, requests } = recordingAnalyzer(buildAnalysis({
    sections: [
      { id: "section-1", objective: objective("polite", "plain") },
      { id: "section-2", objective: objective("present", "past") }
    ],
    items: [
      item("a", 1, { sourceImageIndex: 1 }),
      // section-1 continues onto the second image.
      item("b", 2, { sourceImageIndex: 2 }),
      item("c", 3, { sourceImageIndex: 2, sectionId: "section-2" }),
      // The second image may contribute nothing after this; the third does.
      item("d", 4, { sourceImageIndex: 3, sectionId: "section-2" })
    ]
  }));
  const first = imageOf("AAAA");
  const second = imageOf("BBBB", "image/jpeg");
  const third = imageOf("CCCC", "image/webp");

  // `image` is the single-image shorthand and comes first when both are given.
  const result = await analyzer.analyze({ image: first, images: [second, third] });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(requests.length, 1, "all images go to the provider in ONE request");
  assert.deepEqual(requests[0].images, [first, second, third]);
  assert.match(requests[0].prompt, /Analyze the 3 uploaded Japanese textbook exercise screenshots/);
  assert.match(requests[0].prompt, /"sourceImageIndex": 1,/);

  assert.deepEqual(
    result.analysis.items.map((it) => it.provenance.imageId),
    ["image-1", "image-2", "image-2", "image-3"]
  );
  assert.deepEqual(result.analysis.items.map((it) => it.sourceIndex), [1, 2, 3, 4]);
  // The index is folded into provenance, so items keep their single-image shape.
  assert.ok(result.analysis.items.every((it) => !("sourceImageIndex" in it)));
  // The result satisfies the same downstream source-bound contracts.
  assert.equal(validateSourceBoundSections(result.analysis).ok, true);
  assert.equal(validateSourceBoundDrillItems(result.analysis.items).ok, true);
  // No image payload is kept in the analysis.
  assert.ok(!/AAAA|BBBB|CCCC/.test(JSON.stringify(result.analysis)));
});

test("a single image keeps the single-image prompt and is always image-1", async () => {
  const { analyzer, requests } = recordingAnalyzer(buildAnalysis({
    items: [item("a", 1), item("b", 2, { sourceImageIndex: 1 })]
  }));
  const only = imageOf("AAAA");

  const result = await analyzer.analyze({ images: [only] });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(requests[0].images, [only]);
  assert.match(requests[0].prompt, /^Analyze the uploaded Japanese textbook exercise screenshot\.\n/);
  assert.doesNotMatch(requests[0].prompt, /sourceImageIndex/);
  assert.deepEqual(result.analysis.items.map((it) => it.provenance.imageId), ["image-1", "image-1"]);
  assert.ok(result.analysis.items.every((it) => !("sourceImageIndex" in it)));
});

test("multi-image items without a trustworthy image index fail closed", async () => {
  const cases = [
    { name: "missing", items: [item("a", 1, { sourceImageIndex: 1 }), item("b", 2)], expected: /item\[1\] sourceImageIndex must be an integer from 1 to 2/ },
    { name: "beyond the last image", items: [item("a", 1, { sourceImageIndex: 3 })], expected: /item\[0\] sourceImageIndex must be an integer from 1 to 2/ },
    { name: "back to an earlier image", items: [item("a", 1, { sourceImageIndex: 2 }), item("b", 2, { sourceImageIndex: 1 })], expected: /item\[1\] sourceImageIndex 1 goes back to an earlier image/ }
  ];

  for (const failureCase of cases) {
    const analyzer = analyzerReturning(buildAnalysis({ items: failureCase.items }));
    const result = await analyzer.analyze({ images: [imageOf("AAAA"), imageOf("BBBB")] });

    assert.equal(result.ok, false, failureCase.name);
    assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION", failureCase.name);
    assert.match(result.diagnostics.join("\n"), failureCase.expected, failureCase.name);
  }
});

test("a single-image item attributed to another image fails closed", async () => {
  const analyzer = analyzerReturning(buildAnalysis({ items: [item("a", 1, { sourceImageIndex: 2 })] }));
  const result = await analyzer.analyze({ image: buildImage() });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_SOURCE_BINDING_VIOLATION");
});

test("one unusable image among several is named and nothing is sent to the provider", async () => {
  const { analyzer, requests } = recordingAnalyzer(buildAnalysis({ items: [item("a", 1, { sourceImageIndex: 1 })] }));

  const unsupported = await analyzer.analyze({ images: [imageOf("AAAA"), imageOf("BBBB", "image/gif")] });
  assert.equal(unsupported.errorCode, "TEXTBOOK_IMAGE_TYPE_UNSUPPORTED");
  assert.deepEqual(unsupported.diagnostics, ["image 2 of 2"]);

  const tooLarge = await analyzer.analyze({
    images: [imageOf("AAAA"), imageOf("AAAA"), imageOf("A".repeat(200))],
    maxImageBytes: 8
  });
  assert.equal(tooLarge.errorCode, "TEXTBOOK_IMAGE_TOO_LARGE");
  assert.deepEqual(tooLarge.diagnostics, ["image 3 of 3"]);

  assert.equal(requests.length, 0);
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
    items: withGlobalSourceIndex([...polite, ...polarity, ...tense]),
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

// ===========================================================================
// Requirement 8: declared analysis.sections order is authoritative
//
// The contiguous item section runs must occur in exactly the order the sections
// are declared in analysis.sections (same count, same ids, same positions).
// ===========================================================================

// Build an analysis whose declared section order and per-item section runs are
// independently controllable. itemRunSectionIds lists one section id per item in
// item order; sourceIndex is stamped globally 1..N (never reset per section), as
// the real analyzer emits.
function buildOrderedSectionAnalysis(declaredSectionIds, itemRunSectionIds) {
  const sections = declaredSectionIds.map((id) => ({ id, objective: objective("polite", "plain") }));
  const items = itemRunSectionIds.map((sectionId, index) => ({
    id: `item-${index + 1}`,
    englishMeaning: `meaning ${index + 1}`,
    sourcePromptJa: "食べます。",
    answerJa: "食べる。",
    sectionId,
    sourceIndex: index + 1,
    provenance: { imageId: "image-1", sectionId, sourceIndex: index + 1 }
  }));
  return {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: objective("various", "various"),
    sections,
    items,
    ambiguities: [],
    diagnostics: []
  };
}

test("declared A/B/C with item runs A/B/C passes", () => {
  const analysis = buildOrderedSectionAnalysis(
    ["section-1", "section-2", "section-3"],
    ["section-1", "section-1", "section-2", "section-2", "section-3", "section-3"]
  );
  const result = validateSourceBoundSections(analysis);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics || []));
});

test("declared A/B/C with item runs B/A/C fails (order mismatch)", () => {
  const analysis = buildOrderedSectionAnalysis(
    ["section-1", "section-2", "section-3"],
    ["section-2", "section-2", "section-1", "section-1", "section-3", "section-3"]
  );
  const result = validateSourceBoundSections(analysis);
  assert.equal(result.ok, false);
  assert.ok((result.diagnostics || []).some((d) => /source_section_run_order_mismatch/.test(String(d))));
  // The diagnostic uses declared numeric positions, never raw section ids.
  assert.ok((result.diagnostics || []).every((d) => !/section-\d/.test(String(d))));
});

test("declared A/B/C with item runs A/C/B fails (order mismatch)", () => {
  const analysis = buildOrderedSectionAnalysis(
    ["section-1", "section-2", "section-3"],
    ["section-1", "section-1", "section-3", "section-3", "section-2", "section-2"]
  );
  const result = validateSourceBoundSections(analysis);
  assert.equal(result.ok, false);
  assert.ok((result.diagnostics || []).some((d) => /source_section_run_order_mismatch/.test(String(d))));
});

test("declared A/B/C with item runs A/B (C has no items) still fails closed", () => {
  const analysis = buildOrderedSectionAnalysis(
    ["section-1", "section-2", "section-3"],
    ["section-1", "section-1", "section-2", "section-2"]
  );
  const result = validateSourceBoundSections(analysis);
  assert.equal(result.ok, false);
});

test("declared A/B/C/A item runs (non-contiguous repetition) still fail closed", () => {
  const analysis = buildOrderedSectionAnalysis(
    ["section-1", "section-2", "section-3"],
    ["section-1", "section-2", "section-3", "section-1"]
  );
  const result = validateSourceBoundSections(analysis);
  assert.equal(result.ok, false);
  assert.ok((result.diagnostics || []).some((d) => /source_section_non_contiguous_at_position/.test(String(d))));
});

test("single-section declaration with one contiguous run still passes", () => {
  const analysis = buildOrderedSectionAnalysis(
    ["section-1"],
    ["section-1", "section-1", "section-1"]
  );
  const result = validateSourceBoundSections(analysis);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics || []));
});

test("validateSourceBoundSections does not reorder items or section text and keeps global 1..N", () => {
  const analysis = buildOrderedSectionAnalysis(
    ["section-1", "section-2"],
    ["section-1", "section-1", "section-2", "section-2"]
  );
  const before = JSON.parse(JSON.stringify(analysis.items));
  const result = validateSourceBoundSections(analysis);
  assert.equal(result.ok, true);
  // Items, sourcePromptJa, answerJa, and ordering are untouched by validation.
  assert.deepEqual(analysis.items, before);
  // Global sourceIndex remains exactly 1..N in item order.
  analysis.items.forEach((it, index) => {
    assert.equal(it.sourceIndex, index + 1);
    assert.equal(it.provenance.sourceIndex, index + 1);
  });
});

test("emitted cue order for a valid A/B/C worksheet matches declared section order", async () => {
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
    analysis: buildMixedAnalysis(),
    topic: "Worksheet",
    targetDurationSec: 300,
    sourceBound: true
  });

  assert.equal(result.ok, true, JSON.stringify(result.diagnostics || []));
  const practice = result.episode.sections.find((s) => s.type === "transformation_practice");
  const cueSectionIds = practice.steps
    .filter((step) => /^tp-section-\d+$/.test(String(step.id)))
    .map((step) => step.sourceSectionId);
  // Cues appear exactly in the declared analysis.sections order.
  assert.deepEqual(cueSectionIds, ["section-1", "section-2", "section-3"]);
});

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
  assert.ok(result.diagnostics.some((d) => /objective|unknown_section/.test(d)));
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

// ---------------------------------------------------------------------------
// Correction 4: raw section/item/image/objective identifiers must never reach
// public failure diagnostics. Each path is forced with sentinel values and the
// COMPLETE serialized failure surface is inspected for any sentinel.
// ---------------------------------------------------------------------------

const SECRET_SECTION_ID_111 = "SECRET_SECTION_ID_111";
const SECRET_ITEM_ID_112 = "SECRET_ITEM_ID_112";
const SECRET_IMAGE_ID_113 = "SECRET_IMAGE_ID_113";
const SECRET_OBJECTIVE_114 = "SECRET_OBJECTIVE_114";

const ALL_SENTINELS = [SECRET_SECTION_ID_111, SECRET_ITEM_ID_112, SECRET_IMAGE_ID_113, SECRET_OBJECTIVE_114];

function assertNoSentinel(value, label) {
  const serialized = JSON.stringify(value);
  for (const sentinel of ALL_SENTINELS) {
    assert.equal(
      serialized.includes(sentinel),
      false,
      `${label} leaked sentinel ${sentinel}: ${serialized}`
    );
  }
}

function sentinelObjective() {
  return {
    description: `${SECRET_OBJECTIVE_114} convert polite to plain.`,
    fromForm: "polite",
    toForm: "plain",
    mustPreserve: ["meaning"]
  };
}

function sentinelItem(overrides) {
  const base = {
    id: SECRET_ITEM_ID_112,
    englishMeaning: "I eat sushi.",
    sourcePromptJa: "私は寿司を食べます。",
    answerJa: "私は寿司を食べる。",
    sectionId: SECRET_SECTION_ID_111,
    sourceIndex: 1,
    provenance: { imageId: SECRET_IMAGE_ID_113, sectionId: SECRET_SECTION_ID_111, sourceIndex: 1 }
  };
  return { ...base, ...(overrides || {}) };
}

test("Correction 4: duplicate-section validator result carries no raw sentinel", () => {
  const analysis = {
    sections: [
      { id: SECRET_SECTION_ID_111, objective: sentinelObjective() },
      { id: SECRET_SECTION_ID_111, objective: sentinelObjective() }
    ],
    items: [sentinelItem()]
  };
  const result = validateSourceBoundSections(analysis);
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((d) => /source_section_duplicate_at_position=2/.test(d)));
  assertNoSentinel(result, "duplicate-section validator result");
});

test("Correction 4: unknown-section validator result carries no raw sentinel", () => {
  const analysis = {
    sections: [{ id: "section-1", objective: sentinelObjective() }],
    items: [sentinelItem()] // provenance.sectionId is the undeclared sentinel id
  };
  const result = validateSourceBoundSections(analysis);
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((d) => /source_item_unknown_section_at_position=1/.test(d)));
  assertNoSentinel(result, "unknown-section validator result");
});

test("Correction 4: conflicting-provenance validator result carries no raw sentinel", () => {
  const item = sentinelItem({
    sectionId: SECRET_SECTION_ID_111,
    provenance: { imageId: SECRET_IMAGE_ID_113, sectionId: `${SECRET_SECTION_ID_111}-other`, sourceIndex: 1 }
  });
  const result = validateSourceBoundDrillItems([item]);
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((d) => /source_item_provenance_mismatch_at_position=1/.test(d)));
  assertNoSentinel(result, "conflicting-provenance validator result");
});

test("Correction 4: builder non-contiguous failure carries no raw sentinel", () => {
  // A, B, A non-contiguous source-bound layout forces the builder to throw.
  const sectionA = `${SECRET_SECTION_ID_111}-A`;
  const sectionB = `${SECRET_SECTION_ID_111}-B`;
  const items = [
    { id: `${SECRET_ITEM_ID_112}-1`, sourcePromptJa: "あ。", answerJa: "い。", sectionId: sectionA, sourceIndex: 1 },
    { id: `${SECRET_ITEM_ID_112}-2`, sourcePromptJa: "う。", answerJa: "え。", sectionId: sectionB, sourceIndex: 2 },
    { id: `${SECRET_ITEM_ID_112}-3`, sourcePromptJa: "お。", answerJa: "か。", sectionId: sectionA, sourceIndex: 3 }
  ];
  const analysis = {
    sections: [
      { id: sectionA, objective: sentinelObjective() },
      { id: sectionB, objective: sentinelObjective() }
    ],
    objective: sentinelObjective(),
    items
  };

  let thrown = null;
  try {
    buildTextbookExerciseDrillEpisode({ analysis, items, sourceBound: true, topic: "Worksheet" });
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown, "builder must throw on non-contiguous source sections");
  assert.equal(thrown.code, "TRANSFORMATION_SECTION_NON_CONTIGUOUS");
  // The serialized error surface (message + own enumerable props) is sentinel-free.
  assertNoSentinel({ message: thrown.message, code: thrown.code, atPosition: thrown.atPosition }, "builder failure error");
});

test("Correction 4: generator failure and evaluation-safe record carry no raw sentinel", async () => {
  const analysis = {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.95,
    objective: sentinelObjective(),
    sections: [{ id: "section-1", objective: sentinelObjective() }],
    // The single item references an undeclared sentinel section -> fails closed.
    items: [sentinelItem()],
    ambiguities: [],
    diagnostics: []
  };

  let reviewCalls = 0;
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
  // Complete generator failure result is sentinel-free.
  assertNoSentinel(result, "generator failure result");

  // Evaluation-safe / orchestration-safe stored failure record: the generator's
  // safe diagnostics survive the allowlist sanitizer and remain sentinel-free.
  const safeRecord = sanitizePlannedFailureDiagnostics({
    component: "generation",
    stage: "episode_textbook_exercise_drill_real",
    errorCodes: result.errorCode ? [result.errorCode] : [],
    validationCodes: Array.isArray(result.diagnostics) ? result.diagnostics : []
  });
  assertNoSentinel(safeRecord, "evaluation-safe failure record");
});
