"use strict";

const { resolveDrillContentCount, normalizePracticeLength } = require("./drillCoreProfiles");

const EPISODE_TYPE = "progressive_grammar_drill";
const SECTION_ORDER = ["brief_intro", "progressive_sentences", "brief_outro"];
const MIN_PAUSE_MS = 2500;
const MAX_PAUSE_MS = 10000;
// Owner feedback: the repeat window was a little short. The repeat pause is the
// base pause scaled by REPEAT_PAUSE_SCALE (previously 1.1, now 1.1 x 1.2 = +20%),
// and its cap rises by the same 20% so the longest sentences get the increase too.
// The shadow pause is deliberately unchanged.
const REPEAT_PAUSE_SCALE = 1.32;
const MAX_REPEAT_PAUSE_MS = 12000;
const SHADOW_PAUSE_SCALE = 0.95;

// One short Russian sentence each, spoken by the Russian narrator. The outro is
// optional by design; it stays as a single brief closing line.
const INTRO_TEXT_RU = "Слушай смысл по-русски, затем повторяй японское предложение: сначала медленно, потом в обычном темпе.";
const OUTRO_TEXT_RU = "На сегодня всё.";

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

function normalizeProgressiveGrammarDrillInput(input) {
  const source = input && typeof input === "object" ? input : {};
  const grammarTarget = normalizeOptionalText(source.grammarTarget || source.grammarFocus);
  if (!grammarTarget) {
    const error = new Error("grammarTarget is required for progressive grammar drill");
    error.code = "PROGRESSIVE_GRAMMAR_DRILL_INPUT_INVALID";
    throw error;
  }

  const learnerScope = normalizeOptionalText(source.learnerScope);
  const learnerLevel = normalizeOptionalText(source.learnerScope ? "" : source.learnerLevel);
  if (!learnerLevel && !learnerScope) {
    const error = new Error("learnerLevel or learnerScope is required for progressive grammar drill");
    error.code = "PROGRESSIVE_GRAMMAR_DRILL_INPUT_INVALID";
    throw error;
  }

  return {
    topic: normalizeOptionalText(source.topic),
    grammarTarget,
    learnerLevel,
    learnerScope,
    practiceLength: normalizePracticeLength(source.practiceLength),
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
      meaning: "Утром я занимаюсь, а вечером делаю зарядку.",
      sentence: "朝は勉強して、夜は運動します。"
    },
    {
      meaning: "В будни я хожу на работу, а дома готовлю.",
      sentence: "平日は仕事に行って、家で料理します。"
    },
    {
      meaning: "После ужина я читаю книгу и отдыхаю.",
      sentence: "夕食のあとで本を読んで、ゆっくりします。"
    },
    {
      meaning: "В выходные я путешествую и встречаюсь с друзьями.",
      sentence: "休みの日は旅行して、友だちに会います。"
    }
  ];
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

function clampPauseMs(value, maxMs = MAX_PAUSE_MS) {
  return Math.max(MIN_PAUSE_MS, Math.min(maxMs, Math.round(Number(value) || 0)));
}

// The window for repeating the slower Japanese sentence. It keeps the sentence-length
// scaling of the base pause and only changes the scale and the cap.
function calculateProgressiveRepeatPauseMs(japaneseSentence, estimatedSpeechDurationMs) {
  const basePauseMs = clampPauseMs(calculateProgressivePauseMs(japaneseSentence, estimatedSpeechDurationMs));
  return clampPauseMs(basePauseMs * REPEAT_PAUSE_SCALE, MAX_REPEAT_PAUSE_MS);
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

function buildProgressiveGrammarDrillEpisode(input) {
  const normalized = normalizeProgressiveGrammarDrillInput(input);
  const sentenceSeed = normalizeSentencePairs(normalized.sentencePairs) || buildSentenceSeed(normalized);
  const sentenceCount = resolveDrillContentCount("progressive", normalized.practiceLength);
  const selected = expandSentencePairsToCount(sentenceSeed, sentenceCount, normalized);

  const sentenceSteps = [];
  for (let index = 0; index < selected.length; index += 1) {
    const entry = selected[index];
    const sentenceId = index + 1;
    const japaneseRole = index % 2 === 0 ? "speaker_female_ja" : "speaker_male_ja";
    const basePauseMs = clampPauseMs(calculateProgressivePauseMs(entry.sentence, entry.estimatedJapaneseSpeechDurationMs));
    const repeatPauseMs = calculateProgressiveRepeatPauseMs(entry.sentence, entry.estimatedJapaneseSpeechDurationMs);
    const shadowPauseMs = clampPauseMs(basePauseMs * SHADOW_PAUSE_SCALE);

    sentenceSteps.push({
      id: `ps-step-${sentenceId}-ru`,
      role: "narrator_ru",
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
      boundaryText: normalized.learnerScope
        ? `Scope: ${normalized.learnerScope}`
        : `Level: ${normalized.learnerLevel}`,
      bannedConcepts: normalized.bannedConcepts,
      grammarFocus: normalized.grammarTarget
    },
    speakerMap: {
      narrator_en: null,
      narrator_ru: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      buildBoundarySection("sec-1", "brief_intro", "bi", INTRO_TEXT_RU),
      {
        id: "sec-2",
        type: "progressive_sentences",
        steps: sentenceSteps
      },
      buildBoundarySection("sec-3", "brief_outro", "bo", OUTRO_TEXT_RU)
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
    const meaning = String(item.russianMeaning || "").trim();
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
  REPEAT_PAUSE_SCALE,
  MAX_REPEAT_PAUSE_MS,
  INTRO_TEXT_RU,
  OUTRO_TEXT_RU,
  normalizeProgressiveGrammarDrillInput,
  calculateProgressivePauseMs,
  calculateProgressiveRepeatPauseMs,
  buildProgressiveGrammarDrillEpisode
};
