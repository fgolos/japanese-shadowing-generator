"use strict";

const { buildPodcastDrillPass1Prompt } = require("./podcastDrillPass1PromptBuilder");
const { ERROR_CODES } = require("./constants");

/**
 * Pass 1 core dialogue/scenario generator for podcast drill.
 * Produces anchoring dialogue material and vocabulary/grammar lists.
 * Internal module not exposed at public API.
 */

function createPodcastDrillPass1Generator(env, options) {
  const adapter = (options && options.adapter) || null;
  const mode = (env && env.GENERATION_MODE) || "mock";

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

  function validatePass1Output(rawOutput) {
    if (!rawOutput) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_EMPTY_OUTPUT" };
    }

    let parsed;
    try {
      parsed = JSON.parse(String(rawOutput).trim());
    } catch (_error) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_JSON" };
    }

    if (!Array.isArray(parsed.dialogueLines) || parsed.dialogueLines.length < 1) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_MISSING_DIALOGUE_LINES" };
    }

    if (parsed.dialogueLines.length > 50) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_TOO_MANY_DIALOGUE_LINES" };
    }

    for (const line of parsed.dialogueLines) {
      if (typeof line !== "string" || !line.trim()) {
        return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_LINE" };
      }
    }

    if (!Array.isArray(parsed.anchorVocabulary)) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_MISSING_ANCHOR_VOCABULARY" };
    }

    if (parsed.anchorVocabulary.length < 1 || parsed.anchorVocabulary.length > 50) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_VOCABULARY_COUNT" };
    }

    for (const vocab of parsed.anchorVocabulary) {
      if (typeof vocab !== "string" || !vocab.trim()) {
        return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_VOCABULARY_ITEM" };
      }
    }

    if (!Array.isArray(parsed.anchorGrammar)) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_MISSING_ANCHOR_GRAMMAR" };
    }

    if (parsed.anchorGrammar.length < 1 || parsed.anchorGrammar.length > 50) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_GRAMMAR_COUNT" };
    }

    for (const gram of parsed.anchorGrammar) {
      if (typeof gram !== "string" || !gram.trim()) {
        return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_GRAMMAR_ITEM" };
      }
    }

    return {
      valid: true,
      parsed: {
        dialogueLines: parsed.dialogueLines.map(line => String(line).trim()),
        anchorVocabulary: parsed.anchorVocabulary.map(v => String(v).trim()),
        anchorGrammar: parsed.anchorGrammar.map(g => String(g).trim()),
        diagnostics: Array.isArray(parsed.diagnostics) ? parsed.diagnostics.map(d => String(d || "")).filter(d => d) : [],
        warnings: Array.isArray(parsed.warnings) ? parsed.warnings.map(w => String(w || "")).filter(w => w) : []
      }
    };
  }

  async function generatePass1(input) {
    const normalized = normalizePodcastDrillPass1Input(input);
    const prompt = buildPodcastDrillPass1Prompt(
      normalized.topic,
      normalized.grammarFocus,
      normalized.learnerBoundaryText,
      normalized.bannedConcepts,
      normalized.targetDurationSec
    );

    let rawOutput;
    if (mode === "mock" || !adapter) {
      rawOutput = buildMockPass1Output(normalized.topic);
    } else {
      try {
        const result = await adapter.generatePass1({
          prompt,
          input: normalized
        });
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
      return {
        ok: false,
        errorCode: "PODCAST_DRILL_PASS1_EMPTY_OUTPUT",
        diagnostics: ["No output from provider"]
      };
    }

    const validation = validatePass1Output(rawOutput);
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
        topic: normalized.topic,
        grammarFocus: normalized.grammarFocus,
        learnerBoundary: {
          boundaryText: normalized.learnerBoundaryText,
          bannedConcepts: normalized.bannedConcepts
        },
        ...validation.parsed
      }
    };
  }

  return {
    generatePass1,
    normalizePodcastDrillPass1Input,
    validatePass1Output
  };
}

function buildMockPass1Output(topic) {
  const mockOutput = {
    dialogueLines: [
      "今日は何をしますか。",
      "週末は家で勉強します。",
      "朝は8時に起きます。",
      "毎日、学校に行きます。",
      "午後は友達と話します。",
      "夜は本を読んだり、映画を見たりします。",
      "明日は天気がいいです。",
      "来週、旅行に行きます。"
    ],
    anchorVocabulary: [
      "今日",
      "何",
      "週末",
      "家",
      "勉強",
      "朝",
      "時に",
      "起きる",
      "毎日",
      "学校",
      "午後",
      "友達",
      "話す"
    ],
    anchorGrammar: [
      "～ます (polite present)",
      "～たり～たり (list actions)",
      "～に (at/in time)",
      "毎～ (every)",
      "～は～ (topic marking)"
    ],
    diagnostics: ["mock_output"],
    warnings: []
  };
  return JSON.stringify(mockOutput);
}

module.exports = {
  createPodcastDrillPass1Generator
};
