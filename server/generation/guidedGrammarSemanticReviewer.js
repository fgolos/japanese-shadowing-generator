"use strict";

// Semantic reviewer for guided grammar lesson content.
//
// The reviewer inspects the structured content BEFORE any audio is built. It
// judges meaning, not audio: Japanese correctness and naturalness, faithfulness
// of the Russian, target attribution, prompt/answer ambiguity, scope and level
// compliance, dialogue coherence, and unsupported grammar claims.

const { parseGuidedGrammarJson } = require("./guidedGrammarAnalyzer");
const { LESSON_PHASES } = require("./guidedGrammarLessonContentContract");
const {
  GUIDED_GRAMMAR_REVIEW_CHECKS,
  GUIDED_GRAMMAR_PROFILE_REVIEW_CHECKS,
  GUIDED_GRAMMAR_CHECK_DEFINITIONS
} = require("./guidedGrammarReviewChecks");

const GUIDED_GRAMMAR_REVIEW_ERROR_CODE = "GUIDED_GRAMMAR_REVIEW_INVALID";

// Every check the reviewer must answer. A missing or false check is a rejection.
const REVIEW_CHECKS = GUIDED_GRAMMAR_REVIEW_CHECKS;
const PROFILE_REVIEW_CHECKS = GUIDED_GRAMMAR_PROFILE_REVIEW_CHECKS;

// Bounds for what a review may carry forward. The problem text goes back into
// the next generation prompt; the shorter form goes into failure diagnostics.
const MAX_REVIEW_ISSUES = 20;
const MAX_CORRECTIONS = 10;
const MAX_PROBLEM_CHARS = 300;
const MAX_DIAGNOSTIC_ISSUES = 8;
const MAX_DIAGNOSTIC_PROBLEM_CHARS = 120;

