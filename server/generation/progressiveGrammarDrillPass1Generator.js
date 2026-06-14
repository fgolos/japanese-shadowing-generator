"use strict";

const { buildProgressiveGrammarDrillPass1Prompt } = require("./progressiveGrammarDrillPass1PromptBuilder");
const { stripMarkdownFence } = require("./providerAdapter");
const { ERROR_CODES } = require("./constants");

function createProgressiveGrammarDrillPass1Generator(env, options) {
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

  function validateOutput(rawOutput) {
    if (!rawOutput) {
      return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_EMPTY_OUTPUT" };
    }

    let parsed;
    try {
      parsed = JSON.parse(stripMarkdownFence(rawOutput));
    } catch (_error) {
      return { valid: false, errorCode: "PROGRESSIVE_GRAMMAR_DRILL_PASS1_INVALID_JSON" };
    }

    if (!Array.isArray(parsed.sentencePairs) || parsed.sentencePairs.length < 4 || parsed.sentencePairs.length > 8) {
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
    const prompt = buildProgressiveGrammarDrillPass1Prompt(normalized);

    let rawOutput;
    if (mode === "mock" || !adapter) {
      rawOutput = JSON.stringify({
        sentencePairs: [
          {
            englishMeaning: "On weekends, I watch movies and read books.",
            japaneseSentence: "週末は映画を見たり、本を読んだりします。",
            estimatedJapaneseSpeechDurationMs: 2600
          },
          {
            englishMeaning: "In the morning, I do homework and listen to audio.",
            japaneseSentence: "朝は宿題をしたり、音声を聞いたりします。",
            estimatedJapaneseSpeechDurationMs: 2500
          },
          {
            englishMeaning: "At night, I cook and write my diary.",
            japaneseSentence: "夜は料理をしたり、日記を書いたりします。",
            estimatedJapaneseSpeechDurationMs: 2500
          },
          {
            englishMeaning: "On holidays, I walk in the park and take photos.",
            japaneseSentence: "休みの日は公園を歩いたり、写真を撮ったりします。",
            estimatedJapaneseSpeechDurationMs: 2800
          }
        ],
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

    const validation = validateOutput(rawOutput);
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
