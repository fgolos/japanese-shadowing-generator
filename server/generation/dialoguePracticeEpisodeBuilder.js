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

// The learner window after each model line in the guided stage (both the repeat
// after the slow sample and the shadow after the natural one) is derived from how
// long the line takes to say, not from a flat per-character guess. A line is scored
// in speech units (about one mora each: kana 1, kanji 2, a comma 2, small ゃゅょ 0),
// and NATURAL_MS_PER_UNIT turns that into the natural-speed duration. Owner
// feedback on real audio: this window (reaction gap + 1.5x the natural line) is
// right after the natural sample, and the slow sample should get the same one.
const NATURAL_MS_PER_UNIT = 135;
const LEARNER_REACTION_MS = 1000;
const LEARNER_SPEECH_FACTOR = 1.5;
// The episode schema allows at most 10000 ms of silence after a step.
const MAX_GUIDED_PAUSE_MS = 8000;
const REPEAT_SYNTHESIS_SPEED = 0.9;

// One short Russian sentence each, spoken by the Russian narrator (issue #73).
// Instead of one long upfront instruction, each of the three stages is announced
// immediately before it starts: the intro doubles as the first-listen invitation,
// the guided and final stages each begin with their own announcement step.
// Nothing is said between the lines of a stage; the outro stays one brief line.
const INTRO_TEXT_RU = "Сначала послушай весь диалог.";
const GUIDED_STAGE_ANNOUNCEMENT_RU = "Теперь повторяй каждую реплику: сначала медленно, потом в обычном темпе.";
const FINAL_STAGE_ANNOUNCEMENT_RU = "А теперь послушай диалог ещё раз целиком.";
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

function countSpeechUnits(text) {
  let units = 0;
  for (const char of String(text || "")) {
    if (/[\u4E00-\u9FFF\u3005]/.test(char)) {
      units += 2;
    } else if (/[\u3041\u3043\u3045\u3047\u3049\u3083\u3085\u3087\u30A1\u30A3\u30A5\u30A7\u30A9\u30E3\u30E5\u30E7]/.test(char)) {
      units += 0;
    } else if (/[\u3040-\u30FF]/.test(char)) {
      units += 1;
    } else if (/[\u3001,\uFF0C]/.test(char)) {
      units += 2;
    }
  }
  return units;
}

function estimateNaturalSpeechMs(japaneseText, estimatedJapaneseSpeechDurationMs) {
  const estimated = Number(estimatedJapaneseSpeechDurationMs);
  if (Number.isFinite(estimated) && estimated > 0) {
    return estimated;
  }
  const sentence = String(japaneseText || "").trim();
  const units = countSpeechUnits(sentence) || sentence.length;
  return units * NATURAL_MS_PER_UNIT;
}

function calculateGuidedPauseMs(japaneseText, estimatedJapaneseSpeechDurationMs) {
  const naturalMs = estimateNaturalSpeechMs(japaneseText, estimatedJapaneseSpeechDurationMs);
  return Math.min(MAX_GUIDED_PAUSE_MS, Math.round(LEARNER_REACTION_MS + (naturalMs * LEARNER_SPEECH_FACTOR)));
}

function buildRussianNarratorStep(id, text) {
  return {
    id,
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
  };
}

function buildBoundarySection(sectionId, sectionType, idPrefix, text) {
  return {
    id: sectionId,
    type: sectionType,
    steps: [buildRussianNarratorStep(`${idPrefix}-step-1-ru`, text)]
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
    steps: [
      // Spoken immediately before the repetition stage starts (issue #73).
      buildRussianNarratorStep("gd-stage-ru", GUIDED_STAGE_ANNOUNCEMENT_RU),
      ...normalized.lines.flatMap((line, index) => {
        const role = mapSpeakerRole(line.speaker);
        const idBase = index + 1;
        const pauseMs = calculateGuidedPauseMs(line.japaneseText, line.estimatedJapaneseSpeechDurationMs);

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
            pauseAfterMs: pauseMs,
            synthesisSpeed: REPEAT_SYNTHESIS_SPEED,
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
            pauseAfterMs: pauseMs,
            synthesisSpeed: 1,
            interaction: "shadow",
            expectsLearnerResponse: true,
            pausePromptLabel: "shadow"
          }
        ];
      })
    ]
  };
}

function buildNaturalDialogueFinalSection(normalized) {
  return {
    id: "sec-4",
    type: "natural_dialogue_final",
    steps: [
      // Spoken immediately before the final full listen (issue #73).
      buildRussianNarratorStep("nd2-stage-ru", FINAL_STAGE_ANNOUNCEMENT_RU),
      ...normalized.lines.map((line, index) => ({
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
    ]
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
  GUIDED_STAGE_ANNOUNCEMENT_RU,
  FINAL_STAGE_ANNOUNCEMENT_RU,
  OUTRO_TEXT_RU,
  MAX_GUIDED_PAUSE_MS,
  REPEAT_SYNTHESIS_SPEED,
  DIALOGUE_PRACTICE_LINE_RANGE,
  DIALOGUE_PRACTICE_CORE_LINE_COUNT,
  buildDialoguePracticeEpisode,
  calculateGuidedPauseMs,
  normalizeDialoguePracticeEpisodeInput
};
