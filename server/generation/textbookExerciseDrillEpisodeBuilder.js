"use strict";

const { buildBilingualBoundarySection } = require("./bilingualBoundarySectionBuilder");
const { resolveDrillContentCount, resolvePracticeLength } = require("./drillCoreProfiles");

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

function normalizeSentence(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function resolveItemProfile(practiceLength) {
  return { practice: resolveDrillContentCount("transformation", resolvePracticeLength({ practiceLength })) };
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
  // Only collapse to a "X to Y" label when the two forms genuinely differ. If
  // fromForm equals toForm (e.g. polite stays polite while polarity or tense
  // changes), describing it as "polite to polite" is wrong, so fall back to the
  // full objective description instead.
  const formsDiffer = labels.fromFormEn && labels.toFormEn && labels.fromFormEn !== labels.toFormEn;
  if (formsDiffer && labels.fromFormJa && labels.toFormJa && labels.fromFormJa !== labels.toFormJa) {
    return `Transformation Drill: ${labels.fromFormEn} to ${labels.toFormEn} (${labels.fromFormJa} -> ${labels.toFormJa})`;
  }

  const objectiveDescription = String(analysis && analysis.objective && analysis.objective.description || "").trim();
  if (objectiveDescription) {
    return `Transformation Drill: ${objectiveDescription}`;
  }

  if (formsDiffer) {
    return `Transformation Drill: ${labels.fromFormEn} to ${labels.toFormEn}`;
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
  const description = String(analysis && analysis.objective && analysis.objective.description || "").trim();
  if (labels.fromFormEn && labels.toFormEn && labels.fromFormEn !== labels.toFormEn) {
    return `Today you will transform ${labels.fromFormEn} forms into ${labels.toFormEn} forms. Hear the source sentence, answer during the pause, then repeat and shadow the correct answer.`;
  }
  if (description) {
    return `Today you will practise this transformation: ${description}. Hear the source sentence, answer during the pause, then repeat and shadow the correct answer.`;
  }

  return "Today you will transform one sentence form into another. Hear the source sentence, answer during the pause, then repeat and shadow the correct answer.";
}

function buildIntroTextJapanese(analysis) {
  if (isMixedWorksheet(analysis)) {
    return "いろいろな文の変換を練習します。元の文を聞いたら、ポーズ中に答えて、そのあと正しい文をリピートしてシャドーイングしましょう。";
  }

  const labels = resolvePracticeTopicLabels(analysis);
  if (labels.fromFormJa && labels.toFormJa && labels.fromFormJa !== labels.toFormJa) {
    return `${labels.fromFormJa}を${labels.toFormJa}に変える練習です。元の文を聞いたら、ポーズ中に答えて、そのあと正しい文をリピートしてシャドーイングしましょう。`;
  }

  return "文の形を変える練習です。元の文を聞いたら、ポーズ中に答えて、そのあと正しい文をリピートしてシャドーイングしましょう。";
}

function buildOutroTextEnglish(analysis) {
  if (isMixedWorksheet(analysis)) {
    return "Great work. You practised several sentence transformations from your worksheet. Keep going.";
  }

  const labels = resolvePracticeTopicLabels(analysis);
  if (labels.fromFormEn && labels.toFormEn && labels.fromFormEn !== labels.toFormEn) {
    return `Great work. You practised transforming ${labels.fromFormEn} forms into ${labels.toFormEn} forms. Keep going.`;
  }

  // Same-form transformation (e.g. polite stays polite while polarity/tense
  // changes): the objective description is authoritative. Never fall back to the
  // generic "this transformation pattern" when a real description exists.
  const description = String(analysis && analysis.objective && analysis.objective.description || "").trim();
  if (description) {
    return `Great work. You practised this transformation: ${description}. Keep going.`;
  }

  return "Great work. You practised this transformation pattern. Keep going.";
}

function buildOutroTextJapanese(analysis) {
  if (isMixedWorksheet(analysis)) {
    return "おつかれさまでした。いろいろな文の変換を練習しました。この調子で続けましょう。";
  }

  const labels = resolvePracticeTopicLabels(analysis);
  if (labels.fromFormJa && labels.toFormJa && labels.fromFormJa !== labels.toFormJa) {
    return `おつかれさまでした。${labels.fromFormJa}から${labels.toFormJa}への変換を練習しました。この調子で続けましょう。`;
  }

  return "おつかれさまでした。文の変換を練習しました。この調子で続けましょう。";
}

function buildTransformationPracticeSteps(items, options) {
  const source = Array.isArray(items) ? items : [];
  const opts = options && typeof options === "object" ? options : {};
  const sourceBound = Boolean(opts.sourceBound);
  const analysis = opts.analysis && typeof opts.analysis === "object" ? opts.analysis : {};
  const steps = [];

  // Resolve the structured objective text for a source section, looked up by the
  // item's sectionId against analysis.sections. Provenance is carried on the step
  // as first-class fields (sourceSectionId/sourceSectionObjective/sourceIndex) so
  // downstream validation never has to parse "tp-section-N" ids to recover it.
  const resolveSectionObjectiveText = (sectionId) => {
    const sections = Array.isArray(analysis.sections) ? analysis.sections : [];
    const match = sections.find((section) => section && String(section.id) === String(sectionId));
    const objective = match && match.objective && typeof match.objective === "object"
      ? match.objective
      : (!sections.length && analysis.objective && typeof analysis.objective === "object" ? analysis.objective : null);
    if (!objective) {
      return "";
    }
    // Preserve the source objective description byte-identically (no trimming /
    // whitespace collapse): downstream provenance must round-trip the exact text.
    const description = String(objective.description || "");
    if (description.trim()) {
      return description;
    }
    const fromForm = toFriendlyFormName(objective.fromForm);
    const toForm = toFriendlyFormName(objective.toForm);
    if (fromForm && toForm) {
      return fromForm === toForm ? fromForm : `${fromForm} to ${toForm}`;
    }
    return "";
  };
  const buildProvenance = (sectionId, item, index) => {
    const trimmedSectionId = String(sectionId || "").trim();
    if (!trimmedSectionId) {
      return {};
    }
    const objectiveText = resolveSectionObjectiveText(trimmedSectionId);
    // Never invent a fallback index: the authoritative 1-based sourceIndex comes
    // from the analyzed source item. If it is absent the provenance is left
    // incomplete so downstream validation fails closed rather than fabricating it.
    const sourceIndex = Number.isInteger(item && item.sourceIndex) ? item.sourceIndex : null;
    return {
      sourceSectionId: trimmedSectionId,
      ...(objectiveText ? { sourceSectionObjective: objectiveText } : {}),
      ...(sourceIndex !== null ? { sourceIndex } : {})
    };
  };

  // Multi-section worksheets must preserve visible section order. When more than
  // one source section is present we insert a deterministic English cue step
  // before each contiguous section group so the A/B/C grouping is audible.
  // Source items are never reordered, merged, dropped, or rewritten. A section
  // that recurs non-contiguously (e.g. A, B, A) is a malformed/ambiguous source
  // layout that cannot be represented as ordered audible groups, so we fail
  // closed rather than silently emit it.
  const distinctSectionIds = [];
  for (const item of source) {
    const sectionId = String((item && item.sectionId) || "").trim();
    if (sectionId && !distinctSectionIds.includes(sectionId)) {
      distinctSectionIds.push(sectionId);
    }
  }
  const isMultiSection = distinctSectionIds.length > 1;
  // Source-bound worksheets announce every section, including a single section,
  // so each section group is audibly delimited and carries authoritative
  // provenance. Creative (non source-bound) single-section drills stay cue-free.
  const emitCues = sourceBound || isMultiSection;
  const completedSectionIds = new Set();
  let cueOrdinal = 0;
  let lastSectionId = null;

  for (let index = 0; index < source.length; index += 1) {
    const item = source[index] || {};
    const sectionId = String(item.sectionId || "").trim();
    const provenance = buildProvenance(sectionId, item, index);
    if (emitCues && sectionId && sectionId !== lastSectionId) {
      if (completedSectionIds.has(sectionId)) {
        // Internal control-flow error only: it is caught by the generator and
        // mapped to a stable code. The message carries no raw section id (an
        // arbitrary model-produced string); the failing item position travels on
        // a dedicated property so nothing unsafe can be serialized downstream.
        const error = new Error("transformation source section recurs non-contiguously");
        error.code = "TRANSFORMATION_SECTION_NON_CONTIGUOUS";
        error.atPosition = index + 1;
        throw error;
      }
      if (lastSectionId) {
        completedSectionIds.add(lastSectionId);
      }
      // Cue ids use a strictly running ordinal so they remain unique even if a
      // malformed source were to repeat a section; the source-section order is
      // preserved one cue per contiguous group.
      cueOrdinal += 1;
      steps.push({
        id: `tp-section-${cueOrdinal}`,
        role: "narrator_en",
        text: `Section ${cueOrdinal}.`,
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: 1,
        pauseAfterMs: 0,
        synthesisSpeed: 0.96,
        interaction: "listen",
        expectsLearnerResponse: false,
        pausePromptLabel: null,
        ...provenance
      });
      lastSectionId = sectionId;
    }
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
      pausePromptLabel: null,
      ...provenance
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
      pausePromptLabel: "think",
      ...provenance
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
      pausePromptLabel: "repeat",
      ...provenance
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
      pausePromptLabel: "shadow",
      ...provenance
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
        steps: buildTransformationPracticeSteps(practiceItems, { sourceBound: Boolean(source.sourceBound), analysis })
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
