"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Ajv2020 = require("ajv/dist/2020");
const { stripMarkdownFence } = require("./providerAdapter");
const { buildTextbookExerciseAnalysisPrompt } = require("./textbookExerciseAnalysisPromptBuilder");
const { ERROR_CODES } = require("./constants");

const schemaPath = path.join(__dirname, "schema", "textbook-exercise-analysis.schema.json");
const analysisSchema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
const ajv = new Ajv2020({ allErrors: true, strict: false });
const validate = ajv.compile(analysisSchema);

const SUPPORTED_IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

function normalizeOptionalText(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim();
}

function parseDataUrlImage(dataUrl) {
  const text = String(dataUrl || "").trim();
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(text);
  if (!match) {
    return null;
  }

  const mimeType = String(match[1] || "").trim().toLowerCase();
  const base64Payload = String(match[2] || "").replace(/\s+/g, "");
  if (!base64Payload) {
    return null;
  }

  let buffer;
  try {
    buffer = Buffer.from(base64Payload, "base64");
  } catch (_error) {
    return null;
  }

  if (!buffer || buffer.length === 0) {
    return null;
  }

  return {
    mimeType,
    buffer
  };
}

function buildDeterministicMockAnalysis(optionalInstruction) {
  const note = normalizeOptionalText(optionalInstruction);
  return {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.96,
    objective: {
      description: "Convert polite Japanese forms to plain forms while preserving tense and polarity.",
      fromForm: "polite",
      toForm: "plain",
      mustPreserve: ["tense", "polarity"]
    },
    items: [
      {
        id: "item-1",
        englishMeaning: "I watch movies on weekends.",
        sourcePromptJa: "週末は映画を見ます。",
        answerJa: "週末は映画を見る。"
      },
      {
        id: "item-2",
        englishMeaning: "I did not drink coffee this morning.",
        sourcePromptJa: "今朝はコーヒーを飲みませんでした。",
        answerJa: "今朝はコーヒーを飲まなかった。"
      },
      {
        id: "item-3",
        englishMeaning: "Tomorrow I will study Japanese.",
        sourcePromptJa: "明日は日本語を勉強します。",
        answerJa: "明日は日本語を勉強する。"
      }
    ],
    ambiguities: [],
    diagnostics: note ? ["MOCK_TEXTBOOK_ANALYSIS", `LEARNER_NOTE:${note}`] : ["MOCK_TEXTBOOK_ANALYSIS"]
  };
}

function createTextbookExerciseAnalyzer(env, options) {
  const cfg = options || {};
  const adapter = cfg.adapter || null;
  const mode = String((env && env.GENERATION_MODE) || "mock").trim().toLowerCase();

  async function analyze(input) {
    const source = input && typeof input === "object" ? input : {};
    const image = source.image && typeof source.image === "object" ? source.image : null;

    if (!image) {
      return { ok: false, errorCode: ERROR_CODES.TEXTBOOK_IMAGE_REQUIRED, diagnostics: [] };
    }

    const imageMimeType = normalizeOptionalText(image.mimeType).toLowerCase();
    if (!SUPPORTED_IMAGE_MIME_TYPES.has(imageMimeType)) {
      return { ok: false, errorCode: ERROR_CODES.TEXTBOOK_IMAGE_TYPE_UNSUPPORTED, diagnostics: [] };
    }

    const parsedDataUrl = parseDataUrlImage(image.dataUrl);
    if (!parsedDataUrl) {
      return { ok: false, errorCode: ERROR_CODES.TEXTBOOK_IMAGE_INVALID, diagnostics: [] };
    }

    const maxImageBytes = Number.isFinite(Number(source.maxImageBytes))
      ? Math.max(1, Math.round(Number(source.maxImageBytes)))
      : 4 * 1024 * 1024;
    if (parsedDataUrl.buffer.length > maxImageBytes) {
      return { ok: false, errorCode: ERROR_CODES.TEXTBOOK_IMAGE_TOO_LARGE, diagnostics: [] };
    }

    const optionalInstruction = normalizeOptionalText(source.optionalInstruction);
    let analysis;

    if (mode === "mock" || !adapter || typeof adapter.generateTextbookExerciseAnalysis !== "function") {
      analysis = buildDeterministicMockAnalysis(optionalInstruction);
    } else {
      const prompt = buildTextbookExerciseAnalysisPrompt({ optionalInstruction });
      let providerResult;
      try {
        providerResult = await adapter.generateTextbookExerciseAnalysis({
          prompt,
          imageDataUrl: String(image.dataUrl || ""),
          imageMimeType,
          input: {
            optionalInstruction
          }
        });
      } catch (error) {
        return {
          ok: false,
          errorCode: ERROR_CODES.TEXTBOOK_ANALYSIS_PROVIDER_ERROR,
          diagnostics: [String((error && error.message) || "textbook analysis provider error")]
        };
      }

      try {
        analysis = JSON.parse(stripMarkdownFence(providerResult && providerResult.rawOutput));
      } catch (_error) {
        return {
          ok: false,
          errorCode: ERROR_CODES.TEXTBOOK_ANALYSIS_INVALID_JSON,
          diagnostics: ["Provider returned non-JSON analysis"]
        };
      }
    }

    const valid = validate(analysis);
    if (!valid) {
      return {
        ok: false,
        errorCode: ERROR_CODES.TEXTBOOK_ANALYSIS_INVALID_JSON,
        diagnostics: (validate.errors || []).map((item) => `${item.instancePath || "/"} ${item.message || "invalid"}`)
      };
    }

    const confidenceThreshold = Number.isFinite(Number(source.minimumConfidence))
      ? Number(source.minimumConfidence)
      : 0.65;
    if (Number(analysis.confidence) < confidenceThreshold) {
      return {
        ok: false,
        errorCode: ERROR_CODES.TEXTBOOK_ANALYSIS_LOW_CONFIDENCE,
        diagnostics: [`confidence=${analysis.confidence}`]
      };
    }

    if (analysis.exerciseKind !== "form_transformation") {
      return {
        ok: false,
        errorCode: ERROR_CODES.TEXTBOOK_EXERCISE_UNSUPPORTED,
        diagnostics: [`exerciseKind=${String(analysis.exerciseKind || "")}`]
      };
    }

    if (Array.isArray(analysis.ambiguities) && analysis.ambiguities.length > 0) {
      return {
        ok: false,
        errorCode: ERROR_CODES.TEXTBOOK_ANALYSIS_AMBIGUOUS,
        diagnostics: analysis.ambiguities.slice()
      };
    }

    return {
      ok: true,
      analysis
    };
  }

  return {
    analyze
  };
}

module.exports = {
  createTextbookExerciseAnalyzer,
  SUPPORTED_IMAGE_MIME_TYPES
};
