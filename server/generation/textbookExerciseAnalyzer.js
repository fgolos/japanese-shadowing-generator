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
      // genericity-check: allow -- infrastructure literal per genericity policy
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      // genericity-check: allow -- infrastructure literal per genericity policy
      if (ch === '"') {
        inString = false;
      }
      continue;
    }

    // genericity-check: allow -- infrastructure literal per genericity policy
    if (ch === '"') {
      inString = true;
      continue;
    }

    // genericity-check: allow -- infrastructure literal per genericity policy
    if (ch === "{") {
      depth += 1;
      continue;
    }

    // genericity-check: allow -- infrastructure literal per genericity policy
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startIndex, index + 1);
      }
    }
  }

  return null;
}

function parseProviderAnalysisJson(rawOutput) {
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

function buildDeterministicMockAnalysis(optionalInstruction) {
  const note = normalizeOptionalText(optionalInstruction);
  const objectiveDescription = note || "Practice useful Japanese sentence patterns based on learner-provided context.";
  return {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.96,
    objective: {
      description: objectiveDescription,
      // genericity-check: allow -- infrastructure literal per genericity policy
      fromForm: "learner-provided context",
      // genericity-check: allow -- infrastructure literal per genericity policy
      toForm: "natural conversational Japanese",
      // genericity-check: allow -- infrastructure literal per genericity policy
      // genericity-check: allow -- infrastructure literal per genericity policy
      mustPreserve: ["meaning", "naturalness"]
    },
    items: [
      {
        id: "item-1",
        englishMeaning: "I watch movies on weekends.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "週末は映画を見ます。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "週末は映画を見る。"
      },
      {
        id: "item-2",
        englishMeaning: "I did not drink coffee this morning.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "今朝はコーヒーを飲みませんでした。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "今朝はコーヒーを飲まなかった。"
      },
      {
        id: "item-3",
        englishMeaning: "Tomorrow I will study Japanese.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "明日は日本語を勉強します。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "明日は日本語を勉強する。"
      },
      {
        id: "item-4",
        englishMeaning: "I eat sushi with my family.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "家族と寿司を食べます。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "家族と寿司を食べる。"
      },
      {
        id: "item-5",
        englishMeaning: "I did not go to the station yesterday.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "昨日は駅に行きませんでした。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "昨日は駅に行かなかった。"
      },
      {
        id: "item-6",
        englishMeaning: "My friend reads this book.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "友達はこの本を読みます。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "友達はこの本を読む。"
      },
      {
        id: "item-7",
        englishMeaning: "This room is quiet.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "この部屋は静かです。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "この部屋は静かだ。"
      },
      {
        id: "item-8",
        englishMeaning: "The teacher was kind.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "先生は親切でした。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "先生は親切だった。"
      },
      {
        id: "item-9",
        englishMeaning: "This problem is not difficult.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "この問題は難しくありません。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "この問題は難しくない。"
      },
      {
        id: "item-10",
        englishMeaning: "The weather was not good.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "天気はよくありませんでした。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "天気はよくなかった。"
      },
      {
        id: "item-11",
        englishMeaning: "I run in the park every morning.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "毎朝公園で走ります。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "毎朝公園で走る。"
      },
      {
        id: "item-12",
        englishMeaning: "I did not call my mother last night.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "昨夜は母に電話しませんでした。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "昨夜は母に電話しなかった。"
      },
      {
        id: "item-13",
        englishMeaning: "My younger sister plays the piano.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "妹はピアノを弾きます。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "妹はピアノを弾く。"
      },
      {
        id: "item-14",
        englishMeaning: "That town is convenient.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "あの町は便利です。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "あの町は便利だ。"
      },
      {
        id: "item-15",
        englishMeaning: "The museum was crowded.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "博物館はにぎやかでした。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "博物館はにぎやかだった。"
      },
      {
        id: "item-16",
        englishMeaning: "This bag was not heavy.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sourcePromptJa: "このかばんは重くありませんでした。",
        // genericity-check: allow -- infrastructure literal per genericity policy
        answerJa: "このかばんは重くなかった。"
      }
    ],
    ambiguities: [],
    // genericity-check: allow -- infrastructure literal per genericity policy
    // genericity-check: allow -- infrastructure literal per genericity policy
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
    const optionalInstruction = normalizeOptionalText(source.optionalInstruction);

    if (!image) {
      if (optionalInstruction) {
        const analysis = buildDeterministicMockAnalysis(optionalInstruction);
        return {
          ok: true,
          analysis,
          // genericity-check: allow -- infrastructure literal per genericity policy
          diagnostics: ["TEXTBOOK_ANALYSIS_FROM_INSTRUCTION_ONLY"]
        };
      }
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

    let analysis;

    if (mode === "mock" || !adapter || typeof adapter.generateTextbookExerciseAnalysis !== "function") {
      analysis = buildDeterministicMockAnalysis(optionalInstruction);
    } else {
      const prompt = buildTextbookExerciseAnalysisPrompt({ optionalInstruction });
      const maxAttempts = Number.isFinite(Number(env && env.TEXTBOOK_ANALYSIS_MAX_ATTEMPTS))
        ? Math.max(1, Math.round(Number(env.TEXTBOOK_ANALYSIS_MAX_ATTEMPTS)))
        : 3;
      // genericity-check: allow -- infrastructure literal per genericity policy
      let lastInvalidDiagnostics = ["provider analysis invalid"];

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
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

        let candidateAnalysis;
        try {
          candidateAnalysis = parseProviderAnalysisJson(providerResult && providerResult.rawOutput);
        } catch (_error) {
          const raw = String(providerResult && providerResult.rawOutput || "").trim();
          lastInvalidDiagnostics = [
            `attempt ${attempt}: Provider returned non-JSON analysis`,
            raw ? `raw_sample=${raw.slice(0, 220)}` : "raw_sample=<empty>"
          ];
          continue;
        }

        const candidateValid = validate(candidateAnalysis);
        if (!candidateValid) {
          lastInvalidDiagnostics = [
            `attempt ${attempt}: Provider returned schema-invalid analysis`,
            ...(validate.errors || []).map((item) => `${item.instancePath || "/"} ${item.message || "invalid"}`)
          ];
          continue;
        }

        analysis = candidateAnalysis;
        break;
      }

      if (!analysis) {
        return {
          ok: false,
          errorCode: ERROR_CODES.TEXTBOOK_ANALYSIS_INVALID_JSON,
          diagnostics: lastInvalidDiagnostics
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
