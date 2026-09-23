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
  PRIMITIVE_SEGMENT_SHAPES,
  validateGuidedGrammarLessonContent
} = require("./guidedGrammarLessonContentContract");
const { parseGuidedGrammarJson } = require("./guidedGrammarAnalyzer");

const GUIDED_GRAMMAR_CONTENT_ERROR_CODE = "GUIDED_GRAMMAR_CONTENT_INVALID";
const MAX_CONTENT_ATTEMPTS = 3;

const PHASE_PURPOSES = Object.freeze({
  warmup: "Compact model of the important forms, meanings, variations or contrasts.",
  recognition: "Hear Japanese, answer during the pause, then hear one Russian meaning or label.",
  production: "Hear one Russian cue, produce Japanese during the pause, then hear one Japanese answer.",
  contrastOrVariation:
    "Contrast the targets when several exist; otherwise practise meaningful audible variations "
    + "or transformations. It must never be empty.",
  quiz: "Listening-only final test: hear Japanese and reveal one short Russian meaning or label."
});

function renderLanguageDirectionRules() {
  const lines = [];
  for (const phase of LESSON_PHASES) {
    for (const primitive of PHASE_ALLOWED_PRIMITIVES[phase]) {
      if (primitive === "compare") {
        lines.push(`- ${phase}/compare: promptSegments are 2-8 ja segments; answerSegments are exactly 1 ru segment.`);
        continue;
      }
      const shape = PRIMITIVE_SEGMENT_SHAPES[primitive];
      lines.push(
        `- ${phase}/${primitive}: promptSegments are exactly ${shape.prompt.join(" then ")}; `
        + `answerSegments are exactly ${shape.answer.join(" then ")}.`
      );
    }
  }
  return lines;
}

function attachAuthoritativeGrammarProfile(content, profile) {
  if (!content || typeof content !== "object" || Array.isArray(content)) {
    return content;
  }
  const authoritativeProfile = JSON.parse(JSON.stringify(profile || {}));
  return { ...content, grammarProfile: authoritativeProfile };
}

function buildGuidedGrammarContentPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const profile = source.profile && typeof source.profile === "object" ? source.profile : {};
  const budget = source.budget && typeof source.budget === "object" ? source.budget : {};
  const corrections = Array.isArray(source.corrections) ? source.corrections : [];

  const lines = [
    "You write a Japanese grammar lesson for a Russian-speaking learner.",
    "Return ONLY one JSON object with the lesson-content fields described below.",
    `The runtime attaches grammarProfile and then validates ${GUIDED_GRAMMAR_LESSON_CONTENT_SCHEMA_VERSION}.`,
    "No prose, no markdown fence.",
    "",
    "Validated grammar profile (authoritative context; do NOT echo it in the JSON output):",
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
    '  "phases": { "warmup": { "sharedAnchor"?: { "ja": string, "ru": string }, "drills": [...] },',
    '              "recognition": { "drills": [...] },',
    '              "production": { "drills": [...] },',
    '              "contrastOrVariation": { "sharedAnchor"?: { "ja": string, "ru": string }, "drills": [...] },',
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
    "Exact audible segment shapes (no additional segments are allowed):",
    ...renderLanguageDirectionRules(),
    "",
    "Rules:",
    `- Produce exactly ${budget.recognition || 4} recognition drills, ${budget.production || 4} production`,
    `  drills, ${budget.contrastOrVariation || 3} contrast/variation drills, ${budget.quiz || 4} quiz`,
    `  drills and ${budget.dialogueLines || 6} dialogue lines.`,
    `- Produce exactly ${Array.isArray(profile.targets) ? profile.targets.length : 1} warmup drills:`,
    "  one model drill per declared target.",
    "- Cover every declared target in a balanced way across recognition, production,",
    "  contrastOrVariation, quiz and the dialogue.",
    "- promptSegments hold what the learner hears before answering; answerSegments hold the",
    "  reveal. Keep both short enough to follow without a screen.",
    "- In production, the ru prompt is the bare meaning or sentence to translate. Do not repeat",
    "  a meta-instruction such as 'say in Japanese' in every item; code announces the phase.",
    "- Each ru speech segment must contain Russian only. Each ja speech segment must contain",
    "  Japanese only. sharedAnchor.ru and sharedAnchor.ja follow the same rule. Never mix",
    "  scripts in one utterance and never write explanations in English.",
    "- This is audio without a screen. Never use blanks, underscores, arrows, slashes, option",
    "  letters, written menus, or cues such as A:, B:, 'first option' and 'second option'.",
    "- Never present intentionally incorrect Japanese for the learner to repair.",
    "- Never repeat the same prompt twice inside one phase.",
    "- Write exactly ONE coherent dialogue. Do not write separate dialogues for separate passes;",
    "  the lesson reuses these same lines three times. titleRu is only a short scene title.",
    "  Alternate speakers naturally, keep one consistent register, make each reply answer the",
    "  previous line, and cover every declared target across the dialogue.",
    "- Do not emit grammarProfile. The runtime attaches the authoritative validated profile.",
    "- Keep every segment compact: one short, natural, complete spoken sentence or cue, with no",
    "  redundant explanation. Use informal singular Russian instructions consistently.",
    "- Stay strictly inside the declared scope and learner level.",
    "- Do NOT emit pauses, voice ids, speeds, repeat counts, section ids or step ordering."
  );

  if (profile.focusKind === "contrast_set") {
    lines.push(
      "- Because focusKind is contrast_set, warmup and contrastOrVariation must each contain",
      "  sharedAnchor {ja, ru}. Within each phase, reuse that one lexical item or sentence frame",
      "  across every target. All contrastOrVariation drills must use compare. This is a generic",
      "  shared-anchor matrix; do not substitute unrelated examples."
    );
  }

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

      const candidate = attachAuthoritativeGrammarProfile(parsed, source.profile);
      const validation = validateGuidedGrammarLessonContent(candidate);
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
        content: candidate,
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
  renderLanguageDirectionRules,
  attachAuthoritativeGrammarProfile,
  buildGuidedGrammarContentPrompt,
  createGuidedGrammarContentGenerator
};
