const test = require("node:test");
const assert = require("node:assert/strict");

const {
  PROGRESSIVE_REVIEW_CHECKS,
  buildProgressiveReviewPrompt,
  buildMockProgressiveReviewAllValid
} = require("../../server/generation/progressiveDrillLinguisticReviewer");

const SAMPLE_ITEMS = [
  {
    id: "ps-pair-1",
    russianMeaning: "По выходным я смотрю фильмы и читаю книги.",
    japaneseSentence: "週末は映画を見たり、本を読んだりします。",
    targetEvidenceSpansJa: ["見たり", "読んだり"]
  },
  {
    id: "ps-pair-2",
    russianMeaning: "Я немного отдыхал и болтал.",
    japaneseSentence: "少し休んだり、話したりしました。",
    targetEvidenceSpansJa: ["休んだり", "話したり"]
  }
];

test("reviewer exposes exactly the six grammar-agnostic checks", () => {
  assert.deepEqual(PROGRESSIVE_REVIEW_CHECKS, [
    "requestedGrammarUsedCorrectly",
    "evidenceSpansAccurate",
    "requestedVariantOrNuancePreserved",
    "naturalJapanese",
    "russianMeaningAligned",
    "learnerLevelAppropriate"
  ]);
});

test("reviewer prompt includes target, level, every item, and evidence spans", () => {
  const prompt = buildProgressiveReviewPrompt(
    { grammarTarget: "any invented marker", learnerLevel: "advanced" },
    SAMPLE_ITEMS
  );

  assert.ok(prompt.includes("any invented marker"));
  assert.ok(prompt.includes("advanced"));
  assert.ok(prompt.includes("ps-pair-1"));
  assert.ok(prompt.includes("ps-pair-2"));
  assert.ok(prompt.includes("週末は映画を見たり、本を読んだりします。"));
  assert.ok(prompt.includes("見たり"));
  for (const check of PROGRESSIVE_REVIEW_CHECKS) {
    assert.ok(prompt.includes(check), `prompt should mention check ${check}`);
  }
});

test("reviewer mock fixture approves every item with all checks true", () => {
  const reviews = buildMockProgressiveReviewAllValid(SAMPLE_ITEMS);
  assert.equal(reviews.length, SAMPLE_ITEMS.length);
  for (let index = 0; index < reviews.length; index += 1) {
    const review = reviews[index];
    assert.equal(review.id, SAMPLE_ITEMS[index].id);
    assert.equal(review.valid, true);
    assert.equal(review.reason, null);
    for (const check of PROGRESSIVE_REVIEW_CHECKS) {
      assert.equal(review.checks[check], true);
    }
    // The reviewer never echoes generated content fields.
    assert.equal("russianMeaning" in review, false);
    assert.equal("japaneseSentence" in review, false);
    assert.equal("targetEvidenceSpansJa" in review, false);
  }
});

test("reviewer judges Russian-to-Japanese fidelity and the Russian wording, not English", () => {
  const prompt = buildProgressiveReviewPrompt({ grammarTarget: "invented", learnerLevel: "genki_16" }, SAMPLE_ITEMS);

  assert.ok(prompt.includes("Russian meaning: По выходным я смотрю фильмы и читаю книги."));
  assert.ok(prompt.includes("russianMeaningAligned"));
  assert.equal(/english/i.test(prompt), false);
});