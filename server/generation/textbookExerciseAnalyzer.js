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
  const mockItems = [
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
      },
      {
        id: "item-4",
        englishMeaning: "I eat sushi with my family.",
        sourcePromptJa: "家族と寿司を食べます。",
        answerJa: "家族と寿司を食べる。"
      },
      {
        id: "item-5",
        englishMeaning: "I did not go to the station yesterday.",
        sourcePromptJa: "昨日は駅に行きませんでした。",
        answerJa: "昨日は駅に行かなかった。"
      },
      {
        id: "item-6",
        englishMeaning: "My friend reads this book.",
        sourcePromptJa: "友達はこの本を読みます。",
        answerJa: "友達はこの本を読む。"
      },
      {
        id: "item-7",
        englishMeaning: "This room is quiet.",
        sourcePromptJa: "この部屋は静かです。",
        answerJa: "この部屋は静かだ。"
      },
      {
        id: "item-8",
        englishMeaning: "The teacher was kind.",
        sourcePromptJa: "先生は親切でした。",
        answerJa: "先生は親切だった。"
      },
      {
        id: "item-9",
        englishMeaning: "This problem is not difficult.",
        sourcePromptJa: "この問題は難しくありません。",
        answerJa: "この問題は難しくない。"
      },
      {
        id: "item-10",
        englishMeaning: "The weather was not good.",
        sourcePromptJa: "天気はよくありませんでした。",
        answerJa: "天気はよくなかった。"
      },
      {
        id: "item-11",
        englishMeaning: "I run in the park every morning.",
        sourcePromptJa: "毎朝公園で走ります。",
        answerJa: "毎朝公園で走る。"
      },
      {
        id: "item-12",
        englishMeaning: "I did not call my mother last night.",
        sourcePromptJa: "昨夜は母に電話しませんでした。",
        answerJa: "昨夜は母に電話しなかった。"
      },
      {
        id: "item-13",
        englishMeaning: "My younger sister plays the piano.",
        sourcePromptJa: "妹はピアノを弾きます。",
        answerJa: "妹はピアノを弾く。"
      },
      {
        id: "item-14",
        englishMeaning: "That town is convenient.",
        sourcePromptJa: "あの町は便利です。",
        answerJa: "あの町は便利だ。"
      },
      {
        id: "item-15",
        englishMeaning: "The museum was crowded.",
        sourcePromptJa: "博物館はにぎやかでした。",
        answerJa: "博物館はにぎやかだった。"
      },
      {
        id: "item-16",
        englishMeaning: "This bag was not heavy.",
        sourcePromptJa: "このかばんは重くありませんでした。",
        answerJa: "このかばんは重くなかった。"
      }
  ];
  const objective = {
    description: objectiveDescription,
    fromForm: "learner-provided context",
    toForm: "natural conversational Japanese",
    mustPreserve: ["meaning", "naturalness"]
  };
  return {
    schemaVersion: "textbook_exercise_analysis_v1",
    exerciseKind: "form_transformation",
    confidence: 0.96,
    objective,
    sections: [{ id: "section-1", objective }],
    items: mockItems.map((item, index) => Object.assign({}, item, {
      sectionId: "section-1",
      sourceIndex: index + 1
    })),
    ambiguities: [],
    diagnostics: note ? ["MOCK_TEXTBOOK_ANALYSIS", `LEARNER_NOTE:${note}`] : ["MOCK_TEXTBOOK_ANALYSIS"]
  };
}

/**
 * Synthesize source provenance for analyses that are NOT source-bound (the
 * instruction-only generative path). Because there is no uploaded worksheet to
 * bind to, this path is permitted to synthesize a single default section and to
 * derive a sequential source order. It never alters sourcePromptJa/answerJa text;
 * it only attaches structural provenance metadata. The base64 image is never
 * persisted here — only a stable synthetic image id.
 */
function stampSyntheticProvenance(analysis, imageId) {
  if (!analysis || typeof analysis !== "object") {
    return analysis;
  }

  const items = Array.isArray(analysis.items) ? analysis.items : [];

  const sections = Array.isArray(analysis.sections) && analysis.sections.length > 0
    ? analysis.sections.map((section, index) => ({
        id: String((section && section.id) || `section-${index + 1}`).trim() || `section-${index + 1}`,
        objective: section && section.objective && typeof section.objective === "object"
          ? section.objective
          : analysis.objective
      }))
    : [{ id: "section-1", objective: analysis.objective }];

  const defaultSectionId = sections[0].id;
  const sectionIds = new Set(sections.map((section) => section.id));

  const stampedItems = items.map((item, index) => {
    const rawSectionId = String((item && item.sectionId) || "").trim();
    const sectionId = rawSectionId && sectionIds.has(rawSectionId) ? rawSectionId : defaultSectionId;
    const sourceIndex = index + 1;

    return Object.assign({}, item, {
      sectionId,
      sourceIndex,
      provenance: {
        imageId,
        sectionId,
        sourceIndex
      }
    });
  });

  return Object.assign({}, analysis, {
    sections,
    items: stampedItems
  });
}

/**
 * Fail-closed provenance for image-derived (source-bound) analysis. The uploaded
 * worksheet is the single source of truth, so provenance metadata is VALIDATED
 * rather than repaired:
 *   - a non-empty sections array is required (never synthesized for images);
 *   - section ids must be unique and every section must carry a valid objective;
 *   - every item must declare a sectionId — even with a single section — and that
 *     sectionId must reference an existing section (no defaulting, no silent
 *     substitution with the first section);
 *   - sourceIndex values must be exactly 1..N in array order (no silent repair);
 *     missing, duplicate, reordered, or out-of-range indexes are rejected.
 * Provenance is stamped only after every check passes. Source text is never
 * altered, and the base64 image is never persisted.
 */
