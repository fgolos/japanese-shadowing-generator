"use strict";

const { buildCanonicalEpisodeV1, validateEpisodeV1 } = require("./episodeV1Contract");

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

function buildPass2Episode(pass1Result) {
  const normalized = normalizePass1Result(pass1Result);
  const grammarLabel = normalized.grammarFocus || "natural sentence patterns";

  const episode = buildCanonicalEpisodeV1({
    title: `Shadowing Marathon: ${normalized.topic}`,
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
      buildSetupSection(normalized),
      buildPhraseWarmupSection(normalized),
      buildSentenceBuildSection(normalized, grammarLabel),
      buildControlledVariationSection(normalized),
      buildMiniDialogueSection(normalized),
      buildFinalNaturalPassSection(normalized)
    ],
    generationWarnings: normalized.warnings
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
  };
}

function buildPhraseWarmupSection(normalized) {
  const vocabSamples = normalized.anchorVocabulary.slice(0, 8);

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

function buildSentenceBuildSection(normalized, grammarLabel) {
  const exampleSentences = normalized.dialogueLines.slice(0, 6);
  const grammarLabels = normalized.anchorGrammar.slice(0, 2);
  const grammarHint = grammarLabels.length > 0 ? ` Focus pattern: ${grammarLabels.join(" / ")}.` : "";

  return {
    id: "sec-3",
    type: "sentence_build",
    steps: [
      {
        id: "s3-step-1",
        role: "narrator_en",
        text: `Build one sentence using ${grammarLabel}.${grammarHint}`,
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
      ...exampleSentences.map((dialogue, index) => ({
        id: `s3-step-${index + 2}`,
        role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
        text: dialogue,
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
  };
}

function buildControlledVariationSection(normalized) {
  const samples = normalized.dialogueLines.slice(0, 6);
  if (samples.length < 4) {
    const error = new Error("dialogueLines must contain at least 4 items for controlled_variation");
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

  const promptTemplates = [
    "Prompt one: reuse the same pattern with a new subject.",
    "Prompt two: keep the structure and change only the activity.",
    "Prompt three: answer with another natural daily example.",
    "Prompt four: keep the grammar pattern and vary the context.",
    "Prompt five: make one more variation in polite style.",
    "Prompt six: give a final variation with the same frame."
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
        pauseAfterMs: 1800,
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
        pauseAfterMs: 1400,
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

function buildMiniDialogueSection(normalized) {
  const dialogueSamples = normalized.dialogueLines.slice(0, 8);
  if (dialogueSamples.length < 4) {
    const error = new Error("dialogueLines must contain at least 4 items for mini_dialogue");
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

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
    pauseAfterMs: 1100,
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

function buildFinalNaturalPassSection(normalized) {
  const recap = normalized.dialogueLines.slice(0, 3);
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
