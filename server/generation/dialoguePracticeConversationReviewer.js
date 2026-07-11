"use strict";

// Conversation-level dialogue review (Stage B1 workstream C).
//
// The per-line linguistic reviewer (dialoguePracticeLinguisticReviewer.js) can
// only judge a line against its immediate neighbour. A dialogue can pass every
// line individually and still fail as a whole: the opening may assume missing
// context, the topic may jump without explanation, a speaker may swap stance,
// the register may drift, the communicative objective may never be reached, or
// the final turn may dangle an unanswered question. This module adds a SEPARATE
// validation path that judges the conversation as one artifact.
//
// It is deliberately NOT expressed as a fake line item: forcing a whole-
// conversation verdict into the per-line array runner would blur "this line is
// wrong" with "the arc is wrong". Instead the reviewer returns exactly one
// conversation verdict object, validated independently and fail-closed.
//
// HARD DESIGN CONSTRAINTS mirror the line reviewer:
// - Booleans and a stable reason only. The reviewer may NEVER return or rewrite
//   dialogue content (lines/turns/japaneseText/englishMeaning/speaker).
// - Malformed responses fail closed with bounded retry; content rejection
//   triggers bounded regeneration upstream; reviewer-unavailable/transport fail
//   closed immediately.
// - Topic-agnostic and grammar-agnostic: no keyword routing, no fixture answers.

const { parseReviewJson } = require("./itemReviewPipeline");
const { ERROR_CODES } = require("./constants");

// The exact, closed set of whole-conversation checks.
const DIALOGUE_CONVERSATION_REVIEW_CHECKS = Object.freeze([
  "openingNatural",
  "turnSequenceCoherent",
  "noUnexplainedTopicJump",
  "speakerRolesConsistent",
  "registerConsistentAcrossDialogue",
  "communicativeObjectiveAchieved",
  "endingResolved",
  "overallNaturalConversation"
]);

// Content fields the reviewer must never echo or author.
const DIALOGUE_CONVERSATION_REVIEW_FORBIDDEN_FIELDS = Object.freeze([
  "lines",
  "turns",
  "japaneseText",
  "englishMeaning",
  "speaker",
  "rewrittenLines"
]);

// The ONLY reason codes a rejecting verdict may carry. The reviewer returns a
// stable machine code, never free-text prose, so nothing the reviewer writes
// ever reaches control flow, diagnostics, regeneration feedback, or storage.
const CONVERSATION_REVIEW_REASON_CODES = Object.freeze([
  "OPENING_UNNATURAL",
  "TURN_SEQUENCE_INCOHERENT",
  "UNEXPLAINED_TOPIC_JUMP",
  "SPEAKER_ROLES_INCONSISTENT",
  "REGISTER_INCONSISTENT",
  "COMMUNICATIVE_OBJECTIVE_NOT_ACHIEVED",
  "ENDING_UNRESOLVED",
  "UNNATURAL_CONVERSATION"
]);
const CONVERSATION_REVIEW_REASON_CODE_SET = new Set(CONVERSATION_REVIEW_REASON_CODES);

// The AUTHORITATIVE, one-to-one correspondence between a rejecting reasonCode and
// the single check it explains. A rejecting verdict is only coherent when the
// check named here is FALSE; a reasonCode pointing at a still-true check is a
// malformed verdict (the reviewer contradicted itself) and fails closed. This
// map is the single source of truth for that correspondence.
const CONVERSATION_REVIEW_REASON_CODE_TO_CHECK = Object.freeze({
  OPENING_UNNATURAL: "openingNatural",
  TURN_SEQUENCE_INCOHERENT: "turnSequenceCoherent",
  UNEXPLAINED_TOPIC_JUMP: "noUnexplainedTopicJump",
  SPEAKER_ROLES_INCONSISTENT: "speakerRolesConsistent",
  REGISTER_INCONSISTENT: "registerConsistentAcrossDialogue",
  COMMUNICATIVE_OBJECTIVE_NOT_ACHIEVED: "communicativeObjectiveAchieved",
  ENDING_UNRESOLVED: "endingResolved",
  UNNATURAL_CONVERSATION: "overallNaturalConversation"
});

const MAX_CONVERSATION_REVIEW_ATTEMPTS = 3;

// Build the single conversation payload from the ordered dialogue lines.
function buildConversationReviewInput(lines) {
  const list = Array.isArray(lines) ? lines : [];
  return {
    turnCount: list.length,
    turns: list.map((line, index) => ({
      order: index + 1,
      speaker: line.speaker,
      englishMeaning: line.englishMeaning,
      japaneseText: line.japaneseText
    }))
  };
}

