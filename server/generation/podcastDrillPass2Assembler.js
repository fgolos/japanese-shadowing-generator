"use strict";

const { buildCanonicalEpisodeV1, validateEpisodeV1 } = require("./episodeV1Contract");

function resolveAssemblerLimits(targetDurationSec) {
  const sec = Number.isFinite(targetDurationSec) ? targetDurationSec : 300;
  if (sec <= 180) {
    return { dialogueLineCount: 6, guidedPauseMs: 2600 };
  }
  if (sec <= 300) {
    return { dialogueLineCount: 8, guidedPauseMs: 2900 };
  }
  return { dialogueLineCount: 10, guidedPauseMs: 3200 };
}

function normalizePass1Result(input) {
  const source = input && typeof input === "object" ? input : {};

  const topic = String(source.topic || "").trim();
  if (!topic) {
    const error = new Error("topic is required for Pass 2 assembly");
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

  const lines = normalizeRequiredLineArray(source.lines, "lines");
  if (lines.length < 4) {
    const error = new Error("lines must contain at least 4 items for dialogue practice");
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

  const grammarFocus = typeof source.grammarFocus === "string" ? source.grammarFocus.trim() || null : null;
  const learnerBoundarySource = source.learnerBoundary && typeof source.learnerBoundary === "object" ? source.learnerBoundary : {};
  const boundaryText = typeof learnerBoundarySource.boundaryText === "string" ? learnerBoundarySource.boundaryText.trim() || null : null;
  const bannedConcepts = Array.isArray(learnerBoundarySource.bannedConcepts)
    ? learnerBoundarySource.bannedConcepts
      .map(c => (typeof c === "string" ? c.trim() : ""))
      .filter(c => c)
    : [];

  const diagnostics = Array.isArray(source.diagnostics) ? source.diagnostics.map(d => String(d || "")).filter(d => d) : [];
  const warnings = Array.isArray(source.warnings) ? source.warnings.map(w => String(w || "")).filter(w => w) : [];

  return {
    topic,
    title: typeof source.title === "string" ? source.title.trim() || null : null,
    grammarFocus,
    boundaryText,
    bannedConcepts,
    lines,
    diagnostics,
    warnings
  };
}

function normalizeRequiredLineArray(input, fieldName) {
  if (!Array.isArray(input)) {
    const error = new Error(`${fieldName} array is required for Pass 2 assembly`);
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

  if (input.length === 0) {
    const error = new Error(`${fieldName} array is required for Pass 2 assembly`);
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

  if (input.length > 50) {
    const error = new Error(`${fieldName} must contain at most 50 items for Pass 2 assembly`);
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

  const normalized = input.map((item, index) => {
    if (!item || typeof item !== "object") {
      const error = new Error(`${fieldName}[${index}] must be an object for Pass 2 assembly`);
      error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
      throw error;
    }

    const speaker = String(item.speaker || "").trim();
    const englishMeaning = String(item.englishMeaning || "").trim();
    const japaneseText = String(item.japaneseText || "").trim();

    if ((speaker !== "A" && speaker !== "B") || !englishMeaning || !japaneseText) {
      const error = new Error(`${fieldName}[${index}] has invalid speaker/englishMeaning/japaneseText`);
      error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
      throw error;
    }

    return { speaker, englishMeaning, japaneseText };
  });

  return normalized;
}

function expandItemsToCount(items, targetCount) {
  const source = Array.isArray(items) ? items : [];
  const count = Number.isFinite(targetCount) ? Math.max(0, Math.trunc(targetCount)) : 0;
  if (source.length === 0 || count === 0) {
    return source;
  }
  if (source.length >= count) {
    return source;
  }

  const expanded = source.slice();
  for (let index = source.length; index < count; index += 1) {
    expanded.push(source[index % source.length]);
  }
  return expanded;
}

function mapSpeakerRole(speaker) {
  return speaker === "A" ? "speaker_female_ja" : "speaker_male_ja";
}

function buildBriefIntroSection(normalized) {
  return {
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
  };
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

function buildGuidedDialogueSection(normalized, limits) {
  return {
    id: "sec-3",
    type: "guided_dialogue",
    steps: normalized.lines.flatMap((line, index) => {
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
          pauseAfterMs: limits.guidedPauseMs,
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
          pauseAfterMs: limits.guidedPauseMs,
          synthesisSpeed: 1,
          interaction: "shadow",
          expectsLearnerResponse: true,
          pausePromptLabel: "shadow"
        }
      ];
    })
  };
}

function buildNaturalDialogueFinalSection(normalized) {
  return {
    id: "sec-4",
    type: "natural_dialogue_final",
    steps: normalized.lines.map((line, index) => ({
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
  };
}

function buildBriefOutroSection() {
  return {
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
  };
}

function buildPass2Episode(pass1Result, targetDurationSec) {
  const normalized = normalizePass1Result(pass1Result);
  const limits = resolveAssemblerLimits(targetDurationSec);
  const expanded = {
    ...normalized,
    lines: expandItemsToCount(normalized.lines, limits.dialogueLineCount)
  };

  return buildCanonicalEpisodeV1({
    title: `Dialogue Practice: ${expanded.topic}`,
    topic: expanded.topic,
    language: "ja",
    learnerBoundary: {
      boundaryText: expanded.boundaryText,
      bannedConcepts: expanded.bannedConcepts,
      grammarFocus: expanded.grammarFocus
    },
    speakerMap: {
      narrator_en: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      buildBriefIntroSection(expanded),
      buildNaturalDialogueFirstSection(expanded),
      buildGuidedDialogueSection(expanded, limits),
      buildNaturalDialogueFinalSection(expanded),
      buildBriefOutroSection(expanded)
    ],
    generationWarnings: expanded.warnings
  });
}

function assemblePass2Episode(pass1Result, options) {
  const targetDurationSec = options && Number.isFinite(Number(options.targetDurationSec)) ? Number(options.targetDurationSec) : undefined;
  let episode;
  try {
    episode = buildPass2Episode(pass1Result, targetDurationSec);
  } catch (error) {
    return {
      ok: false,
      errorCode: error.code || "PODCAST_DRILL_PASS2_ASSEMBLY_FAILED",
      diagnostics: [String(error.message || "Pass 2 assembly failed")]
    };
  }

  const validation = validateEpisodeV1(episode);
  if (!validation.valid) {
    return {
      ok: false,
      errorCode: "PODCAST_DRILL_PASS2_EPISODE_INVALID",
      diagnostics: validation.diagnostics
    };
  }

  return {
    ok: true,
    episode
  };
}

module.exports = {
  buildPass2Episode,
  assemblePass2Episode,
  normalizePass1Result
};
