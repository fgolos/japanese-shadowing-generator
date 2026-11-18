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
  GUIDED_GRAMMAR_PROFILE_REVIEW_CHECKS
} = require("./guidedGrammarReviewChecks");

const GUIDED_GRAMMAR_REVIEW_ERROR_CODE = "GUIDED_GRAMMAR_REVIEW_INVALID";

// Every check the reviewer must answer. A missing or false check is a rejection.
const REVIEW_CHECKS = GUIDED_GRAMMAR_REVIEW_CHECKS;
const PROFILE_REVIEW_CHECKS = GUIDED_GRAMMAR_PROFILE_REVIEW_CHECKS;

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
    '  "issues": [{ "pointer": string, "problemRu": string }] }'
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
    "- phasePurposeRespected: recognition is Japanese-to-Russian, production is",
    "  Russian-to-Japanese, and quiz is a Japanese listening check.",
    "- Prompts must be answerable without a screen and answer reveals must be correct.",
    "- handsFreeAudible: no blanks, option letters, arrows, visual notation, unexplained wrong",
    "  examples or other interactions that require the learner to see text.",
    "- spokenLanguagePure: every Japanese segment is natural Japanese only and every Russian",
    "  segment is natural Russian only, so each segment can be sent to one TTS voice.",
    "- recognitionRevealsFullMeaning: every recognition reveal states what the Japanese sentence",
    "  actually means in Russian. A bare grammatical category name is not a meaning.",
    "- contrastMatrixSharesLexicalCore: in every contrast matrix the declared lexical core is the",
    "  real predicate of every row and all rows express the same proposition, with only the",
    "  practised grammar changing. A shared scene or topic word combined with different verbs is",
    "  not a lexical core and must fail this check.",
    "- contrastOrVariationCoherent: the matrices form one purposeful contrast or variation set",
    "  and each of them covers every declared target exactly once.",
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
    const issues = Array.isArray(parsed && parsed.issues) ? parsed.issues : [];
    const valid = parsed && parsed.valid === true && failedChecks.length === 0;
    const label = stage.toUpperCase();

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
        ? [`GUIDED_GRAMMAR_${label}_OK`]
        : [`GUIDED_GRAMMAR_${label}_REJECTED`, ...failedChecks.map((check) => `failed_check=${check}`)]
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
