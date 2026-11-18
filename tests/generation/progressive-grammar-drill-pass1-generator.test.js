const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { createProgressiveGrammarDrillPass1Generator } = require("../../server/generation/progressiveGrammarDrillPass1Generator");
const { buildProgressiveGrammarDrillPass1Prompt } = require("../../server/generation/progressiveGrammarDrillPass1PromptBuilder");

// ---------------------------------------------------------------------------
// Helpers (grammar-agnostic). None of these embed knowledge of a specific
// grammar construction; sentences and evidence spans are built generically so
// the same fixtures serve arbitrary invented targets and real grammar strings.
// ---------------------------------------------------------------------------

const GENERIC_PREFIXES = [
  "朝に", "昼に", "夜に", "週末に", "休みの日に", "旅行のときに",
  "放課後に", "仕事のあとに", "天気がいい日に", "雨の日の午後に",
  "時間があるときに", "友だちと会うときに", "新しい場所へ行くときに",
  "家でゆっくりしているときに", "近くの公園を歩いているときに",
  "授業がすべて終わったあとに", "出かける前の静かな時間に"
];

// Builds N structurally-valid sentence pairs. The evidence span is a literal
// substring of the sentence; the surrounding text varies generically.
function buildValidPairs(count) {
  const pairs = [];
  for (let index = 0; index < count; index += 1) {
    const prefix = GENERIC_PREFIXES[index % GENERIC_PREFIXES.length];
    const japaneseSentence = `${prefix}本を読みます。`;
    pairs.push({
      russianMeaning: `Я читаю книгу (строка ${index + 1}).`,
      japaneseSentence,
      targetEvidenceSpansJa: ["本を読み"],
      estimatedJapaneseSpeechDurationMs: 2000 + (index * 100)
    });
  }
  return pairs;
}

function buildGenerationOutput(count) {
  return JSON.stringify({
    sentencePairs: buildValidPairs(count),
    diagnostics: ["provider_ok"],
    warnings: []
  });
}

// Fake structured reviewer output helpers (used as adapter.reviewProgressiveGrammarDrill).
function allValidReview(item) {
  return {
    id: item.id,
    valid: true,
    checks: {
      requestedGrammarUsedCorrectly: true,
      evidenceSpansAccurate: true,
      requestedVariantOrNuancePreserved: true,
      naturalJapanese: true,
      russianMeaningAligned: true,
      learnerLevelAppropriate: true
    },
    reason: null
  };
}

function grammarNotUsedReview(item) {
  return {
    id: item.id,
    valid: false,
    checks: {
      requestedGrammarUsedCorrectly: false,
      evidenceSpansAccurate: true,
      requestedVariantOrNuancePreserved: true,
      naturalJapanese: true,
      russianMeaningAligned: true,
      learnerLevelAppropriate: true
    },
    reason: "requested grammar target is not actually used in this sentence"
  };
}

// ---------------------------------------------------------------------------
// Prompt contract
// ---------------------------------------------------------------------------

test("progressive pass1 prompt keeps translation/meta rules and documents evidence spans", () => {
  const prompt = buildProgressiveGrammarDrillPass1Prompt({
    topic: "週末",
    grammarTarget: "any invented grammar marker",
    learnerLevel: "genki_16",
    targetDurationSec: 300,
    topicPreferences: ["weekend routine"]
  });

  assert.ok(prompt.includes("direct, natural Russian meaning/translation"));
  assert.ok(prompt.includes("not instructions"));
  assert.ok(prompt.includes("Начнём"));
  assert.ok(prompt.includes("about grammar labels or study meta language"));
  assert.ok(prompt.includes("Complexity stages are mandatory by index"));
  // Evidence-span contract (PART A.6)
  assert.ok(prompt.includes("targetEvidenceSpansJa"));
  assert.ok(prompt.includes("exact text realizing the grammarTarget"));
  assert.ok(prompt.includes("need NOT equal the display grammarTarget"));
});

