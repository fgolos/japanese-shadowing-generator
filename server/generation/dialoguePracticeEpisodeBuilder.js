"use strict";

const { buildCanonicalEpisodeV1 } = require("./episodeV1Contract");
const { validateDialoguePracticeStructuredData } = require("./dialoguePracticeStructuredValidator");

const SECTION_ORDER = [
  "brief_intro",
  "natural_dialogue_first",
  "guided_dialogue",
  "natural_dialogue_final",
  "brief_outro"
];

// One shared, stable dialogue-practice line range, independent of duration. Pass 1
// generation, the assembler limits, and the prompt builder all reference this same
// range. targetDurationSec controls HOW the dialogue is practised (passes, repeats,
// pauses) during playback budgeting, never HOW MANY unique lines are generated.
const DIALOGUE_PRACTICE_LINE_RANGE = { min: 6, max: 12 };
// The fixed core line count requested/emitted by default generation (e.g. mock).
const DIALOGUE_PRACTICE_CORE_LINE_COUNT = 8;

const MIN_GUIDED_PAUSE_MS = 900;
const MAX_GUIDED_PAUSE_MS = 5600;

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
    scenarioEn: normalized.scenarioEn,
    scenarioJa: normalized.scenarioJa,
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

function clampPauseMs(value) {
  return Math.max(MIN_GUIDED_PAUSE_MS, Math.min(MAX_GUIDED_PAUSE_MS, Math.round(value)));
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

  const multiplier = mode === "shadow" ? 0.9 : 1.1;
  return clampPauseMs(base * multiplier);
}

function buildBriefIntroSection(normalized) {
  return {
    id: "sec-1",
    type: "brief_intro",
    steps: [
      {
        id: "bi-step-1-en",
        role: "narrator_en",
        text: `Today you will practise ${normalized.scenarioEn}. First listen to the full dialogue, then practise each line, and finally listen again.`,
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: 1,
        pauseAfterMs: 0,
        synthesisSpeed: 0.98,
        interaction: "listen",
        expectsLearnerResponse: false,
        pausePromptLabel: null
      },
      {
        id: "bi-step-1-ja",
        role: "speaker_female_ja",
        text: `今日は、${normalized.scenarioJa}を練習します。まず会話全体を聞いて、そのあとセリフを一つずつ練習し、最後にもう一度聞きましょう。`,
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: 1,
        pauseAfterMs: 0,
        synthesisSpeed: 0.98,
        interaction: "listen",
        expectsLearnerResponse: false,
        pausePromptLabel: null
      }
    ]
  };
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
          id: `gd-step-${idBase}-en`,
          role: "narrator_en",
          text: line.englishMeaning,
          speechText: null,
          pronunciation_kana: null,
          chunkType: "sentence",
          repeatCount: 1,
          pauseAfterMs: 0,
          synthesisSpeed: 0.98,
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

function buildBriefOutroSection(normalized) {
  return {
    id: "sec-5",
    type: "brief_outro",
    steps: [
      {
        id: "bo-step-1-en",
        role: "narrator_en",
        text: `Today you practised ${normalized.scenarioEn}. Good work. Keep practising until the conversation feels natural.`,
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: 1,
        pauseAfterMs: 0,
        synthesisSpeed: 0.98,
        interaction: "listen",
        expectsLearnerResponse: false,
        pausePromptLabel: null
      },
      {
        id: "bo-step-1-ja",
        role: "speaker_male_ja",
        text: `今日は、${normalized.scenarioJa}を練習しました。おつかれさまでした。自然に言えるようになるまで続けましょう。`,
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: 1,
        pauseAfterMs: 0,
        synthesisSpeed: 0.98,
        interaction: "listen",
        expectsLearnerResponse: false,
        pausePromptLabel: null
      }
    ]
  };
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
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      buildBriefIntroSection(normalized),
      buildNaturalDialogueFirstSection(normalized),
      buildGuidedDialogueSection(normalized),
      buildNaturalDialogueFinalSection(normalized),
      buildBriefOutroSection(normalized)
    ],
    generationWarnings: normalized.warnings
  });
}

module.exports = {
  SECTION_ORDER,
  DIALOGUE_PRACTICE_LINE_RANGE,
  DIALOGUE_PRACTICE_CORE_LINE_COUNT,
  buildDialoguePracticeEpisode,
  calculateGuidedPauseMs,
  normalizeDialoguePracticeEpisodeInput
};
