"use strict";

const { buildTextbookExerciseDrillPrompt } = require("./textbookExerciseDrillPromptBuilder");
const {
  buildTextbookExerciseDrillEpisode,
  resolveItemProfile
} = require("./textbookExerciseDrillEpisodeBuilder");
const { stripMarkdownFence } = require("./providerAdapter");
const { ERROR_CODES } = require("./constants");
const { detectJapaneseMetaLanguage } = require("./progressiveSentencePolicy");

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

function containsJapaneseCharacters(text) {
  return /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(String(text || ""));
}

function containsLatinLetters(text) {
  return /[A-Za-z]/.test(String(text || ""));
}

function countTerminalPunctuation(text) {
  const matches = String(text || "").match(/[。！？.!?]/g);
  return matches ? matches.length : 0;
}

function normalizeSentence(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function isSingleSentenceText(text) {
  const sentence = normalizeSentence(text);
  if (!sentence || /[\n\r]/.test(sentence)) {
    return false;
  }
  const terminalCount = countTerminalPunctuation(sentence);
  return terminalCount <= 1;
}

function normalizeFormName(value) {
  return String(value || "").trim().toLowerCase();
}

function looksPoliteForm(sentence) {
  const normalized = normalizeSentence(sentence);
  return /(です|でした|ます|ました|ません|ませんでした)/.test(normalized);
}

function looksPlainForm(sentence) {
  const normalized = normalizeSentence(sentence);
  return /(だ|だった|ない|なかった|い|かった|る|う|く|ぐ|す|つ|ぬ|む|ぶ|た)$/.test(
    normalized.replace(/[。！？.!?]+$/u, "")
  );
}

function validateCommonPoliteToPlainFamily(sourcePromptJa, answerJa) {
  const source = normalizeSentence(sourcePromptJa).replace(/[。！？.!?]+$/u, "");
  const answer = normalizeSentence(answerJa).replace(/[。！？.!?]+$/u, "");

  if (/くじゃありませんでした$/.test(source) || /くじゃなかった$/.test(source)) {
    return "source uses invalid i-adjective negative family";
  }

  if (/くじゃありませんでした$/.test(answer) || /くじゃなかった$/.test(answer)) {
    return "answer uses invalid i-adjective negative family";
  }

  if (/じゃありませんでした$/.test(source) && !/じゃなかった$/.test(answer)) {
    return "negative past noun/na-adjective must map to じゃなかった";
  }

  if (/じゃありません$/.test(source) && !/じゃない$/.test(answer)) {
    return "negative noun/na-adjective must map to じゃない";
  }

  const isVerbNegativePast = /ませんでした$/.test(source);
  const isIAdjNegativePast = /くありませんでした$/.test(source);
  const isNounOrNaNegativePast = /じゃありませんでした$/.test(source);

  if (/でした$/.test(source) && !isVerbNegativePast && !isIAdjNegativePast && !isNounOrNaNegativePast && !/だった$/.test(answer)) {
    return "past copula must map to だった";
  }

  if (/です$/.test(source) && /いです$/.test(source) && !/い$/.test(answer)) {
    return "i-adjective です form must map to plain i-adjective";
  }

  if (/くありませんでした$/.test(source) && !/くなかった$/.test(answer)) {
    return "i-adjective negative past must map to くなかった";
  }

  if (/きませんでした$/.test(source) && !/かなかった$/.test(answer)) {
    return "negative past verb polite form must map to plain negative past";
  }

  if (/きます$/.test(source) && !/く$/.test(answer)) {
    return "verb polite form ending in きます must map to dictionary form ending in く";
  }

  return "";
}

function validateItemAgainstObjective(item, analysis) {
  const sourcePromptJa = normalizeSentence(item && item.sourcePromptJa);
  const answerJa = normalizeSentence(item && item.answerJa);
  const englishMeaning = normalizeSentence(item && item.englishMeaning);
  const objective = analysis && analysis.objective && typeof analysis.objective === "object"
    ? analysis.objective
    : {};
  const fromForm = normalizeFormName(objective.fromForm);
  const toForm = normalizeFormName(objective.toForm);

  if (sourcePromptJa === answerJa) {
    return "sourcePromptJa and answerJa must differ";
  }

  if (!isSingleSentenceText(sourcePromptJa) || !isSingleSentenceText(answerJa)) {
    return "sourcePromptJa and answerJa must each be one sentence";
  }

  if (containsJapaneseCharacters(englishMeaning) || !containsLatinLetters(englishMeaning)) {
    return "englishMeaning must be English-only";
  }

  if (!containsJapaneseCharacters(sourcePromptJa) || containsLatinLetters(sourcePromptJa)) {
    return "sourcePromptJa must be Japanese-only";
  }

  if (!containsJapaneseCharacters(answerJa) || containsLatinLetters(answerJa)) {
    return "answerJa must be Japanese-only";
  }

  const sourceMeta = detectJapaneseMetaLanguage(sourcePromptJa);
  if (sourceMeta) {
    return `sourcePromptJa must not include Japanese grammar-meta language (${sourceMeta})`;
  }
  const answerMeta = detectJapaneseMetaLanguage(answerJa);
  if (answerMeta) {
    return `answerJa must not include Japanese grammar-meta language (${answerMeta})`;
  }

  if (fromForm.includes("polite") || fromForm.includes("丁寧") || fromForm.includes("ます")) {
    if (!looksPoliteForm(sourcePromptJa)) {
      return "sourcePromptJa must use required source form";
    }
  }

  if (toForm.includes("plain") || toForm.includes("普通") || toForm.includes("辞書")) {
    if (!looksPlainForm(answerJa)) {
      return "answerJa must use required target form";
    }
  }

  const preserveSet = new Set(
    Array.isArray(objective.mustPreserve)
      ? objective.mustPreserve.map((value) => normalizeFormName(value)).filter(Boolean)
      : []
  );

  if (preserveSet.has("tense") || preserveSet.has("polarity")) {
    const familyError = validateCommonPoliteToPlainFamily(sourcePromptJa, answerJa);
    if (familyError) {
      return familyError;
    }
  }

  return "";
}

function validateAndSelectItems(providerItems, analysis, requiredCount) {
  const normalized = Array.isArray(providerItems) ? providerItems : [];
  const seenPair = new Set();
  const seenAnswer = new Set();
  const selected = [];
  const diagnostics = [];

  for (let index = 0; index < normalized.length; index += 1) {
    const item = normalized[index] || {};
    const normalizedItem = {
      id: String(item.id || `item-${index + 1}`).trim() || `item-${index + 1}`,
      englishMeaning: normalizeSentence(item.englishMeaning),
      sourcePromptJa: normalizeSentence(item.sourcePromptJa),
      answerJa: normalizeSentence(item.answerJa)
    };

    const itemError = validateItemAgainstObjective(normalizedItem, analysis);
    if (itemError) {
      diagnostics.push(`items[${index}] ${itemError}`);
      continue;
    }

    const pairKey = `${normalizedItem.sourcePromptJa}::${normalizedItem.answerJa}`;
    if (seenPair.has(pairKey)) {
      diagnostics.push(`items[${index}] duplicate source/answer pair`);
      continue;
    }

    if (seenAnswer.has(normalizedItem.answerJa)) {
      diagnostics.push(`items[${index}] duplicate answerJa`);
      continue;
    }

    seenPair.add(pairKey);
    seenAnswer.add(normalizedItem.answerJa);
    selected.push(normalizedItem);
  }

  if (selected.length < requiredCount) {
    return {
      ok: false,
      diagnostics: [
        `insufficient unique valid items: required=${requiredCount}, available=${selected.length}`,
        ...diagnostics
      ]
    };
  }

  return {
    ok: true,
    items: selected.slice(0, requiredCount),
    diagnostics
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

    let candidateItems = Array.isArray(analysis.items) ? analysis.items : [];
    const requiredItemCount = resolveItemProfile(source.targetDurationSec).practice;

    if (mode !== "mock" && adapter && typeof adapter.generatePass1 === "function") {
      const prompt = buildTextbookExerciseDrillPrompt({
        analysis,
        targetDurationSec: source.targetDurationSec,
        optionalInstruction: source.optionalInstruction,
        requiredItemCount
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

        candidateItems = shouldPreferAnalysisItems(shape.items, analysis.items)
          ? analysis.items
          : shape.items;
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

    const vetted = validateAndSelectItems(candidateItems, analysis, requiredItemCount);
    if (!vetted.ok) {
      return {
        ok: false,
        errorCode: ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
        diagnostics: vetted.diagnostics
      };
    }

    return {
      ok: true,
      episode: buildTextbookExerciseDrillEpisode({
        analysis,
        items: vetted.items,
        topic: source.topic,
        targetDurationSec: source.targetDurationSec,
        optionalInstruction: source.optionalInstruction,
        preferUserTopic: Boolean(source.preferUserTopic)
      }),
      diagnostics: [
        mode === "mock" ? "MOCK_TEXTBOOK_DRILL" : "REAL_TEXTBOOK_DRILL",
        ...vetted.diagnostics
      ]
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
