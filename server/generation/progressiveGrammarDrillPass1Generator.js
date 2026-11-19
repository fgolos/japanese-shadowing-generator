"use strict";

const { buildProgressiveGrammarDrillPass1Prompt } = require("./progressiveGrammarDrillPass1PromptBuilder");
const { resolvePracticeLength, resolveDrillContentCount } = require("./drillCoreProfiles");
const { stripMarkdownFence } = require("./providerAdapter");
const { ERROR_CODES } = require("./constants");
const { detectJapaneseMetaLanguage, detectRussianMeaningProblem } = require("./progressiveSentencePolicy");
const { createReviewRunner } = require("./itemReviewPipeline");
const {
  PROGRESSIVE_REVIEW_CHECKS,
  buildProgressiveReviewPrompt,
  buildMockProgressiveReviewAllValid
} = require("./progressiveDrillLinguisticReviewer");

// Bounds on the grammar-agnostic evidence-span contract (PART A). These cap the
// number and length of spans regardless of which grammar target is requested.
const MAX_EVIDENCE_SPANS = 6;
const MAX_EVIDENCE_SPAN_LENGTH = 40;

// Independent linguistic reviewer for progressive sentence pairs. All grammar
// correctness judgement lives here; the generator's deterministic validation
// only proves structural facts about the evidence spans (PART B/C).
const progressiveReviewRunner = createReviewRunner({
  reviewerMethod: "reviewProgressiveGrammarDrill",
  promptBuilder: (context, items) => buildProgressiveReviewPrompt(context, items),
  requiredChecks: PROGRESSIVE_REVIEW_CHECKS,
  maxReviewAttempts: 3,
  unavailableErrorCode: ERROR_CODES.PROGRESSIVE_GRAMMAR_DRILL_REVIEWER_UNAVAILABLE,
  mockMaker: buildMockProgressiveReviewAllValid,
  forbiddenReviewFields: ["russianMeaning", "japaneseSentence", "targetEvidenceSpansJa"]
});

