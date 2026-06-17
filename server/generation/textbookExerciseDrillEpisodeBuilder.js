"use strict";

const EPISODE_TYPE = "textbook_exercise_drill";
const SECTION_ORDER = [
  "brief_setup",
  "guided_examples",
  "transformation_drill",
  "contrast_drill",
  "active_challenge",
  "brief_outro"
];

function resolveItemProfile(targetDurationSec) {
  const sec = Number(targetDurationSec);
  if (Number.isFinite(sec) && sec <= 180) {
    return { guided: 2, main: 4, final: 2 };
  }
  if (Number.isFinite(sec) && sec <= 300) {
    return { guided: 3, main: 6, final: 3 };
  }
  return { guided: 4, main: 8, final: 4 };
}

function pickItems(items, count) {
  const source = Array.isArray(items) ? items : [];
  if (!source.length || count <= 0) {
    return [];
  }

  const picked = [];
  for (let index = 0; index < count; index += 1) {
    picked.push(source[index % source.length]);
  }
  return picked;
}

function buildTransformationPatternSteps(sectionPrefix, itemIndex, item, role, options) {
  const cfg = options || {};
  const sourcePromptJa = String(item && item.sourcePromptJa || "").trim();
  const answerJa = String(item && item.answerJa || "").trim();
  const englishMeaning = String(item && item.englishMeaning || "").trim();
  const slowSpeed = Number.isFinite(Number(cfg.slowSpeed)) ? Number(cfg.slowSpeed) : 0.92;
  const naturalSpeed = Number.isFinite(Number(cfg.naturalSpeed)) ? Number(cfg.naturalSpeed) : 1.0;
  const thinkPauseMs = Number.isFinite(Number(cfg.thinkPauseMs)) ? Math.round(Number(cfg.thinkPauseMs)) : 2600;
  const repeatPauseMs = Number.isFinite(Number(cfg.repeatPauseMs)) ? Math.round(Number(cfg.repeatPauseMs)) : 2400;
  const shadowPauseMs = Number.isFinite(Number(cfg.shadowPauseMs)) ? Math.round(Number(cfg.shadowPauseMs)) : 2200;

  const baseId = `${sectionPrefix}-${itemIndex + 1}`;

  return [
    {
      id: `${baseId}-meaning-en`,
      role: "narrator_en",
      text: englishMeaning,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: 0,
      synthesisSpeed: 0.96,
      interaction: "listen",
      expectsLearnerResponse: false,
      pausePromptLabel: null
    },
    {
      id: `${baseId}-prompt-ja`,
      role,
      text: sourcePromptJa,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: thinkPauseMs,
      synthesisSpeed: 0.98,
      interaction: "answer",
      expectsLearnerResponse: true,
      pausePromptLabel: "think"
    },
    {
      id: `${baseId}-think-en`,
      role: "narrator_en",
      text: "Think and transform.",
      speechText: null,
      pronunciation_kana: null,
      chunkType: "phrase",
      repeatCount: 1,
      pauseAfterMs: 0,
      synthesisSpeed: 0.98,
      interaction: "listen",
      expectsLearnerResponse: false,
      pausePromptLabel: null
    },
    {
      id: `${baseId}-answer-slow-ja`,
      role,
      text: answerJa,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: repeatPauseMs,
      synthesisSpeed: slowSpeed,
      interaction: "repeat",
      expectsLearnerResponse: true,
      pausePromptLabel: "repeat"
    },
    {
      id: `${baseId}-repeat-en`,
      role: "narrator_en",
      text: "Repeat.",
      speechText: null,
      pronunciation_kana: null,
      chunkType: "phrase",
      repeatCount: 1,
      pauseAfterMs: 0,
      synthesisSpeed: 0.98,
      interaction: "listen",
      expectsLearnerResponse: false,
      pausePromptLabel: null
    },
    {
      id: `${baseId}-answer-natural-ja`,
      role,
      text: answerJa,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: shadowPauseMs,
      synthesisSpeed: naturalSpeed,
      interaction: "shadow",
      expectsLearnerResponse: true,
      pausePromptLabel: "shadow"
    },
    {
      id: `${baseId}-shadow-en`,
      role: "narrator_en",
      text: "Shadow.",
      speechText: null,
      pronunciation_kana: null,
      chunkType: "phrase",
      repeatCount: 1,
      pauseAfterMs: 0,
      synthesisSpeed: 0.98,
      interaction: "listen",
      expectsLearnerResponse: false,
      pausePromptLabel: null
    }
  ];
}

function buildSection(sectionId, type, steps) {
  return {
    id: sectionId,
    type,
    steps
  };
}

