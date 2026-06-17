"use strict";

const { buildCanonicalEpisodeV1, validateEpisodeV1 } = require("./episodeV1Contract");

/**
 * Pass 2 pedagogical assembler for podcast drill episodes.
 * Consumes Pass 1 core dialogue/scenario result and produces complete episode_v1 podcast_drill episodes.
 * Internal module not exposed at public API.
 */

function resolveAssemblerLimits(targetDurationSec) {
  const sec = Number.isFinite(targetDurationSec) ? targetDurationSec : 300;
  if (sec <= 180) {
    return { vocabLimit: 6, sentenceLimit: 4, variationLimit: 4, dialogueLimit: 5, recapLimit: 2, repeatCount: 2, pauseMultiplier: 1.0 };
  }
  if (sec <= 300) {
    return { vocabLimit: 8, sentenceLimit: 6, variationLimit: 6, dialogueLimit: 7, recapLimit: 3, repeatCount: 2, pauseMultiplier: 1.5 };
  }
  return { vocabLimit: 10, sentenceLimit: 8, variationLimit: 8, dialogueLimit: 10, recapLimit: 4, repeatCount: 3, pauseMultiplier: 1.8 };
}

function normalizePass1Result(input) {
  const source = input && typeof input === "object" ? input : {};

  // Validate required Pass 1 fields
  const topic = String(source.topic || "").trim();
  if (!topic) {
    const error = new Error("topic is required for Pass 2 assembly");
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

  const dialogueLines = normalizeRequiredStringArray(source.dialogueLines, "dialogueLines");
  const anchorVocabulary = normalizeRequiredStringArray(source.anchorVocabulary, "anchorVocabulary");
  const anchorGrammar = normalizeRequiredStringArray(source.anchorGrammar, "anchorGrammar");

  if (anchorVocabulary.length < 6) {
    const error = new Error("anchorVocabulary must contain at least 6 items for phrase_warmup");
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

  if (dialogueLines.length < 4) {
    const error = new Error("dialogueLines must contain at least 4 items for sentence_build, controlled_variation, and mini_dialogue");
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
    grammarFocus,
    boundaryText,
    bannedConcepts,
    dialogueLines,
    anchorVocabulary,
    anchorGrammar,
    diagnostics,
    warnings
  };
}

function normalizeRequiredStringArray(input, fieldName) {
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
    if (typeof item !== "string") {
      const error = new Error(`${fieldName}[${index}] must be a string for Pass 2 assembly`);
      error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
      throw error;
    }

    const value = item.trim();
    if (!value) {
      const error = new Error(`${fieldName}[${index}] must not be blank for Pass 2 assembly`);
      error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
      throw error;
    }
    return value;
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

function buildPass2Episode(pass1Result, targetDurationSec) {
  const normalized = normalizePass1Result(pass1Result);
  const grammarLabel = normalized.grammarFocus || "natural sentence patterns";
  const limits = resolveAssemblerLimits(targetDurationSec);
  const requiredDialogueCount = Math.max(
    limits.sentenceLimit,
    limits.variationLimit,
    limits.dialogueLimit,
    limits.recapLimit
  );
  const expanded = {
    ...normalized,
    dialogueLines: expandItemsToCount(normalized.dialogueLines, requiredDialogueCount),
    anchorVocabulary: expandItemsToCount(normalized.anchorVocabulary, limits.vocabLimit)
  };

  const episode = buildCanonicalEpisodeV1({
    title: `Shadowing Marathon: ${expanded.topic}`,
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
      buildSetupSection(expanded),
      buildPhraseWarmupSection(expanded, limits),
      buildSentenceBuildSection(expanded, grammarLabel, limits),
      buildControlledVariationSection(expanded, limits),
      buildMiniDialogueSection(expanded, limits),
      buildFinalNaturalPassSection(expanded, limits)
    ],
    generationWarnings: expanded.warnings
  });

  return episode;
}

function buildSetupSection(normalized) {
  return {
    id: "sec-1",
    type: "setup",
    steps: [
      {
        id: "s1-step-1",
        role: "narrator_en",
        text: `Today's shadowing topic: ${normalized.topic}. Listen first, then repeat after each pause.`,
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
  };
}

function buildPhraseWarmupSection(normalized, limits) {
  const vocabSamples = normalized.anchorVocabulary.slice(0, limits.vocabLimit);
  const pauseAfterMs = Math.round(1000 * limits.pauseMultiplier);

  return {
    id: "sec-2",
    type: "phrase_warmup",
    steps: [
      ...vocabSamples.map((vocab, index) => ({
        id: `s2-step-${index + 1}`,
        role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
        text: vocab,
        speechText: null,
        pronunciation_kana: null,
        chunkType: "phrase",
        repeatCount: limits.repeatCount,
        pauseAfterMs,
        synthesisSpeed: 0.88,
        interaction: "repeat",
        expectsLearnerResponse: true,
        pausePromptLabel: "repeat"
      }))
    ]
  };
}

function buildSentenceBuildSection(normalized, grammarLabel, limits) {
  const exampleSentences = normalized.dialogueLines.slice(0, limits.sentenceLimit);
  const grammarLabels = normalized.anchorGrammar.slice(0, 2);
  const grammarHint = grammarLabels.length > 0 ? ` Focus pattern: ${grammarLabels.join(" / ")}.` : "";
  const pauseAfterMs = Math.round(1200 * limits.pauseMultiplier);
  const promptPauseMs = Math.round(1500 * limits.pauseMultiplier);

  return {
    id: "sec-3",
    type: "sentence_build",
    steps: [
      {
        id: "s3-step-1",
        role: "narrator_en",
        text: "Build one sentence using the same pattern.",
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: 1,
        pauseAfterMs: promptPauseMs,
        synthesisSpeed: 0.9,
        interaction: "answer",
        expectsLearnerResponse: true,
        pausePromptLabel: "answer"
      },
      ...exampleSentences.map((dialogue, index) => ({
        id: `s3-step-${index + 2}`,
        role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
        text: dialogue,
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: limits.repeatCount,
        pauseAfterMs,
        synthesisSpeed: 0.92,
        interaction: "repeat",
        expectsLearnerResponse: true,
        pausePromptLabel: "repeat"
      }))
    ]
  };
}

function buildControlledVariationSection(normalized, limits) {
  const samples = normalized.dialogueLines.slice(0, limits.variationLimit);
  if (samples.length < 4) {
    const error = new Error("dialogueLines must contain at least 4 items for controlled_variation");
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

  const promptPauseMs = Math.round(1800 * limits.pauseMultiplier);
  const answerPauseMs = Math.round(1400 * limits.pauseMultiplier);

  const promptTemplates = [
    "Say: On weekends, I watch movies and read books.",
    "Say: In the evening, I listen to music and write in my journal.",
    "Say: On holidays, I take a walk and drink coffee.",
    "Say: In the morning, I check the news and write notes.",
    "Say: At home, I cook and talk with friends.",
    "Say: On quiet days, I read novels and relax at home.",
    "Say: After work, I go for a walk and listen to music.",
    "Say: On rainy days, I stay inside and watch a film."
  ];

  const steps = samples.flatMap((sample, index) => {
    const stepBase = index * 2;
    return [
      {
        id: `s4-step-${stepBase + 1}`,
        role: "narrator_en",
        text: promptTemplates[index],
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: 1,
        pauseAfterMs: promptPauseMs,
        synthesisSpeed: 0.95,
        interaction: "answer",
        expectsLearnerResponse: true,
        pausePromptLabel: "answer"
      },
      {
        id: `s4-step-${stepBase + 2}`,
        role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
        text: sample,
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: 1,
        pauseAfterMs: answerPauseMs,
        synthesisSpeed: 0.95,
        interaction: "repeat",
        expectsLearnerResponse: true,
        pausePromptLabel: "repeat"
      }
    ];
  });

  return {
    id: "sec-4",
    type: "controlled_variation",
    steps
  };
}

function buildMiniDialogueSection(normalized, limits) {
  const dialogueSamples = normalized.dialogueLines.slice(0, limits.dialogueLimit);
  if (dialogueSamples.length < 4) {
    const error = new Error("dialogueLines must contain at least 4 items for mini_dialogue");
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

  const repeatPauseMs = Math.round(1100 * limits.pauseMultiplier);

  const stage1Intro = {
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
  };

  const stage1Dialogue = dialogueSamples.map((dialogue, index) => ({
    id: `s5-step-${index + 2}`,
    role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
    text: dialogue,
    speechText: null,
    pronunciation_kana: null,
    chunkType: "sentence",
    repeatCount: 1,
    pauseAfterMs: 0,
    synthesisSpeed: 0.94,
    interaction: "listen",
    expectsLearnerResponse: false,
    pausePromptLabel: null
  }));

  const stage2IntroIndex = stage1Dialogue.length + 2;
  const stage2Intro = {
    id: `s5-step-${stage2IntroIndex}`,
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
  };

  const stage2Dialogue = dialogueSamples.map((dialogue, index) => ({
    id: `s5-step-${stage2IntroIndex + index + 1}`,
    role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
    text: dialogue,
    speechText: null,
    pronunciation_kana: null,
    chunkType: "sentence",
    repeatCount: 1,
    pauseAfterMs: repeatPauseMs,
    synthesisSpeed: 0.94,
    interaction: "repeat",
    expectsLearnerResponse: true,
    pausePromptLabel: "repeat"
  }));

  const stage3IntroIndex = stage2IntroIndex + stage2Dialogue.length + 1;
  const stage3Intro = {
    id: `s5-step-${stage3IntroIndex}`,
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
  };

  const stage3Dialogue = dialogueSamples.map((dialogue, index) => ({
    id: `s5-step-${stage3IntroIndex + index + 1}`,
    role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
    text: dialogue,
    speechText: null,
    pronunciation_kana: null,
    chunkType: "sentence",
    repeatCount: 1,
    pauseAfterMs: 0,
    synthesisSpeed: 1,
    interaction: "listen",
    expectsLearnerResponse: false,
    pausePromptLabel: null
  }));

  return {
    id: "sec-5",
    type: "mini_dialogue",
    steps: [stage1Intro, ...stage1Dialogue, stage2Intro, ...stage2Dialogue, stage3Intro, ...stage3Dialogue]
  };
}

function buildFinalNaturalPassSection(normalized, limits) {
  const recap = normalized.dialogueLines.slice(0, limits.recapLimit);
  return {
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
      ...recap.map((line, index) => ({
        id: `s6-step-${index + 2}`,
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
  };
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
