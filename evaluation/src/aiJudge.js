"use strict";

const Ajv = require("ajv");

const JUDGE_SCHEMA_VERSION = "episode_quality_review_v1";

const SCORE_DIMENSIONS = Object.freeze([
  "japaneseCorrectness",
  "naturalness",
  "grounding",
  "formatSuitability",
  "pedagogicalUsefulness",
  "progressionAndRepetition",
  "levelAppropriateness",
  "overallUsefulness"
]);

const JUDGE_RESULT_SCHEMA = {
  $id: "episode_quality_review_v1",
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "scores", "criticalIssues", "strengths", "summary", "manualReviewPriority", "confidence"],
  properties: {
    schemaVersion: { type: "string", const: JUDGE_SCHEMA_VERSION },
    scores: {
      type: "object",
      additionalProperties: false,
      required: SCORE_DIMENSIONS.slice(),
      properties: SCORE_DIMENSIONS.reduce((acc, key) => {
        acc[key] = { type: "integer", minimum: 1, maximum: 5 };
        return acc;
      }, {})
    },
    criticalIssues: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["code", "severity", "location", "explanation", "suggestedFix"],
        properties: {
          code: { type: "string", minLength: 1 },
          severity: { type: "string", enum: ["critical", "major", "minor"] },
          location: { type: "string" },
          explanation: { type: "string" },
          suggestedFix: { type: "string" }
        }
      }
    },
    strengths: { type: "array", items: { type: "string" } },
    summary: { type: "string" },
    manualReviewPriority: { type: "string", enum: ["low", "medium", "high"] },
    confidence: { type: "number", minimum: 0, maximum: 1 }
  }
};

const ajv = new Ajv({ allErrors: true, strict: false });
const validateJudgeSchema = ajv.compile(JUDGE_RESULT_SCHEMA);

// Strip a single outer markdown code fence (```json ... ``` or ``` ... ```).
function stripJsonFence(text) {
  if (typeof text !== "string") {
    return "";
  }
  const trimmed = text.trim();
  const fenceMatch = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  if (fenceMatch) {
    return fenceMatch[1].trim();
  }
  return trimmed;
}

// Extract the first balanced top-level JSON object from a string.
function extractFirstJsonObject(text) {
  const start = text.indexOf("{");
  if (start === -1) {
    return null;
  }
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === "\"") {
        inString = false;
      }
      continue;
    }
    if (ch === "\"") {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }
  return null;
}

function parseJudgeOutput(rawText) {
  const stripped = stripJsonFence(rawText);
  let candidate = stripped;
  let parsed;
  try {
    parsed = JSON.parse(candidate);
  } catch (_error) {
    candidate = extractFirstJsonObject(stripped);
    if (!candidate) {
      return { ok: false, errors: ["No JSON object found in judge output."] };
    }
    try {
      parsed = JSON.parse(candidate);
    } catch (error) {
      return { ok: false, errors: [`Judge output is not valid JSON: ${error.message}`] };
    }
  }

  if (!validateJudgeSchema(parsed)) {
    const errors = (validateJudgeSchema.errors || []).map(
      (err) => `${err.instancePath || "(root)"} ${err.message}`
    );
    return { ok: false, errors, parsed };
  }
  return { ok: true, value: parsed };
}

const JUDGE_SYSTEM_PROMPT = [
  "You are a rigorous Japanese language pedagogy reviewer.",
  "You evaluate a generated Japanese shadowing episode. You do NOT rewrite it.",
  "Judge Japanese correctness rigorously and precisely.",
  "Account for deliberate repetition in shadowing drills; repetition is expected and is not an error.",
  "Do not penalize short elementary sentences merely for being elementary.",
  "Distinguish grammatical correctness from naturalness; score them separately.",
  "Judge grounding against the provided source text and/or images only.",
  "Judge suitability for a learner around Genki II Lesson 16 (lower intermediate).",
  "You do NOT score audio pronunciation or voice quality.",
  `Return JSON only that matches the ${JUDGE_SCHEMA_VERSION} contract. Never include markdown.`
].join("\n");

