"use strict";

const { buildBilingualBoundarySection } = require("./bilingualBoundarySectionBuilder");

const EPISODE_TYPE = "transformation_drill";
const SECTION_ORDER = [
  "brief_intro",
  "transformation_practice",
  "brief_outro"
];

const MIN_THINK_PAUSE_MS = 900;
const MAX_THINK_PAUSE_MS = 5600;
const MIN_REPEAT_PAUSE_MS = 900;
const MAX_REPEAT_PAUSE_MS = 5600;
const MIN_SHADOW_PAUSE_MS = 800;
const MAX_SHADOW_PAUSE_MS = 5200;

// Stage 4: stable validated core size for the legacy creative (instruction-only)
// transformation path. Source-bound worksheets always preserve every analyzed
// item. Playback duration is scaled downstream by the deterministic budgeter,
// never by inventing more unique transformation items.
const TRANSFORMATION_CORE_ITEM_COUNT = 8;

function normalizeSentence(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function resolveItemProfile() {
  return { practice: TRANSFORMATION_CORE_ITEM_COUNT };
}

function toFriendlyFormName(value) {
  const raw = String(value || "").trim();
  const normalized = raw.toLowerCase();
  if (!normalized) {
    return "";
  }

  if (normalized.includes("丁寧") || normalized.includes("ます") || normalized.includes("polite") || normalized.includes("masu")) {
    return "polite";
  }
  if (normalized.includes("普通") || normalized.includes("辞書") || normalized.includes("plain") || normalized.includes("casual")) {
    return "plain";
  }

  if (/^[a-z][a-z\s-]*$/.test(normalized)) {
    return normalized;
  }

  return "";
}

function toJapaneseFormName(value) {
  const raw = String(value || "").trim();
  const normalized = raw.toLowerCase();
  if (!normalized) {
    return "";
  }

  if (normalized.includes("丁寧") || normalized.includes("ます") || normalized.includes("polite") || normalized.includes("masu")) {
    return "丁寧形";
  }
  if (normalized.includes("普通") || normalized.includes("辞書") || normalized.includes("plain") || normalized.includes("casual")) {
    return "普通形";
  }

  return /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(raw) ? raw : "";
}

function resolvePracticeTopicLabels(analysis) {
  const objective = analysis && analysis.objective && typeof analysis.objective === "object"
    ? analysis.objective
    : {};

  const fromFormEn = toFriendlyFormName(objective.fromForm);
  const toFormEn = toFriendlyFormName(objective.toForm);
  const fromFormJa = toJapaneseFormName(objective.fromForm);
  const toFormJa = toJapaneseFormName(objective.toForm);

  return {
    fromFormEn,
    toFormEn,
    fromFormJa,
    toFormJa
  };
}

/**
 * Collect the distinct transformation directions present in the analysis. A
 * mixed worksheet (e.g. polite->plain in one section and present->past in
 * another) yields more than one distinct direction, in which case episode-level
 * labels must not claim a single global transformation.
 */
function resolveDistinctObjectives(analysis) {
  const sections = Array.isArray(analysis && analysis.sections) && analysis.sections.length > 0
    ? analysis.sections
    : (analysis && analysis.objective ? [{ objective: analysis.objective }] : []);

  const distinct = new Map();
  for (const section of sections) {
    const objective = section && section.objective && typeof section.objective === "object"
      ? section.objective
      : {};
    const fromForm = String(objective.fromForm || "").trim().toLowerCase();
    const toForm = String(objective.toForm || "").trim().toLowerCase();
    const key = `${fromForm}->${toForm}`;
    if (!distinct.has(key)) {
      distinct.set(key, objective);
    }
  }
  return Array.from(distinct.values());
}

function isMixedWorksheet(analysis) {
  return resolveDistinctObjectives(analysis).length > 1;
}

function buildPracticeTopicLabel(analysis, fallbackTopic) {
  if (isMixedWorksheet(analysis)) {
    return "Transformation Drill: Mixed transformations (混合変換)";
  }

  const labels = resolvePracticeTopicLabels(analysis);
  if (labels.fromFormEn && labels.toFormEn && labels.fromFormJa && labels.toFormJa) {
    return `Transformation Drill: ${labels.fromFormEn} to ${labels.toFormEn} (${labels.fromFormJa} -> ${labels.toFormJa})`;
  }

  const objectiveDescription = String(analysis && analysis.objective && analysis.objective.description || "").trim();
  if (objectiveDescription) {
    return `Transformation Drill: ${objectiveDescription}`;
  }

  const topic = String(fallbackTopic || "").trim();
  if (topic) {
    return `Transformation Drill: ${topic}`;
  }

  return "Transformation Drill: Japanese form transformation";
}

function countJapaneseCharacters(text) {
  const matches = String(text || "").match(/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/g);
  return matches ? matches.length : 0;
}

function clamp(value, min, max) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return min;
  }
  return Math.max(min, Math.min(max, Math.round(numeric)));
}

