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

// Provider-facing JSON Schema for Azure/OpenAI strict structured outputs.
// It describes the SAME output shape as JUDGE_RESULT_SCHEMA but uses only the
// subset of JSON Schema that strict structured outputs accept:
//   - no $id
//   - schemaVersion is an enum (not const)
//   - integer scores are enums [1..5] (no minimum/maximum)
//   - no minLength on string fields
//   - confidence is a plain number (no minimum/maximum). The 0..1 bound is still
//     enforced locally by JUDGE_RESULT_SCHEMA after the output is parsed.
// Every object sets additionalProperties:false and lists all fields as required.
const JUDGE_PROVIDER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "scores", "criticalIssues", "strengths", "summary", "manualReviewPriority", "confidence"],
  properties: {
    schemaVersion: { type: "string", enum: [JUDGE_SCHEMA_VERSION] },
    scores: {
      type: "object",
      additionalProperties: false,
      required: SCORE_DIMENSIONS.slice(),
      properties: SCORE_DIMENSIONS.reduce((acc, key) => {
        acc[key] = { type: "integer", enum: [1, 2, 3, 4, 5] };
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
          code: { type: "string" },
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
    confidence: { type: "number" }
  }
};

// Human-readable descriptions of each scoring dimension. Included in the prompt
// so the contract is self-contained even when structured outputs are enabled.
const SCORE_DIMENSION_DESCRIPTIONS = Object.freeze({
  japaneseCorrectness: "Grammatical and lexical correctness of the Japanese.",
  naturalness: "How natural and idiomatic the Japanese sounds to a native speaker.",
  grounding: "Faithfulness to the provided source text and/or images only.",
  formatSuitability: "Fit of the chosen episode format for the learning goal.",
  pedagogicalUsefulness: "Usefulness of the episode for deliberate language practice.",
  progressionAndRepetition: "Quality of difficulty progression and use of repetition for shadowing.",
  levelAppropriateness: "Match to a learner around Genki II Lesson 16 (lower intermediate).",
  overallUsefulness: "Overall value of the episode as a shadowing exercise."
});

// A minimal but VALID example of the required output. It is included in the
// prompt and the repair instruction so the model always sees the exact target.
const ABBREVIATED_JSON_EXAMPLE = {
  schemaVersion: JUDGE_SCHEMA_VERSION,
  scores: {
    japaneseCorrectness: 4,
    naturalness: 4,
    grounding: 4,
    formatSuitability: 4,
    pedagogicalUsefulness: 4,
    progressionAndRepetition: 4,
    levelAppropriateness: 4,
    overallUsefulness: 4
  },
  criticalIssues: [
    {
      code: "EXAMPLE_ISSUE",
      severity: "minor",
      location: "sections[2].steps[1]",
      explanation: "Short description of the problem.",
      suggestedFix: "Short description of the fix."
    }
  ],
  strengths: ["Concrete strength of the episode."],
  summary: "One or two sentence overall summary.",
  manualReviewPriority: "low",
  confidence: 0.8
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

// Build a compact, token-light representation of the generated episode for the
// judge: only the fields that matter for review (section type, and per step the
// role, text, repeat count, and interaction). Large internal IDs, speech timing,
// synthesis settings, and diagnostics are intentionally dropped.
function compactEpisode(episode) {
  if (!episode || typeof episode !== "object") {
    return null;
  }
  const sections = Array.isArray(episode.sections) ? episode.sections : [];
  return {
    title: typeof episode.title === "string" ? episode.title : "",
    topic: typeof episode.topic === "string" ? episode.topic : "",
    sections: sections.map((section) => ({
      type: section && typeof section.type === "string" ? section.type : "",
      steps: (Array.isArray(section && section.steps) ? section.steps : []).map((step) => ({
        role: step && typeof step.role === "string" ? step.role : "",
        text: step && typeof step.text === "string" ? step.text : "",
        repeatCount: step && typeof step.repeatCount === "number" ? step.repeatCount : 1,
        interaction: step && typeof step.interaction === "string" ? step.interaction : ""
      }))
    }))
  };
}

// True when the compact episode already carries enough Japanese text that the
// flattened script would merely duplicate it. When false, the script is sent.
function episodeHasSufficientText(compact) {
  if (!compact || !Array.isArray(compact.sections)) {
    return false;
  }
  let textChars = 0;
  for (const section of compact.sections) {
    for (const step of (section.steps || [])) {
      if (typeof step.text === "string") {
        textChars += step.text.trim().length;
      }
    }
  }
  return textChars >= 80;
}

// Build the judge prompt. The prompt is fully self-contained: it carries the
// complete output contract (required field names, dimension descriptions,
// severity values, manualReviewPriority values, and an abbreviated valid JSON
// example) so it works with or without provider-side structured outputs.
// It deliberately EXCLUDES planner confidence, model identity, planner
// selectionReason, previous human ratings, and any deterministic pass/fail
// conclusion to reduce anchoring.
function buildJudgePrompt(input) {
  const cfg = input && typeof input === "object" ? input : {};
  const learnerProfile = cfg.learnerProfile || {};
  const structuralMetrics = cfg.structuralMetrics && typeof cfg.structuralMetrics === "object"
    ? cfg.structuralMetrics
    : {};

  const compact = compactEpisode(cfg.educationalContent);
  const includeScript = !episodeHasSufficientText(compact);

  const userPromptObject = {
    instructions: [
      "Evaluate the generated episode below.",
      "Score each dimension as an integer from 1 to 5.",
      "List concrete critical issues with short stable codes.",
      "Return a single JSON object that matches outputContract. Return JSON only."
    ],
    outputContract: {
      schemaVersion: JUDGE_SCHEMA_VERSION,
      requiredFields: [
        "schemaVersion", "scores", "criticalIssues", "strengths",
        "summary", "manualReviewPriority", "confidence"
      ],
      scoringDimensions: SCORE_DIMENSION_DESCRIPTIONS,
      scoreRange: "Each score is an integer: one of 1, 2, 3, 4, or 5.",
      criticalIssueFields: {
        code: "Short stable uppercase identifier for the issue.",
        severity: "One of: critical, major, minor.",
        location: "Where in the episode the issue occurs.",
        explanation: "Why it is a problem.",
        suggestedFix: "How to fix it."
      },
      manualReviewPriorityValues: ["low", "medium", "high"],
      confidence: "A number from 0 to 1.",
      example: ABBREVIATED_JSON_EXAMPLE
    },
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
    generatedEpisode: compact
  };
  if (includeScript) {
    userPromptObject.generatedScript = typeof cfg.script === "string" ? cfg.script : "";
  }

  return {
    systemPrompt: JUDGE_SYSTEM_PROMPT,
    userPrompt: JSON.stringify(userPromptObject, null, 2),
    images: Array.isArray(cfg.images) ? cfg.images : []
  };
}

// Validation errors are derived from schema paths and generic messages only, so
// they never carry model output text or secrets. This keeps them safe to send
// back to the provider and to persist in diagnostics.
function sanitizeValidationErrors(errors) {
  if (!Array.isArray(errors)) {
    return [];
  }
  return errors
    .filter((message) => typeof message === "string")
    .map((message) => message.replace(/\s+/g, " ").trim())
    .filter((message) => message.length > 0)
    .slice(0, 20);
}

// Build a repair instruction that includes the ACTUAL sanitized validation
// errors and the exact invalid/missing paths, and repeats the required shape.
function buildRepairInstruction(errors) {
  const safeErrors = sanitizeValidationErrors(errors);
  const lines = [
    "Your previous response was not valid JSON for the required contract.",
    `Return ONLY a single valid ${JUDGE_SCHEMA_VERSION} JSON object. No markdown, no commentary.`
  ];
  if (safeErrors.length > 0) {
    lines.push("Fix exactly these problems:");
    for (const message of safeErrors) {
      lines.push(`- ${message}`);
    }
  }
  lines.push("The JSON object must match this shape exactly:");
  lines.push(JSON.stringify(ABBREVIATED_JSON_EXAMPLE, null, 2));
  return lines.join("\n");
}

const RAW_OUTPUT_PREVIEW_MAX = 2000;

// A safe preview of the model's raw output: model output only, with any data:
// URLs redacted, capped at RAW_OUTPUT_PREVIEW_MAX characters. The prompt, API
// keys, and provider error bodies are never part of this value.
function buildRawOutputPreview(rawText) {
  let text = typeof rawText === "string" ? rawText : "";
  text = text.replace(
    /data:[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g,
    "[redacted-data-url]"
  );
  if (text.length > RAW_OUTPUT_PREVIEW_MAX) {
    text = text.slice(0, RAW_OUTPUT_PREVIEW_MAX);
  }
  return text;
}

// Build a safe per-attempt diagnostics record. parseErrors are sanitized; the
// raw output preview is model output only and length-capped.
function buildAttemptRecord(completion, parseResult) {
  const diagnostics = completion && completion.diagnostics && typeof completion.diagnostics === "object"
    ? completion.diagnostics
    : {};
  const rawText = completion && completion.rawText;
  return {
    parseErrors: parseResult && parseResult.ok ? [] : sanitizeValidationErrors(parseResult && parseResult.errors),
    apiSurface: typeof diagnostics.apiSurface === "string" ? diagnostics.apiSurface : null,
    httpStatus: typeof diagnostics.httpStatus === "number" ? diagnostics.httpStatus : null,
    finishReason: typeof diagnostics.finishReason === "string" ? diagnostics.finishReason : null,
    outputCharacters: typeof rawText === "string" ? rawText.length : 0,
    rawOutputPreview: buildRawOutputPreview(rawText)
  };
}

// Extract only the safe diagnostics (API surface and HTTP status) carried on a
// thrown provider error, e.g. JUDGE_STRUCTURED_OUTPUT_UNSUPPORTED.
function providerErrorDiagnostics(error) {
  const safe = error && error.diagnostics && typeof error.diagnostics === "object" ? error.diagnostics : null;
  if (!safe) {
    return undefined;
  }
  return {
    apiSurface: typeof safe.apiSurface === "string" ? safe.apiSurface : null,
    httpStatus: typeof safe.httpStatus === "number" ? safe.httpStatus : null
  };
}

// Run the AI judge against a generated episode.
//   provider: { complete({ systemPrompt, userPrompt, images }) -> { rawText, diagnostics } }
// Returns:
//   { ok: true, review }
//   { ok: false, errorCode, message, validationErrors?, diagnostics? }
//     (never throws; never leaks provider body)
async function runJudge(options) {
  const cfg = options && typeof options === "object" ? options : {};
  const provider = cfg.provider;
  if (!provider || typeof provider.complete !== "function") {
    return { ok: false, errorCode: "JUDGE_PROVIDER_UNAVAILABLE", message: "No judge provider configured." };
  }

  const prompt = buildJudgePrompt(cfg.input || {});
  const attempts = [];

  let first;
  try {
    first = await provider.complete(prompt);
  } catch (error) {
    return {
      ok: false,
      errorCode: error.code || "JUDGE_PROVIDER_ERROR",
      message: sanitizeMessage(error),
      diagnostics: providerErrorDiagnostics(error)
    };
  }

  const firstParse = parseJudgeOutput(first && first.rawText);
  attempts.push(buildAttemptRecord(first, firstParse));
  if (firstParse.ok) {
    return { ok: true, review: firstParse.value };
  }

  // Exactly one repair attempt. It keeps the original educational input and the
  // same images, and adds the actual validation errors plus the required shape.
  let second;
  try {
    second = await provider.complete({
      systemPrompt: prompt.systemPrompt,
      userPrompt: `${prompt.userPrompt}\n\n${buildRepairInstruction(firstParse.errors)}`,
      images: prompt.images
    });
  } catch (error) {
    return {
      ok: false,
      errorCode: error.code || "JUDGE_PROVIDER_ERROR",
      message: sanitizeMessage(error),
      diagnostics: { attempts }
    };
  }

  const secondParse = parseJudgeOutput(second && second.rawText);
  attempts.push(buildAttemptRecord(second, secondParse));
  if (secondParse.ok) {
    return { ok: true, review: secondParse.value };
  }

  return {
    ok: false,
    errorCode: "JUDGE_OUTPUT_INVALID",
    message: "Judge output failed validation after one repair attempt.",
    validationErrors: sanitizeValidationErrors(secondParse.errors || firstParse.errors || []),
    diagnostics: { attempts }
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
  JUDGE_PROVIDER_SCHEMA,
  JUDGE_SYSTEM_PROMPT,
  validateJudgeSchema,
  stripJsonFence,
  extractFirstJsonObject,
  parseJudgeOutput,
  buildJudgePrompt,
  buildRepairInstruction,
  buildRawOutputPreview,
  sanitizeValidationErrors,
  runJudge
};
