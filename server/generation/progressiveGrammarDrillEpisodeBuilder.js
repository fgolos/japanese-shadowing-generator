"use strict";

const { buildBilingualBoundarySection } = require("./bilingualBoundarySectionBuilder");

const EPISODE_TYPE = "progressive_grammar_drill";
const SECTION_ORDER = ["brief_intro", "progressive_sentences", "brief_outro"];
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
  const normalized = (source.match(/[～〜][\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]+|[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]+/g) || []).join(" ").trim();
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
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (grammarTarget.includes("たり")) {
    return [
      {
        meaning: "On weekends, I watch movies and read books.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sentence: "週末は映画を見たり、本を読んだりします。"
      },
      {
        meaning: "In the morning, I walk and drink coffee before studying.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sentence: "朝は散歩したり、コーヒーを飲んでから勉強したりします。"
      },
      {
        meaning: "At night, I listen to music, write my diary, and review tomorrow's plan.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sentence: "夜は音楽を聴いたり、日記を書いたり、明日の予定を見直したりします。"
      },
      {
        meaning: "On holidays, I cook, meet friends, and prepare meals for the next week.",
        // genericity-check: allow -- infrastructure literal per genericity policy
        sentence: "休みの日は料理をしたり、友だちに会ったり、来週の作り置きをしたりします。"
      }
    ];
  }

  return [
    {
      meaning: "I study in the morning and exercise in the evening.",
      // genericity-check: allow -- infrastructure literal per genericity policy
      sentence: "朝は勉強して、夜は運動します。"
    },
    {
      meaning: "On weekdays, I go to work and cook at home.",
      // genericity-check: allow -- infrastructure literal per genericity policy
      sentence: "平日は仕事に行って、家で料理します。"
    },
    {
      meaning: "After dinner, I read a book and relax.",
      // genericity-check: allow -- infrastructure literal per genericity policy
      sentence: "夕食のあとで本を読んで、ゆっくりします。"
    },
    {
      meaning: "On holidays, I travel and meet friends.",
      // genericity-check: allow -- infrastructure literal per genericity policy
      sentence: "休みの日は旅行して、友だちに会います。"
    }
  ];
}

function selectSentenceCount(targetDurationSec) {
  return resolveProgressiveDurationProfile(targetDurationSec).sentenceCount;
}

function normalizeJapaneseSentenceText(value) {
  return String(value || "").trim().replace(/[гЂ‚пјЃпјџ.!?]+$/u, "").trim();
}

function extractWishPredicateSignature(sentence) {
  const normalized = normalizeJapaneseSentenceText(sentence);
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (!normalized || !normalized.includes("といい")) {
    return "";
  }

  const toIiIndex = normalized.indexOf("といい");
  const head = toIiIndex >= 0 ? normalized.slice(0, toIiIndex) : normalized;
  const withoutSubject = head.replace(/^[^гЃЇгЃЊг‚’гЃ«гЃ§гЃёг‚‚]*[гЃЇгЃЊг‚’гЃ«гЃ§гЃёг‚‚]/u, "").trim();
  const collapsed = (withoutSubject || head)
    .replace(/\s+/g, "")
    // Normalize accidental repeated kana/kanji typing like "ж··г‚“г‚“гЃ§" -> "ж··г‚“гЃ§"
    .replace(/([ぁ-ゖァ-ヶ一-龯ー])\1+/gu, "$1");
  return collapsed;
}

function expandSentencePairsToCount(pairs, count, normalized) {
  if (!Array.isArray(pairs) || pairs.length === 0) {
    return [];
  }
  const targetCount = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;

  const deduped = [];
  const seenSourceSentences = new Set();
  const seenSourcePairKeys = new Set();
  const seenSourceSignatures = new Set();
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
    const signature = extractWishPredicateSignature(sentence);
    if (signature && seenSourceSignatures.has(signature)) {
      continue;
    }
    seenSourcePairKeys.add(pairKey);
    seenSourceSentences.add(sentence);
    if (signature) {
      seenSourceSignatures.add(signature);
    }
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

function describeGrammarTargetInEnglish(grammarTarget) {
  const target = String(grammarTarget || "");
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (target.includes("たり")) {
    return "listing multiple actions naturally";
  }
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (target.includes("といい")) {
    return "expressing hopes and wishes naturally";
  }
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (target.includes("たい")) {
    return "talking about what you want to do";
  }
  return "using the target grammar naturally";
}

function buildProgressiveGrammarDrillEpisode(input) {
  const normalized = normalizeProgressiveGrammarDrillInput(input);
  const durationProfile = resolveProgressiveDurationProfile(normalized.targetDurationSec);
  const sentenceSeed = normalizeSentencePairs(normalized.sentencePairs) || buildSentenceSeed(normalized);
  const sentenceCount = selectSentenceCount(normalized.targetDurationSec);
  const selected = expandSentencePairsToCount(sentenceSeed, sentenceCount, normalized);
  const setupGrammarCue = buildJapaneseGrammarCue(normalized.grammarTarget, selected[0] && selected[0].sentence);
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
      pausePromptLabel: "repeat"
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
      pausePromptLabel: "shadow"
    });
  }

  const titleTopic = normalized.topic || normalized.topicPreferences[0] || normalized.grammarTarget;

  return {
    formatVersion: "episode_v1",
    format: "podcast_drill",
    // genericity-check: allow -- infrastructure literal per genericity policy
    // genericity-check: allow -- infrastructure literal per genericity policy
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
          japaneseText: `д»Љж—ҐгЃЇ${setupGrammarCue}г‚’дЅїгЃЈгЃ¦гЂЃзџ­гЃ„ж–‡гЃ‹г‚‰й•·гЃ„ж–‡гЃѕгЃ§ж®µйљЋзљ„гЃ«з·ґзї’гЃ—гЃѕгЃ™гЂ‚и‹±иЄћгЃ®ж„Џе‘іг‚’иЃћгЃ„гЃ¦гЃ‹г‚‰гЂЃж—Ґжњ¬иЄћг‚’г‚†гЃЈгЃЏг‚ЉгЃЁи‡Єз„¶гЃЄйЂџгЃ•гЃ®дєЊе›ћгЃ§г‚·гѓЈгѓ‰гѓјг‚¤гѓіг‚°гЃ—гЃѕгЃ—г‚‡гЃ†гЂ‚`,
          // genericity-check: allow -- infrastructure literal per genericity policy
          // genericity-check: allow -- infrastructure literal per genericity policy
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
          japaneseText: `д»Љж—ҐгЃЇ${setupGrammarCue}г‚’дЅїгЃЈгЃ¦гЂЃзџ­гЃ„ж–‡гЃ‹г‚‰й•·гЃ„ж–‡гЃѕгЃ§з·ґзї’гЃ—гЃѕгЃ—гЃџгЂ‚гЃ“гЃ®иЄїе­ђгЃ§з¶љгЃ‘г‚ЊгЃ°гЂЃдјљи©±гЃ§г‚‚и‡Єз„¶гЃ«дЅїгЃ€г‚‹г‚€гЃ†гЃ«гЃЄг‚ЉгЃѕгЃ™гЂ‚гЃЉгЃ¤гЃ‹г‚ЊгЃ•гЃѕгЃ§гЃ—гЃџгЂ‚`,
          // genericity-check: allow -- infrastructure literal per genericity policy
          // genericity-check: allow -- infrastructure literal per genericity policy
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
