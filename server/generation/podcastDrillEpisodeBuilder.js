"use strict";

const SECTION_ORDER = [
  "brief_intro",
  "natural_dialogue_first",
  "guided_dialogue",
  "natural_dialogue_final",
  "brief_outro"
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

function mapSpeakerRole(speaker) {
  return speaker === "A" ? "speaker_female_ja" : "speaker_male_ja";
}

function buildSeedLines() {
  return [
    { speaker: "A", englishMeaning: "Do you have plans for this weekend?", japaneseText: "今週末、何か予定ある？" },
    { speaker: "B", englishMeaning: "I am going to meet a friend in the morning.", japaneseText: "朝は友だちに会う予定だよ。" },
    { speaker: "A", englishMeaning: "Nice. What will you do after that?", japaneseText: "いいね。そのあと何するの？" },
    { speaker: "B", englishMeaning: "I might go to a cafe and read.", japaneseText: "カフェに行って、本を読もうかな。" },
    { speaker: "A", englishMeaning: "That sounds relaxing.", japaneseText: "それ、ゆっくりできそうだね。" },
    { speaker: "B", englishMeaning: "How about you?", japaneseText: "そっちはどう？" },
    { speaker: "A", englishMeaning: "I will clean my room and cook dinner.", japaneseText: "私は部屋を片づけて、夜ごはんを作るよ。" },
    { speaker: "B", englishMeaning: "Great, have a good weekend.", japaneseText: "いいね、週末楽しんで。" }
  ];
}

function buildPodcastDrillEpisode(input) {
  const normalized = normalizePodcastDrillInput(input);
  const lines = buildSeedLines();

  return {
    formatVersion: "episode_v1",
    format: "podcast_drill",
    episode_type: "dialogue_practice",
    title: `Dialogue Practice: ${normalized.topic}`,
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
        type: "brief_intro",
        steps: [
          {
            id: "bi-step-1-en",
            role: "narrator_en",
            text: `Today's topic is ${normalized.topic}. First listen to the full dialogue, then practise each line, and finally listen once more.`,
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
            text: "最初に会話全体を聞いて、そのあと一行ずつ練習し、最後にもう一度自然な会話を聞きます。",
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
      },
      {
        id: "sec-2",
        type: "natural_dialogue_first",
        steps: lines.map((line, index) => ({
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
      },
      {
        id: "sec-3",
        type: "guided_dialogue",
        steps: lines.flatMap((line, index) => {
          const role = mapSpeakerRole(line.speaker);
          const idBase = index + 1;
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
              pauseAfterMs: 2900,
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
              pauseAfterMs: 2900,
              synthesisSpeed: 1,
              interaction: "shadow",
              expectsLearnerResponse: true,
              pausePromptLabel: "shadow"
            }
          ];
        })
      },
      {
        id: "sec-4",
        type: "natural_dialogue_final",
        steps: lines.map((line, index) => ({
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
      },
      {
        id: "sec-5",
        type: "brief_outro",
        steps: [
          {
            id: "bo-step-1-en",
            role: "narrator_en",
            text: "Great work. You listened, practised each line, and heard the full dialogue again. Keep going.",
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
            text: "会話を通して聞いて、各行を練習して、最後にもう一度通して聞けました。この調子で続けましょう。",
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
