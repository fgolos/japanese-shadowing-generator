"use strict";

const { buildTextbookExerciseDrillPrompt } = require("./textbookExerciseDrillPromptBuilder");
const { buildTextbookExerciseDrillEpisode } = require("./textbookExerciseDrillEpisodeBuilder");
const { stripMarkdownFence } = require("./providerAdapter");
const { ERROR_CODES } = require("./constants");

function extractFirstJsonObject(text) {
  const source = String(text || "");
  const startIndex = source.indexOf("{");
  if (startIndex < 0) {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = startIndex; index < source.length; index += 1) {
    const ch = source[index];

    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === "{") {
      depth += 1;
      continue;
    }

    if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startIndex, index + 1);
      }
    }
  }

  return null;
}

function parseProviderDrillJson(rawOutput) {
  const normalized = stripMarkdownFence(String(rawOutput || "")).trim();
  if (!normalized) {
    throw new Error("empty provider response");
  }

  try {
    return JSON.parse(normalized);
  } catch (_error) {
    const extracted = extractFirstJsonObject(normalized);
    if (!extracted) {
      throw new Error("non-json provider response");
    }
    return JSON.parse(extracted);
  }
}

function pickFirstNonEmptyString(obj, keys) {
  const source = obj && typeof obj === "object" ? obj : {};
  const keyList = Array.isArray(keys) ? keys : [];
  for (const key of keyList) {
    const value = String(source && source[key] || "").trim();
    if (value) {
      return value;
    }
  }
  return "";
}

function resolveProviderItemsArray(parsed) {
  const source = parsed && typeof parsed === "object" ? parsed : null;
  if (!source) {
    return null;
  }

  if (Array.isArray(source.items)) {
    return source.items;
  }
  if (Array.isArray(source.drillItems)) {
    return source.drillItems;
  }
  if (Array.isArray(source.transformationItems)) {
    return source.transformationItems;
  }
  if (Array.isArray(source.drill_items)) {
    return source.drill_items;
  }

  if (source.drill && typeof source.drill === "object") {
    const nested = source.drill;
    if (Array.isArray(nested.items)) {
      return nested.items;
    }
    if (Array.isArray(nested.transformationItems)) {
      return nested.transformationItems;
    }
  }

  return null;
}

function validateDrillOutputShape(parsed) {
  if (!parsed || typeof parsed !== "object") {
    return { valid: false, reason: "root must be an object" };
  }
  const items = resolveProviderItemsArray(parsed);
  if (!Array.isArray(items) || items.length === 0) {
    return { valid: false, reason: "items must be a non-empty array" };
  }

  const normalizedItems = [];
  for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
    const item = items[itemIndex];
    const englishMeaning = pickFirstNonEmptyString(item, [
      "englishMeaning",
      "english",
      "meaningEnglish",
      "meaning_en"
    ]);
    const sourcePromptJa = pickFirstNonEmptyString(item, [
      "sourcePromptJa",
      "sourceJapanese",
      "sourceJa",
      "promptJapanese",
      "promptJa",
      "source_sentence_ja",
      "source"
    ]);
    const answerJa = pickFirstNonEmptyString(item, [
      "answerJa",
      "answerJapanese",
      "targetJapanese",
      "targetJa",
      "plainJapanese",
      "answer_sentence_ja",
      "answer"
    ]);
    if (!englishMeaning || !sourcePromptJa || !answerJa) {
      return {
        valid: false,
        reason: `items[${itemIndex}] must include englishMeaning, sourcePromptJa, and answerJa`
      };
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

function looksSentenceLikeJapanese(text) {
  const value = String(text || "").trim();
  if (!value) {
    return false;
  }
  if (/[。！？、]/.test(value)) {
    return true;
  }
  if (/(は|が|を|に|で|へ|とも|から|まで|より)/.test(value)) {
    return true;
  }
  return value.length >= 10;
}

function isFragmentaryItem(item) {
  const sourcePromptJa = String(item && item.sourcePromptJa || "").trim();
  const answerJa = String(item && item.answerJa || "").trim();
  return !looksSentenceLikeJapanese(sourcePromptJa) && !looksSentenceLikeJapanese(answerJa);
}

function shouldPreferAnalysisItems(providerItems, analysisItems) {
  const provider = Array.isArray(providerItems) ? providerItems : [];
  const analysis = Array.isArray(analysisItems) ? analysisItems : [];
  if (!provider.length || !analysis.length) {
    return false;
  }

  const analysisHasSentenceContext = analysis.some((item) =>
    looksSentenceLikeJapanese(item && item.sourcePromptJa)
    || looksSentenceLikeJapanese(item && item.answerJa)
  );
  if (!analysisHasSentenceContext) {
    return false;
  }

  const fragmentaryCount = provider.filter(isFragmentaryItem).length;
  return fragmentaryCount >= Math.ceil(provider.length / 2);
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
        targetDurationSec: source.targetDurationSec,
        optionalInstruction: source.optionalInstruction
      });

      try {
        const providerResult = await adapter.generatePass1({
          prompt,
          input: {
            requestedTopic: source.topic || "textbook drill",
            optionalInstruction: source.optionalInstruction || null
          }
        });

        const parsed = parseProviderDrillJson(providerResult && providerResult.rawOutput);
        const shape = validateDrillOutputShape(parsed);
        if (!shape.valid) {
          const raw = String(providerResult && providerResult.rawOutput || "").trim();
          const primaryReason = String(shape.reason || "provider drill output shape invalid").trim();
          return {
            ok: false,
            errorCode: ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
            diagnostics: [
              primaryReason,
              "provider drill output shape invalid",
              raw ? `raw_sample=${raw.slice(0, 220)}` : "raw_sample=<empty>"
            ]
          };
        }

        drillAnalysis = {
          ...analysis,
          items: shouldPreferAnalysisItems(shape.items, analysis.items)
            ? analysis.items
            : shape.items
        };
      } catch (error) {
        return {
          ok: false,
          errorCode: ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
          diagnostics: [
            String((error && error.message) || "unknown provider error"),
            "provider drill generation failed"
          ]
        };
      }
    }

    return {
      ok: true,
      episode: buildTextbookExerciseDrillEpisode({
        analysis: drillAnalysis,
        topic: source.topic,
        targetDurationSec: source.targetDurationSec,
        optionalInstruction: source.optionalInstruction,
        preferUserTopic: Boolean(source.preferUserTopic)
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
