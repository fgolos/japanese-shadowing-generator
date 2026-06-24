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
  DIALOGUE_PRACTICE_LINE_RANGE,
  DIALOGUE_PRACTICE_CORE_LINE_COUNT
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
    maxReviewAttempts: 3,
    unavailableErrorCode: ERROR_CODES.PODCAST_DRILL_PASS1_REVIEWER_UNAVAILABLE,
    mockMaker: buildMockDialogueReviewAllValid,
    forbiddenReviewFields: DIALOGUE_REVIEW_FORBIDDEN_FIELDS
  });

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
    const bannedConcepts = Array.isArray(source.bannedConcepts)
      ? source.bannedConcepts
          .map(c => (typeof c === "string" ? c.trim() : ""))
          .filter(c => c)
      : [];

    return {
      topic,
      grammarFocus,
      learnerBoundaryText,
      bannedConcepts,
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

  function sanitizeFeedback(text) {
    return String(text || "").replace(/[\r\n]+/g, " ").trim().slice(0, 200);
  }

  async function generatePass1(input) {
    const normalized = normalizePodcastDrillPass1Input(input);
    const expectedLineRange = resolveExpectedLineRange();
    const reviewContextBase = {
      grammarFocus: normalized.grammarFocus,
      learnerBoundaryText: normalized.learnerBoundaryText,
      bannedConcepts: normalized.bannedConcepts
    };
    const generationAttempts = mode === "mock" ? 1 : 3;

    let rejectionFeedback = [];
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
        rejectionFeedback
      );

      let rawOutput;
      if (mode === "mock" || !adapter) {
        rawOutput = buildMockPass1Output(normalized.topic, DIALOGUE_PRACTICE_CORE_LINE_COUNT);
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
          // Reviewer unavailable, transport error, or malformed after retries:
          // fail closed rather than accept unreviewed content.
          return {
            ok: false,
            errorCode: reviewResult.errorCode,
            diagnostics: Array.isArray(reviewResult.diagnostics) && reviewResult.diagnostics.length > 0
              ? reviewResult.diagnostics
              : [reviewResult.errorCode]
          };
        }

        // Content rejection: regenerate with bounded sanitized feedback.
        const rejected = (Array.isArray(reviewResult.reviews) ? reviewResult.reviews : [])
          .filter((review) => review && review.valid === false)
          .map((review) => sanitizeFeedback(`${review.id}:${review.reason || "rejected"}`));
        rejectionFeedback = rejected;
        lastFailure = {
          errorCode: ERROR_CODES.PODCAST_DRILL_PASS1_REVIEW_REJECTED,
          diagnostics: [
            `attempt_${attempt}_review_rejected`,
            ...(rejected.length > 0 ? [`rejected=${rejected.join("; ")}`] : [])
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

      return {
        ok: true,
        pass1Result: {
          topic: normalized.topic,
          grammarFocus: normalized.grammarFocus,
          learnerBoundary: {
            boundaryText: normalized.learnerBoundaryText,
            bannedConcepts: normalized.bannedConcepts
          },
          targetDurationSec: normalized.targetDurationSec,
          ...validation.parsed,
          diagnostics: [
            ...(Array.isArray(validation.parsed.diagnostics) ? validation.parsed.diagnostics : []),
            ...(Array.isArray(reviewResult.diagnostics) ? reviewResult.diagnostics : [])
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
  const sample = [
    { speaker: "A", englishMeaning: "Do you have plans for this weekend?", japaneseText: "今週末、何か予定ある？" },
    { speaker: "B", englishMeaning: "Yeah, I am meeting a friend in the morning.", japaneseText: "うん、朝は友だちに会う予定だよ。" },
    { speaker: "A", englishMeaning: "What will you do in the afternoon?", japaneseText: "午後は何するの？" },
    { speaker: "B", englishMeaning: "I might go to a cafe and read.", japaneseText: "カフェに行って、本を読もうかな。" },
    { speaker: "A", englishMeaning: "That sounds relaxing.", japaneseText: "それ、ゆっくりできそうだね。" },
    { speaker: "B", englishMeaning: "How about you?", japaneseText: "そっちはどう？" },
    { speaker: "A", englishMeaning: "I will clean my room, then cook dinner.", japaneseText: "私は部屋を片づけてから、夜ごはんを作るよ。" },
    { speaker: "B", englishMeaning: "Great, have a good weekend.", japaneseText: "いいね、週末楽しんで。" },
    { speaker: "A", englishMeaning: "Thanks, you too.", japaneseText: "ありがとう、そっちもね。" },
    { speaker: "B", englishMeaning: "See you next week.", japaneseText: "また来週ね。" },
    { speaker: "A", englishMeaning: "See you.", japaneseText: "またね。" },
    { speaker: "B", englishMeaning: "Bye.", japaneseText: "じゃあね。" }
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
