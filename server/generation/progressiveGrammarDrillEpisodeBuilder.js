"use strict";

const { buildBilingualBoundarySection } = require("./bilingualBoundarySectionBuilder");
const { PROGRESSIVE_CORE_PAIR_COUNT } = require("./drillCoreProfiles");

const EPISODE_TYPE = "progressive_grammar_drill";
const SECTION_ORDER = ["brief_intro", "progressive_sentences", "brief_outro"];
const DEFAULT_TARGET_DURATION_SEC = 300;
const MIN_PAUSE_MS = 2500;
const MAX_PAUSE_MS = 10000;

function resolveProgressiveDurationProfile() {
  return {
    sentenceCount: PROGRESSIVE_CORE_PAIR_COUNT,
    pauseMultiplier: 1.0
  };
}

function normalizeOptionalText(value) {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function normalizeTopicPreferences(value) {
  if (typeof value === "string") {
    const one = value.trim();
    return one ? [one] : [];
  }

  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set();
  const normalized = [];
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    normalized.push(trimmed);
  }

  return normalized;
}

function normalizeTargetDurationSec(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return DEFAULT_TARGET_DURATION_SEC;
  }
  return Math.round(numeric);
}

function buildJapaneseGrammarCue(grammarTarget, fallbackSentence, sentencePairs) {
  // The Japanese intro/outro cue is ALWAYS the deterministic neutral form
  // "この文型". It is never derived from the reviewed evidence spans, the raw
  // planner objective, the grammarTarget prose, or any sentence fragment.
  //
  // Evidence spans remain authoritative for VALIDATION and provenance only.
  // They cannot be safely spliced into Japanese prose before "を使って": a span
  // is frequently an inflected realization (for example "読んでしまった"), and
  // "読んでしまったを使って" is ungrammatical. Until a future contract supplies a
  // separately reviewed, display-safe grammar label, no span or fragment is ever
  // placed into the spoken cue; a label is never heuristically derived here.
  return "この文型";
}

function normalizeProgressiveGrammarDrillInput(input) {
  const source = input && typeof input === "object" ? input : {};
  const grammarTarget = normalizeOptionalText(source.grammarTarget || source.grammarFocus);
  if (!grammarTarget) {
    const error = new Error("grammarTarget is required for progressive grammar drill");
    error.code = "PROGRESSIVE_GRAMMAR_DRILL_INPUT_INVALID";
    throw error;
  }

  const learnerLevel = normalizeOptionalText(source.learnerLevel);
  if (!learnerLevel) {
    const error = new Error("learnerLevel is required for progressive grammar drill");
    error.code = "PROGRESSIVE_GRAMMAR_DRILL_INPUT_INVALID";
    throw error;
  }

  return {
    topic: normalizeOptionalText(source.topic),
    grammarTarget,
    learnerLevel,
    targetDurationSec: normalizeTargetDurationSec(source.targetDurationSec),
    topicPreferences: normalizeTopicPreferences(source.topicPreferences),
    bannedConcepts: Array.isArray(source.bannedConcepts) ? source.bannedConcepts : [],
    sentencePairs: Array.isArray(source.sentencePairs) ? source.sentencePairs : null
  };
}

function calculateProgressivePauseMs(japaneseSentence, estimatedSpeechDurationMs) {
  const sentence = String(japaneseSentence || "").trim();
  const jpCharCount = (sentence.match(/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/g) || []).length;
  const fromChars = 1800 + (jpCharCount * 220);

  const estimated = Number(estimatedSpeechDurationMs);
  const fromEstimated = Number.isFinite(estimated) && estimated > 0
    ? Math.round(estimated * 1.6)
    : null;

  const candidate = fromEstimated !== null ? fromEstimated : fromChars;
  return Math.max(MIN_PAUSE_MS, Math.min(MAX_PAUSE_MS, candidate));
}

