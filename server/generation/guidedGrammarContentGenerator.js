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
  MAX_CONTRAST_MATRICES,
  validateGuidedGrammarLessonContent
} = require("./guidedGrammarLessonContentContract");
const { parseGuidedGrammarJson } = require("./guidedGrammarAnalyzer");

const GUIDED_GRAMMAR_CONTENT_ERROR_CODE = "GUIDED_GRAMMAR_CONTENT_INVALID";
const MAX_CONTENT_ATTEMPTS = 3;
const JSON_ONLY_CORRECTION = "Return a single valid JSON object and nothing else.";

const PHASE_PURPOSES = Object.freeze({
  warmup: "Compact model of the important forms, meanings, variations or contrasts.",
  recognition: "Hear Japanese, answer during the pause, then hear the FULL Russian meaning of that sentence.",
  production: "Hear one Russian cue, produce Japanese during the pause, then hear one Japanese answer.",
  contrastOrVariation:
    "Pass one shared lexical core through the targets that fit it as a contrast matrix; targets that cannot share a core are grouped into separate matrices.",
  quiz: "Listening-only final test, same action as recognition: hear Japanese, answer during the pause, then hear the FULL Russian meaning of that sentence."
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

// The contrast phase is the one count the model cannot be given as a flat
// "exactly N": the validator and the episode builder use as many matrices as
// it takes to cover every target, up to MAX_CONTRAST_MATRICES. So the rule
// states the length budget as the normal count, the coverage need as the
// reason it may be exceeded, and the hard ceiling.
function renderContrastMatrixCountRule(budget) {
  const normal = budget.contrastMatrices || 1;
  const max = budget.maxContrastMatrices || MAX_CONTRAST_MATRICES;
  return [
    `- Contrast matrices: produce ${normal} of them when every target fits the same lexical core;`,
    "  each then covers all targets, with a different core in each matrix.",
    "  When the targets cannot all fit one core (for example they belong to different word",
    "  classes), group the targets that fit together and give every group its own matrix, with a",
    "  core of the kind that fits. Every group needs a matrix, so the number of matrices may then",
    `  exceed ${normal}. Produce at most ${max} matrices in total (the hard limit), and make them`,
    "  together cover every declared target."
  ];
}

function attachAuthoritativeGrammarProfile(content, profile) {
  if (!content || typeof content !== "object" || Array.isArray(content)) {
    return content;
  }
  const authoritativeProfile = JSON.parse(JSON.stringify(profile || {}));
  return { ...content, grammarProfile: authoritativeProfile };
}

// The attempt a correction refers to, as the model wrote it: the runtime-owned
// profile is dropped so the model is never invited to echo it back.
function toPreviousAttempt(content) {
  if (!content || typeof content !== "object" || Array.isArray(content)) {
    return null;
  }
  const { grammarProfile: _grammarProfile, ...attempt } = content;
  return attempt;
}

function buildGuidedGrammarContentPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const profile = source.profile && typeof source.profile === "object" ? source.profile : {};
  const budget = source.budget && typeof source.budget === "object" ? source.budget : {};
  const corrections = Array.isArray(source.corrections) ? source.corrections : [];
  const previousAttempt = toPreviousAttempt(source.previousContent);
  const learnerScope = String(source.learnerScope || "").trim();

  const lines = [
    "You write a Japanese grammar lesson for a Russian-speaking learner.",
    "Return ONLY one JSON object with the lesson-content fields described below.",
    `The runtime attaches grammarProfile and then validates ${GUIDED_GRAMMAR_LESSON_CONTENT_SCHEMA_VERSION}.`,
    "No prose, no markdown fence.",
    "",
    "Validated grammar profile (authoritative context; do NOT echo it in the JSON output):",
    JSON.stringify(profile),
    "",
    ...(learnerScope
      ? [
        `Learner's stated course scope (authoritative, no other level applies and none may be inferred): ${learnerScope}`,
        "Every Japanese sentence must stay within this scope; use nothing it excludes.",
        ""
      ]
      : []),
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
    '  "phases": { "warmup": { "drills": [...] },',
    '              "recognition": { "drills": [...] },',
    '              "production": { "drills": [...] },',
    '              "contrastOrVariation": { "matrices": [...] },',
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
    'Each contrast matrix is { "lexicalCore": { "kind": "verb"|"adjective"|"noun_predicate"|"sentence_frame",',
    '    "ja": string, "stemJa": string, "ru": string },',
    '  "rows": [{ "targetId": string, "ja": string, "ru": string }] }.',
    "",
    "Exact audible segment shapes (no additional segments are allowed):",
    ...renderLanguageDirectionRules(),
    "",
    "Rules:",
    `- Produce exactly ${budget.recognition || 4} recognition drills, ${budget.production || 4} production`,
    `  drills, ${budget.quiz || 4} quiz drills and ${budget.dialogueLines || 6} dialogue lines.`,
    `- Produce exactly ${Array.isArray(profile.targets) ? profile.targets.length : 1} warmup drills:`,
    "  one model drill per declared target.",
    ...renderContrastMatrixCountRule(budget),
    "- Cover every declared target in a balanced way across recognition, production,",
    "  quiz and the dialogue; the contrast matrices together cover them too.",
    "- In recognition and in the final quiz, the reveal is the complete contextual Russian meaning",
    "  of the Japanese sentence the learner just heard, because the spoken instruction for both",
    "  asks the learner to say what the sentence means. Naming the grammatical category or the",
    "  target (for example the target's label or meaning) instead of translating the sentence is",
    "  rejected in both phases. Any natural translation is accepted; it need not match one wording.",
    "- promptSegments hold what the learner hears before answering; answerSegments hold the",
    "  reveal. Keep both short enough to follow without a screen.",
    "- The Russian and the Japanese of every drill, matrix row and dialogue line are direct",
    "  translations of each other: the same action, the same people and things, the same tense",
    "  and the same sentence type. A question is a question in both languages and is marked as",
    "  one in the Japanese text; a statement is a statement in both.",
    "- In production, the ru prompt is the bare meaning or sentence to translate. Do not repeat",
    "  a meta-instruction such as 'say in Japanese' in every item; code announces the phase.",
    "- Each ru speech segment must contain Russian only. Each ja speech segment must contain",
    "  Japanese only. Matrix cores and matrix rows follow the same rule. Never mix",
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

  lines.push(
    "- Every contrast matrix declares ONE lexical core (a verb, an adjective, a noun predicate",
    "  or a sentence frame) and lists one row for each target that can grammatically be applied",
    "  to that core, in profile order, never the same target twice. Never force a target onto a",
    "  core it does not grammatically apply to.",
    "- stemJa is copied from lexicalCore.ja: a piece of the core that every row of the matrix",
    "  also contains unchanged. It reaches the last character of the core predicate that never",
    "  changes and stops before the first character that inflects. It is never the whole",
    "  dictionary form when that form's ending changes between rows, and never only the words",
    "  in front of the predicate. In the clause that holds the core, only the ending contributed",
    "  by the target pattern follows stemJa.",
    "- When the practised grammar continues into a second clause (a condition, a concession, a",
    "  reason, a time frame), put a comma (、) between the clauses. Only the clause before the",
    "  first comma is compared across rows, so the continuation may differ from row to row when",
    "  the grammar needs it: a condition and a concession call for different outcomes.",
    "- Inside one matrix the clause that holds the core expresses the SAME content in every row;",
    "  only the practised grammar may change there.",
    "  A shared scene or topic word with different predicates is NOT a lexical core and",
    "  is rejected: the row endings must be the target patterns applied to the same core.",
    "- Each matrix may use a different lexical core."
  );

  if (corrections.length > 0) {
    if (previousAttempt) {
      // Pointers in the corrections address this exact attempt. Showing it
      // lets the model repair the flagged items instead of rewriting the whole
      // lesson and introducing new mistakes elsewhere.
      lines.push(
        "",
        "Your previous attempt:",
        JSON.stringify(previousAttempt),
        "",
        "Fix these problems found in that attempt. Pointers refer to it. Change only what the",
        "problems require, keep every other item exactly as it was, and return the complete",
        "corrected JSON object:"
      );
    } else {
      lines.push("", "Fix these problems found in your previous attempt:");
    }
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
    let previousContent = source.previousContent || null;
    let lastDiagnostics = ["guided_grammar_content_failed"];
    // What each structural attempt produced, for the optional local trace. It is
    // never part of the public failure result.
    const attemptLog = [];
    let lastCandidate = null;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const prompt = buildGuidedGrammarContentPrompt({
        profile: source.profile,
        budget: source.budget,
        corrections,
        previousContent,
        learnerScope: source.request && source.request.learnerScope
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
          diagnostics: ["guided_grammar_content_provider_transport_error", `attempt=${attempt}`],
          attemptLog: attemptLog.concat([{ attempt, outcome: "provider_transport_error" }]),
          lastCandidate
        };
      }

      let parsed = null;
      try {
        parsed = parseGuidedGrammarJson(providerResult && providerResult.rawOutput);
      } catch (_parseError) {
        lastDiagnostics = ["guided_grammar_content_parse_error", `attempt=${attempt}`];
        attemptLog.push({ attempt, outcome: "parse_error", corrections: corrections.slice() });
        // Nothing usable came back, so the earlier attempt and its corrections
        // still stand; only the format reminder is added.
        if (!corrections.includes(JSON_ONLY_CORRECTION)) {
          corrections = corrections.concat([JSON_ONLY_CORRECTION]);
        }
        continue;
      }

      const candidate = attachAuthoritativeGrammarProfile(parsed, source.profile);
      lastCandidate = candidate;
      const validation = validateGuidedGrammarLessonContent(candidate);
      if (!validation.valid) {
        lastDiagnostics = [
          "guided_grammar_content_validation_failed",
          `attempt=${attempt}`,
          ...validation.diagnostics
        ];
        attemptLog.push({
          attempt,
          outcome: "validation_failed",
          corrections: corrections.slice(),
          diagnostics: validation.diagnostics.slice(0, 20)
        });
        corrections = validation.diagnostics.slice(0, 10);
        previousContent = candidate;
        continue;
      }

      attemptLog.push({ attempt, outcome: "ok", corrections: corrections.slice() });
      return {
        ok: true,
        content: candidate,
        diagnostics: [`GUIDED_GRAMMAR_CONTENT_OK attempts=${attempt}`],
        attemptLog
      };
    }

    return {
      ok: false,
      errorCode: GUIDED_GRAMMAR_CONTENT_ERROR_CODE,
      diagnostics: lastDiagnostics,
      attemptLog,
      lastCandidate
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