function estimateBasePauseMs(sentence) {
  const text = normalizeSentence(sentence);
  const jpCharCount = countJapaneseCharacters(text);
  const effectiveChars = jpCharCount > 0 ? jpCharCount : text.length;
  return 800 + (effectiveChars * 120);
}

function calculatePauseMs(sentence, mode) {
  const base = estimateBasePauseMs(sentence);
  if (mode === "think") {
    return clamp(base * 1.15, MIN_THINK_PAUSE_MS, MAX_THINK_PAUSE_MS);
  }
  if (mode === "shadow") {
    return clamp(base * 0.9, MIN_SHADOW_PAUSE_MS, MAX_SHADOW_PAUSE_MS);
  }
  return clamp(base * 1.05, MIN_REPEAT_PAUSE_MS, MAX_REPEAT_PAUSE_MS);
}

function buildIntroTextEnglish(analysis) {
  if (isMixedWorksheet(analysis)) {
    return "Today you will practise several different sentence transformations from your worksheet. Hear each source sentence, answer during the pause, then repeat and shadow the correct answer.";
  }

  const labels = resolvePracticeTopicLabels(analysis);
  if (labels.fromFormEn && labels.toFormEn) {
    return `Today you will transform ${labels.fromFormEn} forms into ${labels.toFormEn} forms. Hear the source sentence, answer during the pause, then repeat and shadow the correct answer.`;
  }

  return "Today you will transform one sentence form into another. Hear the source sentence, answer during the pause, then repeat and shadow the correct answer.";
}

function buildIntroTextJapanese(analysis) {
  if (isMixedWorksheet(analysis)) {
    return "いろいろな文の変換を練習します。元の文を聞いたら、ポーズ中に答えて、そのあと正しい文をリピートしてシャドーイングしましょう。";
  }

  const labels = resolvePracticeTopicLabels(analysis);
  if (labels.fromFormJa && labels.toFormJa) {
    return `${labels.fromFormJa}を${labels.toFormJa}に変える練習です。元の文を聞いたら、ポーズ中に答えて、そのあと正しい文をリピートしてシャドーイングしましょう。`;
  }

  return "文の形を変える練習です。元の文を聞いたら、ポーズ中に答えて、そのあと正しい文をリピートしてシャドーイングしましょう。";
}

function buildOutroTextEnglish(analysis) {
  if (isMixedWorksheet(analysis)) {
    return "Great work. You practised several sentence transformations from your worksheet. Keep going.";
  }

  const labels = resolvePracticeTopicLabels(analysis);
  if (labels.fromFormEn && labels.toFormEn) {
    return `Great work. You practised transforming ${labels.fromFormEn} forms into ${labels.toFormEn} forms. Keep going.`;
  }

  return "Great work. You practised this transformation pattern. Keep going.";
}

function buildOutroTextJapanese(analysis) {
  if (isMixedWorksheet(analysis)) {
    return "おつかれさまでした。いろいろな文の変換を練習しました。この調子で続けましょう。";
  }

  const labels = resolvePracticeTopicLabels(analysis);
  if (labels.fromFormJa && labels.toFormJa) {
    return `おつかれさまでした。${labels.fromFormJa}から${labels.toFormJa}への変換を練習しました。この調子で続けましょう。`;
  }

  return "おつかれさまでした。文の変換を練習しました。この調子で続けましょう。";
}

