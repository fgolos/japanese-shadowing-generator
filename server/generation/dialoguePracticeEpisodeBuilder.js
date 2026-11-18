"use strict";

const { buildCanonicalEpisodeV1 } = require("./episodeV1Contract");
const { validateDialoguePracticeStructuredData } = require("./dialoguePracticeStructuredValidator");
const {
  DIALOGUE_PRACTICE_LINE_RANGE,
  DIALOGUE_PRACTICE_CORE_LINE_COUNT
} = require("./drillCoreProfiles");

const SECTION_ORDER = [
  "brief_intro",
  "natural_dialogue_first",
  "guided_dialogue",
  "natural_dialogue_final",
  "brief_outro"
];

const MIN_GUIDED_PAUSE_MS = 900;
const MAX_SHADOW_PAUSE_MS = 5600;
// Owner feedback: the repeat window was a little short. The repeat pause is the
// base pause scaled by REPEAT_PAUSE_SCALE (previously 1.1, now 1.1 x 1.2 = +20%),
// and its cap rises by the same 20% so the longest lines get the increase too.
// The shadow pause is deliberately unchanged.
const REPEAT_PAUSE_SCALE = 1.32;
const MAX_REPEAT_PAUSE_MS = 6720;
const SHADOW_PAUSE_SCALE = 0.9;

// One short Russian sentence each, spoken by the Russian narrator. The outro is a
// single brief closing line; nothing is said between lines.
const INTRO_TEXT_RU = "Сначала послушай весь диалог, потом повторяй каждую реплику, а в конце послушай его ещё раз.";
const OUTRO_TEXT_RU = "На сегодня всё.";