function buildDialogueConversationReviewPrompt(context, conversation) {
  const ctx = context && typeof context === "object" ? context : {};
  const grammarFocus = String(ctx.grammarFocus || "").trim();
  const learnerBoundaryText = String(ctx.learnerBoundaryText || "").trim();
  const communicativeObjective = String(ctx.communicativeObjective || "").trim();
  const topic = String(ctx.topic || "").trim();
  const scenarioEn = String(ctx.scenarioEn || "").trim();
  const scenarioJa = String(ctx.scenarioJa || "").trim();
  const payload = conversation && typeof conversation === "object" ? conversation : { turnCount: 0, turns: [] };
  const turns = Array.isArray(payload.turns) ? payload.turns : [];
  // Only prior rejection REASON CODES (stable, allowlisted) are ever echoed back;
  // reviewer prose never enters the prompt.
  const rejectionReasonCodes = Array.isArray(ctx.rejectionReasonCodes)
    ? ctx.rejectionReasonCodes.map((c) => String(c || "").trim()).filter((c) => CONVERSATION_REVIEW_REASON_CODE_SET.has(c))
    : [];

  const lines = [
    "Review the WHOLE dialogue as a single conversation, not line by line.",
    "",
    `Topic (optional): ${topic || "(none provided)"}`,
    `Scenario EN (optional): ${scenarioEn || "(none provided)"}`,
    `Scenario JA (optional): ${scenarioJa || "(none provided)"}`,
    `Communicative objective (optional): ${communicativeObjective || "(none provided)"}`,
    `Grammar focus (optional): ${grammarFocus || "(none provided)"}`,
    `Learner boundary (optional): ${learnerBoundaryText || "(none provided)"}`,
    ""
  ];

  if (rejectionReasonCodes.length > 0) {
    lines.push("A previous attempt was rejected for these conversation-level reason codes; ensure they are resolved:");
    for (const code of rejectionReasonCodes) {
      lines.push(`- ${code}`);
    }
    lines.push("");
  }

  lines.push("Conversation (in order):");
  for (const turn of turns) {
    lines.push(`${turn.order}. [${turn.speaker}] ${turn.japaneseText}  (${turn.englishMeaning})`);
  }
  lines.push("");
  lines.push("Return ONLY one JSON object (no array, no markdown, no prose) with:");
  lines.push("- \"valid\": true only if every check below is true, false otherwise");
  lines.push("- \"checks\": object with boolean properties:");
  lines.push("  - \"openingNatural\": the first turn opens naturally without assuming unstated prior context");
  lines.push("  - \"turnSequenceCoherent\": each turn follows coherently from the ones before it");
  lines.push("  - \"noUnexplainedTopicJump\": the topic develops without an unexplained jump or contradiction");
  lines.push("  - \"speakerRolesConsistent\": speaker roles and stances stay consistent throughout");
  lines.push("  - \"registerConsistentAcrossDialogue\": politeness/register is consistent across the whole dialogue");
  lines.push("  - \"communicativeObjectiveAchieved\": the conversation reaches its communicative objective");
  lines.push("  - \"endingResolved\": the final turn resolves the exchange and leaves no dangling question");
  lines.push("  - \"overallNaturalConversation\": read end to end, it sounds like a real, natural conversation");
  lines.push("- \"reasonCode\": null when valid; otherwise EXACTLY ONE of these stable codes (no prose).");
  lines.push("  Each reason code explains exactly one check and is only usable when THAT check is false:");
  // Render the code -> check correspondence straight from the authoritative map
  // so the prompt can never drift from the validator. The reviewer is told the
  // exact relationship the validator enforces, not just two disjoint lists.
  for (const code of CONVERSATION_REVIEW_REASON_CODES) {
    lines.push(`  - ${code} -> use only when check "${CONVERSATION_REVIEW_REASON_CODE_TO_CHECK[code]}" is false`);
  }
  lines.push("");
  lines.push("reasonCode rules (strictly enforced; any violation is treated as a malformed response):");
  lines.push("- valid=true requires reasonCode=null.");
  lines.push("- valid=false requires at least one check to be false.");
  lines.push("- the chosen reasonCode must map (per the list above) to a check that is false.");
  lines.push("- choosing a code whose mapped check is still true makes the response malformed.");
  lines.push("Do not include any dialogue content fields (lines, turns, japaneseText, englishMeaning, speaker) in your response.");

  return lines.join("\n");
}

