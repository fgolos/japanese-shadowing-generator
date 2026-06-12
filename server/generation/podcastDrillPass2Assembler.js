"use strict";

const { buildEpisodeV1, validateEpisodeV1 } = require("./episodeV1Contract");

/**
 * Pass 2 pedagogical assembler for podcast drill episodes.
 * Consumes Pass 1 core dialogue/scenario result and produces complete episode_v1 podcast_drill episodes.
 * Internal module not exposed at public API.
 */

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

function buildPass2Episode(pass1Result) {
  const normalized = normalizePass1Result(pass1Result);
  const grammarLabel = normalized.grammarFocus || "core sentence rhythm";

  const episode = buildEpisodeV1({
    episodeType: "podcast_drill",
    title: `Podcast Drill: ${normalized.topic}`,
    topic: normalized.topic,
    language: "ja",
    learnerBoundary: {
      boundaryText: normalized.boundaryText,
      bannedConcepts: normalized.bannedConcepts,
      grammarFocus: normalized.grammarFocus
    },
    speakerMap: {
      narrator_en: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      buildVocabularyWarmupSection(normalized),
      buildGrammarSandwichSection(normalized, grammarLabel),
      buildFlowingDialogueSection(normalized),
      buildActiveChallengeSection(normalized),
      buildOutroChallengeSection(normalized)
    ],
    generationWarnings: normalized.warnings
  });

  return episode;
}

function buildVocabularyWarmupSection(normalized) {
  const vocabSamples = normalized.anchorVocabulary.slice(0, 3);

  return {
    id: "sec-1",
    type: "vocabulary_warmup",
    steps: [
      {
        id: "s1-step-1",
        role: "narrator_en",
        text: `Key vocabulary for ${normalized.topic}. Listen then repeat.`,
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
      ...vocabSamples.map((vocab, index) => ({
        id: `s1-step-${index + 2}`,
        role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
        text: vocab,
        speechText: null,
        pronunciation_kana: null,
        chunkType: "phrase",
        repeatCount: 2,
        pauseAfterMs: 1000,
        synthesisSpeed: 0.88,
        interaction: "repeat",
        expectsLearnerResponse: true,
        pausePromptLabel: "repeat"
      }))
    ]
  };
}

function buildGrammarSandwichSection(normalized, grammarLabel) {
  const grammarLabels = normalized.anchorGrammar.slice(0, 2);
  const grammarExamples = normalized.dialogueLines.slice(0, 2);
  const narratorLabel = grammarLabels.length > 0 ? ` Focus pattern: ${grammarLabels.join(" / ")}.` : "";

  return {
    id: "sec-2",
    type: "grammar_sandwich",
    steps: [
      {
        id: "s2-step-1",
        role: "narrator_en",
        text: `Use ${grammarLabel} in one short response.${narratorLabel}`,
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
      ...grammarExamples.map((dialogue, index) => ({
        id: `s2-step-${index + 2}`,
        role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
        text: dialogue,
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: 1,
        pauseAfterMs: 1200,
        synthesisSpeed: 0.9,
        interaction: "listen",
        expectsLearnerResponse: false,
        pausePromptLabel: null
      }))
    ]
  };
}

function buildFlowingDialogueSection(normalized) {
  const dialogueSamples = normalized.dialogueLines;

  const dialogueSteps = dialogueSamples.map((dialogue, index) => {
    const role = index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja";
    return {
      id: `s3-step-${index + 1}`,
      role,
      text: dialogue,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: index === dialogueSamples.length - 1 ? 1500 : 0,
      synthesisSpeed: 0.95,
      interaction: index === 0 ? "listen" : "shadow",
      expectsLearnerResponse: index > 0,
      pausePromptLabel: index > 0 ? "shadow" : null
    };
  });

  // Add final instructor step
  dialogueSteps.push({
    id: `s3-step-${dialogueSteps.length + 1}`,
    role: "narrator_en",
    text: "Good. Now repeat the dialogue line by line.",
    speechText: null,
    pronunciation_kana: null,
    chunkType: "sentence",
    repeatCount: 1,
    pauseAfterMs: 1000,
    synthesisSpeed: 0.95,
    interaction: "repeat",
    expectsLearnerResponse: true,
    pausePromptLabel: "repeat"
  });

  return {
    id: "sec-3",
    type: "flowing_dialogue",
    steps: dialogueSteps
  };
}

function buildActiveChallengeSection(normalized) {
  const responsePrompt = `Answer in Japanese using ${normalized.grammarFocus || "natural"}`;
  const modelAnswer = normalized.dialogueLines[0];

  return {
    id: "sec-4",
    type: "active_challenge",
    steps: [
      {
        id: "s4-step-1",
        role: "narrator_en",
        text: responsePrompt,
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
        text: modelAnswer,
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: 2,
        pauseAfterMs: 1400,
        synthesisSpeed: 0.95,
        interaction: "repeat",
        expectsLearnerResponse: true,
        pausePromptLabel: "repeat"
      }
    ]
  };
}

function buildOutroChallengeSection(normalized) {
  const dialogueSamples = normalized.dialogueLines.slice(0, 2);

  return {
    id: "sec-5",
    type: "outro_challenge",
    steps: [
      {
        id: "s5-step-1",
        role: "narrator_en",
        text: "Fast recap. No translations this time.",
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: 1,
        pauseAfterMs: 1200,
        synthesisSpeed: 0.95,
        interaction: "listen",
        expectsLearnerResponse: false,
        pausePromptLabel: null
      },
      ...dialogueSamples.map((dialogue, index) => ({
        id: `s5-step-${index + 2}`,
        role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
        text: dialogue,
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: 1,
        pauseAfterMs: 800,
        synthesisSpeed: 1.0,
        interaction: "shadow",
        expectsLearnerResponse: true,
        pausePromptLabel: "shadow"
      })),
      {
        id: `s5-step-${dialogueSamples.length + 2}`,
        role: "narrator_en",
        text: "Excellent work. Well done!",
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
  };
}

function assemblePass2Episode(pass1Result) {
  let episode;
  try {
    episode = buildPass2Episode(pass1Result);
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
