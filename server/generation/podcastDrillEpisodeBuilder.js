"use strict";

const SECTION_ORDER = [
  "setup",
  "phrase_warmup",
  "sentence_build",
  "controlled_variation",
  "mini_dialogue",
  "final_natural_pass"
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
  const grammarLabel = normalized.grammarFocus || "natural sentence patterns";
  const phraseWarmupPhrases = [
    "映画を見たり",
    "本を読んだり",
    "友だちと話したり",
    "料理をしたり",
    "カフェに行ったり",
    "家でゆっくりしたり"
  ];
  const sentenceBuildModels = [
    "週末は映画を見たり、本を読んだりします。",
    "休みの日は料理をしたり、カフェに行ったりします。",
    "夜は音楽を聞いたり、日記を書いたりします。",
    "朝は散歩をしたり、コーヒーを飲んだりします。"
  ];
  const miniDialogueLines = [
    "週末は何をしますか。",
    "午前は公園を歩いたりします。",
    "午後は本を読んだり、カフェに行ったりします。",
    "夜は音楽を聞いたり、日記を書いたりします。"
  ];

  return {
    formatVersion: "episode_v1",
    format: "podcast_drill",
    episode_type: "shadowing_marathon",
    title: `Shadowing Marathon: ${normalized.topic}`,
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
        type: "setup",
        steps: [
          {
            id: "s1-step-1",
            role: "narrator_en",
            text: `Today's shadowing topic is ${normalized.topic}. Listen first, then repeat after each pause.`,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 700,
            synthesisSpeed: 0.9,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          }
        ]
      },
      {
        id: "sec-2",
        type: "phrase_warmup",
        steps: phraseWarmupPhrases.map((phrase, index) => ({
          id: `s2-step-${index + 1}`,
          role: index % 2 === 0 ? "speaker_female_ja" : "speaker_male_ja",
          text: phrase,
          speechText: null,
          pronunciation_kana: null,
          chunkType: "phrase",
          repeatCount: 2,
          pauseAfterMs: 1000,
          synthesisSpeed: 0.9,
          interaction: "repeat",
          expectsLearnerResponse: true,
          pausePromptLabel: "repeat"
        }))
      },
      {
        id: "sec-3",
        type: "sentence_build",
        steps: [
          {
            id: "s3-step-1",
            role: "narrator_en",
            text: `Build one sentence using ${grammarLabel}.`,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1500,
            synthesisSpeed: 0.9,
            interaction: "answer",
            expectsLearnerResponse: true,
            pausePromptLabel: "answer"
          },
          ...sentenceBuildModels.map((line, index) => ({
            id: `s3-step-${index + 2}`,
            role: index % 2 === 0 ? "speaker_female_ja" : "speaker_male_ja",
            text: line,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 2,
            pauseAfterMs: 1200,
            synthesisSpeed: 0.92,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          }))
        ]
      },
      {
        id: "sec-4",
        type: "controlled_variation",
        steps: [
          {
            id: "s4-step-1",
            role: "narrator_en",
            text: "Prompt one: keep the pattern and change the subject.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1800,
            synthesisSpeed: 0.95,
            interaction: "answer",
            expectsLearnerResponse: true,
            pausePromptLabel: "answer"
          },
          {
            id: "s4-step-2",
            role: "speaker_male_ja",
            text: "平日は早く起きたり、電車で通勤したりします。",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1400,
            synthesisSpeed: 0.95,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          },
          {
            id: "s4-step-3",
            role: "narrator_en",
            text: "Prompt two: use the same structure with another activity.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1800,
            synthesisSpeed: 0.95,
            interaction: "answer",
            expectsLearnerResponse: true,
            pausePromptLabel: "answer"
          },
          {
            id: "s4-step-4",
            role: "speaker_female_ja",
            text: "夜は音楽を聞いたり、日記を書いたりします。",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1400,
            synthesisSpeed: 0.95,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          },
          {
            id: "s4-step-5",
            role: "narrator_en",
            text: "Prompt three: keep the grammar frame and vary the context.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1800,
            synthesisSpeed: 0.95,
            interaction: "answer",
            expectsLearnerResponse: true,
            pausePromptLabel: "answer"
          },
          {
            id: "s4-step-6",
            role: "speaker_male_ja",
            text: "休日は公園を歩いたり、写真を撮ったりします。",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1400,
            synthesisSpeed: 0.95,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          },
          {
            id: "s4-step-7",
            role: "narrator_en",
            text: "Prompt four: finish with one more polite variation.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1800,
            synthesisSpeed: 0.95,
            interaction: "answer",
            expectsLearnerResponse: true,
            pausePromptLabel: "answer"
          },
          {
            id: "s4-step-8",
            role: "speaker_female_ja",
            text: "朝はニュースを見たり、メモを書いたりします。",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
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
        type: "mini_dialogue",
        steps: [
          {
            id: "s5-step-1",
            role: "narrator_en",
            text: "Stage 1: Listen to the full dialogue at clear speed.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 300,
            synthesisSpeed: 0.95,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          ...miniDialogueLines.map((line, index) => ({
            id: `s5-step-${index + 2}`,
            role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
            text: line,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 0.94,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          })),
          {
            id: `s5-step-${miniDialogueLines.length + 2}`,
            role: "narrator_en",
            text: "Stage 2: Repeat each line after the pause.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 600,
            synthesisSpeed: 0.95,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          ...miniDialogueLines.map((line, index) => ({
            id: `s5-step-${miniDialogueLines.length + index + 3}`,
            role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
            text: line,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1100,
            synthesisSpeed: 0.94,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          })),
          {
            id: `s5-step-${miniDialogueLines.length * 2 + 3}`,
            role: "narrator_en",
            text: "Stage 3: Listen to the full dialogue at natural speed.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 300,
            synthesisSpeed: 0.97,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          ...miniDialogueLines.map((line, index) => ({
            id: `s5-step-${miniDialogueLines.length * 2 + index + 4}`,
            role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
            text: line,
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
      },
      {
        id: "sec-6",
        type: "final_natural_pass",
        steps: [
          {
            id: "s6-step-1",
            role: "narrator_en",
            text: "Now listen one more time at natural speed.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 400,
            synthesisSpeed: 1,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          {
            id: "s6-step-2",
            role: "speaker_male_ja",
            text: "休みの日は映画を見たり、本を読んだり、友だちと話したりします。",
            speechText: null,
            pronunciation_kana: "やすみのひはえいがをみたり、ほんをよんだり、ともだちとはなしたりします。",
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 1,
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