// Deterministic offline verdict used in mock mode and tests: approves the arc.
function buildMockDialogueConversationReviewValid() {
  return {
    valid: true,
    checks: {
      openingNatural: true,
      turnSequenceCoherent: true,
      noUnexplainedTopicJump: true,
      speakerRolesConsistent: true,
      registerConsistentAcrossDialogue: true,
      communicativeObjectiveAchieved: true,
      endingResolved: true,
      overallNaturalConversation: true
    },
    reasonCode: null
  };
}

// Validate the single conversation verdict. Returns { valid:true, review } or
// { valid:false, reason }. Enforces the closed check set, boolean-only checks,
// exact top-level shape, forbidden-field absence, and reasonCode/valid
// consistency. The `reason` returned here is ALWAYS a fixed, internal category
// enum — NEVER prose, and NEVER interpolated with provider-controlled field
// names, reason values, or IDs. Nothing the reviewer authored can flow into it,
// so the validator output is safe to serialize directly.
function validateConversationReviewResponse(response) {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    return { valid: false, reason: "conversation_review_not_object" };
  }

  for (const forbidden of DIALOGUE_CONVERSATION_REVIEW_FORBIDDEN_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(response, forbidden)) {
      return { valid: false, reason: "conversation_review_forbidden_field" };
    }
  }

  const allowedTopLevel = new Set(["valid", "checks", "reasonCode"]);
  for (const key of Object.keys(response)) {
    if (!allowedTopLevel.has(key)) {
      // The offending key is provider-controlled and must never be echoed.
      return { valid: false, reason: "conversation_review_unexpected_field" };
    }
  }
  // Exact shape: all three top-level fields must be PRESENT. A missing field
  // (e.g. an omitted reasonCode on a passing verdict) is malformed, never
  // silently defaulted.
  for (const required of allowedTopLevel) {
    if (!Object.prototype.hasOwnProperty.call(response, required)) {
      return { valid: false, reason: "conversation_review_missing_required_field" };
    }
  }

  if (typeof response.valid !== "boolean") {
    return { valid: false, reason: "conversation_review_valid_not_boolean" };
  }

  const checks = response.checks;
  if (!checks || typeof checks !== "object" || Array.isArray(checks)) {
    return { valid: false, reason: "conversation_review_checks_invalid" };
  }

  const checkKeys = Object.keys(checks);
  if (checkKeys.length !== DIALOGUE_CONVERSATION_REVIEW_CHECKS.length) {
    return { valid: false, reason: "conversation_review_check_set_invalid" };
  }
  for (const checkName of DIALOGUE_CONVERSATION_REVIEW_CHECKS) {
    if (typeof checks[checkName] !== "boolean") {
      // The offending check name may be provider-controlled; never echo it.
      return { valid: false, reason: "conversation_review_check_value_invalid" };
    }
  }

  const allChecksTrue = DIALOGUE_CONVERSATION_REVIEW_CHECKS.every((name) => checks[name] === true);
  if (response.valid === true) {
    if (!allChecksTrue) {
      return { valid: false, reason: "conversation_review_validity_inconsistent" };
    }
    // A passing verdict must carry reasonCode EXACTLY null (the field is required
    // above); any other value — including a stale allowlisted code — is malformed.
    if (response.reasonCode !== null) {
      return { valid: false, reason: "conversation_review_reason_code_invalid" };
    }
    return {
      valid: true,
      review: { valid: true, checks: { ...checks }, reasonCode: null }
    };
  }

  // valid === false: require at least one false check and a stable, allowlisted
  // reasonCode. Free-text prose is never accepted.
  if (allChecksTrue) {
    return { valid: false, reason: "conversation_review_validity_inconsistent" };
  }
  if (typeof response.reasonCode !== "string" || !CONVERSATION_REVIEW_REASON_CODE_SET.has(response.reasonCode)) {
    // A non-allowlisted reasonCode is provider-controlled content; never echo it.
    return { valid: false, reason: "conversation_review_reason_code_invalid" };
  }
  // The reasonCode must EXPLAIN a check that actually failed. A code whose mapped
  // check is still true is a self-contradictory verdict and fails closed.
  const mappedCheck = CONVERSATION_REVIEW_REASON_CODE_TO_CHECK[response.reasonCode];
  if (checks[mappedCheck] !== false) {
    return { valid: false, reason: "conversation_review_reason_check_mismatch" };
  }

  return {
    valid: true,
    review: { valid: false, checks: { ...checks }, reasonCode: response.reasonCode }
  };
}