function buildSentenceSeed() {
  // Grammar-agnostic fallback seed used only when no generated sentence pairs are
  // supplied. It does not depend on any specific grammar target.
  return [
    {
      meaning: "I study in the morning and exercise in the evening.",
      sentence: "朝は勉強して、夜は運動します。"
    },
    {
      meaning: "On weekdays, I go to work and cook at home.",
      sentence: "平日は仕事に行って、家で料理します。"
    },
    {
      meaning: "After dinner, I read a book and relax.",
      sentence: "夕食のあとで本を読んで、ゆっくりします。"
    },
    {
      meaning: "On holidays, I travel and meet friends.",
      sentence: "休みの日は旅行して、友だちに会います。"
    }
  ];
}

function selectSentenceCount(targetDurationSec) {
  return resolveProgressiveDurationProfile(targetDurationSec).sentenceCount;
}

function expandSentencePairsToCount(pairs, count) {
  if (!Array.isArray(pairs) || pairs.length === 0) {
    return [];
  }
  const targetCount = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;

  const deduped = [];
  const seenSourceSentences = new Set();
  const seenSourcePairKeys = new Set();
  for (const pair of pairs) {
    const meaning = String(pair && pair.meaning || "").trim();
    const sentence = String(pair && pair.sentence || "").trim();
    if (!meaning || !sentence) {
      continue;
    }
    const pairKey = `${meaning}::${sentence}`;
    if (seenSourcePairKeys.has(pairKey) || seenSourceSentences.has(sentence)) {
      continue;
    }
    seenSourcePairKeys.add(pairKey);
    seenSourceSentences.add(sentence);
    deduped.push(pair);
  }

  if (deduped.length >= targetCount) {
    return deduped.slice(0, targetCount);
  }

  return deduped.slice(0, targetCount);
}

function clampPauseMs(value) {
  return Math.max(MIN_PAUSE_MS, Math.min(MAX_PAUSE_MS, Math.round(Number(value) || 0)));
}

function describeGrammarTargetInEnglish() {
  // Grammar-agnostic: the cue never names or special-cases a construction.
  return "using the target grammar naturally";
}