// Build the judge prompt. The input deliberately EXCLUDES planner confidence,
// model identity, planner selectionReason, previous human ratings, and any
// deterministic pass/fail conclusion to reduce anchoring.
function buildJudgePrompt(input) {
  const cfg = input && typeof input === "object" ? input : {};
  const learnerProfile = cfg.learnerProfile || {};
  const structuralMetrics = cfg.structuralMetrics && typeof cfg.structuralMetrics === "object"
    ? cfg.structuralMetrics
    : {};

  const userPromptObject = {
    instructions: [
      "Evaluate the generated episode below.",
      "Score each dimension as an integer 1-5.",
      "List concrete critical issues with short stable codes.",
      "Return JSON only."
    ],
    scoringDimensions: SCORE_DIMENSIONS,
    learnerProfile: {
      levelDescription: learnerProfile.levelDescription || "",
      knownLanguages: Array.isArray(learnerProfile.knownLanguages) ? learnerProfile.knownLanguages : [],
      goal: learnerProfile.goal || ""
    },
    originalInputText: typeof cfg.originalInputText === "string" ? cfg.originalInputText : "",
    requestedFormat: cfg.requestedFormat || null,
    selectedFormat: cfg.selectedFormat || null,
    targetDurationSec: typeof cfg.targetDurationSec === "number" ? cfg.targetDurationSec : null,
    structuralMetrics: {
      actualDurationSec: structuralMetrics.actualDurationSec ?? null,
      durationRatio: structuralMetrics.durationRatio ?? null,
      sectionCount: structuralMetrics.sectionCount ?? null,
      playbackInstanceCount: structuralMetrics.playbackInstanceCount ?? null
    },
    generatedEducationalContent: cfg.educationalContent || null,
    generatedScript: typeof cfg.script === "string" ? cfg.script : ""
  };

  return {
    systemPrompt: JUDGE_SYSTEM_PROMPT,
    userPrompt: JSON.stringify(userPromptObject, null, 2),
    images: Array.isArray(cfg.images) ? cfg.images : []
  };
}

const REPAIR_INSTRUCTION = [
  "Your previous response was not valid JSON for the required contract.",
  `Return ONLY a valid ${JUDGE_SCHEMA_VERSION} JSON object. No markdown, no commentary.`
].join(" ");

// Run the AI judge against a generated episode.
//   provider: { complete({ systemPrompt, userPrompt, images }) -> { rawText } }
// Returns:
//   { ok: true, review }
//   { ok: false, errorCode, message }   (never throws; never leaks provider body)
async function runJudge(options) {
  const cfg = options && typeof options === "object" ? options : {};
  const provider = cfg.provider;
  if (!provider || typeof provider.complete !== "function") {
    return { ok: false, errorCode: "JUDGE_PROVIDER_UNAVAILABLE", message: "No judge provider configured." };
  }

  const prompt = buildJudgePrompt(cfg.input || {});

  let first;
  try {
    first = await provider.complete(prompt);
  } catch (error) {
    return { ok: false, errorCode: error.code || "JUDGE_PROVIDER_ERROR", message: sanitizeMessage(error) };
  }

  const firstParse = parseJudgeOutput(first && first.rawText);
  if (firstParse.ok) {
    return { ok: true, review: firstParse.value };
  }

  // One optional repair attempt for invalid JSON / schema.
  let second;
  try {
    second = await provider.complete({
      systemPrompt: prompt.systemPrompt,
      userPrompt: `${prompt.userPrompt}\n\n${REPAIR_INSTRUCTION}`,
      images: prompt.images
    });
  } catch (error) {
    return { ok: false, errorCode: error.code || "JUDGE_PROVIDER_ERROR", message: sanitizeMessage(error) };
  }

  const secondParse = parseJudgeOutput(second && second.rawText);
  if (secondParse.ok) {
    return { ok: true, review: secondParse.value };
  }

  return {
    ok: false,
    errorCode: "JUDGE_OUTPUT_INVALID",
    message: "Judge output failed validation after one repair attempt.",
    validationErrors: secondParse.errors || firstParse.errors || []
  };
}

// Never surface provider response bodies or stack traces to the report.
function sanitizeMessage(error) {
  if (!error) {
    return "Unknown judge provider error.";
  }
  if (error.code === "JUDGE_PROVIDER_TIMEOUT") {
    return "Judge provider request timed out.";
  }
  return "Judge provider request failed.";
}

module.exports = {
  JUDGE_SCHEMA_VERSION,
  SCORE_DIMENSIONS,
  JUDGE_RESULT_SCHEMA,
  JUDGE_SYSTEM_PROMPT,
  validateJudgeSchema,
  stripJsonFence,
  extractFirstJsonObject,
  parseJudgeOutput,
  buildJudgePrompt,
  runJudge
};
