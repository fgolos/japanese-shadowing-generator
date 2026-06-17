"use strict";

const { buildTextbookExerciseDrillPrompt } = require("./textbookExerciseDrillPromptBuilder");
const { buildTextbookExerciseDrillEpisode } = require("./textbookExerciseDrillEpisodeBuilder");
const { stripMarkdownFence } = require("./providerAdapter");
const { ERROR_CODES } = require("./constants");

function validateDrillOutputShape(parsed) {
  if (!parsed || typeof parsed !== "object") {
    return { valid: false };
  }
  if (!Array.isArray(parsed.items) || parsed.items.length === 0) {
    return { valid: false };
  }

  const normalizedItems = [];
  for (const item of parsed.items) {
    const englishMeaning = String(item && item.englishMeaning || "").trim();
    const sourcePromptJa = String(item && item.sourcePromptJa || "").trim();
    const answerJa = String(item && item.answerJa || "").trim();
    if (!englishMeaning || !sourcePromptJa || !answerJa) {
      return { valid: false };
    }
    normalizedItems.push({
      id: String(item && item.id || "").trim() || `item-${normalizedItems.length + 1}`,
      englishMeaning,
      sourcePromptJa,
      answerJa
    });
  }

  return {
    valid: true,
    items: normalizedItems
  };
}

function createTextbookExerciseDrillGenerator(env, options) {
  const cfg = options || {};
  const adapter = cfg.adapter || null;
  const mode = String((env && env.GENERATION_MODE) || "mock").trim().toLowerCase();

  async function generate(input) {
    const source = input && typeof input === "object" ? input : {};
    const analysis = source.analysis && typeof source.analysis === "object" ? source.analysis : null;
    if (!analysis) {
      return { ok: false, errorCode: ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID, diagnostics: ["analysis missing"] };
    }

    let drillAnalysis = analysis;

    if (mode !== "mock" && adapter && typeof adapter.generatePass1 === "function") {
      const prompt = buildTextbookExerciseDrillPrompt({
        analysis,
        targetDurationSec: source.targetDurationSec
      });

      try {
        const providerResult = await adapter.generatePass1({
          prompt,
          input: {
            requestedTopic: source.topic || "textbook exercise drill"
          }
        });

        const parsed = JSON.parse(stripMarkdownFence(providerResult && providerResult.rawOutput));
        const shape = validateDrillOutputShape(parsed);
        if (!shape.valid) {
          return {
            ok: false,
            errorCode: ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
            diagnostics: ["provider drill output shape invalid"]
          };
        }

        drillAnalysis = {
          ...analysis,
          items: shape.items
        };
      } catch (_error) {
        return {
          ok: false,
          errorCode: ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
          diagnostics: ["provider drill generation failed"]
        };
      }
    }

    return {
      ok: true,
      episode: buildTextbookExerciseDrillEpisode({
        analysis: drillAnalysis,
        topic: source.topic,
        targetDurationSec: source.targetDurationSec,
        optionalInstruction: source.optionalInstruction
      }),
      diagnostics: [mode === "mock" ? "MOCK_TEXTBOOK_DRILL" : "REAL_TEXTBOOK_DRILL"]
    };
  }

  return {
    generate
  };
}

module.exports = {
  createTextbookExerciseDrillGenerator,
  validateDrillOutputShape
};