test("production prompt contains no hardcoded Phase 6 grammar examples and uses placeholders", () => {
  const prompt = buildProgressiveGrammarDrillPass1Prompt({
    topic: "週末",
    grammarTarget: "any invented grammar marker",
    learnerLevel: "genki_16",
    targetDurationSec: 300
  });

  // The grammar-neutral JSON output shape must be described field-by-field
  // without fake field values, so it never contradicts its own rules (e.g. no
  // English placeholder text inside the Japanese-only japaneseSentence field).
  assert.ok(prompt.includes("japaneseSentence: string"));
  assert.ok(prompt.includes("targetEvidenceSpansJa: array of strings"));
  // No fake placeholder values may be present.
  assert.ok(!prompt.includes("<natural Japanese sentence that uses the requested grammar target>"));
  assert.ok(!prompt.includes("<exact substring 1>"));

  // No named Phase 6 grammar construction may appear anywhere in the prompt.
  for (const phaseSixGrammar of ["たり", "といい", "ながら", "たことがある", "てしまう"]) {
    assert.ok(
      !prompt.includes(phaseSixGrammar),
      `prompt must not hardcode grammar example: ${phaseSixGrammar}`
    );
  }
  // The previously hardcoded example sentence must be gone.
  assert.ok(!prompt.includes("週末は映画を見たり"));
});

test("first-attempt prompt contains no correction section", () => {
  const prompt = buildProgressiveGrammarDrillPass1Prompt({
    topic: "週末",
    grammarTarget: "any invented grammar marker",
    learnerLevel: "genki_16",
    targetDurationSec: 300
  });

  assert.ok(!prompt.includes("CORRECTION FROM PREVIOUS ATTEMPT"));
});

test("subsequent-attempt prompt includes a sanitized, bounded correction section", () => {
  const prompt = buildProgressiveGrammarDrillPass1Prompt({
    topic: "週末",
    grammarTarget: "any invented grammar marker",
    learnerLevel: "genki_16",
    targetDurationSec: 300,
    rejectionFeedback: ["ps-pair-3:requested grammar target is not actually used in this sentence"]
  });

  assert.ok(prompt.includes("CORRECTION FROM PREVIOUS ATTEMPT"));
  assert.ok(prompt.includes("ps-pair-3"));
  assert.ok(prompt.includes("requested grammar target is not actually used in this sentence"));
});

test("correction section strips control characters and bounds feedback item count and length", () => {
  const longReason = "x".repeat(500);
  const feedback = [];
  for (let index = 0; index < 30; index += 1) {
    feedback.push(`ps-pair-${index + 1}:reason ${index}`);
  }
  // Inject one entry with control characters and excessive whitespace/length.
  feedback[0] = `ps-pair-1:bad\u0000\u0007reason\n\twith\r\ncontrol   chars ${longReason}`;

  const prompt = buildProgressiveGrammarDrillPass1Prompt({
    topic: "週末",
    grammarTarget: "any invented grammar marker",
    learnerLevel: "genki_16",
    targetDurationSec: 300,
    rejectionFeedback: feedback
  });

  // Control characters must be removed.
  // eslint-disable-next-line no-control-regex
  const correctionLines = prompt.split("\n").filter((line) => line.startsWith("- ps-pair-"));
  // Item count is capped (well below the 30 supplied entries).
  assert.ok(correctionLines.length <= 12, `expected <= 12 correction lines, got ${correctionLines.length}`);
  // No raw control characters remain anywhere in the prompt.
  // eslint-disable-next-line no-control-regex
  assert.equal(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(prompt), false);
  // Each correction line is length-bounded (id + ": " + capped reason).
  for (const line of correctionLines) {
    assert.ok(line.length <= 240, `correction line too long: ${line.length}`);
  }
});

// ---------------------------------------------------------------------------
// Deterministic validation (PART B) — structural only, grammar-agnostic
// ---------------------------------------------------------------------------

test("validateOutput accepts structurally valid pairs for an arbitrary target", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });
  const result = generator.validateOutput(buildGenerationOutput(4), 4, "totally invented marker XYZ");
  assert.equal(result.valid, true, JSON.stringify(result));
  assert.equal(result.parsed.sentencePairs.length, 4);
  assert.deepEqual(result.parsed.sentencePairs[0].targetEvidenceSpansJa, ["本を読み"]);
});

