"use strict";

// Lesson volume must scale with BOTH the requested length and the number of
// validated targets. These expectations are grammar-agnostic: only target
// counts are supplied, never a grammar topic.

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  resolveGuidedGrammarLessonBudget,
  MAX_DRILLS_PER_PHASE,
  MAX_DIALOGUE_LINES,
  MAX_CONTRAST_MATRICES
} = require("../../server/generation/guidedGrammarLessonPolicy");

const LENGTHS = ["short", "normal", "long"];
const SCALED_PHASES = ["recognition", "production", "quiz", "dialogueLines"];

function budgetFor(practiceLength, targetCount) {
  return resolveGuidedGrammarLessonBudget({ practiceLength, targetCount });
}

test("every scaled phase grows strictly from short to normal to long", () => {
  for (const targetCount of [1, 2, 3, 6]) {
    const [short, normal, long] = LENGTHS.map((length) => budgetFor(length, targetCount));
    for (const phase of SCALED_PHASES) {
      assert.ok(short[phase] < normal[phase], `${phase} must grow from short to normal at ${targetCount} targets`);
      assert.ok(normal[phase] < long[phase], `${phase} must grow from normal to long at ${targetCount} targets`);
    }
    assert.deepEqual(
      [short.contrastMatrices, normal.contrastMatrices, long.contrastMatrices],
      [1, 2, 3]
    );
    assert.deepEqual([short.warmupReplay, normal.warmupReplay, long.warmupReplay], [false, true, true]);
  }
});

test("narrow profiles keep useful minimum floors", () => {
  for (const targetCount of [1, 2]) {
    assert.deepEqual(
      LENGTHS.map((length) => budgetFor(length, targetCount).recognition),
      [4, 6, 8]
    );
    assert.deepEqual(
      LENGTHS.map((length) => budgetFor(length, targetCount).dialogueLines),
      [4, 6, 8]
    );
  }
});

test("a six-target profile reaches the reference lesson volume at normal length", () => {
  const short = budgetFor("short", 6);
  const normal = budgetFor("normal", 6);
  const long = budgetFor("long", 6);

  assert.deepEqual(
    [short.recognition, short.production, short.contrastMatrices, short.dialogueLines, short.quiz],
    [6, 6, 1, 6, 6]
  );
  assert.deepEqual(
    [normal.recognition, normal.production, normal.contrastMatrices, normal.dialogueLines, normal.quiz],
    [12, 12, 2, 12, 12]
  );
  assert.deepEqual(
    [long.recognition, long.production, long.contrastMatrices, long.dialogueLines, long.quiz],
    [18, 18, 3, 14, 14]
  );
});

test("a broad profile can never inflate past the documented ceilings", () => {
  for (const targetCount of [6, 12, 60]) {
    for (const length of LENGTHS) {
      const budget = budgetFor(length, targetCount);
      assert.ok(budget.recognition <= MAX_DRILLS_PER_PHASE);
      assert.ok(budget.production <= MAX_DRILLS_PER_PHASE);
      assert.ok(budget.quiz <= MAX_DRILLS_PER_PHASE);
      assert.ok(budget.dialogueLines <= MAX_DIALOGUE_LINES);
      assert.ok(budget.contrastMatrices <= MAX_CONTRAST_MATRICES);
    }
  }
});

test("dialogue lines always form whole alternating exchanges", () => {
  for (const targetCount of [1, 2, 3, 5, 6, 9]) {
    for (const length of LENGTHS) {
      const { dialogueLines } = budgetFor(length, targetCount);
      assert.equal(dialogueLines % 2, 0, "dialogue lines must stay even");
      assert.ok(dialogueLines >= 2);
    }
  }
});
