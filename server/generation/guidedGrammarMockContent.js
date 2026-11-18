"use strict";

// Deterministic mock analysis and content for the guided grammar lesson.
//
// The mock path exists so the whole vertical slice (planner, executor, service,
// builder, audio, export, library) can run without a provider. It is
// grammar-agnostic: it produces a structurally valid, level-neutral profile and
// lesson for ANY requested grammar focus and never inspects the focus text.
//
// Requested focus text is intentionally NOT echoed into the Russian fields: the
// focus may be written in any script, while Russian fields must contain Cyrillic.
// (Latin characters are legal inside Russian prose, but a focus written entirely
// in Japanese or Latin script would leave the field without any Cyrillic.)

const { GRAMMAR_PROFILE_SCHEMA_VERSION } = require("./guidedGrammarProfileContract");
const { GUIDED_GRAMMAR_LESSON_CONTENT_SCHEMA_VERSION } = require("./guidedGrammarLessonContentContract");
const {
  GUIDED_GRAMMAR_REVIEW_CHECKS,
  GUIDED_GRAMMAR_PROFILE_REVIEW_CHECKS
} = require("./guidedGrammarReviewChecks");

const MOCK_TARGET_COUNT = 2;

const MOCK_PATTERNS = ["～ます", "～ません"];
const MOCK_EXAMPLES = ["毎日日本語を勉強します。", "今日は勉強しません。"];
// One lexical core passed through every mock target, so the mock content is a
// real contrast matrix rather than unrelated sentences sharing a scene word.
const MOCK_MATRIX_ROWS = ["毎日日本語を勉強します。", "毎日日本語を勉強しません。"];
const MOCK_MATRIX_MEANINGS = [
  "Каждый день я занимаюсь японским языком.",
  "Каждый день я не занимаюсь японским языком."
];
const MOCK_MEANINGS = ["Каждый день занимаюсь японским.", "Сегодня не занимаюсь."];

function segment(language, text) {
  return { language, text };
}

function buildMockGrammarProfile(request) {
  const source = request && typeof request === "object" ? request : {};
  const warnings = [];
  if (String(source.grammarFocus || "").trim().length > 120) {
    warnings.push("Тема сужена до одного занятия.");
  }

  const targets = [];
  for (let index = 0; index < MOCK_TARGET_COUNT; index += 1) {
    targets.push({
      id: `target_${index + 1}`,
      labelRu: `форма номер ${index + 1}`,
      patternJa: MOCK_PATTERNS[index],
      meaningRu: `значение формы номер ${index + 1}`,
      usageRu: `Используется в учебных примерах номер ${index + 1}.`
    });
  }

  return {
    schemaVersion: GRAMMAR_PROFILE_SCHEMA_VERSION,
    titleRu: "Учебная грамматическая тема",
    focusKind: "contrast_set",
    scopeRu: "Учебный объём для одного занятия без провайдера.",
    targets,
    relationships: [
      {
        kind: "contrast",
        targetIds: targets.map((target) => target.id),
        explanationRu: "Формы противопоставлены по смыслу высказывания."
      }
    ],
    commonErrors: [
      { descriptionRu: "Смешивать формы без учёта смысла." }
    ],
    recommendedDrillCapabilities: ["model", "recognize", "produce", "compare"],
    warnings
  };
}

function buildMockLessonContent(profile) {
  const targets = Array.isArray(profile && profile.targets) ? profile.targets : [];
  const ids = targets.map((target) => target.id);
  const exampleFor = (index) => MOCK_EXAMPLES[index % MOCK_EXAMPLES.length];
  const meaningFor = (index) => MOCK_MEANINGS[index % MOCK_MEANINGS.length];

  const warmup = targets.map((target, index) => ({
    type: "model",
    targetIds: [target.id],
    promptSegments: [segment("ja", exampleFor(index))],
    answerSegments: [segment("ru", meaningFor(index))]
  }));

  const recognition = targets.map((target, index) => ({
    type: "recognize",
    targetIds: [target.id],
    promptSegments: [segment("ja", `${exampleFor(index)}`)],
    answerSegments: [segment("ru", meaningFor(index))]
  }));

  const production = targets.map((target, index) => ({
    type: "produce",
    targetIds: [target.id],
    promptSegments: [segment("ru", meaningFor(index))],
    answerSegments: [segment("ja", exampleFor(index))]
  }));

  const contrastMatrices = [{
    lexicalCore: { kind: "verb", ja: "勉強する", stemJa: "勉強", ru: "заниматься" },
    rows: targets.map((target, index) => ({
      targetId: target.id,
      ja: MOCK_MATRIX_ROWS[index % MOCK_MATRIX_ROWS.length],
      ru: MOCK_MATRIX_MEANINGS[index % MOCK_MATRIX_MEANINGS.length]
    }))
  }];

  const quiz = targets.map((target, index) => ({
    type: "recognize",
    targetIds: [target.id],
    promptSegments: [segment("ja", `${exampleFor(index)}`)],
    answerSegments: [segment("ru", meaningFor(index))]
  }));

  return {
    schemaVersion: GUIDED_GRAMMAR_LESSON_CONTENT_SCHEMA_VERSION,
    grammarProfile: profile,
    phases: {
      warmup: { drills: warmup },
      recognition: { drills: recognition },
      production: { drills: production },
      contrastOrVariation: { matrices: contrastMatrices },
      quiz: { drills: quiz }
    },
    dialogue: {
      titleRu: "Учебный диалог",
      lines: [
        { speaker: "A", ja: "毎日日本語を勉強しますか。", ru: "Ты каждый день занимаешься японским?", targetIds: ids.slice(0, 1) },
        { speaker: "B", ja: "はい、毎日日本語を勉強します。", ru: "Да, каждый день занимаюсь японским.", targetIds: ids.slice(0, 1) },
        { speaker: "A", ja: "今日も勉強しますか。", ru: "Сегодня тоже будешь заниматься?", targetIds: ids.slice(0, 1) },
        { speaker: "B", ja: "今日は勉強しません。", ru: "Сегодня не буду заниматься.", targetIds: ids.slice(-1) }
      ]
    },
    generationWarnings: []
  };
}

// Deterministic all-valid semantic review used by the mock provider path.
// One deterministic mock review answers both the profile review and the content
// review: it reports every check either reviewer can ask for. Each reviewer
// reads only the checks it declares, so the union is always sufficient.
function buildMockSemanticReview() {
  const checks = {};
  for (const check of GUIDED_GRAMMAR_PROFILE_REVIEW_CHECKS.concat(GUIDED_GRAMMAR_REVIEW_CHECKS)) {
    checks[check] = true;
  }
  return { valid: true, checks, issues: [] };
}

module.exports = {
  buildMockGrammarProfile,
  buildMockLessonContent,
  buildMockSemanticReview
};
