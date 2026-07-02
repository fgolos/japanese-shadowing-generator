"use strict";

// Semantic ruby review (Stage B1 workstream B).
//
// The deterministic rubyMarkupValidator is the FIRST gate: it guarantees the
// ruby markup is structurally valid and preserves the original display text
// character-for-character. This module adds a SECOND, semantic gate that runs
// AFTER structural validation and BEFORE any ruby is applied. It asks an
// injected reviewer whether each proposed reading is actually correct for the
// word in its context (okurigana boundary, kanji grouping, coverage, and
// compatibility with an authoritative pronunciation_kana when present).
//
// HARD DESIGN CONSTRAINTS:
// - No app-side dictionary or reading table. The reviewer is the only authority
//   on reading correctness; this module never "knows" the right reading.
// - The reviewer may only return booleans and stable reason codes. It may NEVER
//   rewrite rubyText, base text, or readings; those fields are forbidden in the
//   response and rejected if present.
// - Malformed, incomplete, duplicated, or content-rejecting responses fail
//   closed. Ruby is an optional enhancement, so a failure means "apply no ruby",
//   never "fail the lesson".
// - Review the CANONICAL candidate once. Derived playback instances share the
//   canonical step's approval; duplicates are never reviewed separately.

const { createReviewRunner } = require("./itemReviewPipeline");
const { extractRubyElements } = require("./rubyMarkupValidator");
const { ERROR_CODES } = require("./constants");

// The exact, closed set of semantic checks the reviewer must return per item.
const RUBY_SEMANTIC_REVIEW_CHECKS = Object.freeze([
  "readingCorrectInContext",
  "okuriganaBoundaryCorrect",
  "kanjiGroupingCorrect",
  "coverageAppropriate",
  "compatibleWithPronunciationKana"
]);

// Fields the reviewer must NEVER echo or rewrite. Any of these on a response
// item invalidates the whole response (fail closed).
const RUBY_SEMANTIC_REVIEW_FORBIDDEN_FIELDS = Object.freeze([
  "rubyText",
  "text",
  "base",
  "reading",
  "readings",
  "rt",
  "sentence"
]);

// Extract the structured, positioned ruby elements from structurally validated
// ruby markup. This reuses the validator's tokenizer + state machine (not a
// second permissive regex), so every element carries the exact code-unit range
// it occupies in the reconstructed base text: sentence.slice(startIndex,
// endIndex) === base. On any structural problem it returns an empty list; the
// structural gate already runs first, so callers only ever pass sound markup.
function extractRubyReviewElements(rubyText) {
  const extracted = extractRubyElements(String(rubyText || ""));
  if (!extracted.ok) {
    return [];
  }
  return extracted.elements.map((element) => ({
    base: element.base,
    reading: element.reading,
    startIndex: element.startIndex,
    endIndex: element.endIndex
  }));
}

// Build the reviewer items from the canonical candidates and the structurally
// validated annotation plan. One item per candidate; playback duplicates are
// never included.
function buildRubySemanticReviewItems(candidates, plan) {
  const list = Array.isArray(candidates) ? candidates : [];
  const planMap = plan && plan.plan instanceof Map ? plan.plan : new Map();
  const items = [];
  for (const candidate of list) {
    const stepId = String(candidate && candidate.stepId || "").trim();
    const applied = planMap.get(stepId);
    if (!stepId || !applied) {
      continue;
    }
    items.push({
      id: stepId,
      sentence: candidate.text,
      rubyText: applied.rubyText,
      rubyElements: extractRubyReviewElements(applied.rubyText),
      pronunciationKana: candidate.readingKana ? candidate.readingKana : null
    });
  }
  return items;
}

function buildRubySemanticReviewPrompt(_context, items) {
  const list = Array.isArray(items) ? items : [];
  return [
    "Return JSON only.",
    "Task: verify that each proposed furigana reading is correct for the word in context.",
    "For every item decide these booleans:",
    "- readingCorrectInContext: the rt reading is the correct reading of the base word in this sentence.",
    "- okuriganaBoundaryCorrect: the ruby base does not absorb surrounding kana and the reading omits out-of-base okurigana.",
    "- kanjiGroupingCorrect: multi-kanji groupings are read as a valid single unit; no invalid splits or merges.",
    "- coverageAppropriate: every kanji needing a reading is annotated; no ruby on punctuation or kana-only text.",
    "- compatibleWithPronunciationKana: readings are consistent with the authoritative pronunciation_kana when one is provided (true when none is provided).",
    "Rules:",
    "1) Respond with exactly one object per input id, same ids, no extras, no missing.",
    "2) Never rewrite or echo rubyText, base text, readings, or the sentence.",
    "3) Response item shape: {\"id\":\"...\",\"valid\":true|false,\"checks\":{...},\"reason\":null|\"...\"}",
    "4) When valid is false, provide a short reason and set at least one failing check.",
    "Input:",
    JSON.stringify({ items: list })
  ].join("\n");
}

// Deterministic offline reviewer used in mock mode and tests: approves every
// item. Never contacts a network and never inspects a dictionary.
function buildMockRubySemanticReviewAllValid(items) {
  const list = Array.isArray(items) ? items : [];
  return list.map((item, index) => ({
    id: item && item.id ? item.id : `ruby-${index + 1}`,
    valid: true,
    checks: {
      readingCorrectInContext: true,
      okuriganaBoundaryCorrect: true,
      kanjiGroupingCorrect: true,
      coverageAppropriate: true,
      compatibleWithPronunciationKana: true
    },
    reason: null
  }));
}

// Factory returning a review runner bound to the ruby semantic review contract.
function createRubySemanticReviewRunner(options) {
  const opts = options && typeof options === "object" ? options : {};
  return opts.reviewRunner || createReviewRunner({
    reviewerMethod: "reviewRubyAnnotations",
    promptBuilder: buildRubySemanticReviewPrompt,
    // Closed-set enforcement: every reviewed item must return EXACTLY these five
    // boolean checks. Missing, extra, or non-boolean check keys fail the
    // response as malformed rather than being silently tolerated.
    perItemStrictChecks: () => RUBY_SEMANTIC_REVIEW_CHECKS,
    requiredChecks: RUBY_SEMANTIC_REVIEW_CHECKS,
    maxReviewAttempts: 3,
    unavailableErrorCode: ERROR_CODES.RUBY_SEMANTIC_REVIEWER_UNAVAILABLE,
    mockMaker: buildMockRubySemanticReviewAllValid,
    forbiddenReviewFields: RUBY_SEMANTIC_REVIEW_FORBIDDEN_FIELDS
  });
}

module.exports = {
  RUBY_SEMANTIC_REVIEW_CHECKS,
  RUBY_SEMANTIC_REVIEW_FORBIDDEN_FIELDS,
  extractRubyReviewElements,
  buildRubySemanticReviewItems,
  buildRubySemanticReviewPrompt,
  buildMockRubySemanticReviewAllValid,
  createRubySemanticReviewRunner
};