test("validateOutput requires evidence spans to be present", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });
  const pairs = buildValidPairs(4);
  delete pairs[2].targetEvidenceSpansJa;
  const result = generator.validateOutput(JSON.stringify({ sentencePairs: pairs }), 4, "invented");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_MISSING_EVIDENCE");
});

test("validateOutput rejects an empty evidence span array", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });
  const pairs = buildValidPairs(4);
  pairs[1].targetEvidenceSpansJa = [];
  const result = generator.validateOutput(JSON.stringify({ sentencePairs: pairs }), 4, "invented");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_MISSING_EVIDENCE");
});

test("validateOutput accepts inflected and discontinuous evidence spans without target-specific JS", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });
  // Discontinuous construction realized by two spans in sentence order. The
  // display target string never literally appears, proving acceptance does not
  // depend on substring-matching the display target.
  const result = generator.validateOutput(JSON.stringify({
    sentencePairs: [
      { russianMeaning: "По выходным я смотрю фильмы и читаю книги.", japaneseSentence: "週末は映画を見たり、本を読んだりします。", targetEvidenceSpansJa: ["見たり", "読んだり"] },
      { russianMeaning: "Я немного отдыхал и болтал.", japaneseSentence: "少し休んだり、話したりしました。", targetEvidenceSpansJa: ["休んだり", "話したり"] },
      { russianMeaning: "Я готовил и убирал.", japaneseSentence: "料理を作ったり、部屋を片づけたりした。", targetEvidenceSpansJa: ["作ったり", "片づけたり"] },
      { russianMeaning: "В выходные я путешествую, встречаюсь с друзьями и отдыхаю дома.", japaneseSentence: "休みの日は旅行に行ったり、友だちに会ったり、家でゆっくりしたりします。", targetEvidenceSpansJa: ["行ったり", "会ったり", "したり"] }
    ]
  }), 4, "～たり～たりする (display form, not matched literally)");
  assert.equal(result.valid, true, JSON.stringify(result));
});

test("validateOutput fails deterministically when evidence is absent from the sentence", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });
  const pairs = buildValidPairs(4);
  pairs[2].targetEvidenceSpansJa = ["存在しない語"];
  const result = generator.validateOutput(JSON.stringify({ sentencePairs: pairs }), 4, "invented");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_EVIDENCE");
});

test("validateOutput fails deterministically when evidence spans are out of order", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });
  const result = generator.validateOutput(JSON.stringify({
    sentencePairs: [
      { russianMeaning: "Я смотрю фильм и читаю книгу.", japaneseSentence: "映画を見たり、本を読んだりします。", targetEvidenceSpansJa: ["見たり", "読んだり"] },
      { russianMeaning: "Я смотрел фильм и читал книгу.", japaneseSentence: "映画を見たり、本を読んだりします。", targetEvidenceSpansJa: ["読んだり", "見たり"] },
      { russianMeaning: "Я ходил и сидел.", japaneseSentence: "歩いたり、座ったりした。", targetEvidenceSpansJa: ["歩いたり", "座ったり"] },
      { russianMeaning: "Я пил и ел.", japaneseSentence: "飲んだり、食べたりした。", targetEvidenceSpansJa: ["飲んだり", "食べたり"] }
    ]
  }), 4, "invented");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_EVIDENCE_OUT_OF_ORDER");
});

test("validateOutput rejects Japanese meta-language regardless of target", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });
  const pairs = buildValidPairs(4);
  pairs[1].japaneseSentence = "次の例文を練習します。";
  pairs[1].targetEvidenceSpansJa = ["例文"];
  const result = generator.validateOutput(JSON.stringify({ sentencePairs: pairs }), 4, "invented");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_META_TALK");
});

test("validateOutput rejects duplicate sentences", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });
  const pairs = buildValidPairs(4);
  pairs[3].japaneseSentence = pairs[0].japaneseSentence;
  const result = generator.validateOutput(JSON.stringify({ sentencePairs: pairs }), 4, "invented");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_DUPLICATE_PAIR");
});

