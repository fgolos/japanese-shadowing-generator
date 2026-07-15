"use strict";

const { buildPodcastDrillPass1Prompt } = require("./podcastDrillPass1PromptBuilder");
const { ERROR_CODES } = require("./constants");
const { validateDialoguePracticeStructuredData } = require("./dialoguePracticeStructuredValidator");
const { createReviewRunner } = require("./itemReviewPipeline");
const {
  DIALOGUE_REVIEW_CHECKS,
  DIALOGUE_REVIEW_FORBIDDEN_FIELDS,
  buildDialogueReviewPrompt,
  buildMockDialogueReviewAllValid
} = require("./dialoguePracticeLinguisticReviewer");
const {
  buildConversationReviewInput,
  createDialogueConversationReviewRunner
} = require("./dialoguePracticeConversationReviewer");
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

function createPodcastDrillPass1Generator(env, options) {
  const adapter = (options && options.adapter) || null;
  const mode = (env && env.GENERATION_MODE) || "mock";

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
      englishMeaning: line.englishMeaning,
      japaneseText: line.japaneseText,
      previousJapaneseText: index > 0 ? list[index - 1].japaneseText : null,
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

  // Build prose-free regeneration feedback for rejected lines: a numeric line
  // position plus the failing check names. The reviewer's free-text reason is
  // deliberately dropped so no reviewer prose reaches the prompt, diagnostics,
  // or persistence.
  function buildLineRejectionFeedback(reviews) {
    const rejected = (Array.isArray(reviews) ? reviews : []).filter((review) => review && review.valid === false);
    return rejected.map((review) => {
      const position = linePositionFromId(review.id);
      const label = position === null ? "line" : `line ${position}`;
      const failing = failingCheckNames(review);
      return failing.length > 0 ? `${label}: ${failing.join(", ")}` : label;
    });
  }

  async function generatePass1(input) {
    const normalized = normalizePodcastDrillPass1Input(input);
    const expectedLineRange = resolveExpectedLineRange();
    const requestedLineCount = resolveDrillContentCount("dialogue", normalized.practiceLength);
    const reviewContextBase = {
      topic: normalized.topic,
      grammarFocus: normalized.grammarFocus,
      learnerBoundaryText: normalized.learnerBoundaryText,
      communicativeObjective: normalized.communicativeObjective,
      bannedConcepts: normalized.bannedConcepts
    };
    const generationAttempts = mode === "mock" ? 1 : 3;

    let rejectionFeedback = [];
    // Prior whole-conversation rejection reason codes (stable, allowlisted). Only
    // these are echoed back to the conversation reviewer, never reviewer prose.
    let conversationRejectionReasonCodes = [];
    let lastFailure = {
      errorCode: "PODCAST_DRILL_PASS1_INVALID_JSON",
      diagnostics: ["PODCAST_DRILL_PASS1_INVALID_JSON"]
    };

    for (let attempt = 1; attempt <= generationAttempts; attempt += 1) {
      const prompt = buildPodcastDrillPass1Prompt(
        normalized.topic,
        normalized.grammarFocus,
        normalized.learnerBoundaryText,
        normalized.bannedConcepts,
        rejectionFeedback,
        requestedLineCount
      );

      let rawOutput;
      if (mode === "mock" || !adapter) {
        rawOutput = buildMockPass1Output(normalized.topic, requestedLineCount);
      } else {
        try {
          const result = await adapter.generatePass1({ prompt, input: normalized });
          rawOutput = result && result.rawOutput ? String(result.rawOutput) : null;
        } catch (error) {
          return {
            ok: false,
            errorCode: error.code || ERROR_CODES.PROVIDER_ERROR,
            diagnostics: [String(error.message || "Provider error")]
          };
        }
      }

      if (!rawOutput) {
        lastFailure = {
          errorCode: "PODCAST_DRILL_PASS1_EMPTY_OUTPUT",
          diagnostics: ["PODCAST_DRILL_PASS1_EMPTY_OUTPUT"]
        };
        if (mode === "mock") {
          return { ok: false, ...lastFailure };
        }
        continue;
      }

      const validation = validatePass1Output(rawOutput, { requiredTopic: normalized.topic });
      if (!validation.valid) {
        lastFailure = { errorCode: validation.errorCode, diagnostics: [validation.errorCode] };
        if (mode === "mock") {
          return { ok: false, ...lastFailure };
        }
        continue;
      }

      const lineCount = validation.parsed.lines.length;
      if (lineCount < expectedLineRange.min || lineCount > expectedLineRange.max) {
        lastFailure = {
          errorCode: "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_COUNT",
          diagnostics: ["PODCAST_DRILL_PASS1_INVALID_DIALOGUE_COUNT"]
        };
        if (mode === "mock") {
          return { ok: false, ...lastFailure };
        }
        continue;
      }

      // Independent linguistic review after Pass 1 structural validation.
      const reviewItems = buildReviewItems(validation.parsed.lines);
      const reviewResult = await dialogueReviewRunner(
        adapter,
        reviewItems,
        { ...reviewContextBase, rejectionFeedback },
        mode
      );

      if (!reviewResult.ok) {
        if (reviewResult.errorCode) {
          // Reviewer unavailable or transport error: fail closed rather than
          // accept unreviewed content.
          return {
            ok: false,
            errorCode: reviewResult.errorCode,
            diagnostics: Array.isArray(reviewResult.diagnostics) && reviewResult.diagnostics.length > 0
              ? reviewResult.diagnostics
              : [reviewResult.errorCode]
          };
        }

        if (!Array.isArray(reviewResult.reviews)) {
          // Malformed reviewer response that survived bounded retries. This is
          // NOT a content verdict, so it STOPS the run (fail closed) rather than
          // triggering dialogue regeneration.
          return {
            ok: false,
            errorCode: ERROR_CODES.PODCAST_DRILL_PASS1_REVIEW_INVALID,
            diagnostics: [`attempt_${attempt}_review_invalid`, "line_review_malformed"]
          };
        }

        // Content rejection: regenerate with bounded, prose-free feedback derived
        // from numeric line positions and failing check names.
        const rejectedCount = reviewResult.reviews.filter((review) => review && review.valid === false).length;
        rejectionFeedback = buildLineRejectionFeedback(reviewResult.reviews);
        lastFailure = {
          errorCode: ERROR_CODES.PODCAST_DRILL_PASS1_REVIEW_REJECTED,
          diagnostics: [
            `attempt_${attempt}_review_rejected`,
            `rejected_line_count=${rejectedCount}`
          ]
        };
        if (mode === "mock" || attempt >= generationAttempts) {
          return {
            ok: false,
            errorCode: ERROR_CODES.PODCAST_DRILL_PASS1_REVIEW_REJECTED,
            diagnostics: [`review_rejected_after_${generationAttempts}_attempts`, ...lastFailure.diagnostics]
          };
        }
        continue;
      }

      // Second gate: whole-conversation review. Runs only once every line has
      // passed per-line review. Failure here blocks acceptance even though all
      // lines are individually valid.
      const conversationInput = buildConversationReviewInput(validation.parsed.lines);
      const conversationReviewResult = await conversationReviewRunner(
        adapter,
        conversationInput,
        {
          ...reviewContextBase,
          scenarioEn: validation.parsed.scenarioEn,
          scenarioJa: validation.parsed.scenarioJa,
          rejectionReasonCodes: conversationRejectionReasonCodes
        },
        mode
      );

      if (!conversationReviewResult.ok) {
        if (conversationReviewResult.errorCode) {
          // Reviewer unavailable or transport error: fail closed rather than
          // accept an unreviewed conversation.
          return {
            ok: false,
            errorCode: conversationReviewResult.errorCode,
            diagnostics: Array.isArray(conversationReviewResult.diagnostics) && conversationReviewResult.diagnostics.length > 0
              ? conversationReviewResult.diagnostics
              : [conversationReviewResult.errorCode]
          };
        }

        if (!conversationReviewResult.review) {
          // Malformed conversation review after bounded retries: STOP (fail
          // closed), never regenerate on an uninterpretable verdict.
          return {
            ok: false,
            errorCode: ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_INVALID,
            diagnostics: [`attempt_${attempt}_conversation_review_invalid`, "conversation_review_malformed"]
          };
        }

        // Content rejection: regenerate with a bounded, stable reason code. The
        // reviewer never returns prose, so only the allowlisted code is threaded.
        const reasonCode = conversationReviewResult.review.reasonCode || "UNNATURAL_CONVERSATION";
        conversationRejectionReasonCodes = [reasonCode];
        rejectionFeedback = [`conversation: ${reasonCode}`];
        lastFailure = {
          errorCode: ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_REJECTED,
          diagnostics: [`attempt_${attempt}_conversation_review_rejected`, `conversation_reason_code=${reasonCode}`]
        };
        if (mode === "mock" || attempt >= generationAttempts) {
          return {
            ok: false,
            errorCode: ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_REJECTED,
            diagnostics: [`conversation_review_rejected_after_${generationAttempts}_attempts`, ...lastFailure.diagnostics]
          };
        }
        continue;
      }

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

    return {
      ok: false,
      errorCode: lastFailure.errorCode,
      diagnostics: lastFailure.diagnostics
    };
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
    { speaker: "A", englishMeaning: "Do you have plans for this weekend?", japaneseText: "今週末、何か予定ある？" },
    { speaker: "B", englishMeaning: "Yeah, I am meeting a friend in the morning.", japaneseText: "うん、朝は友だちに会う予定だよ。" },
    { speaker: "A", englishMeaning: "What will you do in the afternoon?", japaneseText: "午後は何するの？" },
    { speaker: "B", englishMeaning: "I might go to a cafe and read.", japaneseText: "カフェに行って、本を読もうかな。" },
    { speaker: "A", englishMeaning: "That sounds relaxing.", japaneseText: "それ、ゆっくりできそうだね。" },
    { speaker: "B", englishMeaning: "Yeah, I am looking forward to it.", japaneseText: "うん、楽しみにしているんだ。" },
    { speaker: "A", englishMeaning: "I will clean my room, then cook dinner.", japaneseText: "私は部屋を片づけてから、夜ごはんを作るよ。" },
    { speaker: "B", englishMeaning: "Great, have a good weekend.", japaneseText: "いいね、週末楽しんで。" },
    { speaker: "A", englishMeaning: "Thanks, you too.", japaneseText: "ありがとう、そっちもね。" },
    { speaker: "B", englishMeaning: "Do you have any plans for next week?", japaneseText: "来週は何か予定ある？" },
    { speaker: "A", englishMeaning: "I want to start a new class.", japaneseText: "新しいクラスを始めたいんだ。" },
    { speaker: "B", englishMeaning: "That sounds wonderful.", japaneseText: "それは素敵だね。" }
  ];

  const lines = sample.slice(0, resolvedCount);
  const mockOutput = {
    title: `Dialogue Practice: ${topic}`,
    topic,
    scenarioEn: "talking about daily plans",
    scenarioJa: "日常の予定について話す会話",
    lines,
    diagnostics: ["mock_output"],
    warnings: []
  };
  return JSON.stringify(mockOutput);
}

module.exports = {
  createPodcastDrillPass1Generator
};
