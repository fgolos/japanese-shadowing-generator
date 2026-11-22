"use strict";

const { buildPodcastDrillPass1Prompt } = require("./podcastDrillPass1PromptBuilder");
const { ERROR_CODES } = require("./constants");
const { validateDialoguePracticeStructuredData } = require("./dialoguePracticeStructuredValidator");
const { createReviewRunner } = require("./itemReviewPipeline");
const {
  DIALOGUE_REVIEW_CHECKS,
  DIALOGUE_CHECK_REPAIR_HINTS,
  DIALOGUE_REVIEW_FORBIDDEN_FIELDS,
  buildDialogueReviewPrompt,
  buildMockDialogueReviewAllValid
} = require("./dialoguePracticeLinguisticReviewer");
const {
  buildConversationReviewInput,
  createDialogueConversationReviewRunner
} = require("./dialoguePracticeConversationReviewer");
const { createDialoguePracticeTrace, capReviewerExplanation } = require("./dialoguePracticeTrace");
const {
  DIALOGUE_PRACTICE_LINE_RANGE,
  resolvePracticeLength,
  resolveDrillContentCount
} = require("./drillCoreProfiles");

/**
 * Pass 1 core dialogue/scenario generator for podcast drill.
 * Produces anchoring dialogue material and vocabulary/grammar lists.
 * Internal module not exposed at public API.
 */

// Bounds on the regeneration feedback built from a rejected candidate.
const MAX_FEEDBACK_LINES = 6;
const MAX_FEEDBACK_LINE_CHARS = 80;