function createProgressiveGrammarDrillPass1Generator(env, options) {
    // The unique core set size is chosen by the content-volume mode
    // (practiceLength: short/normal/long). It does NOT target an exact runtime;
    // additional unique sentences are only ever produced by selecting a larger
    // content-volume mode, never by replaying existing content.
    function resolveExpectedPairCount(practiceLength) {
      return resolveDrillContentCount("progressive", practiceLength);
    }

  const adapter = (options && options.adapter) || null;
  const mode = (env && env.GENERATION_MODE) || "mock";

  // Grammar-agnostic evidence-span validation (PART A/B). Proves only structural
  // facts: spans are present, each is an exact substring of the sentence, spans
  // appear in sentence order, and count/length are bounded. It makes NO claim
  // about whether the grammar target is linguistically correct — that is the
  // reviewer's job.
  function validateEvidenceSpans(japaneseSentence, spans) {
    const sentence = String(japaneseSentence || "");
    if (!Array.isArray(spans) || spans.length === 0) {
      return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_MISSING_EVIDENCE" };
    }
    if (spans.length > MAX_EVIDENCE_SPANS) {
      return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_EVIDENCE" };
    }

    let searchFrom = 0;
    for (const rawSpan of spans) {
      if (typeof rawSpan !== "string") {
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_EVIDENCE" };
      }
      const span = rawSpan;
      if (span.length === 0 || span.length > MAX_EVIDENCE_SPAN_LENGTH) {
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_EVIDENCE" };
      }
      // Each span must be copied EXACTLY from the sentence.
      const foundAt = sentence.indexOf(span, searchFrom);
      if (foundAt < 0) {
        // Distinguish "absent entirely" from "present but out of order".
        if (sentence.indexOf(span) < 0) {
          return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_EVIDENCE" };
        }
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_EVIDENCE_OUT_OF_ORDER" };
      }
      // Discontinuous constructions are supported via multiple spans; the next
      // span must start at or after the end of the current one (sentence order).
      searchFrom = foundAt + span.length;
    }

    return { valid: true };
  }

  function countNonDecreasingLengths(pairs) {
    const lengths = (Array.isArray(pairs) ? pairs : []).map((pair) =>
      String(pair && pair.japaneseSentence || "").replace(/\s+/g, "").length
    );
    let nonDecreasing = 0;
    for (let i = 1; i < lengths.length; i += 1) {
      if (lengths[i] >= lengths[i - 1]) {
        nonDecreasing += 1;
      }
    }
    return nonDecreasing;
  }

  // Grammar-agnostic complexity signal (PART D). Uses only surface features that
  // apply to any target: sentence length and punctuation/clause-boundary count.
  // It does NOT inspect any specific grammar construction.
  function extractSentenceComplexityFeatures(sentence) {
    const value = String(sentence || "").trim();
    const compact = value.replace(/\s+/g, "");
    const charCount = compact.length;
    const clauseBoundaryCount = (value.match(/[、，,；;]/g) || []).length;

    return {
      charCount,
      clauseBoundaryCount
    };
  }

  function sentenceComplexityScore(sentence) {
    const features = extractSentenceComplexityFeatures(sentence);
    return features.charCount + (features.clauseBoundaryCount * 4);
  }

  function countNonDecreasingScores(scores) {
    let nonDecreasing = 0;
    for (let index = 1; index < scores.length; index += 1) {
      if (scores[index] >= scores[index - 1]) {
        nonDecreasing += 1;
      }
    }
    return nonDecreasing;
  }

  function hasStrongProgression(pairs) {
    if (!Array.isArray(pairs) || pairs.length < 4) {
      return true;
    }

    const scores = pairs.map((pair) => sentenceComplexityScore(pair && pair.japaneseSentence));
    const threshold = Math.ceil((scores.length - 1) * 0.75);
    const nonDecreasing = countNonDecreasingScores(scores);
    const minScore = Math.min(...scores);
    const maxScore = Math.max(...scores);
    const spread = maxScore - minScore;

    const firstWindowSize = Math.max(2, Math.floor(scores.length / 3));
    const lastWindowSize = Math.max(2, Math.floor(scores.length / 3));
    const firstWindow = scores.slice(0, firstWindowSize);
    const lastWindow = scores.slice(scores.length - lastWindowSize);
    const firstMean = firstWindow.reduce((sum, value) => sum + value, 0) / firstWindow.length;
    const lastMean = lastWindow.reduce((sum, value) => sum + value, 0) / lastWindow.length;

    return nonDecreasing >= threshold && spread >= 10 && (lastMean - firstMean) >= 8;
  }

  function sortPairsForProgression(pairs) {
    return (Array.isArray(pairs) ? pairs : []).slice().sort((left, right) => {
      const leftScore = sentenceComplexityScore(left && left.japaneseSentence);
      const rightScore = sentenceComplexityScore(right && right.japaneseSentence);
      if (leftScore !== rightScore) {
        return leftScore - rightScore;
      }

      const leftLen = String(left && left.japaneseSentence || "").replace(/\s+/g, "").length;
      const rightLen = String(right && right.japaneseSentence || "").replace(/\s+/g, "").length;
      if (leftLen !== rightLen) {
        return leftLen - rightLen;
      }
      const leftMeaningLen = String(left && left.russianMeaning || "").length;
      const rightMeaningLen = String(right && right.russianMeaning || "").length;
      if (leftMeaningLen !== rightMeaningLen) {
        return leftMeaningLen - rightMeaningLen;
      }
      return String(left && left.japaneseSentence || "").localeCompare(String(right && right.japaneseSentence || ""), "ja");
    });
  }

  function normalizeInput(input) {
    const source = input && typeof input === "object" ? input : {};
    const grammarTarget = String(source.grammarTarget || "").trim();
    const learnerLevel = String(source.learnerLevel || "").trim();
    // A scope the learner stated replaces the level: exactly one of them is used.
    const learnerScope = String(source.learnerScope || "").trim();
    if (!grammarTarget) {
      const error = new Error("grammarTarget is required for progressive grammar drill pass1");
      error.code = "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INPUT_INVALID";
      throw error;
    }
    if (!learnerLevel && !learnerScope) {
      const error = new Error("learnerLevel or learnerScope is required for progressive grammar drill pass1");
      error.code = "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INPUT_INVALID";
      throw error;
    }

    const targetDurationSec = Number(source.targetDurationSec);
    const duration = Number.isFinite(targetDurationSec) && targetDurationSec > 0 ? Math.round(targetDurationSec) : 300;
    const practiceLength = resolvePracticeLength(source);

    return {
      topic: String(source.topic || "").trim(),
      grammarTarget,
      ...(learnerScope ? { learnerScope } : { learnerLevel }),
      targetDurationSec: duration,
      practiceLength,
      topicPreferences: Array.isArray(source.topicPreferences) ? source.topicPreferences : []
    };
  }

  function validateOutput(rawOutput, expectedPairCount, grammarTarget) {
    if (!rawOutput) {
      return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_EMPTY_OUTPUT" };
    }

    let parsed;
    try {
      parsed = JSON.parse(stripMarkdownFence(rawOutput));
    } catch (_error) {
      return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_JSON" };
    }

    const explicitExpectedPairCount = parsed && typeof parsed === "object" && Number.isFinite(Number(parsed.targetPairCount))
      ? Math.round(Number(parsed.targetPairCount))
      : null;

    if (!Array.isArray(parsed.sentencePairs) || parsed.sentencePairs.length < 4 || parsed.sentencePairs.length > 24) {
      return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_PAIR_COUNT" };
    }

    const effectiveExpectedPairCount = Number.isFinite(Number(expectedPairCount))
      ? Math.round(Number(expectedPairCount))
      : explicitExpectedPairCount;

    if (effectiveExpectedPairCount !== null && parsed.sentencePairs.length !== effectiveExpectedPairCount) {
      return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_PAIR_COUNT" };
    }

    const pairs = [];
    const seenPairKeys = new Set();
    const seenJapanese = new Set();
    for (let index = 0; index < parsed.sentencePairs.length; index += 1) {
      const pair = parsed.sentencePairs[index] && typeof parsed.sentencePairs[index] === "object"
        ? parsed.sentencePairs[index]
        : null;
      if (!pair) {
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_PAIR" };
      }
      const russianMeaning = String(pair.russianMeaning || "").trim();
      const japaneseSentence = String(pair.japaneseSentence || "").trim();
      if (!russianMeaning || !japaneseSentence) {
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_PAIR" };
      }
      // The meaning is spoken by the Russian narrator, so a non-Russian cue (for
      // example a leftover English meaning) must never reach the episode.
      if (detectRussianMeaningProblem(russianMeaning)) {
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_MEANING" };
      }
      if (detectJapaneseMetaLanguage(japaneseSentence)) {
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_META_TALK" };
      }

      const rawSpans = Array.isArray(pair.targetEvidenceSpansJa) ? pair.targetEvidenceSpansJa : null;
      if (rawSpans === null) {
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_MISSING_EVIDENCE" };
      }
      // Evidence spans are validated against the ORIGINAL (untrimmed) sentence so
      // that an exact-substring match is meaningful.
      const evidenceCheck = validateEvidenceSpans(String(pair.japaneseSentence || ""), rawSpans);
      if (!evidenceCheck.valid) {
        return { valid: false, errorCode: evidenceCheck.errorCode };
      }
      const evidenceSpans = rawSpans.map((span) => String(span));

      const pairKey = `${russianMeaning}::${japaneseSentence}`;
      if (seenPairKeys.has(pairKey) || seenJapanese.has(japaneseSentence)) {
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_DUPLICATE_PAIR" };
      }
      seenPairKeys.add(pairKey);
      seenJapanese.add(japaneseSentence);

      const estimated = Number(pair.estimatedJapaneseSpeechDurationMs);
      pairs.push({
        russianMeaning,
        japaneseSentence,
        targetEvidenceSpansJa: evidenceSpans,
        estimatedJapaneseSpeechDurationMs: Number.isFinite(estimated) && estimated > 0 ? Math.round(estimated) : null
      });
    }

    // If provider order is weak, recover by sorting pairs for complexity
    // progression. Progression is a grammar-agnostic, best-effort signal: a weak
    // ordering is repaired and flagged with a warning, never a hard rejection.
    let normalizedPairs = pairs;
    const warnings = Array.isArray(parsed.warnings) ? parsed.warnings.map((w) => String(w || "")).filter(Boolean) : [];
    if (pairs.length >= 3) {
      const threshold = Math.floor((pairs.length - 1) * 0.6);
      const nonDecreasingLengths = countNonDecreasingLengths(pairs);
      const strongProgression = hasStrongProgression(pairs);
      if (nonDecreasingLengths < threshold || !strongProgression) {
        normalizedPairs = sortPairsForProgression(pairs);
        if (!warnings.includes("PROGRESSIVE_GRAMMAR_DRILL_PASS1_WEAK_PROGRESSION_REPAIRED")) {
          warnings.push("PROGRESSIVE_GRAMMAR_DRILL_PASS1_WEAK_PROGRESSION_REPAIRED");
        }
      }
    }

    return {
      valid: true,
      parsed: {
        sentencePairs: normalizedPairs,
        diagnostics: Array.isArray(parsed.diagnostics) ? parsed.diagnostics.map((d) => String(d || "")).filter(Boolean) : [],
        warnings
      }
    };
  }

  // Generic time/place context prefixes for the mock fixture. These are ordinary
  // setting phrases (not grammar constructions) of gradually increasing length so
  // the mock output exhibits a simple complexity progression. There is no list of
  // recognized grammar targets here.
  const MOCK_CONTEXT_PREFIXES = [
    "朝に", "昼に", "夜に", "週末に", "休みの日に", "旅行のときに",
    "放課後に", "仕事のあとに", "天気がいい日に", "雨の日の午後に",
    "時間があるときに", "友だちと会うときに", "新しい場所へ行くときに",
    "家でゆっくりしているときに", "近くの公園を歩いているときに",
    "授業がすべて終わったあとに", "出かける前の静かな時間に", "夜おそく寝る前のひとときに"
  ];

  // Extracts a representative Japanese token from the requested grammar target so
  // the mock fixture can embed it verbatim and report it as the evidence span.
  // This works for ANY real grammar string by reusing the target's own
  // characters; it does not enumerate or recognize specific grammar points. For
  // labels without Japanese characters a neutral fallback ending is used.
  function extractMockEvidenceToken(grammarTarget) {
    const runs = (String(grammarTarget || "").match(/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF々ヶ]+/g) || [])
      .map((value) => String(value || "").trim())
      .filter(Boolean);
    if (runs.length === 0) {
      return "ます";
    }
    return runs.sort((left, right) => right.length - left.length)[0];
  }

  // Builds deterministic, validator-clean sentence pairs for mock generation.
  //
  // This is a clearly identified GENERIC fixture: it embeds a token taken from
  // whatever grammar target was requested into neutral context sentences and
  // reports that token as the evidence span. It supports arbitrary targets and
  // makes no claim that only one grammar target is supported. Real, provider-
  // backed generation produces genuine sentences for arbitrary targets.
  function buildMockSentencePairs(expectedPairCount, grammarTarget) {
    const count = Number.isFinite(Number(expectedPairCount)) && Number(expectedPairCount) > 0
      ? Math.min(MOCK_CONTEXT_PREFIXES.length, Math.round(Number(expectedPairCount)))
      : MOCK_CONTEXT_PREFIXES.length;
    const token = extractMockEvidenceToken(grammarTarget);

    const pairs = [];
    for (let index = 0; index < count; index += 1) {
      const prefix = MOCK_CONTEXT_PREFIXES[index];
      const japaneseSentence = `${prefix}${token}。`;
      pairs.push({
        russianMeaning: `Пример ${index + 1} для выбранной грамматической модели.`,
        japaneseSentence,
        targetEvidenceSpansJa: [token],
        estimatedJapaneseSpeechDurationMs: 2400 + (index * 120)
      });
    }
    return { ok: true, pairs };
  }

  function buildReviewItems(sentencePairs) {
    return (Array.isArray(sentencePairs) ? sentencePairs : []).map((pair, index) => ({
      id: `ps-pair-${index + 1}`,
      russianMeaning: pair.russianMeaning,
      japaneseSentence: pair.japaneseSentence,
      targetEvidenceSpansJa: Array.isArray(pair.targetEvidenceSpansJa) ? pair.targetEvidenceSpansJa : []
    }));
  }

  async function generatePass1(input) {
    const normalized = normalizeInput(input);
    const expectedPairCount = resolveExpectedPairCount(normalized.practiceLength);
    const generationAttempts = mode === "mock" ? 1 : 3;

    let lastFailureDiagnostics = ["progressive_generation_failed"];
    let rejectionFeedback = [];

    for (let attempt = 1; attempt <= generationAttempts; attempt += 1) {
      // Reviewer rejection feedback from a prior attempt is folded directly into
      // the prompt so the provider sees the correction. We do not depend on a
      // separate adapter property, which providerAdapter would ignore.
      const prompt = buildProgressiveGrammarDrillPass1Prompt({
        ...normalized,
        requestedPairCount: expectedPairCount,
        rejectionFeedback
      });

      let rawOutput;
      if (mode === "mock" || !adapter) {
        const mockPairs = buildMockSentencePairs(expectedPairCount, normalized.grammarTarget);
        rawOutput = JSON.stringify({
          sentencePairs: mockPairs.pairs,
          diagnostics: ["mock_progressive_pairs"],
          warnings: []
        });
      } else {
        try {
          const providerResult = await adapter.generatePass1({
            prompt,
            input: normalized
          });
          rawOutput = providerResult && providerResult.rawOutput ? String(providerResult.rawOutput) : null;
        } catch (error) {
          // Transport-style failures are not retried here; fail closed.
          return {
            ok: false,
            errorCode: error.code || ERROR_CODES.PROVIDER_ERROR,
            diagnostics: [String(error.message || "Provider error")]
          };
        }
      }

      const validation = validateOutput(rawOutput, expectedPairCount, normalized.grammarTarget);
      if (!validation.valid) {
        lastFailureDiagnostics = [`attempt_${attempt}_${validation.errorCode}`];
        if (mode === "mock" || attempt >= generationAttempts) {
          return {
            ok: false,
            errorCode: validation.errorCode,
            diagnostics: [validation.errorCode]
          };
        }
        continue;
      }

      const reviewItems = buildReviewItems(validation.parsed.sentencePairs);
      const reviewContext = {
        grammarTarget: normalized.grammarTarget,
        ...(normalized.learnerScope
          ? { learnerScope: normalized.learnerScope }
          : { learnerLevel: normalized.learnerLevel }),
        practiceLength: normalized.practiceLength
      };
      const reviewResult = await progressiveReviewRunner(adapter, reviewItems, reviewContext, mode);

      if (!reviewResult.ok) {
        // A reviewer-unavailable/transport failure carries an errorCode: fail
        // closed immediately rather than accepting unreviewed content.
        if (reviewResult.errorCode) {
          return {
            ok: false,
            errorCode: reviewResult.errorCode,
            diagnostics: Array.isArray(reviewResult.diagnostics) && reviewResult.diagnostics.length > 0
              ? reviewResult.diagnostics
              : [reviewResult.errorCode]
          };
        }

        // Otherwise the reviewer rejected content: regenerate with concise
        // structured feedback up to the bounded attempt count. The raw reviewer
        // reasons are retained ONLY in private regeneration feedback; public
        // diagnostics expose stable codes, internal item IDs, and a count.
        const rejected = (Array.isArray(reviewResult.reviews) ? reviewResult.reviews : [])
          .filter((review) => review && review.valid === false)
          .map((review) => `${review.id}:${review.reason || "rejected"}`);
        rejectionFeedback = rejected;
        const rejectedIds = (Array.isArray(reviewResult.reviews) ? reviewResult.reviews : [])
          .filter((review) => review && review.valid === false)
          .map((review) => review && review.id)
          .filter((id) => typeof id === "string" && id.length > 0);
        lastFailureDiagnostics = [
          `attempt_${attempt}_review_rejected`,
          `rejected_count=${rejectedIds.length}`,
          ...rejectedIds.map((id) => `review_rejected item_id=${id}`),
          ...(Array.isArray(reviewResult.diagnostics) ? reviewResult.diagnostics : [])
        ];
        if (attempt >= generationAttempts) {
          return {
            ok: false,
            errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_REVIEW_REJECTED",
            diagnostics: [
              `review_rejected_after_${generationAttempts}_attempts`,
              ...lastFailureDiagnostics
            ]
          };
        }
        continue;
      }

      return {
        ok: true,
        pass1Result: {
          ...normalized,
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
      errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_GENERATION_INVALID",
      diagnostics: [`generation_failed_after_${generationAttempts}_attempts`, ...lastFailureDiagnostics]
    };
  }

  return {
    normalizeInput,
    validateOutput,
    generatePass1
  };
}

module.exports = {
  createProgressiveGrammarDrillPass1Generator
};
