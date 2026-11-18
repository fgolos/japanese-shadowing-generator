"use strict";

// Guided grammar analyzer.
//
// Turns a runtime guided_grammar_request_v1 into a validated grammar_profile_v1.
// The analyzer is the ONLY place that interprets the learner's free-text grammar
// focus, and it may only emit the generic profile contract: it never produces
// audio steps, sections, pauses, voices, or repeated passes.

const { stripMarkdownFence } = require("./providerAdapter");
const {
  GRAMMAR_PROFILE_SCHEMA_VERSION,
  GRAMMAR_FOCUS_KINDS,
  GRAMMAR_RELATIONSHIP_KINDS,
  EXERCISE_PRIMITIVES,
  MAX_PROFILE_TARGETS,
  validateGrammarProfile
} = require("./guidedGrammarProfileContract");

const GUIDED_GRAMMAR_ANALYSIS_ERROR_CODE = "GUIDED_GRAMMAR_ANALYSIS_INVALID";
const MAX_ANALYSIS_ATTEMPTS = 3;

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

// Shared structured-output parser for every guided grammar provider call.
function parseGuidedGrammarJson(rawOutput) {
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

function optionalLine(label, value) {
  const text = String(value || "").trim();
  return text ? `${label}: ${text}` : null;
}

function buildGrammarAnalysisPrompt(request) {
  const source = request && typeof request === "object" ? request : {};
  const lines = [
    "You analyze Japanese grammar for a Russian-speaking learner.",
    "Return ONLY one JSON object conforming to grammar_profile_v1. No prose, no markdown fence.",
    "",
    `Requested grammar focus: ${String(source.grammarFocus || "").trim()}`,
    optionalLine("Learner level", source.learnerLevel),
    optionalLine("Learner boundary", source.learnerBoundaryText),
    optionalLine("Source material", source.sourceMaterial),
    "",
    "Schema:",
    "{",
    `  "schemaVersion": "${GRAMMAR_PROFILE_SCHEMA_VERSION}",`,
    '  "titleRu": string,',
    `  "focusKind": one of ${GRAMMAR_FOCUS_KINDS.join(" | ")},`,
    '  "scopeRu": string,',
    '  "targets": [{ "id": string, "labelRu": string, "patternJa": string, "meaningRu": string,',
    '               "usageRu"?: string, "formationRu"?: string, "variationsJa"?: [string],',
    '               "exceptionsRu"?: [string], "sourceGroundingRef"?: string }],',
    `  "relationships"?: [{ "kind": ${GRAMMAR_RELATIONSHIP_KINDS.map((value) => `"${value}"`).join("|")},`,
    '                       "targetIds": [string], "explanationRu": string }],',
    '  "commonErrors"?: [{ "descriptionRu": string, "correctionRu"?: string }],',
    `  "recommendedDrillCapabilities"?: [${EXERCISE_PRIMITIVES.map((value) => `"${value}"`).join(", ")}],`,
    '  "prerequisitesRu"?: [string],',
    '  "sourceGroundingRefs"?: [string],',
    '  "warnings"?: [string]',
    "}",
    "",
    "Rules:",
    `- Declare between 1 and ${MAX_PROFILE_TARGETS} targets. One lesson must stay coherent.`,
    "- If the requested focus is broader than one lesson, narrow it to an explicit teachable",
    "  scope, describe that scope in scopeRu, and report the narrowing in warnings.",
    "  Never silently drop an essential distinction and never replace the requested topic.",
    "- scopeRu is one short learner-facing Russian sentence (at most 220 characters). Describe",
    "  only what will be learned. Do not describe the lesson format, phases, repetitions or",
    "  hands-free operation, and do not put textbook names or Japanese patterns in scopeRu.",
    "- Target ids are opaque (for example target_1, target_2). Do not encode meaning in them.",
    "- A pattern that is formed differently for different word classes (verbs, adjectives, nouns)",
    "  is ONE target: describe each class in formationRu and variationsJa. Declare separate targets",
    "  only for forms that are genuinely different things to learn, not for the same pattern once",
    "  per word class.",
    "- patternJa must be written in Japanese.",
    "- All Russian fields must be written in Russian; never write explanations in English.",
    "  titleRu must not contain Latin text. scopeRu, labelRu, meaningRu and usageRu are spoken",
    "  by a Russian voice and must contain neither Latin text nor Japanese script. Put every",
    "  Japanese form in patternJa or variationsJa instead. Other analytic Russian fields may",
    "  cite a Japanese form when necessary.",
    "- Distinguish form (patternJa/formationRu), meaning (meaningRu) and usage (usageRu).",
    "- Respect the learner level and the learner boundary.",
    "- Ground the analysis in the supplied source material when it is present."
  ];

  const corrections = Array.isArray(source.corrections) ? source.corrections : [];
  if (corrections.length > 0) {
    lines.push("", "A reviewer rejected your previous analysis. Fix these problems:");
    for (const correction of corrections) {
      lines.push(`- ${correction}`);
    }
  }

  return lines.filter((line) => line !== null).join("\n");
}

// Analyze the runtime request into a validated grammar profile.
//
// mode "mock" uses the deterministic provider-adapter mock. Real mode retries a
// bounded number of times on parse/validation failure and then fails closed.
function createGuidedGrammarAnalyzer(options) {
  const settings = options && typeof options === "object" ? options : {};
  const adapter = settings.adapter || null;
  const mode = String(settings.mode || "mock").toLowerCase();

  async function analyze(request) {
    if (!adapter || typeof adapter.analyzeGuidedGrammar !== "function") {
      return {
        ok: false,
        errorCode: GUIDED_GRAMMAR_ANALYSIS_ERROR_CODE,
        diagnostics: ["guided_grammar_analysis_provider_unavailable"]
      };
    }

    const prompt = buildGrammarAnalysisPrompt(request);
    const attempts = mode === "mock" ? 1 : MAX_ANALYSIS_ATTEMPTS;
    let lastDiagnostics = ["guided_grammar_analysis_failed"];
    // Per-attempt outcomes for the optional local trace; never public.
    const attemptLog = [];

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      let providerResult = null;
      try {
        providerResult = await adapter.analyzeGuidedGrammar({ prompt, request });
      } catch (_error) {
        return {
          ok: false,
          errorCode: GUIDED_GRAMMAR_ANALYSIS_ERROR_CODE,
          diagnostics: ["guided_grammar_analysis_provider_transport_error", `attempt=${attempt}`],
          attemptLog: attemptLog.concat([{ attempt, outcome: "provider_transport_error" }])
        };
      }

      let parsed = null;
      try {
        parsed = parseGuidedGrammarJson(providerResult && providerResult.rawOutput);
      } catch (_parseError) {
        lastDiagnostics = ["guided_grammar_analysis_parse_error", `attempt=${attempt}`];
        attemptLog.push({ attempt, outcome: "parse_error" });
        continue;
      }

      const validation = validateGrammarProfile(parsed);
      if (!validation.valid) {
        lastDiagnostics = [
          "guided_grammar_analysis_validation_failed",
          `attempt=${attempt}`,
          ...validation.diagnostics
        ];
        attemptLog.push({ attempt, outcome: "validation_failed", diagnostics: validation.diagnostics.slice(0, 20) });
        continue;
      }

      attemptLog.push({ attempt, outcome: "ok" });
      return {
        ok: true,
        profile: parsed,
        warnings: Array.isArray(parsed.warnings) ? parsed.warnings.slice() : [],
        diagnostics: [`GUIDED_GRAMMAR_ANALYSIS_OK attempts=${attempt}`],
        attemptLog
      };
    }

    return {
      ok: false,
      errorCode: GUIDED_GRAMMAR_ANALYSIS_ERROR_CODE,
      diagnostics: lastDiagnostics,
      attemptLog
    };
  }

  return { analyze };
}

module.exports = {
  GUIDED_GRAMMAR_ANALYSIS_ERROR_CODE,
  MAX_ANALYSIS_ATTEMPTS,
  buildGrammarAnalysisPrompt,
  parseGuidedGrammarJson,
  createGuidedGrammarAnalyzer
};