// Fixed explanations for structural failures, sent back so the next attempt knows
// what was wrong with the whole output. Code-authored, never model text.
const STRUCTURAL_REPAIR_HINTS = Object.freeze({
  PODCAST_DRILL_PASS1_EMPTY_OUTPUT: "it was empty; return the complete JSON object",
  PODCAST_DRILL_PASS1_INVALID_JSON: "it was not valid JSON; return one JSON object only",
  PODCAST_DRILL_PASS1_MISSING_TOPIC: "the topic was missing",
  PODCAST_DRILL_PASS1_MISSING_DIALOGUE_LINES: "the lines array was missing or empty",
  PODCAST_DRILL_PASS1_TOO_MANY_DIALOGUE_LINES: "it had too many lines",
  PODCAST_DRILL_PASS1_INVALID_DIALOGUE_COUNT: "it did not have the requested number of lines",
  PODCAST_DRILL_PASS1_MISSING_SCENARIO_RU: "scenarioRu was missing",
  PODCAST_DRILL_PASS1_INVALID_SCENARIO_RU: "scenarioRu must be one short Russian phrase (at most 80 characters and 12 words, one sentence, one line) with no Japanese script",
  PODCAST_DRILL_PASS1_INVALID_DIALOGUE_LINE: "a line had no speaker A or B, no Japanese or no Russian meaning",
  PODCAST_DRILL_PASS1_INVALID_RUSSIAN_MEANING: "russianMeaning must be Russian (Cyrillic) with no Japanese",
  PODCAST_DRILL_PASS1_INSTRUCTION_AS_MEANING: "a russianMeaning was study narration instead of a translation of what the speaker says",
  PODCAST_DRILL_PASS1_INVALID_JAPANESE_TEXT: "japaneseText must be Japanese only, with no English letters or romaji",
  PODCAST_DRILL_PASS1_MULTI_SENTENCE_RUSSIAN_MEANING: "each russianMeaning must be exactly one sentence",
  PODCAST_DRILL_PASS1_MULTI_SENTENCE_JAPANESE_TEXT: "each japaneseText must be exactly one sentence",
  PODCAST_DRILL_PASS1_META_LANGUAGE: "a line contained teaching or meta wording; use only things the speakers would say",
  PODCAST_DRILL_PASS1_DUPLICATE_DIALOGUE_LINE: "two lines had identical Japanese",
  PODCAST_DRILL_PASS1_NO_SPEAKER_SWITCH: "the speakers never changed; A and B must both speak",
  PODCAST_DRILL_PASS1_UNANSWERED_FINAL_QUESTION: "the dialogue ended on a question; end with a statement that closes the exchange"
});
function createPodcastDrillPass1Generator(env, options) {
  const adapter = (options && options.adapter) || null;
  const mode = (env && env.GENERATION_MODE) || "mock";
  // Default-off local diagnostic trace (DIALOGUE_PRACTICE_TRACE=1).
  const trace = (options && options.trace) || createDialoguePracticeTrace({ env });

  // Independent linguistic reviewer, run after structural validation. The
  // shared runner fails closed in real mode when no reviewer is available, uses
  // injected deterministic reviews in mock mode, and cannot rewrite content.
  const dialogueReviewRunner = (options && options.dialogueReviewRunner) || createReviewRunner({
    reviewerMethod: "reviewDialoguePractice",
    promptBuilder: buildDialogueReviewPrompt,
    requiredChecks: DIALOGUE_REVIEW_CHECKS,
    // Closed-set enforcement per line: each reviewed line must return EXACTLY the
    // declared checks. Missing, extra, or non-boolean checks fail the response as
    // malformed rather than being silently tolerated.
    perItemStrictChecks: () => DIALOGUE_REVIEW_CHECKS,
    maxReviewAttempts: 3,
    unavailableErrorCode: ERROR_CODES.PODCAST_DRILL_PASS1_REVIEWER_UNAVAILABLE,
    mockMaker: buildMockDialogueReviewAllValid,
    forbiddenReviewFields: DIALOGUE_REVIEW_FORBIDDEN_FIELDS
  });

  // Whole-conversation reviewer, run AFTER every line passes per-line review.
  // A dialogue must clear BOTH gates: line approval is insufficient when the
  // conversation arc is broken, and a coherent arc cannot rescue a bad line.
  // Runs on a separate validation path (single verdict, not a line item).
  const conversationReviewRunner = (options && options.conversationReviewRunner)
    || createDialogueConversationReviewRunner();

  // One shared, stable dialogue line range, independent of duration. Duration
  // controls how the dialogue is practised during playback budgeting, not how
  // many unique lines are generated.
  function resolveExpectedLineRange() {
    return { min: DIALOGUE_PRACTICE_LINE_RANGE.min, max: DIALOGUE_PRACTICE_LINE_RANGE.max };
  }

  function normalizePodcastDrillPass1Input(input) {
    const source = input && typeof input === "object" ? input : {};
    const topic = String(source.topic || "").trim();
    if (!topic) {
      const error = new Error("topic is required for Pass 1 podcast drill generation");
      error.code = "PODCAST_DRILL_PASS1_INPUT_INVALID";
      throw error;
    }

    const grammarFocus = typeof source.grammarFocus === "string" ? source.grammarFocus.trim() || null : null;
    const learnerBoundaryText = typeof source.learnerBoundaryText === "string" ? source.learnerBoundaryText.trim() || null : null;
    const communicativeObjective = typeof source.communicativeObjective === "string" ? source.communicativeObjective.trim() || null : null;
    const bannedConcepts = Array.isArray(source.bannedConcepts)
      ? source.bannedConcepts
          .map(c => (typeof c === "string" ? c.trim() : ""))
          .filter(c => c)
      : [];

    return {
      topic,
      grammarFocus,
      learnerBoundaryText,
      communicativeObjective,
      bannedConcepts,
      practiceLength: resolvePracticeLength(source),
      targetDurationSec: Number.isFinite(Number(source.targetDurationSec)) ? Number(source.targetDurationSec) : null
    };
  }

  function validatePass1Output(rawOutput, options) {
    if (!rawOutput) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_EMPTY_OUTPUT" };
    }

    let parsed;
    try {
      parsed = JSON.parse(String(rawOutput).trim());
    } catch (_error) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_JSON" };
    }

    return validateDialoguePracticeStructuredData(parsed, {
      requiredTopic: options && options.requiredTopic
    });
  }

  function buildReviewItems(lines) {
    const list = Array.isArray(lines) ? lines : [];
    return list.map((line, index) => ({
      id: `dl-line-${index + 1}`,
      speaker: line.speaker,
      russianMeaning: line.russianMeaning,
      japaneseText: line.japaneseText,
      previousJapaneseText: index > 0 ? list[index - 1].japaneseText : null,
      previousSpeaker: index > 0 ? list[index - 1].speaker : null,
      isFirstLine: index === 0,
      isFinalLine: index === list.length - 1
    }));
  }

  // Convert an internal per-line review id (dl-line-N) to its numeric position.
  // Reviewer-authored ids are never trusted or echoed; only our own position is.
  function linePositionFromId(id) {
    const match = /^dl-line-(\d+)$/.exec(String(id || ""));
    return match ? Number(match[1]) : null;
  }

  // The names of the checks a review marked false. These are OUR stable check
  // identifiers, never the reviewer's prose reason.
  function failingCheckNames(review) {
    const checks = review && review.checks && typeof review.checks === "object" ? review.checks : {};
    return Object.keys(checks).filter((name) => checks[name] === false);
  }

  function rejectedReviews(reviews) {
    return (Array.isArray(reviews) ? reviews : []).filter((review) => review && review.valid === false);
  }

  // The generator's own rejected line, shortened and stripped of anything that
  // could break the quoted feedback line. This is authored candidate content, not
  // reviewer prose.
  function quoteRejectedLine(text) {
    const flat = String(text || "").replace(/[\u0000-\u001f\u007f"]+/g, " ").replace(/\s+/g, " ").trim();
    return flat.length > MAX_FEEDBACK_LINE_CHARS ? `${flat.slice(0, MAX_FEEDBACK_LINE_CHARS)}\u2026` : flat;
  }

  // Regeneration feedback for rejected lines: the numeric position, the model's
  // own rejected text (each attempt is a fresh sample, so a bare position says
  // nothing), and each failing check with a fixed explanation. The reviewer's
  // free-text reason is deliberately dropped so no reviewer prose reaches the
  // prompt, diagnostics, or persistence.
  function buildLineRejectionFeedback(reviews, lines) {
    return rejectedReviews(reviews).slice(0, MAX_FEEDBACK_LINES).map((review) => {
      const position = linePositionFromId(review.id);
      const label = position === null ? "line" : `line ${position}`;
      const source = position === null ? null : (Array.isArray(lines) ? lines[position - 1] : null);
      const quoted = source ? ` ("${quoteRejectedLine(source.japaneseText)}")` : "";
      const failing = failingCheckNames(review);
      if (failing.length === 0) {
        return `${label}${quoted}`;
      }
      const described = failing.map((name) => (
        DIALOGUE_CHECK_REPAIR_HINTS[name] ? `${name} (${DIALOGUE_CHECK_REPAIR_HINTS[name]})` : name
      ));
      return `${label}${quoted}: ${described.join("; ")}`;
    });
  }

  // Compact, code-only description of rejected lines for public diagnostics:
  // positions and check names, never Japanese text or reviewer prose.
  function describeRejectedLines(reviews) {
    return rejectedReviews(reviews).map((review) => {
      const position = linePositionFromId(review.id);
      return `line_${position === null ? "unknown" : position}=${failingCheckNames(review).join("+") || "none"}`;
    });
  }

  // Feedback for an attempt that never reached (or failed before) line review.
  function buildStructuralFeedback(errorCode, requestedLineCount) {
    const hint = STRUCTURAL_REPAIR_HINTS[errorCode];
    const count = Number.isFinite(Number(requestedLineCount)) ? ` Write exactly ${requestedLineCount} lines.` : "";
    if (errorCode === "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_COUNT") {
      return [`the whole previous output was unusable: ${hint}${count}`];
    }
    return [`the whole previous output was unusable: ${hint || `it failed structural validation (${errorCode})`}`];
  }

  function describeStructuralOutcome(errorCode, reason) {
    return reason ? `structural:${errorCode}:${reason}` : `structural:${errorCode}`;
  }

  function describeLineReviewOutcome(reviews) {
    const text = `line_review_rejected:${describeRejectedLines(reviews).join(";")}`;
    return text.length > 300 ? text.slice(0, 300) : text;
  }

  function summarizeLineReviews(reviews) {
    return (Array.isArray(reviews) ? reviews : []).map((review) => {
      const position = linePositionFromId(review && review.id);
      return {
        position,
        valid: Boolean(review && review.valid),
        failedChecks: failingCheckNames(review),
        checks: review && review.checks ? review.checks : {},
        reviewerExplanation: review && review.valid === false ? capReviewerExplanation(review.reason) : null
      };
    });
  }

  async function generatePass1(input) {
    const normalized = normalizePodcastDrillPass1Input(input);
    const expectedLineRange = resolveExpectedLineRange();
    const requestedLineCount = resolveDrillContentCount("dialogue", normalized.practiceLength);
    // The line reviewer judges every candidate on its own: it is never given
    // feedback from earlier attempts (see buildDialogueReviewPrompt).
    const reviewContextBase = {
      topic: normalized.topic,
      grammarFocus: normalized.grammarFocus,
      learnerBoundaryText: normalized.learnerBoundaryText,
      communicativeObjective: normalized.communicativeObjective,
      bannedConcepts: normalized.bannedConcepts
    };
    const generationAttempts = mode === "mock" ? 1 : 3;

    const traceRun = trace.start({
      topic: normalized.topic,
      grammarFocus: normalized.grammarFocus,
      learnerBoundaryText: normalized.learnerBoundaryText,
      communicativeObjective: normalized.communicativeObjective,
      bannedConcepts: normalized.bannedConcepts,
      practiceLength: normalized.practiceLength,
      requestedLineCount,
      generationAttempts
    });

    // One short, code-only outcome per attempt, so a final failure still shows
    // whether the same problem repeated across candidates.
    const attemptOutcomes = [];

    let rejectionFeedback = [];
    // Prior whole-conversation rejection reason codes (stable, allowlisted). Only
    // these are echoed back to the conversation reviewer, never reviewer prose.
    let conversationRejectionReasonCodes = [];
    let lastFailure = {
      errorCode: "PODCAST_DRILL_PASS1_INVALID_JSON",
      diagnostics: ["PODCAST_DRILL_PASS1_INVALID_JSON"]
    };

    function finishFailure(result, attempt, ...historyOutcomes) {
      const withHistory = {
        ...result,
        diagnostics: [
          ...(Array.isArray(result.diagnostics) ? result.diagnostics : []),
          ...attemptOutcomes.map((outcome, index) => `attempt_${index + 1}_outcome=${outcome}`),
          ...historyOutcomes
        ]
      };
      traceRun.finish({ ok: false, errorCode: withHistory.errorCode, attempt, diagnostics: withHistory.diagnostics });
      return withHistory;
    }

    for (let attempt = 1; attempt <= generationAttempts; attempt += 1) {
      const prompt = buildPodcastDrillPass1Prompt(
        normalized.topic,
        normalized.grammarFocus,
        normalized.learnerBoundaryText,
        normalized.bannedConcepts,
        rejectionFeedback,
        requestedLineCount
      );

      const event = { attempt, feedbackInPrompt: rejectionFeedback.slice() };

      let rawOutput;
      if (mode === "mock" || !adapter) {
        rawOutput = buildMockPass1Output(normalized.topic, requestedLineCount);
      } else {
        try {
          const result = await adapter.generatePass1({ prompt, input: normalized });
          rawOutput = result && result.rawOutput ? String(result.rawOutput) : null;
        } catch (error) {
          event.structural = { status: "provider_error" };
          traceRun.record("attempt", event);
          return finishFailure({
            ok: false,
            errorCode: error.code || ERROR_CODES.PROVIDER_ERROR,
            diagnostics: [String(error.message || "Provider error")]
          }, attempt);
        }
      }

      if (!rawOutput) {
        lastFailure = {
          errorCode: "PODCAST_DRILL_PASS1_EMPTY_OUTPUT",
          diagnostics: ["PODCAST_DRILL_PASS1_EMPTY_OUTPUT"]
        };
        attemptOutcomes.push(describeStructuralOutcome(lastFailure.errorCode));
        rejectionFeedback = buildStructuralFeedback(lastFailure.errorCode, requestedLineCount);
        event.structural = { status: "rejected", errorCode: lastFailure.errorCode };
        event.feedbackForNextAttempt = rejectionFeedback;
        traceRun.record("attempt", event);
        if (mode === "mock") {
          return finishFailure({ ok: false, ...lastFailure }, attempt);
        }
        continue;
      }

      const validation = validatePass1Output(rawOutput, { requiredTopic: normalized.topic });
      if (!validation.valid) {
        lastFailure = {
          errorCode: validation.errorCode,
          diagnostics: [validation.errorCode, ...(validation.reason ? [validation.reason] : [])]
        };
        attemptOutcomes.push(describeStructuralOutcome(validation.errorCode, validation.reason));
        rejectionFeedback = buildStructuralFeedback(validation.errorCode, requestedLineCount);
        event.structural = { status: "rejected", errorCode: validation.errorCode };
        event.feedbackForNextAttempt = rejectionFeedback;
        traceRun.record("attempt", event);
        if (mode === "mock") {
          return finishFailure({ ok: false, ...lastFailure }, attempt);
        }
        continue;
      }

      event.candidate = {
        scenarioRu: validation.parsed.scenarioRu,
        lines: validation.parsed.lines.map((line, index) => ({
          position: index + 1,
          id: `dl-line-${index + 1}`,
          speaker: line.speaker,
          japaneseText: line.japaneseText,
          russianMeaning: line.russianMeaning
        }))
      };

      const lineCount = validation.parsed.lines.length;
      if (lineCount < expectedLineRange.min || lineCount > expectedLineRange.max) {
        lastFailure = {
          errorCode: "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_COUNT",
          diagnostics: ["PODCAST_DRILL_PASS1_INVALID_DIALOGUE_COUNT"]
        };
        attemptOutcomes.push(describeStructuralOutcome(lastFailure.errorCode));
        rejectionFeedback = buildStructuralFeedback(lastFailure.errorCode, requestedLineCount);
        event.structural = { status: "rejected", errorCode: lastFailure.errorCode, lineCount };
        event.feedbackForNextAttempt = rejectionFeedback;
        traceRun.record("attempt", event);
        if (mode === "mock") {
          return finishFailure({ ok: false, ...lastFailure }, attempt);
        }
        continue;
      }
      event.structural = { status: "accepted", lineCount };

      // Independent linguistic review after Pass 1 structural validation.
      const reviewItems = buildReviewItems(validation.parsed.lines);
      const reviewResult = await dialogueReviewRunner(adapter, reviewItems, reviewContextBase, mode);

      if (!reviewResult.ok) {
        if (reviewResult.errorCode) {
          // Reviewer unavailable or transport error: fail closed rather than
          // accept unreviewed content.
          event.lineReview = { status: "unavailable", diagnostics: reviewResult.diagnostics || [] };
          traceRun.record("attempt", event);
          return finishFailure({
            ok: false,
            errorCode: reviewResult.errorCode,
            diagnostics: Array.isArray(reviewResult.diagnostics) && reviewResult.diagnostics.length > 0
              ? reviewResult.diagnostics
              : [reviewResult.errorCode]
          }, attempt);
        }

        if (!Array.isArray(reviewResult.reviews)) {
          // Malformed reviewer response that survived bounded retries. This is
          // NOT a content verdict, so it STOPS the run (fail closed) rather than
          // triggering dialogue regeneration.
          event.lineReview = {
            status: "malformed",
            diagnostics: reviewResult.diagnostics || [],
            problem: typeof reviewResult.details === "string" ? reviewResult.details : null
          };
          traceRun.record("attempt", event);
          return finishFailure({
            ok: false,
            errorCode: ERROR_CODES.PODCAST_DRILL_PASS1_REVIEW_INVALID,
            diagnostics: [`attempt_${attempt}_review_invalid`, "line_review_malformed"]
          }, attempt);
        }

        // Content rejection: regenerate with bounded, prose-free feedback derived
        // from numeric line positions, the rejected text and failing check names.
        const rejectedCount = rejectedReviews(reviewResult.reviews).length;
        rejectionFeedback = buildLineRejectionFeedback(reviewResult.reviews, validation.parsed.lines);
        attemptOutcomes.push(describeLineReviewOutcome(reviewResult.reviews));
        event.lineReview = {
          status: "rejected",
          diagnostics: reviewResult.diagnostics || [],
          lines: summarizeLineReviews(reviewResult.reviews)
        };
        event.feedbackForNextAttempt = rejectionFeedback;
        traceRun.record("attempt", event);
        lastFailure = {
          errorCode: ERROR_CODES.PODCAST_DRILL_PASS1_REVIEW_REJECTED,
          diagnostics: [
            `attempt_${attempt}_review_rejected`,
            `rejected_line_count=${rejectedCount}`,
            ...describeRejectedLines(reviewResult.reviews).map((code) => `attempt_${attempt}_rejected_${code}`)
          ]
        };
        if (mode === "mock" || attempt >= generationAttempts) {
          return finishFailure({
            ok: false,
            errorCode: ERROR_CODES.PODCAST_DRILL_PASS1_REVIEW_REJECTED,
            diagnostics: [`review_rejected_after_${generationAttempts}_attempts`, ...lastFailure.diagnostics]
          }, attempt);
        }
        continue;
      }
      event.lineReview = {
        status: "accepted",
        diagnostics: reviewResult.diagnostics || [],
        lines: summarizeLineReviews(reviewResult.reviews)
      };

      // Second gate: whole-conversation review. Runs only once every line has
      // passed per-line review. Failure here blocks acceptance even though all
      // lines are individually valid.
      const conversationInput = buildConversationReviewInput(validation.parsed.lines);
      const conversationReviewResult = await conversationReviewRunner(
        adapter,
        conversationInput,
        {
          ...reviewContextBase,
          scenarioRu: validation.parsed.scenarioRu,
          rejectionReasonCodes: conversationRejectionReasonCodes
        },
        mode
      );

      if (!conversationReviewResult.ok) {
        if (conversationReviewResult.errorCode) {
          // Reviewer unavailable or transport error: fail closed rather than
          // accept an unreviewed conversation.
          event.conversationReview = { status: "unavailable", diagnostics: conversationReviewResult.diagnostics || [] };
          traceRun.record("attempt", event);
          return finishFailure({
            ok: false,
            errorCode: conversationReviewResult.errorCode,
            diagnostics: Array.isArray(conversationReviewResult.diagnostics) && conversationReviewResult.diagnostics.length > 0
              ? conversationReviewResult.diagnostics
              : [conversationReviewResult.errorCode]
          }, attempt);
        }

        if (!conversationReviewResult.review) {
          // Malformed conversation review after bounded retries: STOP (fail
          // closed), never regenerate on an uninterpretable verdict.
          event.conversationReview = { status: "malformed", diagnostics: conversationReviewResult.diagnostics || [] };
          traceRun.record("attempt", event);
          return finishFailure({
            ok: false,
            errorCode: ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_INVALID,
            diagnostics: [`attempt_${attempt}_conversation_review_invalid`, "conversation_review_malformed"]
          }, attempt);
        }

        // Content rejection: regenerate with a bounded, stable reason code. The
        // reviewer never returns prose, so only the allowlisted code is threaded.
        const reasonCode = conversationReviewResult.review.reasonCode || "UNNATURAL_CONVERSATION";
        conversationRejectionReasonCodes = [reasonCode];
        rejectionFeedback = [`conversation: ${reasonCode}`];
        attemptOutcomes.push(`conversation_review_rejected:${reasonCode}`);
        event.conversationReview = {
          status: "rejected",
          reasonCode,
          failedChecks: Object.keys(conversationReviewResult.review.checks || {})
            .filter((name) => conversationReviewResult.review.checks[name] === false)
        };
        event.feedbackForNextAttempt = rejectionFeedback;
        traceRun.record("attempt", event);
        lastFailure = {
          errorCode: ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_REJECTED,
          diagnostics: [`attempt_${attempt}_conversation_review_rejected`, `conversation_reason_code=${reasonCode}`]
        };
        if (mode === "mock" || attempt >= generationAttempts) {
          return finishFailure({
            ok: false,
            errorCode: ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_REJECTED,
            diagnostics: [`conversation_review_rejected_after_${generationAttempts}_attempts`, ...lastFailure.diagnostics]
          }, attempt);
        }
        continue;
      }

      event.conversationReview = { status: "accepted", reasonCode: null };
      traceRun.record("attempt", event);
      traceRun.finish({ ok: true, attempt });

      return {
        ok: true,
        pass1Result: {
          topic: normalized.topic,
          grammarFocus: normalized.grammarFocus,
          communicativeObjective: normalized.communicativeObjective,
          learnerBoundary: {
            boundaryText: normalized.learnerBoundaryText,
            bannedConcepts: normalized.bannedConcepts
          },
          targetDurationSec: normalized.targetDurationSec,
          ...validation.parsed,
          diagnostics: [
            ...(Array.isArray(validation.parsed.diagnostics) ? validation.parsed.diagnostics : []),
            ...(Array.isArray(reviewResult.diagnostics) ? reviewResult.diagnostics : []),
            ...(Array.isArray(conversationReviewResult.diagnostics) ? conversationReviewResult.diagnostics : [])
          ]
        }
      };
    }

    return finishFailure({
      ok: false,
      errorCode: lastFailure.errorCode,
      diagnostics: lastFailure.diagnostics
    }, generationAttempts);
  }
  return {
    generatePass1,
    normalizePodcastDrillPass1Input,
    validatePass1Output
  };
}

function buildMockPass1Output(topic, lineCount) {
  const resolvedCount = Number.isFinite(Number(lineCount)) ? Math.max(6, Math.round(Number(lineCount))) : 8;
  // The sample is arranged so that a slice ending at 6, 8, or 12 lines always
  // closes on a non-question statement (content volume is chosen by practiceLength:
  // short=6, normal=8, long=12), keeping every truncated dialogue structurally valid.
  const sample = [
    { speaker: "A", russianMeaning: "У тебя есть планы на эти выходные?", japaneseText: "今週末、何か予定ある？" },
    { speaker: "B", russianMeaning: "Да, утром я встречаюсь с другом.", japaneseText: "うん、朝は友だちに会う予定だよ。" },
    { speaker: "A", russianMeaning: "А что ты будешь делать днём?", japaneseText: "午後は何するの？" },
    { speaker: "B", russianMeaning: "Может, схожу в кафе и почитаю.", japaneseText: "カフェに行って、本を読もうかな。" },
    { speaker: "A", russianMeaning: "Звучит расслабляюще.", japaneseText: "それ、ゆっくりできそうだね。" },
    { speaker: "B", russianMeaning: "Да, жду с нетерпением.", japaneseText: "うん、楽しみにしているんだ。" },
    { speaker: "A", russianMeaning: "Я уберусь в комнате, а потом приготовлю ужин.", japaneseText: "私は部屋を片づけてから、夜ごはんを作るよ。" },
    { speaker: "B", russianMeaning: "Здорово, хороших выходных.", japaneseText: "いいね、週末楽しんで。" },
    { speaker: "A", russianMeaning: "Спасибо, и тебе.", japaneseText: "ありがとう、そっちもね。" },
    { speaker: "B", russianMeaning: "А у тебя есть планы на следующую неделю?", japaneseText: "来週は何か予定ある？" },
    { speaker: "A", russianMeaning: "Хочу записаться на новые курсы.", japaneseText: "新しいクラスを始めたいんだ。" },
    { speaker: "B", russianMeaning: "Звучит замечательно.", japaneseText: "それは素敵だね。" }
  ];

  const lines = sample.slice(0, resolvedCount);
  const mockOutput = {
    title: `Dialogue Practice: ${topic}`,
    topic,
    scenarioRu: "разговор о планах на выходные",
    lines,
    diagnostics: ["mock_output"],
    warnings: []
  };
  return JSON.stringify(mockOutput);
}

module.exports = {
  createPodcastDrillPass1Generator
};