function buildTransformationPracticeSteps(items, options) {
  const source = Array.isArray(items) ? items : [];
  const opts = options && typeof options === "object" ? options : {};
  const sourceBound = Boolean(opts.sourceBound);
  const steps = [];

  for (let index = 0; index < source.length; index += 1) {
    const item = source[index] || {};
    const role = index % 2 === 0 ? "speaker_female_ja" : "speaker_male_ja";
    const meaning = normalizeSentence(item.englishMeaning);
    const sourcePromptRaw = String(item.sourcePromptJa || "");
    const answerRaw = String(item.answerJa || "");
    // In source-bound mode the worksheet text is authoritative: render it exactly,
    // never trimming or collapsing whitespace. Timing still derives from the
    // normalized text (calculatePauseMs normalizes internally) so pause behavior
    // is unchanged.
    const sourcePrompt = sourceBound ? sourcePromptRaw : normalizeSentence(sourcePromptRaw);
    const answer = sourceBound ? answerRaw : normalizeSentence(answerRaw);
    const thinkPauseMs = calculatePauseMs(sourcePromptRaw, "think");
    const repeatPauseMs = calculatePauseMs(answerRaw, "repeat");
    const shadowPauseMs = calculatePauseMs(answerRaw, "shadow");
    const idBase = `tp-item-${index + 1}`;

    steps.push({
      id: `${idBase}-en`,
      role: "narrator_en",
      text: meaning,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: 0,
      synthesisSpeed: 0.96,
      interaction: "listen",
      expectsLearnerResponse: false,
      pausePromptLabel: null
    });

    steps.push({
      id: `${idBase}-source`,
      role,
      text: sourcePrompt,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: thinkPauseMs,
      synthesisSpeed: 0.98,
      interaction: "answer",
      expectsLearnerResponse: true,
      pausePromptLabel: "think"
    });

    steps.push({
      id: `${idBase}-answer-clear`,
      role,
      text: answer,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: repeatPauseMs,
      synthesisSpeed: 0.9,
      interaction: "repeat",
      expectsLearnerResponse: true,
      pausePromptLabel: "repeat"
    });

    steps.push({
      id: `${idBase}-answer-natural`,
      role,
      text: answer,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: shadowPauseMs,
      synthesisSpeed: 1,
      interaction: "shadow",
      expectsLearnerResponse: true,
      pausePromptLabel: "shadow"
    });
  }

  return steps;
}

function buildTextbookExerciseDrillEpisode(input) {
  const source = input && typeof input === "object" ? input : {};
  const analysis = source.analysis && typeof source.analysis === "object" ? source.analysis : {};
  const fallbackTopic = String(source.topic || "Transformation drill").trim() || "Transformation drill";
  const topic = buildPracticeTopicLabel(analysis, fallbackTopic);
  const practiceItems = Array.isArray(source.items)
    ? source.items
    : Array.isArray(analysis.items)
      ? analysis.items
      : [];

  return {
    formatVersion: "episode_v1",
    format: "podcast_drill",
    episode_type: EPISODE_TYPE,
    title: topic,
    topic,
    language: "ja",
    learnerBoundary: {
      boundaryText: source.optionalInstruction || null,
      bannedConcepts: [],
      grammarFocus: String(analysis.objective && analysis.objective.description || "").trim() || null
    },
    speakerMap: {
      narrator_en: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      buildBilingualBoundarySection({
        sectionId: "sec-1",
        idPrefix: "td-intro",
        sectionType: SECTION_ORDER[0],
        englishText: buildIntroTextEnglish(analysis),
        japaneseText: buildIntroTextJapanese(analysis),
        japaneseRole: "speaker_female_ja",
        englishSynthesisSpeed: 0.96,
        japaneseSynthesisSpeed: 0.98
      }),
      {
        id: "sec-2",
        type: SECTION_ORDER[1],
        steps: buildTransformationPracticeSteps(practiceItems, { sourceBound: Boolean(source.sourceBound) })
      },
      buildBilingualBoundarySection({
        sectionId: "sec-3",
        idPrefix: "td-outro",
        sectionType: SECTION_ORDER[2],
        englishText: buildOutroTextEnglish(analysis),
        japaneseText: buildOutroTextJapanese(analysis),
        japaneseRole: "speaker_male_ja",
        englishSynthesisSpeed: 0.96,
        japaneseSynthesisSpeed: 0.98
      })
    ],
    generationWarnings: []
  };
}

module.exports = {
  buildTextbookExerciseDrillEpisode,
  resolveItemProfile,
  SECTION_ORDER,
  calculatePauseMs
};
