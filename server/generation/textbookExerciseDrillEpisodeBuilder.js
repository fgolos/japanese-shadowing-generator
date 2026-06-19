"use strict";

const EPISODE_TYPE = "textbook_exercise_drill";
const SECTION_ORDER = [
  "intro",
  "practice",
  "outro"
];

function resolveItemProfile(targetDurationSec) {
  const sec = Number(targetDurationSec);
  if (Number.isFinite(sec) && sec <= 180) {
    return { practice: 8 };
  }
  if (Number.isFinite(sec) && sec <= 300) {
    return { practice: 12 };
  }
  return { practice: 16 };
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

function toFriendlyFormName(value) {
  const raw = String(value || "").trim();
  const normalized = raw.toLowerCase();
  if (!normalized) {
    return "";
  }

  if (normalized === "learner-provided context" || normalized === "natural conversational japanese") {
    return "";
  }

  // Keep narrator text strictly English to satisfy narrator_en contract rules.
  if (normalized.includes("丁寧") || normalized.includes("ます") || normalized.includes("polite") || normalized.includes("masu")) {
    return "polite";
  }
  if (normalized.includes("普通") || normalized.includes("辞書") || normalized.includes("plain") || normalized.includes("casual")) {
    return "casual";
  }

  if (/^[a-z][a-z\s-]*$/.test(normalized)) {
    return normalized;
  }

  return "";
}

function toJapaneseFormName(value) {
  const raw = String(value || "").trim();
  const normalized = raw.toLowerCase();
  if (!normalized) {
    return "";
  }

  if (normalized.includes("丁寧") || normalized.includes("ます") || normalized.includes("polite") || normalized.includes("masu")) {
    return "丁寧形";
  }
  if (normalized.includes("普通") || normalized.includes("辞書") || normalized.includes("plain") || normalized.includes("casual")) {
    return "普通形";
  }

  return /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(raw) ? raw : "";
}

function instructionRequestsTransformation(optionalInstruction) {
  const note = String(optionalInstruction || "").trim().toLowerCase();
  if (!note) {
    return false;
  }

  return note.includes("polite")
    || note.includes("casual")
    || note.includes("plain form")
    || note.includes("dictionary form")
    || note.includes("transform")
    || note.includes("conversion")
    || note.includes("convert")
    || note.includes("conjugat")
    || note.includes("丁寧")
    || note.includes("普通")
    || note.includes("変換")
    || note.includes("変える")
    || note.includes("活用");
}

function isGenericInstructionOnlyObjective(analysis) {
  const objective = analysis && analysis.objective && typeof analysis.objective === "object"
    ? analysis.objective
    : {};
  const fromForm = String(objective.fromForm || "").trim().toLowerCase();
  const toForm = String(objective.toForm || "").trim().toLowerCase();
  return fromForm === "learner-provided context" && toForm === "natural conversational japanese";
}

function looksLikeTransformation(analysis, optionalInstruction) {
  const source = analysis && typeof analysis === "object" ? analysis : {};
  const kind = String(source.exerciseKind || "").toLowerCase();
  const description = String(source.objective && source.objective.description || "").toLowerCase();
  const explicitTransformIntent = description.includes("transform")
    || description.includes("convert")
    || description.includes("change")
    || instructionRequestsTransformation(optionalInstruction);

  if (isGenericInstructionOnlyObjective(source)) {
    return explicitTransformIntent;
  }

  return kind.includes("transform")
    || kind.includes("convert")
    || explicitTransformIntent;
}

function resolvePracticeTopicLabels(analysis) {
  const objective = analysis && analysis.objective && typeof analysis.objective === "object"
    ? analysis.objective
    : {};

  const fromFormEn = toFriendlyFormName(objective.fromForm);
  const toFormEn = toFriendlyFormName(objective.toForm);
  const fromFormJa = toJapaneseFormName(objective.fromForm);
  const toFormJa = toJapaneseFormName(objective.toForm);

  return {
    fromFormEn,
    toFormEn,
    fromFormJa,
    toFormJa
  };
}

function buildPracticeTopicLabel(analysis, fallbackTopic) {
  const labels = resolvePracticeTopicLabels(analysis);
  if (labels.fromFormEn && labels.toFormEn && labels.fromFormJa && labels.toFormJa) {
    return `Form Transformation: ${labels.fromFormEn} -> ${labels.toFormEn} (${labels.fromFormJa} -> ${labels.toFormJa})`;
  }

  const objectiveDescription = String(analysis && analysis.objective && analysis.objective.description || "").trim();
  if (objectiveDescription) {
    return `Practice Focus: ${objectiveDescription}`;
  }

  const topic = String(fallbackTopic || "").trim();
  if (topic) {
    return `Practice Focus: ${topic}`;
  }

  return "Practice Focus: Japanese sentence pattern";
}

function titleCaseEnglish(value) {
  const text = String(value || "").trim();
  if (!text) {
    return "";
  }

  const smallWords = new Set(["a", "an", "the", "and", "or", "for", "to", "of", "in", "on", "at", "by", "with"]);
  const tokens = text.split(/\s+/);
  const mapped = tokens.map((token, index) => {
    const normalized = token.toLowerCase();
    if (index > 0 && smallWords.has(normalized)) {
      return normalized;
    }
    return normalized.charAt(0).toUpperCase() + normalized.slice(1);
  });
  return mapped.join(" ");
}

function clampTopic(value, maxChars) {
  const source = String(value || "").trim();
  const limit = Number.isFinite(Number(maxChars)) ? Math.max(20, Math.round(Number(maxChars))) : 72;
  if (!source) {
    return "";
  }
  if (source.length <= limit) {
    return source;
  }
  return `${source.slice(0, limit - 1).trim()}…`;
}

function buildConciseUserTopic(rawTopic) {
  const raw = String(rawTopic || "").trim();
  if (!raw) {
    return "";
  }

  // Normalize apostrophes and collapse whitespace before intent parsing.
  let cleaned = raw
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/\s+/g, " ")
    .trim();

  cleaned = cleaned
    .replace(/^\s*(let'?s|please|can we|could we|i want to|we need to)\s+(practice|focus on|work on|train|study)\s+/i, "")
    .replace(/^\s*(practice|focus on|work on|train|study)\s+/i, "")
    .replace(/[.!?。！？]+$/g, "")
    .trim();

  const lower = cleaned.toLowerCase();
  const phraseMatch = /^(?:common\s+)?phrases\s+(?:used\s+)?(?:at|in|for)\s+(?:a\s+|the\s+)?(.+)$/.exec(lower);
  if (phraseMatch && phraseMatch[1]) {
    const domain = titleCaseEnglish(String(phraseMatch[1] || "").replace(/\s+/g, " ").trim());
    if (domain) {
      return clampTopic(`${domain} Common Phrases`, 72);
    }
  }

  const vocabularyMatch = /^(?:common\s+)?vocabulary\s+(?:for|about)\s+(.+)$/.exec(lower);
  if (vocabularyMatch && vocabularyMatch[1]) {
    const domain = titleCaseEnglish(String(vocabularyMatch[1] || "").replace(/\s+/g, " ").trim());
    if (domain) {
      return clampTopic(`${domain} Vocabulary`, 72);
    }
  }

  if (/^[a-z0-9\s'\-/,&]+$/i.test(cleaned)) {
    return clampTopic(titleCaseEnglish(cleaned), 72);
  }

  return clampTopic(cleaned, 72);
}

function buildFriendlySetupEnglish(analysis) {
  const labels = resolvePracticeTopicLabels(analysis);

  if (labels.fromFormEn && labels.toFormEn) {
    return `Today we will practise changing ${labels.fromFormEn} forms into ${labels.toFormEn} forms. Repeat during the pauses.`;
  }

  return "Today we will practise useful sentence patterns. Repeat during the pauses.";
}

function buildFriendlySetupJapanese(analysis) {
  const labels = resolvePracticeTopicLabels(analysis);
  if (labels.fromFormJa && labels.toFormJa) {
    return `${labels.fromFormJa}を${labels.toFormJa}に変える練習です。ポーズの間に声に出しましょう。`;
  }
  return "文の言い方を練習します。ポーズの間に声に出しましょう。";
}

function buildFriendlyOutroEnglish(analysis) {
  const labels = resolvePracticeTopicLabels(analysis);
  if (labels.fromFormEn && labels.toFormEn) {
    return `Great work. You practised ${labels.fromFormEn} to ${labels.toFormEn} transformations. Keep going.`;
  }
  return "Great work. You completed this sentence pattern practice. Keep going.";
}

function buildFriendlyOutroJapanese(analysis) {
  const labels = resolvePracticeTopicLabels(analysis);
  if (labels.fromFormJa && labels.toFormJa) {
    return `おつかれさまでした。${labels.fromFormJa}から${labels.toFormJa}への変換を練習しました。この調子で続けましょう。`;
  }
  return "おつかれさまでした。文の言い方の練習ができました。この調子で続けましょう。";
}

function buildPracticePatternSteps(sectionPrefix, itemIndex, item, role, options) {
  const cfg = options || {};
  const sourcePromptJa = String(item && item.sourcePromptJa || "").trim();
  const answerJa = String(item && item.answerJa || "").trim();
  const englishMeaning = String(item && item.englishMeaning || "").trim();
  const includePrompt = Boolean(cfg.includePrompt);
  const thinkPauseMs = Number.isFinite(Number(cfg.thinkPauseMs)) ? Math.round(Number(cfg.thinkPauseMs)) : 2600;
  const repeatPauseMs = Number.isFinite(Number(cfg.repeatPauseMs)) ? Math.round(Number(cfg.repeatPauseMs)) : 2200;

  const baseId = `${sectionPrefix}-${itemIndex + 1}`;

  const steps = [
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
    }
  ];

  if (includePrompt) {
    steps.push({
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
    });
  }

  steps.push({
    id: `${baseId}-answer-ja`,
    role,
    text: answerJa,
    speechText: null,
    pronunciation_kana: null,
    chunkType: "sentence",
    repeatCount: 2,
    pauseAfterMs: repeatPauseMs,
    synthesisSpeed: 0.98,
    interaction: "repeat",
    expectsLearnerResponse: true,
    pausePromptLabel: "repeat"
  });

  return steps;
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
  const fallbackTopic = String(source.topic || "Textbook exercise").trim() || "Textbook exercise";
  const preferUserTopic = Boolean(source.preferUserTopic);
  const conciseUserTopic = buildConciseUserTopic(fallbackTopic);
  const topic = preferUserTopic && fallbackTopic
    ? (conciseUserTopic || fallbackTopic)
    : buildPracticeTopicLabel(analysis, fallbackTopic);
  const isTransformation = looksLikeTransformation(analysis, source.optionalInstruction);

  const practiceItems = pickItems(analysis.items, profile.practice);

  const practiceSteps = [];
  for (let index = 0; index < practiceItems.length; index += 1) {
    const role = index % 2 === 0 ? "speaker_female_ja" : "speaker_male_ja";
    practiceSteps.push(...buildPracticePatternSteps("practice", index, practiceItems[index], role, {
      includePrompt: isTransformation,
      thinkPauseMs: 2600,
      repeatPauseMs: 2300
    }));
  }

  return {
    formatVersion: "episode_v1",
    format: "podcast_drill",
    episode_type: EPISODE_TYPE,
    title: topic,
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
          id: "intro-1-en",
          role: "narrator_en",
          text: buildFriendlySetupEnglish(analysis),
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
          id: "intro-2-ja",
          role: "speaker_female_ja",
          text: buildFriendlySetupJapanese(analysis),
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
      buildSection("sec-2", SECTION_ORDER[1], practiceSteps),
      buildSection("sec-3", SECTION_ORDER[2], [
        {
          id: "outro-1-en",
          role: "narrator_en",
          text: buildFriendlyOutroEnglish(analysis),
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
          id: "outro-2-ja",
          role: "speaker_female_ja",
          text: buildFriendlyOutroJapanese(analysis),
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
