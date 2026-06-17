"use strict";

const { buildProgressiveGrammarDrillPass1Prompt } = require("./progressiveGrammarDrillPass1PromptBuilder");
const { stripMarkdownFence } = require("./providerAdapter");
const { ERROR_CODES } = require("./constants");

function createProgressiveGrammarDrillPass1Generator(env, options) {
    function resolveExpectedPairCount(targetDurationSec) {
      if (targetDurationSec <= 180) {
        return 8;
      }
      if (targetDurationSec <= 300) {
        return 12;
      }
      return 17;
    }

  const adapter = (options && options.adapter) || null;
  const mode = (env && env.GENERATION_MODE) || "mock";

  function normalizeInput(input) {
    const source = input && typeof input === "object" ? input : {};
    const grammarTarget = String(source.grammarTarget || "").trim();
    const learnerLevel = String(source.learnerLevel || "").trim();
    if (!grammarTarget) {
      const error = new Error("grammarTarget is required for progressive grammar drill pass1");
      error.code = "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INPUT_INVALID";
      throw error;
    }
    if (!learnerLevel) {
      const error = new Error("learnerLevel is required for progressive grammar drill pass1");
      error.code = "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INPUT_INVALID";
      throw error;
    }

    const targetDurationSec = Number(source.targetDurationSec);
    const duration = Number.isFinite(targetDurationSec) && targetDurationSec > 0 ? Math.round(targetDurationSec) : 300;

    return {
      topic: String(source.topic || "").trim(),
      grammarTarget,
      learnerLevel,
      targetDurationSec: duration,
      topicPreferences: Array.isArray(source.topicPreferences) ? source.topicPreferences : []
    };
  }

  function validateOutput(rawOutput, expectedPairCount) {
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
    for (let index = 0; index < parsed.sentencePairs.length; index += 1) {
      const pair = parsed.sentencePairs[index] && typeof parsed.sentencePairs[index] === "object"
        ? parsed.sentencePairs[index]
        : null;
      if (!pair) {
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_PAIR" };
      }
      const englishMeaning = String(pair.englishMeaning || "").trim();
      const japaneseSentence = String(pair.japaneseSentence || "").trim();
      if (!englishMeaning || !japaneseSentence) {
        return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_PAIR" };
      }

      const estimated = Number(pair.estimatedJapaneseSpeechDurationMs);
      pairs.push({
        englishMeaning,
        japaneseSentence,
        estimatedJapaneseSpeechDurationMs: Number.isFinite(estimated) && estimated > 0 ? Math.round(estimated) : null
      });
    }

    return {
      valid: true,
      parsed: {
        sentencePairs: pairs,
        diagnostics: Array.isArray(parsed.diagnostics) ? parsed.diagnostics.map((d) => String(d || "")).filter(Boolean) : [],
        warnings: Array.isArray(parsed.warnings) ? parsed.warnings.map((w) => String(w || "")).filter(Boolean) : []
      }
    };
  }

  async function generatePass1(input) {
    const normalized = normalizeInput(input);
    const expectedPairCount = resolveExpectedPairCount(normalized.targetDurationSec);
    const prompt = buildProgressiveGrammarDrillPass1Prompt(normalized);

    let rawOutput;
    if (mode === "mock" || !adapter) {
      const basePairs = [
        {
          englishMeaning: "I speak naturally in daily conversation.",
          japaneseSentence: "日常会話で自然に話します。",
          estimatedJapaneseSpeechDurationMs: 2600
        },
        {
          englishMeaning: "I want to speak smoothly at work and school.",
          japaneseSentence: "仕事や学校でもなめらかに話したいです。",
          estimatedJapaneseSpeechDurationMs: 2700
        },
        {
          englishMeaning: "I stay mindful while speaking.",
          japaneseSentence: "話すときに相手への伝わり方を意識します。",
          estimatedJapaneseSpeechDurationMs: 2400
        },
        {
          englishMeaning: "I communicate clearly in different situations.",
          japaneseSentence: "いろいろな場面でわかりやすく伝えます。",
          estimatedJapaneseSpeechDurationMs: 2500
        }
      ];
      const pairs = [];
      for (let index = 0; index < expectedPairCount; index += 1) {
        const base = basePairs[index % basePairs.length];
        pairs.push({
          englishMeaning: `${base.englishMeaning} (${index + 1})`,
          japaneseSentence: `${base.japaneseSentence}${index + 1}。`,
          estimatedJapaneseSpeechDurationMs: base.estimatedJapaneseSpeechDurationMs
        });
      }

      rawOutput = JSON.stringify({
        sentencePairs: pairs,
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
        return {
          ok: false,
          errorCode: error.code || ERROR_CODES.PROVIDER_ERROR,
          diagnostics: [String(error.message || "Provider error")]
        };
      }
    }

    const validation = validateOutput(rawOutput, expectedPairCount);
    if (!validation.valid) {
      return {
        ok: false,
        errorCode: validation.errorCode,
        diagnostics: [validation.errorCode]
      };
    }

    return {
      ok: true,
      pass1Result: {
        ...normalized,
        ...validation.parsed
      }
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