test("validateOutput requires the meaning to be Russian, not English, Japanese or narration", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });
  const cases = [
    ["I read a book in the morning.", "meaning_not_russian"],
    ["朝に本を読みます。", "meaning_not_russian"],
    ["Утром я читаю 本.", "meaning_contains_japanese"],
    ["Теперь соедини эти фразы.", "meaning_is_instruction"]
  ];
  for (const [meaning] of cases) {
    const pairs = buildValidPairs(4);
    pairs[2].russianMeaning = meaning;
    const result = generator.validateOutput(JSON.stringify({ sentencePairs: pairs }), 4, "invented");
    assert.equal(result.valid, false, meaning);
    assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_MEANING", meaning);
  }

  // The retired English field is not read, so an old-shape response is rejected too.
  const legacy = buildValidPairs(4).map(({ russianMeaning, ...rest }) => ({ ...rest, englishMeaning: "I read a book." }));
  const legacyResult = generator.validateOutput(JSON.stringify({ sentencePairs: legacy }), 4, "invented");
  assert.equal(legacyResult.valid, false);
  assert.equal(legacyResult.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_PAIR");
});

test("the prompt asks for russianMeaning and no longer asks for English", () => {
  const prompt = buildProgressiveGrammarDrillPass1Prompt({
    topic: "週末",
    grammarTarget: "invented",
    learnerLevel: "genki_16"
  });
  assert.ok(prompt.includes("russianMeaning"));
  assert.equal(prompt.includes("englishMeaning"), false);
  assert.equal(/English meaning|English only|English text/.test(prompt), false);
});

test("validateOutput treats weak progression as a warning, never a hard rejection", () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });
  // All sentences identical length / flat: must still be valid (warning only).
  const result = generator.validateOutput(JSON.stringify({
    sentencePairs: [
      { russianMeaning: "Утром я читаю книгу.", japaneseSentence: "朝に本を読みます。", targetEvidenceSpansJa: ["本を読み"] },
      { russianMeaning: "Днём я читаю книгу.", japaneseSentence: "昼に本を読みます。", targetEvidenceSpansJa: ["本を読み"] },
      { russianMeaning: "Ночью я читаю книгу.", japaneseSentence: "夜に本を読みます。", targetEvidenceSpansJa: ["本を読み"] },
      { russianMeaning: "Вечером я читаю книгу.", japaneseSentence: "夕方に本を読みます。", targetEvidenceSpansJa: ["本を読み"] }
    ]
  }), 4, "invented");
  assert.equal(result.valid, true, JSON.stringify(result));
});

// ---------------------------------------------------------------------------
// PART C / PART E — independent linguistic review drives acceptance
// ---------------------------------------------------------------------------

test("PART E.1: an arbitrary unseen target passes when evidence is valid and the reviewer approves", async () => {
  const adapter = {
    generatePass1: async () => ({ rawOutput: buildGenerationOutput(8) }),
    reviewProgressiveGrammarDrill: async ({ items }) => ({
      rawOutput: JSON.stringify(items.map((item) => allValidReview(item)))
    })
  };
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "real" }, { adapter });

  const result = await generator.generatePass1({
    topic: "日常",
    grammarTarget: "～ぬべからず (an obscure, never-hardcoded marker)",
    learnerLevel: "advanced",
    practiceLength: "normal"
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.pass1Result.sentencePairs.length, 8);
  // Display grammarTarget is preserved unchanged through the pipeline.
  assert.equal(result.pass1Result.grammarTarget, "～ぬべからず (an obscure, never-hardcoded marker)");
});

test("PART E.2: the same target fails when the reviewer says the grammar is not used", async () => {
  const adapter = {
    generatePass1: async () => ({ rawOutput: buildGenerationOutput(8) }),
    reviewProgressiveGrammarDrill: async ({ items }) => ({
      rawOutput: JSON.stringify(items.map((item) => grammarNotUsedReview(item)))
    })
  };
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "real" }, { adapter });

  const result = await generator.generatePass1({
    topic: "日常",
    grammarTarget: "～ぬべからず (an obscure, never-hardcoded marker)",
    learnerLevel: "advanced",
    practiceLength: "normal"
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_REVIEW_REJECTED");
});