function normalizeOptionalText(value) {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function normalizeBannedConcepts(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set();
  const result = [];
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function normalizeDialoguePracticeEpisodeInput(input) {
  const source = input && typeof input === "object" ? input : {};
  const validation = validateDialoguePracticeStructuredData(source, {});
  if (!validation.valid) {
    const error = new Error(validation.errorCode);
    error.code = validation.errorCode;
    throw error;
  }

  const normalized = validation.parsed;

  return {
    topic: normalized.topic,
    title: normalized.title,
    scenarioRu: normalized.scenarioRu,
    grammarFocus: normalizeOptionalText(source.grammarFocus),
    learnerBoundary: normalizeOptionalText(source.learnerBoundary),
    warnings: normalized.warnings,
    lines: normalized.lines,
    targetDurationSec: Number.isFinite(Number(source.targetDurationSec)) ? Number(source.targetDurationSec) : null,
    bannedConcepts: normalizeBannedConcepts(source.bannedConcepts)
  };
}

function mapSpeakerRole(speaker) {
  return speaker === "A" ? "speaker_female_ja" : "speaker_male_ja";
}

function countJapaneseCharacters(text) {
  const matches = String(text || "").match(/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/g);
  return matches ? matches.length : 0;
}

function clampPauseMs(value, maxMs) {
  return Math.max(MIN_GUIDED_PAUSE_MS, Math.min(maxMs, Math.round(value)));
}

function calculateGuidedPauseMs(japaneseText, estimatedJapaneseSpeechDurationMs, mode) {
  const sentence = String(japaneseText || "").trim();
  const jpCharCount = countJapaneseCharacters(sentence);
  const fallbackCharCount = sentence.length;
  const effectiveCharCount = jpCharCount > 0 ? jpCharCount : fallbackCharCount;

  const fromChars = 800 + (effectiveCharCount * 120);
  const estimated = Number(estimatedJapaneseSpeechDurationMs);
  const fromEstimated = Number.isFinite(estimated) && estimated > 0 ? estimated * 1.45 : null;
  const base = fromEstimated !== null ? fromEstimated : fromChars;

  return mode === "shadow"
    ? clampPauseMs(base * SHADOW_PAUSE_SCALE, MAX_SHADOW_PAUSE_MS)
    : clampPauseMs(base * REPEAT_PAUSE_SCALE, MAX_REPEAT_PAUSE_MS);
}

function buildBoundarySection(sectionId, sectionType, idPrefix, text) {
  return {
    id: sectionId,
    type: sectionType,
    steps: [
      {
        id: `${idPrefix}-step-1-ru`,
        role: "narrator_ru",
        text,
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: 1,
        pauseAfterMs: 0,
        synthesisSpeed: 1,
        interaction: "listen",
        expectsLearnerResponse: false,
        pausePromptLabel: null
      }
    ]
  };
}

function buildBriefIntroSection() {
  return buildBoundarySection("sec-1", "brief_intro", "bi", INTRO_TEXT_RU);
}
function buildNaturalDialogueFirstSection(normalized) {
  return {
    id: "sec-2",
    type: "natural_dialogue_first",
    steps: normalized.lines.map((line, index) => ({
      id: `nd1-line-${index + 1}`,
      role: mapSpeakerRole(line.speaker),
      text: line.japaneseText,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: 0,
      synthesisSpeed: 1,
      interaction: "listen",
      expectsLearnerResponse: false,
      pausePromptLabel: null
    }))
  };
}

function buildGuidedDialogueSection(normalized) {
  return {
    id: "sec-3",
    type: "guided_dialogue",
    steps: normalized.lines.flatMap((line, index) => {
      const role = mapSpeakerRole(line.speaker);
      const idBase = index + 1;
      const repeatPauseMs = calculateGuidedPauseMs(line.japaneseText, line.estimatedJapaneseSpeechDurationMs, "repeat");
      const shadowPauseMs = calculateGuidedPauseMs(line.japaneseText, line.estimatedJapaneseSpeechDurationMs, "shadow");

      return [
        {
          id: `gd-step-${idBase}-ru`,
          role: "narrator_ru",
          text: line.russianMeaning,
          speechText: null,
          pronunciation_kana: null,
          chunkType: "sentence",
          repeatCount: 1,
          pauseAfterMs: 0,
          synthesisSpeed: 1,
          interaction: "listen",
          expectsLearnerResponse: false,
          pausePromptLabel: null
        },
        {
          id: `gd-step-${idBase}-ja-clear`,
          role,
          text: line.japaneseText,
          speechText: null,
          pronunciation_kana: null,
          chunkType: "sentence",
          repeatCount: 1,
          pauseAfterMs: repeatPauseMs,
          synthesisSpeed: 0.9,
          interaction: "repeat",
          expectsLearnerResponse: true,
          pausePromptLabel: "repeat"
        },
        {
          id: `gd-step-${idBase}-ja-natural`,
          role,
          text: line.japaneseText,
          speechText: null,
          pronunciation_kana: null,
          chunkType: "sentence",
          repeatCount: 1,
          pauseAfterMs: shadowPauseMs,
          synthesisSpeed: 1,
          interaction: "shadow",
          expectsLearnerResponse: true,
          pausePromptLabel: "shadow"
        }
      ];
    })
  };
}

function buildNaturalDialogueFinalSection(normalized) {
  return {
    id: "sec-4",
    type: "natural_dialogue_final",
    steps: normalized.lines.map((line, index) => ({
      id: `nd2-line-${index + 1}`,
      role: mapSpeakerRole(line.speaker),
      text: line.japaneseText,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: 0,
      synthesisSpeed: 1,
      interaction: "listen",
      expectsLearnerResponse: false,
      pausePromptLabel: null
    }))
  };
}

function buildBriefOutroSection() {
  return buildBoundarySection("sec-5", "brief_outro", "bo", OUTRO_TEXT_RU);
}
function buildDialoguePracticeEpisode(input) {
  const normalized = normalizeDialoguePracticeEpisodeInput(input);

  return buildCanonicalEpisodeV1({
    title: `Dialogue Practice: ${normalized.topic}`,
    topic: normalized.topic,
    language: "ja",
    learnerBoundary: {
      boundaryText: normalized.learnerBoundary,
      bannedConcepts: normalized.bannedConcepts,
      grammarFocus: normalized.grammarFocus
    },
    speakerMap: {
      narrator_en: null,
      narrator_ru: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      buildBriefIntroSection(),
      buildNaturalDialogueFirstSection(normalized),
      buildGuidedDialogueSection(normalized),
      buildNaturalDialogueFinalSection(normalized),
      buildBriefOutroSection()
    ],
    generationWarnings: normalized.warnings
  });
}

module.exports = {
  SECTION_ORDER,
  INTRO_TEXT_RU,
  OUTRO_TEXT_RU,
  MIN_GUIDED_PAUSE_MS,
  MAX_SHADOW_PAUSE_MS,
  REPEAT_PAUSE_SCALE,
  MAX_REPEAT_PAUSE_MS,
  SHADOW_PAUSE_SCALE,
  DIALOGUE_PRACTICE_LINE_RANGE,
  DIALOGUE_PRACTICE_CORE_LINE_COUNT,
  buildDialoguePracticeEpisode,
  calculateGuidedPauseMs,
  normalizeDialoguePracticeEpisodeInput
};
