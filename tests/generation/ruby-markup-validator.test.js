const test = require("node:test");
const assert = require("node:assert/strict");

const {
  validateRubyMarkup,
  buildRubyAnnotationPlan,
  isKanaSafe
} = require("../../server/generation/rubyMarkupValidator");

test("valid ruby markup passes and reconstructs original base text", () => {
  const original = "昨夜、すしをたべた。";
  const ruby = "<ruby>昨夜<rt>ゆうべ</rt></ruby>、すしをたべた。";
  const result = validateRubyMarkup(ruby, original);
  assert.equal(result.valid, true);
  assert.equal(result.baseText, original);
  assert.equal(result.speechText, original);
});

test("valid ruby with paired rp passes", () => {
  const original = "漢字";
  const ruby = "<ruby>漢字<rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>";
  const result = validateRubyMarkup(ruby, original);
  assert.equal(result.valid, true);
  assert.equal(result.baseText, original);
});

test("empty rt reading is rejected", () => {
  const result = validateRubyMarkup("<ruby>漢<rt></rt></ruby>", "漢");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "RUBY_EMPTY_RT");
});

test("missing rt is rejected", () => {
  const result = validateRubyMarkup("<ruby>漢</ruby>", "漢");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "RUBY_MISSING_RT");
});

test("attributes on tags are rejected", () => {
  const result = validateRubyMarkup("<ruby class=\"x\">漢<rt>かん</rt></ruby>", "漢");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "RUBY_TAG_HAS_ATTRIBUTES");
});

test("unknown tags are rejected", () => {
  const result = validateRubyMarkup("<span>漢</span><ruby>字<rt>じ</rt></ruby>", "漢字");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "RUBY_TAG_NOT_ALLOWED");
});

test("bad nesting (missing closing ruby) is rejected", () => {
  const result = validateRubyMarkup("<ruby>漢<rt>かん</rt>", "漢");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "RUBY_MALFORMED");
});

test("nested ruby is rejected", () => {
  const result = validateRubyMarkup("<ruby><ruby>漢<rt>かん</rt></ruby><rt>かん</rt></ruby>", "漢");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "RUBY_NESTED_RUBY");
});

test("non-kana rt reading is rejected", () => {
  const result = validateRubyMarkup("<ruby>漢<rt>kan</rt></ruby>", "漢");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "RUBY_RT_NOT_KANA");
});

test("altered base text is rejected", () => {
  const result = validateRubyMarkup("<ruby>漢字<rt>かんじ</rt></ruby>です", "漢字");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "RUBY_BASE_TEXT_MISMATCH");
});

test("whitespace mutation in base text is rejected", () => {
  const original = "昨夜、すしをたべた。";
  const ruby = "<ruby>昨夜<rt>ゆうべ</rt></ruby> 、すしをたべた。";
  const result = validateRubyMarkup(ruby, original);
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "RUBY_BASE_TEXT_MISMATCH");
});

test("dropped original kanji is rejected", () => {
  const result = validateRubyMarkup("<ruby>漢<rt>かん</rt></ruby>", "漢字");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "RUBY_KANJI_DROPPED");
});

test("multiple rt readings are rejected", () => {
  const result = validateRubyMarkup("<ruby>漢<rt>かん</rt><rt>じ</rt></ruby>", "漢");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "RUBY_MULTIPLE_RT");
});

test("unpaired rp is rejected", () => {
  const result = validateRubyMarkup("<ruby>漢<rp>(</rp><rt>かん</rt></ruby>", "漢");
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, "RUBY_RP_NOT_PAIRED");
});

test("isKanaSafe accepts kana and rejects kanji/latin", () => {
  assert.equal(isKanaSafe("かんじ"), true);
  assert.equal(isKanaSafe("カタカナ"), true);
  assert.equal(isKanaSafe("漢字"), false);
  assert.equal(isKanaSafe("kan"), false);
  assert.equal(isKanaSafe(""), false);
});

function candidate(stepId, text) {
  return { stepId, text };
}

test("annotation plan applies atomically when all candidates are valid", () => {
  const candidates = [candidate("s1", "漢字"), candidate("s2", "勉強")];
  const items = [
    { stepId: "s1", rubyText: "<ruby>漢字<rt>かんじ</rt></ruby>" },
    { stepId: "s2", rubyText: "<ruby>勉強<rt>べんきょう</rt></ruby>" }
  ];
  const plan = buildRubyAnnotationPlan(candidates, items);
  assert.equal(plan.ok, true);
  assert.equal(plan.plan.size, 2);
  assert.equal(plan.plan.get("s1").speechText, "漢字");
});

test("annotation plan rejects when one item is invalid (apply none)", () => {
  const candidates = [candidate("s1", "漢字"), candidate("s2", "勉強")];
  const items = [
    { stepId: "s1", rubyText: "<ruby>漢字<rt>かんじ</rt></ruby>" },
    { stepId: "s2", rubyText: "<ruby>勉強<rt></rt></ruby>" }
  ];
  const plan = buildRubyAnnotationPlan(candidates, items);
  assert.equal(plan.ok, false);
  assert.equal(plan.errorCode, "RUBY_ITEM_INVALID");
});

test("annotation plan rejects incomplete coverage", () => {
  const candidates = [candidate("s1", "漢字"), candidate("s2", "勉強")];
  const items = [{ stepId: "s1", rubyText: "<ruby>漢字<rt>かんじ</rt></ruby>" }];
  const plan = buildRubyAnnotationPlan(candidates, items);
  assert.equal(plan.ok, false);
  assert.equal(plan.errorCode, "RUBY_INCOMPLETE_COVERAGE");
});

test("annotation plan rejects duplicate stepIds", () => {
  const candidates = [candidate("s1", "漢字")];
  const items = [
    { stepId: "s1", rubyText: "<ruby>漢字<rt>かんじ</rt></ruby>" },
    { stepId: "s1", rubyText: "<ruby>漢字<rt>かんじ</rt></ruby>" }
  ];
  const plan = buildRubyAnnotationPlan(candidates, items);
  assert.equal(plan.ok, false);
  assert.equal(plan.errorCode, "RUBY_DUPLICATE_STEPID");
});

test("annotation plan rejects unexpected stepIds without echoing them", () => {
  const candidates = [candidate("s1", "漢字")];
  const items = [
    { stepId: "s1", rubyText: "<ruby>漢字<rt>かんじ</rt></ruby>" },
    { stepId: "s9", rubyText: "<ruby>勉強<rt>べんきょう</rt></ruby>" }
  ];
  const plan = buildRubyAnnotationPlan(candidates, items);
  assert.equal(plan.ok, false);
  assert.equal(plan.errorCode, "RUBY_UNEXPECTED_STEPID");
  assert.equal(plan.diagnostics.join(" ").includes("s9"), false);
});

test("annotation plan fails closed when provider output is not an array", () => {
  const plan = buildRubyAnnotationPlan([candidate("s1", "漢字")], null);
  assert.equal(plan.ok, false);
  assert.equal(plan.errorCode, "RUBY_PARSE_FAILED");
});