test("PART E.6: partial / malformed review coverage fails closed", async () => {
  const adapter = {
    generatePass1: async () => ({ rawOutput: buildGenerationOutput(8) }),
    // Returns coverage for only the first item (partial) -> length mismatch.
    reviewProgressiveGrammarDrill: async ({ items }) => ({
      rawOutput: JSON.stringify([allValidReview(items[0])])
    })
  };
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "real" }, { adapter });

  const result = await generator.generatePass1({
    topic: "日常",
    grammarTarget: "invented marker",
    learnerLevel: "intermediate",
    practiceLength: "normal"
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_REVIEW_REJECTED");
});

test("PART E.6b: a malformed review payload fails closed", async () => {
  const adapter = {
    generatePass1: async () => ({ rawOutput: buildGenerationOutput(8) }),
    reviewProgressiveGrammarDrill: async () => ({ rawOutput: "not valid json at all" })
  };
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "real" }, { adapter });

  const result = await generator.generatePass1({
    topic: "日常",
    grammarTarget: "invented marker",
    learnerLevel: "intermediate",
    practiceLength: "normal"
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_PASS1_REVIEW_REJECTED");
});

test("PART E.7: reviewer unavailability in real mode fails closed with a stable error code", async () => {
  const adapter = {
    // No reviewProgressiveGrammarDrill method available.
    generatePass1: async () => ({ rawOutput: buildGenerationOutput(8) })
  };
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "real" }, { adapter });

  const result = await generator.generatePass1({
    topic: "日常",
    grammarTarget: "invented marker",
    learnerLevel: "intermediate",
    practiceLength: "normal"
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PROGRESSIVE_GRAMMAR_DRILL_REVIEWER_UNAVAILABLE");
});

test("real-mode generation regenerates with feedback and then succeeds when the second attempt passes review", async () => {
  let generationCalls = 0;
  let reviewCalls = 0;
  const seenPrompts = [];
  const adapter = {
    generatePass1: async ({ prompt }) => {
      generationCalls += 1;
      seenPrompts.push(prompt);
      return { rawOutput: buildGenerationOutput(8) };
    },
    reviewProgressiveGrammarDrill: async ({ items }) => {
      reviewCalls += 1;
      // First review rejects, second approves.
      const make = reviewCalls === 1 ? grammarNotUsedReview : allValidReview;
      return { rawOutput: JSON.stringify(items.map((item) => make(item))) };
    }
  };
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "real" }, { adapter });

  const result = await generator.generatePass1({
    topic: "日常",
    grammarTarget: "invented marker",
    learnerLevel: "intermediate",
    practiceLength: "normal"
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(generationCalls, 2);
  assert.equal(reviewCalls, 2);

  // The second generation prompt must differ from the first and must carry the
  // sanitized reviewer rejection reason in a correction section.
  assert.equal(seenPrompts.length, 2);
  assert.notEqual(seenPrompts[0], seenPrompts[1]);
  assert.ok(!seenPrompts[0].includes("CORRECTION FROM PREVIOUS ATTEMPT"));
  assert.ok(seenPrompts[1].includes("CORRECTION FROM PREVIOUS ATTEMPT"));
  assert.ok(seenPrompts[1].includes("requested grammar target is not actually used in this sentence"));
});

// ---------------------------------------------------------------------------
// PART E.9: Phase 6 grammar strings flow through fake review fixtures (no
// production rules). These verify that real grammar labels are handled exactly
// like arbitrary labels: acceptance comes from the reviewer, not from code.
// ---------------------------------------------------------------------------

for (const grammarTarget of ["～ながら", "～たことがある", "～てしまう", "～たり～たりする", "～といい"]) {
  test(`PART E.9: Phase 6 target ${grammarTarget} is accepted purely via the (fake) reviewer`, async () => {
    const adapter = {
      generatePass1: async () => ({ rawOutput: buildGenerationOutput(8) }),
      reviewProgressiveGrammarDrill: async ({ items }) => ({
        rawOutput: JSON.stringify(items.map((item) => allValidReview(item)))
      })
    };
    const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "real" }, { adapter });

    const result = await generator.generatePass1({
      topic: "日常",
      grammarTarget,
      learnerLevel: "genki_16",
      practiceLength: "normal"
    });

    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.pass1Result.grammarTarget, grammarTarget);
  });
}