// Factory returning a runner for the single-object conversation review. Follows
// the same fail-closed policy as the shared line-item runner but for one verdict.
function createDialogueConversationReviewRunner(options) {
  const opts = options && typeof options === "object" ? options : {};
  if (opts.conversationReviewRunner) {
    return opts.conversationReviewRunner;
  }
  const reviewerMethod = "reviewDialogueConversation";
  const unavailableErrorCode = ERROR_CODES.DIALOGUE_CONVERSATION_REVIEWER_UNAVAILABLE;

  return async function runConversationReview(adapter, conversation, context, mode) {
    // Mock mode: deterministic offline verdict, still validated.
    if (mode === "mock") {
      const parsed = buildMockDialogueConversationReviewValid();
      const validated = validateConversationReviewResponse(parsed);
      if (!validated.valid) {
        return {
          ok: false,
          errorCode: ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_INVALID,
          diagnostics: ["conversation_review_attempt=1", "conversation_review_contract_invalid"]
        };
      }
      if (validated.review.valid !== true) {
        return { ok: false, review: validated.review, diagnostics: ["conversation_content_rejection"] };
      }
      return { ok: true, review: validated.review, diagnostics: ["MOCK_CONVERSATION_REVIEW", "conversation_valid=true"] };
    }

    // Real mode without reviewer: fail closed.
    if (!adapter || typeof adapter[reviewerMethod] !== "function") {
      return {
        ok: false,
        errorCode: unavailableErrorCode,
        diagnostics: ["conversation_reviewer_unavailable"]
      };
    }

    // Only a FIXED category enum is retained between attempts — never a parser
    // exception message or a validator reason string. Provider-controlled text
    // can therefore never survive to the final failure result.
    let lastFailureCategory = null;
    for (let attempt = 1; attempt <= MAX_CONVERSATION_REVIEW_ATTEMPTS; attempt += 1) {
      const prompt = buildDialogueConversationReviewPrompt(context, conversation);

      let reviewResult;
      try {
        reviewResult = await adapter[reviewerMethod]({ prompt, conversation, context });
      } catch (_error) {
        // Transport error: fail immediately, no retry. The provider exception is
        // discarded entirely — its message/stack may carry prompts, output
        // fragments, endpoints, or secrets and must never be serialized.
        return {
          ok: false,
          errorCode: unavailableErrorCode,
          diagnostics: [`conversation_review_attempt=${attempt}`, "conversation_review_transport_error"]
        };
      }

      let parsed;
      try {
        parsed = parseReviewJson(reviewResult && reviewResult.rawOutput);
      } catch (_parseError) {
        // Malformed JSON: retain only the fixed category. The parser exception
        // (which can embed malformed raw reviewer output) is discarded.
        lastFailureCategory = "conversation_review_parse_invalid";
        if (attempt < MAX_CONVERSATION_REVIEW_ATTEMPTS) {
          continue;
        }
        return {
          ok: false,
          errorCode: ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_INVALID,
          diagnostics: [`conversation_review_attempt=${attempt}`, lastFailureCategory]
        };
      }

      const validated = validateConversationReviewResponse(parsed);
      if (!validated.valid) {
        // Structurally invalid: retain only the fixed category. The validator's
        // internal reason enum is itself content-free, but we do not even forward
        // it — the diagnostics carry a single stable contract-invalid marker.
        lastFailureCategory = "conversation_review_contract_invalid";
        if (attempt < MAX_CONVERSATION_REVIEW_ATTEMPTS) {
          continue;
        }
        return {
          ok: false,
          errorCode: ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_INVALID,
          diagnostics: [`conversation_review_attempt=${attempt}`, lastFailureCategory]
        };
      }

      if (validated.review.valid !== true) {
        // Content rejection: surface for bounded regeneration upstream. Only the
        // structurally validated review (booleans + allowlisted reasonCode) flows.
        return {
          ok: false,
          review: validated.review,
          diagnostics: [`conversation_review_attempt=${attempt}`, "conversation_content_rejection"]
        };
      }

      return {
        ok: true,
        review: validated.review,
        diagnostics: [`conversation_review_attempt=${attempt}`, "conversation_valid=true"]
      };
    }

    return {
      ok: false,
      errorCode: ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_INVALID,
      diagnostics: ["conversation_review_logic_exhausted"]
    };
  };
}

module.exports = {
  DIALOGUE_CONVERSATION_REVIEW_CHECKS,
  DIALOGUE_CONVERSATION_REVIEW_FORBIDDEN_FIELDS,
  CONVERSATION_REVIEW_REASON_CODES,
  CONVERSATION_REVIEW_REASON_CODE_TO_CHECK,
  buildConversationReviewInput,
  buildDialogueConversationReviewPrompt,
  buildMockDialogueConversationReviewValid,
  validateConversationReviewResponse,
  createDialogueConversationReviewRunner
};
