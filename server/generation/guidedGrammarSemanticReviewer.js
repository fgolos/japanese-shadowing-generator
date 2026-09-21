"use strict";

// Semantic reviewer for guided grammar lesson content.
//
// The reviewer inspects the structured content BEFORE any audio is built. It
// judges meaning, not audio: Japanese correctness and naturalness, faithfulness
// of the Russian, target attribution, prompt/answer ambiguity, scope and level
// compliance, dialogue coherence, and unsupported grammar claims.

const { parseGuidedGrammarJson } = require("./guidedGrammarAnalyzer");
const { LESSON_PHASES } = require("./guidedGrammarLessonContentContract");
const { GUIDED_GRAMMAR_REVIEW_CHECKS } = require("./guidedGrammarReviewChecks");

const GUIDED_GRAMMAR_REVIEW_ERROR_CODE = "GUIDED_GRAMMAR_REVIEW_INVALID";

// Every check the reviewer must answer. A missing or false check is a rejection.
const REVIEW_CHECKS = GUIDED_GRAMMAR_REVIEW_CHECKS;

function buildGuidedGrammarReviewPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const content = source.content && typeof source.content === "object" ? source.content : {};

  return [
    "You review a Japanese grammar lesson written for a Russian-speaking learner.",
    "Return ONLY one JSON object. No prose, no markdown fence.",
    "",
    "Lesson content to review:",
    JSON.stringify(content),
    "",
    "Shape:",
    '{ "valid": boolean, "checks": {',
    REVIEW_CHECKS.map((check) => `    "${check}": boolean`).join(",\n"),
    "  },",
    '  "issues": [{ "pointer": string, "problemRu": string }] }',
    "",
    "Judge only the semantics:",
    "- Japanese must be grammatically correct and natural for the declared level.",
    "- Russian must faithfully express the Japanese meaning or cue.",
    "- Every drill must genuinely practise the targets it declares.",
    "- Prompts must be answerable without a screen and answer reveals must be correct.",
    "- Content must stay inside the declared scope and learner level.",
    `- All ${LESSON_PHASES.length} phases and the dialogue must be internally coherent.`,
    "- Reject unsupported claims about the grammar.",
    "Set valid to false if any check fails, and list concrete issues.",
    "Never propose a different grammar topic."
  ].join("\n");
}

// Review validated lesson content. Returns { ok, valid, issues, diagnostics }.
// A provider failure is reported as ok:false; a genuine rejection is ok:true
// with valid:false so the caller can run its bounded correction path.
function createGuidedGrammarSemanticReviewer(options) {
  const settings = options && typeof options === "object" ? options : {};
  const adapter = settings.adapter || null;

  async function review(input) {
    if (!adapter || typeof adapter.reviewGuidedGrammarLesson !== "function") {
      return {
        ok: false,
        errorCode: GUIDED_GRAMMAR_REVIEW_ERROR_CODE,
        diagnostics: ["guided_grammar_review_provider_unavailable"]
      };
    }

    const source = input && typeof input === "object" ? input : {};
    const prompt = buildGuidedGrammarReviewPrompt({ content: source.content });

    let providerResult = null;
    try {
      providerResult = await adapter.reviewGuidedGrammarLesson({ prompt, content: source.content });
    } catch (_error) {
      return {
        ok: false,
        errorCode: GUIDED_GRAMMAR_REVIEW_ERROR_CODE,
        diagnostics: ["guided_grammar_review_provider_transport_error"]
      };
    }

    let parsed = null;
    try {
      parsed = parseGuidedGrammarJson(providerResult && providerResult.rawOutput);
    } catch (_parseError) {
      return {
        ok: false,
        errorCode: GUIDED_GRAMMAR_REVIEW_ERROR_CODE,
        diagnostics: ["guided_grammar_review_parse_error"]
      };
    }

    const checks = parsed && typeof parsed.checks === "object" && parsed.checks !== null
      ? parsed.checks
      : {};
    const failedChecks = REVIEW_CHECKS.filter((check) => checks[check] !== true);
    const issues = Array.isArray(parsed && parsed.issues) ? parsed.issues : [];
    const valid = parsed && parsed.valid === true && failedChecks.length === 0;

    return {
      ok: true,
      valid,
      failedChecks,
      issues,
      // Corrections are safe, structural strings: a pointer and the reviewer's
      // own Russian problem description. No raw provider prose is forwarded.
      corrections: issues
        .map((issue) => {
          const pointer = String((issue && issue.pointer) || "").trim();
          const problem = String((issue && issue.problemRu) || "").trim();
          return pointer && problem ? `${pointer}: ${problem}` : problem || pointer;
        })
        .filter(Boolean)
        .slice(0, 10),
      diagnostics: valid
        ? ["GUIDED_GRAMMAR_REVIEW_OK"]
        : ["GUIDED_GRAMMAR_REVIEW_REJECTED", ...failedChecks.map((check) => `failed_check=${check}`)]
    };
  }

  return { review };
}

module.exports = {
  GUIDED_GRAMMAR_REVIEW_ERROR_CODE,
  REVIEW_CHECKS,
  buildGuidedGrammarReviewPrompt,
  createGuidedGrammarSemanticReviewer
};