// ---------------------------------------------------------------------------
// Mock-mode generation uses a generic fixture that works for ANY target
// ---------------------------------------------------------------------------

test("mock generation yields valid evidence-bearing pairs for an arbitrary invented target", async () => {
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });
  const result = await generator.generatePass1({
    topic: "日常",
    grammarTarget: "a brand new invented grammar marker",
    learnerLevel: "intermediate",
    practiceLength: "normal"
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.pass1Result.sentencePairs.length, 8);
  for (const pair of result.pass1Result.sentencePairs) {
    assert.match(pair.russianMeaning, /[а-яё]/i);
    assert.equal("englishMeaning" in pair, false);
    assert.ok(Array.isArray(pair.targetEvidenceSpansJa) && pair.targetEvidenceSpansJa.length >= 1);
    for (const span of pair.targetEvidenceSpansJa) {
      assert.ok(pair.japaneseSentence.includes(span));
    }
  }
});

test("long mode generates more unique progressive pairs without replay passes", async () => {
  // Content volume is chosen up front by practiceLength: long generates strictly
  // more UNIQUE sentence pairs than normal, which generates more than short. There
  // is no replay-pass duplication — every generated pair is a distinct sentence.
  const generator = createProgressiveGrammarDrillPass1Generator({ GENERATION_MODE: "mock" });
  const expected = { short: 5, normal: 8, long: 12 };
  const counts = {};
  for (const practiceLength of ["short", "normal", "long"]) {
    const result = await generator.generatePass1({
      topic: "週末",
      grammarTarget: "～たり～たりする",
      learnerLevel: "genki_16",
      practiceLength
    });
    assert.equal(result.ok, true, `expected ok for ${practiceLength}: ${JSON.stringify(result)}`);
    const pairs = result.pass1Result.sentencePairs;
    counts[practiceLength] = pairs.length;
    assert.equal(pairs.length, expected[practiceLength], `${practiceLength} must generate ${expected[practiceLength]} pairs`);
    const uniqueSentences = new Set(pairs.map((pair) => pair.japaneseSentence));
    assert.equal(uniqueSentences.size, pairs.length, `${practiceLength} pairs must all be unique (no replay passes)`);
  }
  assert.ok(counts.short < counts.normal, "short generates fewer pairs than normal");
  assert.ok(counts.normal < counts.long, "long generates more pairs than normal");
});

// ---------------------------------------------------------------------------
// PART E.8: no production registry of recognized grammar targets exists
// ---------------------------------------------------------------------------

test("PART E.8: progressive-drill production modules contain no grammar-target registry or named-target branches", () => {
  const productionFiles = [
    "progressiveGrammarDrillPass1Generator.js",
    "progressiveGrammarDrillPass1PromptBuilder.js",
    "progressiveGrammarDrillEpisodeBuilder.js",
    "progressiveDrillLinguisticReviewer.js"
  ].map((name) => path.join(__dirname, "..", "..", "server", "generation", name));

  // Identifiers / branch patterns that would indicate per-target production logic.
  const forbiddenPatterns = [
    "GRAMMAR_FAMILY_IDS",
    "canonicalizeGrammarTarget",
    "sentenceUsesGrammarTarget",
    "grammarTargetUsesTari",
    "TO_II_VARIANTS",
    "LEXICAL_NAGARA_EXPRESSIONS",
    "DIRECT_KANJI_VERB_STEMS",
    "progressiveGrammarTargetMatcher",
    'includes("たり")',
    'includes("といい")',
    'includes("たい")',
    'includes("ながら")'
  ];

  for (const filePath of productionFiles) {
    const source = fs.readFileSync(filePath, "utf8");
    for (const pattern of forbiddenPatterns) {
      assert.ok(
        !source.includes(pattern),
        `${path.basename(filePath)} must not contain grammar-target-specific pattern: ${pattern}`
      );
    }
  }

  // The deleted matcher module must no longer exist.
  const matcherPath = path.join(__dirname, "..", "..", "server", "generation", "progressiveGrammarTargetMatcher.js");
  assert.equal(fs.existsSync(matcherPath), false, "progressiveGrammarTargetMatcher.js should be deleted");
});