function buildTextbookExerciseDrillEpisode(input) {
  const source = input && typeof input === "object" ? input : {};
  const analysis = source.analysis && typeof source.analysis === "object" ? source.analysis : {};
  const profile = resolveItemProfile(source.targetDurationSec);
  const topic = String(source.topic || "Textbook exercise").trim() || "Textbook exercise";

  const guidedItems = pickItems(analysis.items, profile.guided);
  const mainItems = pickItems(analysis.items, profile.main);
  const finalItems = pickItems(analysis.items, profile.final);

  const guidedSteps = [];
  for (let index = 0; index < guidedItems.length; index += 1) {
    const role = index % 2 === 0 ? "speaker_female_ja" : "speaker_male_ja";
    guidedSteps.push(...buildTransformationPatternSteps("guided", index, guidedItems[index], role, {
      slowSpeed: 0.9,
      naturalSpeed: 0.98,
      thinkPauseMs: 2800,
      repeatPauseMs: 2600,
      shadowPauseMs: 2400
    }));
  }

  const mainSteps = [];
  for (let index = 0; index < mainItems.length; index += 1) {
    const role = index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja";
    mainSteps.push(...buildTransformationPatternSteps("main", index, mainItems[index], role, {
      slowSpeed: 0.92,
      naturalSpeed: 1.0,
      thinkPauseMs: 2600,
      repeatPauseMs: 2400,
      shadowPauseMs: 2200
    }));
  }

  const challengeSteps = [];
  for (let index = 0; index < finalItems.length; index += 1) {
    const role = index % 2 === 0 ? "speaker_female_ja" : "speaker_male_ja";
    challengeSteps.push(...buildTransformationPatternSteps("final", index, finalItems[index], role, {
      slowSpeed: 0.94,
      naturalSpeed: 1.02,
      thinkPauseMs: 2300,
      repeatPauseMs: 2200,
      shadowPauseMs: 2000
    }));
  }

  const contrastSteps = [];
  for (let index = 0; index < mainItems.length; index += 1) {
    const role = index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja";
    const item = mainItems[index];
    contrastSteps.push({
      id: `contrast-${index + 1}-src`,
      role,
      text: String(item && item.sourcePromptJa || "").trim(),
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: 1200,
      synthesisSpeed: 0.98,
      interaction: "listen",
      expectsLearnerResponse: false,
      pausePromptLabel: null
    });
    contrastSteps.push({
      id: `contrast-${index + 1}-ans`,
      role,
      text: String(item && item.answerJa || "").trim(),
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: 1400,
      synthesisSpeed: 1,
      interaction: "repeat",
      expectsLearnerResponse: true,
      pausePromptLabel: "repeat"
    });
  }

  return {
    formatVersion: "episode_v1",
    format: "podcast_drill",
    episode_type: EPISODE_TYPE,
    title: `Textbook Exercise Drill: ${topic}`,
    topic,
    language: "ja",
    learnerBoundary: {
      boundaryText: source.optionalInstruction || null,
      bannedConcepts: [],
      grammarFocus: String(analysis.objective && analysis.objective.description || "").trim() || null
    },
    speakerMap: {
      narrator_en: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      buildSection("sec-1", SECTION_ORDER[0], [
        {
          id: "setup-1",
          role: "narrator_en",
          text: "We will transform each prompt from polite form to plain form.",
          speechText: null,
          pronunciation_kana: null,
          chunkType: "sentence",
          repeatCount: 1,
          pauseAfterMs: 0,
          synthesisSpeed: 0.96,
          interaction: "listen",
          expectsLearnerResponse: false,
          pausePromptLabel: null
        },
        {
          id: "setup-2",
          role: "speaker_female_ja",
          text: "丁寧形を普通形に変えましょう。",
          speechText: null,
          pronunciation_kana: null,
          chunkType: "sentence",
          repeatCount: 1,
          pauseAfterMs: 1200,
          synthesisSpeed: 0.95,
          interaction: "listen",
          expectsLearnerResponse: false,
          pausePromptLabel: null
        }
      ]),
      buildSection("sec-2", SECTION_ORDER[1], guidedSteps),
      buildSection("sec-3", SECTION_ORDER[2], mainSteps),
      buildSection("sec-4", SECTION_ORDER[3], contrastSteps),
      buildSection("sec-5", SECTION_ORDER[4], challengeSteps),
      buildSection("sec-6", SECTION_ORDER[5], [
        {
          id: "outro-1",
          role: "narrator_en",
          text: "Great work. Repeat the challenge section once more for fluency.",
          speechText: null,
          pronunciation_kana: null,
          chunkType: "sentence",
          repeatCount: 1,
          pauseAfterMs: 0,
          synthesisSpeed: 0.96,
          interaction: "listen",
          expectsLearnerResponse: false,
          pausePromptLabel: null
        }
      ])
    ],
    generationWarnings: []
  };
}

module.exports = {
  buildTextbookExerciseDrillEpisode,
  resolveItemProfile,
  SECTION_ORDER
};
