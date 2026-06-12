"use strict";

const SECTION_ORDER = [
  "vocabulary_warmup",
  "grammar_sandwich",
  "flowing_dialogue",
  "active_challenge",
  "outro_challenge"
];

function isKanaLike(value) {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  return /^[\u3040-\u309F\u30A0-\u30FFー・。、？！\s]+$/.test(trimmed);
}

function normalizePodcastDrillInput(input) {
  const source = input && typeof input === "object" ? input : {};
  const topic = String(source.topic || "").trim();
  if (!topic) {
    const error = new Error("topic is required for podcast drill episode building");
    error.code = "PODCAST_DRILL_INPUT_INVALID";
    throw error;
  }

  const grammarFocus = normalizeOptionalText(source.grammarFocus);
  const learnerBoundaryText = normalizeOptionalText(source.learnerBoundaryText);
  const bannedConcepts = normalizeBannedConcepts(source.bannedConcepts);

  return {
    topic,
    grammarFocus,
    learnerBoundaryText,
    bannedConcepts
  };
}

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

function buildPodcastDrillEpisode(input) {
  const normalized = normalizePodcastDrillInput(input);
  const grammarLabel = normalized.grammarFocus || "core sentence rhythm";

  return {
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    title: `Podcast Drill: ${normalized.topic}`,
    topic: normalized.topic,
    language: "ja",
    learnerBoundary: {
      boundaryText: normalized.learnerBoundaryText,
      bannedConcepts: normalized.bannedConcepts,
      grammarFocus: normalized.grammarFocus
    },
    speakerMap: {
      narrator_en: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      {
        id: "sec-1",
        type: "vocabulary_warmup",
        steps: [
          {
            id: "s1-step-1",
            role: "narrator_en",
            text: `Warmup words for ${normalized.topic}. Listen then repeat.`,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 800,
            synthesisSpeed: 0.9,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          {
            id: "s1-step-2",
            role: "speaker_female_ja",
            text: "今日の言葉を練習しましょう。",
            speechText: null,
            pronunciation_kana: isKanaLike(normalized.topic) ? normalized.topic : null,
            chunkType: "sentence",
            repeatCount: 2,
            pauseAfterMs: 1400,
            synthesisSpeed: 0.88,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          }
        ]
      },
      {
        id: "sec-2",
        type: "grammar_sandwich",
        steps: [
          {
            id: "s2-step-1",
            role: "narrator_en",
            text: `Use ${grammarLabel} in one short response.`,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1800,
            synthesisSpeed: 0.9,
            interaction: "answer",
            expectsLearnerResponse: true,
            pausePromptLabel: "answer"
          },
          {
            id: "s2-step-2",
            role: "speaker_male_ja",
            text: "模範答えを聞いて繰り返しましょう。",
            speechText: null,
            pronunciation_kana: "もはんこたえをきいてくりかえしましょう。",
            chunkType: "sentence",
            repeatCount: 2,
            pauseAfterMs: 1200,
            synthesisSpeed: 0.9,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          }
        ]
      },
      {
        id: "sec-3",
        type: "flowing_dialogue",
        steps: [
          {
            id: "s3-step-1",
            role: "speaker_male_ja",
            text: "今朝は予定を確認しました。",
            speechText: null,
            pronunciation_kana: "けさはよていをかくにんしました。",
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 0.95,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          {
            id: "s3-step-2",
            role: "speaker_female_ja",
            text: "午後に友達と話します。",
            speechText: null,
            pronunciation_kana: "ごごにともだちとはなします。",
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 0.95,
            interaction: "shadow",
            expectsLearnerResponse: true,
            pausePromptLabel: "shadow"
          },
          {
            id: "s3-step-3",
            role: "narrator_en",
            text: "Great. Repeat the dialogue line by line.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1000,
            synthesisSpeed: 0.95,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          }
        ]
      },
      {
        id: "sec-4",
        type: "active_challenge",
        steps: [
          {
            id: "s4-step-1",
            role: "narrator_en",
            text: "Answer in Japanese using one sentence.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 2200,
            synthesisSpeed: 0.95,
            interaction: "answer",
            expectsLearnerResponse: true,
            pausePromptLabel: "answer"
          },
          {
            id: "s4-step-2",
            role: "speaker_female_ja",
            text: "私は今日は家で勉強します。",
            speechText: null,
            pronunciation_kana: "わたしはきょうはいえでべんきょうします。",
            chunkType: "sentence",
            repeatCount: 2,
            pauseAfterMs: 1400,
            synthesisSpeed: 0.95,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          }
        ]
      },
      {
        id: "sec-5",
        type: "outro_challenge",
        steps: [
          {
            id: "s5-step-1",
            role: "narrator_en",
            text: "Fast recap. No translation this time.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 1.05,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          {
            id: "s5-step-2",
            role: "speaker_male_ja",
            text: "最後にもう一度速く言いましょう。",
            speechText: null,
            pronunciation_kana: "さいごにもういちどはやくいいましょう。",
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 1.05,
            interaction: "shadow",
            expectsLearnerResponse: true,
            pausePromptLabel: "shadow"
          }
        ]
      }
    ],
    generationWarnings: []
  };
}

module.exports = {
  SECTION_ORDER,
  buildPodcastDrillEpisode,
  isKanaLike,
  normalizePodcastDrillInput
};