function isValidSectionObjective(objective) {
  if (!objective || typeof objective !== "object") {
    return false;
  }
  const description = String(objective.description || "").trim();
  const fromForm = String(objective.fromForm || "").trim();
  const toForm = String(objective.toForm || "").trim();
  const mustPreserve = Array.isArray(objective.mustPreserve) ? objective.mustPreserve : [];
  return Boolean(description) && Boolean(fromForm) && Boolean(toForm) && mustPreserve.length > 0;
}

function validateAndStampImageProvenance(analysis, imageId) {
  if (!analysis || typeof analysis !== "object") {
    return { ok: false, diagnostics: ["analysis missing"] };
  }

  const items = Array.isArray(analysis.items) ? analysis.items : [];
  if (items.length === 0) {
    return { ok: false, diagnostics: ["image-derived analysis contained no items"] };
  }

  // Image-derived analysis must provide its own non-empty sections. Sections are
  // never synthesized here — the worksheet's structure is authoritative.
  const explicitSections = Array.isArray(analysis.sections) ? analysis.sections : [];
  if (explicitSections.length === 0) {
    return { ok: false, diagnostics: ["image-derived analysis is missing a non-empty sections array"] };
  }

  const seenSectionIds = new Set();
  const sections = [];
  for (let index = 0; index < explicitSections.length; index += 1) {
    const section = explicitSections[index] || {};
    const id = String(section.id || "").trim();
    if (!id) {
      return { ok: false, diagnostics: [`sections[${index}] is missing a stable id`] };
    }
    if (seenSectionIds.has(id)) {
      return { ok: false, diagnostics: [`duplicate section id: ${id}`] };
    }
    seenSectionIds.add(id);
    if (!isValidSectionObjective(section.objective)) {
      return { ok: false, diagnostics: [`section ${id} is missing a valid objective`] };
    }
    sections.push({
      id,
      objective: section.objective
    });
  }

  const sectionIds = new Set(sections.map((section) => section.id));

  const stampedItems = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index] || {};

    const rawSourceIndex = item.sourceIndex;
    if (!Number.isInteger(rawSourceIndex)) {
      return { ok: false, diagnostics: [`item[${index}] is missing an integer sourceIndex`] };
    }
    if (rawSourceIndex !== index + 1) {
      return {
        ok: false,
        diagnostics: [`item[${index}] sourceIndex must be ${index + 1} in source order, got ${rawSourceIndex}`]
      };
    }

    // Every item must declare a sectionId — even when there is only one section.
    const rawSectionId = String(item.sectionId || "").trim();
    if (!rawSectionId) {
      return { ok: false, diagnostics: [`item[${index}] is missing a sectionId`] };
    }
    if (!sectionIds.has(rawSectionId)) {
      return { ok: false, diagnostics: [`item[${index}] sectionId ${rawSectionId} does not reference an existing section`] };
    }
    const sectionId = rawSectionId;

    stampedItems.push(Object.assign({}, item, {
      sectionId,
      sourceIndex: index + 1,
      provenance: {
        imageId,
        sectionId,
        sourceIndex: index + 1
      }
    }));
  }

  return {
    ok: true,
    analysis: Object.assign({}, analysis, {
      sections,
      items: stampedItems
    }),
    diagnostics: []
  };
}

function createTextbookExerciseAnalyzer(env, options) {
  const cfg = options || {};
  const adapter = cfg.adapter || null;
  const mode = String((env && env.GENERATION_MODE) || "mock").trim().toLowerCase();

  async function analyze(input) {
    const source = input && typeof input === "object" ? input : {};

    // Source-bound integrity: exactly one source image is supported. Reject any
    // conflicting input that represents more than one source image — both when
    // `images` carries multiple entries and when a single `image` is combined
    // with a non-empty `images` array. Fail explicitly rather than silently
    // using only the first image.
    const hasSingleImage = Boolean(source.image && typeof source.image === "object");
    const imagesArray = Array.isArray(source.images)
      ? source.images.filter((candidate) => candidate && typeof candidate === "object")
      : [];
    const totalImageSources = (hasSingleImage ? 1 : 0) + imagesArray.length;
    if (totalImageSources > 1) {
      return {
        ok: false,
        errorCode: ERROR_CODES.TEXTBOOK_MULTIPLE_IMAGES_UNSUPPORTED,
        diagnostics: [`received ${totalImageSources} source images; exactly one is supported`]
      };
    }

    const image = hasSingleImage
      ? source.image
      : (imagesArray.length === 1 ? imagesArray[0] : null);
    const optionalInstruction = normalizeOptionalText(source.optionalInstruction);

    if (!image) {
      if (optionalInstruction) {
        const analysis = stampSyntheticProvenance(
          buildDeterministicMockAnalysis(optionalInstruction),
          "instruction-1"
        );
        return {
          ok: true,
          analysis,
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

    // Fail-closed provenance: the uploaded worksheet is the single source of
    // truth, so section/source-index metadata is validated (never repaired)
    // before provenance is stamped.
    const stamped = validateAndStampImageProvenance(analysis, "image-1");
    if (!stamped.ok) {
      return {
        ok: false,
        errorCode: ERROR_CODES.TEXTBOOK_SOURCE_BINDING_VIOLATION,
        diagnostics: stamped.diagnostics
      };
    }

    return {
      ok: true,
      analysis: stamped.analysis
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