function buildProgressiveGrammarDrillEpisode(input) {
  const normalized = normalizeProgressiveGrammarDrillInput(input);
  const durationProfile = resolveProgressiveDurationProfile(normalized.targetDurationSec);
  const sentenceSeed = normalizeSentencePairs(normalized.sentencePairs) || buildSentenceSeed(normalized);
  const sentenceCount = selectSentenceCount(normalized.targetDurationSec);
  const selected = expandSentencePairsToCount(sentenceSeed, sentenceCount, normalized);
  const setupGrammarCue = buildJapaneseGrammarCue(normalized.grammarTarget, selected[0] && selected[0].sentence, selected);
  const grammarDescriptionEn = describeGrammarTargetInEnglish(normalized.grammarTarget);

  const sentenceSteps = [];
  for (let index = 0; index < selected.length; index += 1) {
    const entry = selected[index];
    const sentenceId = index + 1;
    const japaneseRole = index % 2 === 0 ? "speaker_female_ja" : "speaker_male_ja";
    const basePauseMs = calculateProgressivePauseMs(entry.sentence, entry.estimatedJapaneseSpeechDurationMs);
    const scaledPauseMs = clampPauseMs(basePauseMs * durationProfile.pauseMultiplier);
    const repeatPauseMs = clampPauseMs(scaledPauseMs * 1.1);
    const shadowPauseMs = clampPauseMs(scaledPauseMs * 0.95);

    sentenceSteps.push({
      id: `ps-step-${sentenceId}-en`,
      role: "narrator_en",
      text: entry.meaning,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: 0,
      synthesisSpeed: 0.95,
      interaction: "listen",
      expectsLearnerResponse: false,
      pausePromptLabel: null
    });

    sentenceSteps.push({
      id: `ps-step-${sentenceId}-ja-clear`,
      role: japaneseRole,
      text: entry.sentence,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: repeatPauseMs,
      synthesisSpeed: 0.9,
      interaction: "repeat",
      expectsLearnerResponse: true,
      pausePromptLabel: "repeat",
      grammarEvidenceSpansJa: Array.isArray(entry.targetEvidenceSpansJa) ? entry.targetEvidenceSpansJa : []
    });

    sentenceSteps.push({
      id: `ps-step-${sentenceId}-ja-natural`,
      role: japaneseRole,
      text: entry.sentence,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: shadowPauseMs,
      synthesisSpeed: 1,
      interaction: "shadow",
      expectsLearnerResponse: true,
      pausePromptLabel: "shadow",
      grammarEvidenceSpansJa: Array.isArray(entry.targetEvidenceSpansJa) ? entry.targetEvidenceSpansJa : []
    });
  }

  const titleTopic = normalized.topic || normalized.topicPreferences[0] || normalized.grammarTarget;

  return {
    formatVersion: "episode_v1",
    format: "podcast_drill",
    episode_type: EPISODE_TYPE,
    title: `Progressive Sentence Drill: ${titleTopic}`,
    topic: titleTopic,
    language: "ja",
    learnerBoundary: {
      boundaryText: `Level: ${normalized.learnerLevel}`,
      bannedConcepts: normalized.bannedConcepts,
      grammarFocus: normalized.grammarTarget
    },
    speakerMap: {
      narrator_en: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      {
        ...buildBilingualBoundarySection({
          sectionId: "sec-1",
          sectionType: "brief_intro",
          idPrefix: "bi",
          englishText: `Today we will practise ${grammarDescriptionEn} by moving from short sentences to longer ones. Listen to the English cue first, then shadow each Japanese sentence in two passes.`,
          japaneseText: `今日は${setupGrammarCue}を使って、短い文から長い文まで段階的に練習します。英語の意味を聞いてから、日本語をゆっくりと自然な速さの二回でシャドーイングしましょう。`,
          japaneseRole: "speaker_female_ja"
        })
      },
      {
        id: "sec-2",
        type: "progressive_sentences",
        steps: sentenceSteps
      },
      {
        ...buildBilingualBoundarySection({
          sectionId: "sec-3",
          sectionType: "brief_outro",
          idPrefix: "bo",
          englishText: `You practised ${grammarDescriptionEn} through progressively longer sentences. Keep going, and this pattern will become automatic in real conversation.`,
          japaneseText: `今日は${setupGrammarCue}を使って、短い文から長い文まで練習しました。この調子で続ければ、会話でも自然に使えるようになります。おつかれさまでした。`,
          japaneseRole: "speaker_male_ja"
        })
      }
    ],
    generationWarnings: []
  };
}

function normalizeSentencePairs(value) {
  if (!Array.isArray(value) || value.length === 0) {
    return null;
  }

  const pairs = [];
  for (const item of value) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const meaning = String(item.englishMeaning || "").trim();
    const sentence = String(item.japaneseSentence || "").trim();
    if (!meaning || !sentence) {
      continue;
    }
    const estimated = Number(item.estimatedJapaneseSpeechDurationMs);
    const spans = Array.isArray(item.targetEvidenceSpansJa)
      ? item.targetEvidenceSpansJa.map((span) => String(span || "").trim()).filter(Boolean)
      : [];
    pairs.push({
      meaning,
      sentence,
      targetEvidenceSpansJa: spans,
      estimatedJapaneseSpeechDurationMs: Number.isFinite(estimated) && estimated > 0 ? Math.round(estimated) : null
    });
  }

  return pairs.length > 0 ? pairs : null;
}

module.exports = {
  EPISODE_TYPE,
  SECTION_ORDER,
  MIN_PAUSE_MS,
  MAX_PAUSE_MS,
  normalizeProgressiveGrammarDrillInput,
  calculateProgressivePauseMs,
  buildJapaneseGrammarCue,
  buildProgressiveGrammarDrillEpisode
};
