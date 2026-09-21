"use strict";

// Constrained guided grammar content generator.
//
// Given only the validated request and the validated grammar profile, the model
// generates semantic drills and one dialogue. It may choose only from the
// allow-listed exercise primitives for each fixed phase, and it may not emit any
// audio topology: pauses, voices, speeds, repeated passes, section ids, and the
// three dialogue projections all belong to deterministic code.

const {
  GUIDED_GRAMMAR_LESSON_CONTENT_SCHEMA_VERSION,
  LESSON_PHASES,
  PHASE_ALLOWED_PRIMITIVES,
  validateGuidedGrammarLessonContent
} = require("./guidedGrammarLessonContentContract");
const { parseGuidedGrammarJson } = require("./guidedGrammarAnalyzer");

const GUIDED_GRAMMAR_CONTENT_ERROR_CODE = "GUIDED_GRAMMAR_CONTENT_INVALID";
const MAX_CONTENT_ATTEMPTS = 3;

const PHASE_PURPOSES = Object.freeze({
  warmup: "Compact model of the important forms, meanings, variations or contrasts.",
  recognition: "Understand, distinguish, classify or interpret Japanese.",
  production: "Produce or transform Japanese from a Russian meaning, context or cue.",
  contrastOrVariation:
    "Contrast the targets when several exist; otherwise practise meaningful variations, "
    + "minimal pairs, transformations or error correction. It must never be empty.",
  quiz: "Mixed final test using appropriate primitives with a short answer reveal."
});

function buildGuidedGrammarContentPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const profile = source.profile && typeof source.profile === "object" ? source.profile : {};
  const budget = source.budget && typeof source.budget === "object" ? source.budget : {};
  const corrections = Array.isArray(source.corrections) ? source.corrections : [];

  const lines = [
    "You write a Japanese grammar lesson for a Russian-speaking learner.",
    `Return ONLY one JSON object conforming to ${GUIDED_GRAMMAR_LESSON_CONTENT_SCHEMA_VERSION}.`,
    "No prose, no markdown fence.",
    "",
    "Validated grammar profile (authoritative, copy it back unchanged into grammarProfile):",
    JSON.stringify(profile),
    "",
    "Phases and their fixed purposes:"
  ];

  for (const phase of LESSON_PHASES) {
    lines.push(
      `- ${phase}: ${PHASE_PURPOSES[phase]} Allowed primitives: `
      + `${PHASE_ALLOWED_PRIMITIVES[phase].join(", ")}.`
    );
  }

  lines.push(
    "",
    "Shape:",
    "{",
    `  "schemaVersion": "${GUIDED_GRAMMAR_LESSON_CONTENT_SCHEMA_VERSION}",`,
    '  "grammarProfile": <the profile above>,',
    '  "phases": { "warmup": { "drills": [...] }, "recognition": { "drills": [...] },',
    '              "production": { "drills": [...] }, "contrastOrVariation": { "drills": [...] },',
    '              "quiz": { "drills": [...] } },',
    '  "dialogue": { "titleRu": string, "lines": [{ "speaker": "A"|"B", "ja": string,',
    '               "ru": string, "targetIds": [string] }] },',
    '  "generationWarnings"?: [string]',
    "}",
    "",
    'Each drill is { "type": <allowed primitive>, "targetIds": [declared target ids],',
    '  "promptSegments": [{ "language": "ru"|"ja", "text": string }],',
    '  "answerSegments": [{ "language": "ru"|"ja", "text": string }] }.',
    "",
    "Rules:",
    `- Produce about ${budget.recognition || 4} recognition drills, ${budget.production || 4} production`,
    `  drills, ${budget.contrastOrVariation || 3} contrast/variation drills, ${budget.quiz || 4} quiz`,
    `  drills and ${budget.dialogueLines || 6} dialogue lines.`,
    "- Model every declared target at least once in warmup, using the model primitive.",
    "- Cover every declared target in a balanced way across recognition, production and quiz.",
    "- promptSegments hold what the learner hears before answering; answerSegments hold the",
    "  reveal. Keep both short enough to follow without a screen.",
    "- Russian text must be written in Russian. Latin characters are allowed only where they",
    "  are natural inside Russian prose, such as a textbook name, a JLPT level, or a romanized",
    "  citation. Do not write explanations in English. Japanese text must be written in Japanese.",
    "- Never repeat the same prompt twice inside one phase.",
    "- Write exactly ONE coherent dialogue. Do not write separate dialogues for separate passes;",
    "  the lesson reuses these same lines three times.",
    "- Stay strictly inside the declared scope and learner level.",
    "- Do NOT emit pauses, voice ids, speeds, repeat counts, section ids or step ordering."
  );

  if (corrections.length > 0) {
    lines.push("", "Fix these problems found in your previous attempt:");
    for (const correction of corrections) {
      lines.push(`- ${correction}`);
    }
  }

  return lines.join("\n");
}

// Generate validated guided_grammar_lesson_content_v1 for one profile.
function createGuidedGrammarContentGenerator(options) {
  const settings = options && typeof options === "object" ? options : {};
  const adapter = settings.adapter || null;
  const mode = String(settings.mode || "mock").toLowerCase();

  async function generate(input) {
    if (!adapter || typeof adapter.generateGuidedGrammarLessonContent !== "function") {
      return {
        ok: false,
        errorCode: GUIDED_GRAMMAR_CONTENT_ERROR_CODE,
        diagnostics: ["guided_grammar_content_provider_unavailable"]
      };
    }

    const source = input && typeof input === "object" ? input : {};
    const attempts = mode === "mock" ? 1 : MAX_CONTENT_ATTEMPTS;
    let corrections = Array.isArray(source.corrections) ? source.corrections.slice() : [];
    let lastDiagnostics = ["guided_grammar_content_failed"];

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const prompt = buildGuidedGrammarContentPrompt({
        profile: source.profile,
        budget: source.budget,
        corrections
      });

      let providerResult = null;
      try {
        providerResult = await adapter.generateGuidedGrammarLessonContent({
          prompt,
          profile: source.profile,
          request: source.request
        });
      } catch (_error) {
        return {
          ok: false,
          errorCode: GUIDED_GRAMMAR_CONTENT_ERROR_CODE,
          diagnostics: ["guided_grammar_content_provider_transport_error", `attempt=${attempt}`]
        };
      }

      let parsed = null;
      try {
        parsed = parseGuidedGrammarJson(providerResult && providerResult.rawOutput);
      } catch (_parseError) {
        lastDiagnostics = ["guided_grammar_content_parse_error", `attempt=${attempt}`];
        corrections = ["Return a single valid JSON object and nothing else."];
        continue;
      }

      const validation = validateGuidedGrammarLessonContent(parsed);
      if (!validation.valid) {
        lastDiagnostics = [
          "guided_grammar_content_validation_failed",
          `attempt=${attempt}`,
          ...validation.diagnostics
        ];
        corrections = validation.diagnostics.slice(0, 10);
        continue;
      }

      return {
        ok: true,
        content: parsed,
        diagnostics: [`GUIDED_GRAMMAR_CONTENT_OK attempts=${attempt}`]
      };
    }

    return {
      ok: false,
      errorCode: GUIDED_GRAMMAR_CONTENT_ERROR_CODE,
      diagnostics: lastDiagnostics
    };
  }

  return { generate };
}

module.exports = {
  GUIDED_GRAMMAR_CONTENT_ERROR_CODE,
  MAX_CONTENT_ATTEMPTS,
  PHASE_PURPOSES,
  buildGuidedGrammarContentPrompt,
  createGuidedGrammarContentGenerator
};
