"use strict";

const EPISODE_TYPE = "progressive_grammar_drill";
const SECTION_ORDER = ["brief_setup", "progressive_sentences"];
const DEFAULT_TARGET_DURATION_SEC = 300;
const MIN_PAUSE_MS = 2500;
const MAX_PAUSE_MS = 10000;

function resolveProgressiveDurationProfile(targetDurationSec) {
  const sec = normalizeTargetDurationSec(targetDurationSec);
  if (sec <= 180) {
    return {
      sentenceCount: 8,
      pauseMultiplier: 1.1
    };
  }
  if (sec <= 300) {
    return {
      sentenceCount: 12,
      pauseMultiplier: 1.5
    };
  }
  return {
    sentenceCount: 17,
    pauseMultiplier: 2.4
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

function buildJapaneseGrammarCue(grammarTarget, fallbackSentence) {
  const source = String(grammarTarget || "").trim();
  const normalized = (source.match(/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF\u3400-\u4DBF々ヶー〜～]+/g) || []).join(" ").trim();
  if (normalized) {
    return normalized;
  }

  const fallback = String(fallbackSentence || "").trim();
  if (fallback) {
    return fallback;
  }

  return "この形";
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

function buildSentenceSeed(normalized) {
  const grammarTarget = String(normalized && normalized.grammarTarget || "");
  if (grammarTarget.includes("たり")) {
    return [
      {
        meaning: "On weekends, I watch movies and read books.",
        sentence: "週末は映画を見たり、本を読んだりします。"
      },
      {
        meaning: "In the morning, I walk and drink coffee.",
        sentence: "朝は散歩したり、コーヒーを飲んだりします。"
      },
      {
        meaning: "At night, I listen to music and write my diary.",
        sentence: "夜は音楽を聞いたり、日記を書いたりします。"
      },
      {
        meaning: "On holidays, I cook and meet friends.",
        sentence: "休みの日は料理をしたり、友だちに会ったりします。"
      }
    ];
  }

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

function normalizeJapaneseSentenceText(value) {
  return String(value || "").trim().replace(/[。！？.!?]+$/u, "").trim();
}

function extractWishPredicateSignature(sentence) {
  const normalized = normalizeJapaneseSentenceText(sentence);
  if (!normalized || !normalized.includes("といい")) {
    return "";
  }

  const toIiIndex = normalized.indexOf("といい");
  const head = toIiIndex >= 0 ? normalized.slice(0, toIiIndex) : normalized;
  const withoutSubject = head.replace(/^[^はがをにでへも]*[はがをにでへも]/u, "").trim();
  const collapsed = (withoutSubject || head)
    .replace(/\s+/g, "")
    // Normalize accidental repeated kana/kanji typing like "混んんで" -> "混んで"
    .replace(/([ぁ-ゖァ-ヺ一-龯ー])\1+/gu, "$1");
  return collapsed;
}

function expandSentencePairsToCount(pairs, count, normalized) {
  if (!Array.isArray(pairs) || pairs.length === 0) {
    return [];
  }
  const targetCount = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;

  const deduped = [];
  const seenSourceSentences = new Set();
  const seenSourceSignatures = new Set();
  for (const pair of pairs) {
    const sentence = String(pair && pair.sentence || "").trim();
    if (!sentence || seenSourceSentences.has(sentence)) {
      continue;
    }
    const signature = extractWishPredicateSignature(sentence);
    if (signature && seenSourceSignatures.has(signature)) {
      continue;
    }
    seenSourceSentences.add(sentence);
    if (signature) {
      seenSourceSignatures.add(signature);
    }
    deduped.push(pair);
  }

  if (deduped.length >= targetCount) {
    return deduped.slice(0, targetCount);
  }

  const expanded = deduped.slice();
  const seenExpandedSentences = new Set(expanded.map((pair) => String(pair.sentence || "").trim()));
  const seenWishPredicateSignatures = new Set(
    expanded
      .map((pair) => extractWishPredicateSignature(pair && pair.sentence))
      .filter((signature) => signature)
  );

  return expanded.slice(0, targetCount);
}

function buildProgressiveGrammarDrillEpisode(input) {
  const normalized = normalizeProgressiveGrammarDrillInput(input);
  const durationProfile = resolveProgressiveDurationProfile(normalized.targetDurationSec);
  const sentenceSeed = normalizeSentencePairs(normalized.sentencePairs) || buildSentenceSeed(normalized);
  const sentenceCount = selectSentenceCount(normalized.targetDurationSec);
  const selected = expandSentencePairsToCount(sentenceSeed, sentenceCount, normalized);
  const setupGrammarCue = buildJapaneseGrammarCue(normalized.grammarTarget, selected[0] && selected[0].sentence);

  const sentenceSteps = [];
  for (let index = 0; index < selected.length; index += 1) {
    const entry = selected[index];
    const sentenceId = index + 1;
    const japaneseRole = index % 2 === 0 ? "speaker_female_ja" : "speaker_male_ja";
    const basePauseMs = calculateProgressivePauseMs(entry.sentence, entry.estimatedJapaneseSpeechDurationMs);
    const pauseAfterMs = Math.max(
      MIN_PAUSE_MS,
      Math.min(MAX_PAUSE_MS, Math.round(basePauseMs * durationProfile.pauseMultiplier))
    );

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
      id: `ps-step-${sentenceId}-ja`,
      role: japaneseRole,
      text: entry.sentence,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 2,
      pauseAfterMs,
      synthesisSpeed: 0.94,
      interaction: "repeat",
      expectsLearnerResponse: true,
      pausePromptLabel: "repeat"
    });
  }

  const titleTopic = normalized.topic || normalized.topicPreferences[0] || normalized.grammarTarget;

  return {
    formatVersion: "episode_v1",
    format: "podcast_drill",
    episode_type: EPISODE_TYPE,
    title: `Progressive Grammar Drill: ${titleTopic}`,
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
        id: "sec-1",
        type: "brief_setup",
        steps: [
          {
            id: "bs-step-1",
            role: "narrator_en",
            text: "Today we will practise this grammar pattern.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 0.95,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          {
            id: "bs-step-2",
            role: "speaker_female_ja",
            text: setupGrammarCue,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 0.95,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          {
            id: "bs-step-3",
            role: "narrator_en",
            text: "You will hear each sentence twice. Repeat during the pauses.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 0.95,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          }
        ]
      },
      {
        id: "sec-2",
        type: "progressive_sentences",
        steps: sentenceSteps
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
    pairs.push({
      meaning,
      sentence,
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