function clip(value, maxChars) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}\u2026` : text;
}

// One reviewer issue, reduced to the three fields the pipeline uses. `check` is
// the review check the issue supports; it is empty when the reviewer left it out.
function normalizeIssue(raw, knownChecks) {
  const source = raw && typeof raw === "object" ? raw : {};
  const check = String(source.check || "").trim();
  return {
    check: knownChecks.includes(check) ? check : "",
    pointer: clip(source.pointer, 160),
    problemRu: clip(source.problemRu, MAX_PROBLEM_CHARS)
  };
}

function describeIssueForCorrection(issue) {
  const label = issue.check ? `[${issue.check}] ` : "";
  const detail = issue.pointer && issue.problemRu
    ? `${issue.pointer}: ${issue.problemRu}`
    : issue.problemRu || issue.pointer;
  return detail ? `${label}${detail}` : "";
}

// A failed check the reviewer did not explain with any item gives the generator
// nothing to repair. Issues that name no check are assumed to explain the failed
// checks, so only a failure with no issue at all counts as unexplained.
function findUnexplainedChecks(failedChecks, issues) {
  const anyUntaggedIssue = issues.some((issue) => !issue.check);
  return failedChecks.filter(
    (check) => !anyUntaggedIssue && !issues.some((issue) => issue.check === check)
  );
}

// The correction for such a check says so and restates what the check requires.
function describeUnexplainedCheck(check) {
  const definition = GUIDED_GRAMMAR_CHECK_DEFINITIONS[check];
  return definition
    ? `[${check}] The reviewer rejected this without naming an item. Re-examine every item against this requirement: ${definition}`
    : `[${check}] The reviewer rejected this without naming an item. Re-examine every item that this check covers.`;
}

// The original runtime request, rendered for the reviewer.
//
// Without it a structurally valid profile or lesson about a DIFFERENT grammar
// would pass review unnoticed. The reviewer therefore always sees what the
// learner actually asked for.
function renderRequestedFocus(request) {
  const source = request && typeof request === "object" ? request : {};
  const lines = ["Learner request (authoritative, must not be replaced):"];
  lines.push(`- requested grammar focus: ${String(source.grammarFocus || "").trim()}`);
  const level = String(source.learnerLevel || "").trim();
  if (level) {
    lines.push(`- learner level: ${level}`);
  }
  const boundary = String(source.learnerBoundaryText || "").trim();
  if (boundary) {
    lines.push(`- learner boundary: ${boundary}`);
  }
  const sourceMaterial = String(source.sourceMaterial || "").trim();
  if (sourceMaterial) {
    lines.push(`- source material notes: ${sourceMaterial}`);
  }
  return lines.join("\n");
}

// The reviewer only ever sees semantic content. Everything else the learner
// hears is added by deterministic code, so its absence from the JSON is never a
// defect. Without this boundary a reviewer reads format wishes in the request
// (response pauses, a dialogue practised three times) as missing content and
// rejects a lesson that no amount of regeneration could fix.
const REVIEW_BOUNDARY_LINES = Object.freeze([
  "Review boundary:",
  "- You see semantic content only. Deterministic application code adds everything else that",
  "  is heard: the Russian introduction and closing, phase announcements, every pause and",
  "  learner response window, voices, speeds, the warm-up replay, and three passes over the",
  "  single dialogue (comprehension, line-by-line repetition, full shadowing).",
  "- Wishes in the learner request about lesson format, hands-free operation, narration",
  "  language, pauses, response opportunities, repetition counts, number of dialogue passes",
  "  or duration are satisfied by that code. Never fail a check or report an issue because",
  "  such elements are absent from the JSON.",
  "- Use the learner level, boundary and source material notes only to judge the scope and",
  "  difficulty of the Japanese and Russian content itself."
]);

function checksShape(checkNames) {
  return [
    '{ "valid": boolean, "checks": {',
    checkNames.map((check) => `    "${check}": boolean`).join(",\n"),
    "  },",
    '  "issues": [{ "check": string, "pointer": string, "problemRu": string }] }',
    "Every failed check needs at least one issue. `check` is the name of the failed check the",
    "issue supports, and `pointer` is the JSON pointer of the exact item. Do not fail a check",
    "without saying which item breaks it."
  ].join("\n");
}

// Profile review runs BEFORE content generation, so a rejected analysis never
// costs a content generation round.
function buildGuidedGrammarProfileReviewPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const profile = source.profile && typeof source.profile === "object" ? source.profile : {};

  return [
    "You review a structured Japanese grammar analysis written for a Russian-speaking learner.",
    "Return ONLY one JSON object. No prose, no markdown fence.",
    "",
    renderRequestedFocus(source.request),
    "",
    ...REVIEW_BOUNDARY_LINES,
    "",
    "Grammar profile to review:",
    JSON.stringify(profile),
    "",
    "Shape:",
    checksShape(PROFILE_REVIEW_CHECKS),
    "",
    "Judge only the semantics:",
    "- requestedFocusPreserved: the profile analyzes the grammar that was actually requested.",
    "  Narrowing a broad request to an explicit teachable scope is allowed and must be reported",
    "  in warnings. Replacing the topic with a different grammar point is NOT allowed.",
    "- scopeTeachable: scopeRu describes one coherent lesson.",
    "- spokenRussianConcise: scopeRu, labels, meanings and usage notes are concise natural",
    "  Russian suitable for speech, with no implementation notes or lesson-plan narration.",
    "- targetsAccurate: every target pattern, meaning and usage statement is correct.",
    "- levelAndBoundaryRespected: nothing exceeds the declared level or boundary.",
    "Set valid to false if any check fails, and list concrete issues.",
    "Never propose a different grammar topic."
  ].join("\n");
}

function buildGuidedGrammarReviewPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const content = source.content && typeof source.content === "object" ? source.content : {};
  // The profile was reviewed on its own before any content existed and is
  // attached by the runtime, so the content generator cannot change it. It is
  // shown as fixed context: an objection against it could never be repaired.
  const { grammarProfile, ...lesson } = content;

  return [
    "You review a Japanese grammar lesson written for a Russian-speaking learner.",
    "Return ONLY one JSON object. No prose, no markdown fence.",
    "",
    renderRequestedFocus(source.request),
    "",
    ...REVIEW_BOUNDARY_LINES,
    "",
    "Validated grammar profile (fixed context, already reviewed; never report issues against it):",
    JSON.stringify(grammarProfile || {}),
    "",
    "Lesson content to review:",
    JSON.stringify(lesson),
    "",
    "Shape:",
    checksShape(REVIEW_CHECKS),
    "",
    "Judge only the semantics:",
    "- requestedFocusPreserved: the lesson still practises the requested grammar focus.",
    "- Japanese must be grammatically correct and natural for the declared level.",
    "- Russian must faithfully express the Japanese meaning or cue.",
    "- Every drill must genuinely practise the targets it declares.",
    `- targetAttributionCorrect: ${GUIDED_GRAMMAR_CHECK_DEFINITIONS.targetAttributionCorrect}`,
    "- phasePurposeRespected: recognition is Japanese-to-Russian, production is",
    "  Russian-to-Japanese, and quiz is Japanese-to-Russian meaning, the same action as recognition.",
    "- Prompts must be answerable without a screen and answer reveals must be correct.",
    "- handsFreeAudible: no blanks, option letters, arrows, visual notation, unexplained wrong",
    "  examples or other interactions that require the learner to see text.",
    "- spokenLanguagePure: every Japanese segment is natural Japanese only and every Russian",
    "  segment is natural Russian only, so each segment can be sent to one TTS voice.",
    `- recognitionRevealsFullMeaning: ${GUIDED_GRAMMAR_CHECK_DEFINITIONS.recognitionRevealsFullMeaning}`,
    `- quizRevealsFullMeaning: ${GUIDED_GRAMMAR_CHECK_DEFINITIONS.quizRevealsFullMeaning}`,
    `- contrastMatrixSharesLexicalCore: ${GUIDED_GRAMMAR_CHECK_DEFINITIONS.contrastMatrixSharesLexicalCore}`,
    `- contrastOrVariationCoherent: ${GUIDED_GRAMMAR_CHECK_DEFINITIONS.contrastOrVariationCoherent}`,
    "- Content must stay inside the declared scope and learner level.",
    `- All ${LESSON_PHASES.length} phases and the dialogue must be internally coherent.`,
    "- registerConsistent: Russian instructions use one consistent form of address and the",
    "  Japanese dialogue does not switch politeness without a conversational reason.",
    "- Reject unsupported claims about the grammar.",
    "Set valid to false if any check fails. Report every defect you find in this one pass, each",
    "with the JSON pointer of the exact item inside the lesson content (for example a drill or",
    "a dialogue line). problemRu says what is wrong and what the corrected item must express.",
    "Never propose a different grammar topic."
  ].join("\n");
}

// Review validated lesson content. Returns { ok, valid, issues, diagnostics }.
// A provider failure is reported as ok:false; a genuine rejection is ok:true
// with valid:false so the caller can run its bounded correction path.
function createGuidedGrammarSemanticReviewer(options) {
  const settings = options && typeof options === "object" ? options : {};
  const adapter = settings.adapter || null;

  // One provider round trip shared by the profile review and the content
  // review. `checkNames` decides which checks are load-bearing; `stage` only
  // labels the diagnostics.
  async function runReview(prompt, payload, checkNames, stage) {
    if (!adapter || typeof adapter.reviewGuidedGrammarLesson !== "function") {
      return {
        ok: false,
        errorCode: GUIDED_GRAMMAR_REVIEW_ERROR_CODE,
        diagnostics: [`guided_grammar_${stage}_provider_unavailable`]
      };
    }

    let providerResult = null;
    try {
      providerResult = await adapter.reviewGuidedGrammarLesson({ prompt, ...payload });
    } catch (_error) {
      return {
        ok: false,
        errorCode: GUIDED_GRAMMAR_REVIEW_ERROR_CODE,
        diagnostics: [`guided_grammar_${stage}_provider_transport_error`]
      };
    }

    let parsed = null;
    try {
      parsed = parseGuidedGrammarJson(providerResult && providerResult.rawOutput);
    } catch (_parseError) {
      return {
        ok: false,
        errorCode: GUIDED_GRAMMAR_REVIEW_ERROR_CODE,
        diagnostics: [`guided_grammar_${stage}_parse_error`]
      };
    }

    const checks = parsed && typeof parsed.checks === "object" && parsed.checks !== null
      ? parsed.checks
      : {};
    const failedChecks = checkNames.filter((check) => checks[check] !== true);
    const issues = (Array.isArray(parsed && parsed.issues) ? parsed.issues : [])
      .slice(0, MAX_REVIEW_ISSUES)
      .map((issue) => normalizeIssue(issue, checkNames))
      .filter((issue) => issue.pointer || issue.problemRu);
    const valid = parsed && parsed.valid === true && failedChecks.length === 0;
    const label = stage.toUpperCase();
    const unexplained = valid ? [] : findUnexplainedChecks(failedChecks, issues);

    return {
      ok: true,
      valid,
      failedChecks,
      issues,
      unexplainedChecks: unexplained,
      // Corrections are safe, structural strings: the check, a pointer and the
      // reviewer's own Russian problem description. No raw provider prose is
      // forwarded. A check that failed without any item is stated as such.
      corrections: issues
        .map(describeIssueForCorrection)
        .filter(Boolean)
        .concat(unexplained.map(describeUnexplainedCheck))
        .slice(0, MAX_CORRECTIONS),
      // Diagnostics reach the failure result, so they stay short: which checks
      // failed and, for the first few issues, which item and why. Without the
      // item lines a rejection can only be explained as "failed_check=...".
      diagnostics: valid
        ? [`GUIDED_GRAMMAR_${label}_OK`]
        : [
          `GUIDED_GRAMMAR_${label}_REJECTED`,
          ...failedChecks.map((check) => `failed_check=${check}`),
          ...issues.slice(0, MAX_DIAGNOSTIC_ISSUES).map(
            (issue) => `issue ${issue.check || "unspecified"} ${issue.pointer || "-"}: ${clip(issue.problemRu, MAX_DIAGNOSTIC_PROBLEM_CHARS)}`
          ),
          ...unexplained.map((check) => `check_without_issue=${check}`)
        ]
    };
  }

  // Semantic review of the grammar analysis itself, before any content exists.
  async function reviewProfile(input) {
    const source = input && typeof input === "object" ? input : {};
    const prompt = buildGuidedGrammarProfileReviewPrompt({
      request: source.request,
      profile: source.profile
    });
    return runReview(prompt, { profile: source.profile }, PROFILE_REVIEW_CHECKS, "profile_review");
  }

  async function review(input) {
    const source = input && typeof input === "object" ? input : {};
    const prompt = buildGuidedGrammarReviewPrompt({
      request: source.request,
      content: source.content
    });
    return runReview(prompt, { content: source.content }, REVIEW_CHECKS, "review");
  }

  return { review, reviewProfile };
}

module.exports = {
  GUIDED_GRAMMAR_REVIEW_ERROR_CODE,
  REVIEW_CHECKS,
  PROFILE_REVIEW_CHECKS,
  buildGuidedGrammarProfileReviewPrompt,
  buildGuidedGrammarReviewPrompt,
  createGuidedGrammarSemanticReviewer
};
