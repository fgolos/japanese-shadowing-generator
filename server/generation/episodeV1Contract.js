"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Ajv2020 = require("ajv/dist/2020");

const EPISODE_FORMAT_VERSION = "episode_v1";
const EPISODE_CANONICAL_FORMAT = "podcast_drill";
const EPISODE_CANONICAL_TYPE = "shadowing_marathon";
const EPISODE_CANONICAL_TYPES = ["shadowing_marathon", "progressive_grammar_drill", "textbook_exercise_drill"];
const EPISODE_TYPES = [EPISODE_CANONICAL_FORMAT];
const SHADOWING_MARATHON_SECTION_ORDER = [
  "setup",
  "phrase_warmup",
  "sentence_build",
  "controlled_variation",
  "mini_dialogue",
  "final_natural_pass"
];
const PROGRESSIVE_GRAMMAR_DRILL_SECTION_ORDER = ["brief_setup", "progressive_sentences"];
const TEXTBOOK_EXERCISE_DRILL_SECTION_ORDER = [
  "intro",
  "practice",
  "outro"
];
const EPISODE_ROLES = ["narrator_en", "speaker_male_ja", "speaker_female_ja"];
const EPISODE_INTERACTIONS = ["listen", "repeat", "answer", "shadow"];
const LEGACY_SECTION_NAMES = [
  "vocabulary_warmup",
  "grammar_sandwich",
  "flowing_dialogue",
  "active_challenge",
  "outro_challenge"
];
const FINAL_NARRATOR_ACTION_WORD_RE = /\b(shadow|repeat|answer|say|respond|speak)\b/i;
const PROGRESSIVE_SETUP_LINE_1 = "Today we will practise this grammar pattern.";
const PROGRESSIVE_SETUP_LINE_3 = "You will hear each sentence twice. Repeat during the pauses.";
const PROGRESSIVE_FORBIDDEN_ENGLISH_INSTRUCTION_RE = /(let'?s start|i will add|now connect|use the same pattern|final line)/i;
const PROGRESSIVE_FORBIDDEN_JAPANESE_META_TERMS = ["について、短く話します", "例文", "文", "パターン", "練習"];

const schemaPath = path.join(__dirname, "schema", "episode-v1.schema.json");
const episodeSchema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
const ajv = new Ajv2020({ allErrors: true, strict: false });
const validate = ajv.compile(episodeSchema);

function buildEpisodeStep(input) {
  const source = input && typeof input === "object" ? input : {};
  return {
    id: String(source.id || "").trim(),
    role: source.role || "speaker_male_ja",
    text: String(source.text || "").trim(),
    speechText: typeof source.speechText === "undefined" ? null : source.speechText,
    pronunciation_kana: typeof source.pronunciation_kana === "undefined" ? null : source.pronunciation_kana,
    chunkType: source.chunkType || "sentence",
    repeatCount: Number.isInteger(source.repeatCount) ? source.repeatCount : 1,
    pauseAfterMs: Number.isInteger(source.pauseAfterMs) ? source.pauseAfterMs : 0,
    synthesisSpeed: Number.isFinite(source.synthesisSpeed) ? source.synthesisSpeed : 1,
    interaction: source.interaction || "listen",
    expectsLearnerResponse: Boolean(source.expectsLearnerResponse),
    pausePromptLabel: typeof source.pausePromptLabel === "undefined" ? null : source.pausePromptLabel
  };
}

function buildEpisodeSection(input) {
  const source = input && typeof input === "object" ? input : {};
  const steps = Array.isArray(source.steps) ? source.steps.map(buildEpisodeStep) : [];
  return {
    id: String(source.id || "").trim(),
    type: String(source.type || "").trim(),
    steps
  };
}

function buildEpisodeV1(input) {
  const source = input && typeof input === "object" ? input : {};
  const episode = {
    formatVersion: EPISODE_FORMAT_VERSION,
    title: String(source.title || "").trim(),
    topic: String(source.topic || "").trim(),
    language: "ja",
    learnerBoundary: {
      boundaryText: source.learnerBoundary && Object.prototype.hasOwnProperty.call(source.learnerBoundary, "boundaryText")
        ? source.learnerBoundary.boundaryText
        : null,
      bannedConcepts: Array.isArray(source.learnerBoundary && source.learnerBoundary.bannedConcepts)
        ? source.learnerBoundary.bannedConcepts.slice()
        : [],
      grammarFocus: source.learnerBoundary && Object.prototype.hasOwnProperty.call(source.learnerBoundary, "grammarFocus")
        ? source.learnerBoundary.grammarFocus
        : null
    },
    speakerMap: {
      narrator_en: source.speakerMap && Object.prototype.hasOwnProperty.call(source.speakerMap, "narrator_en")
        ? source.speakerMap.narrator_en
        : null,
      speaker_male_ja: source.speakerMap && Object.prototype.hasOwnProperty.call(source.speakerMap, "speaker_male_ja")
        ? source.speakerMap.speaker_male_ja
        : null,
      speaker_female_ja: source.speakerMap && Object.prototype.hasOwnProperty.call(source.speakerMap, "speaker_female_ja")
        ? source.speakerMap.speaker_female_ja
        : null
    },
    sections: Array.isArray(source.sections) ? source.sections.map(buildEpisodeSection) : [],
    generationWarnings: Array.isArray(source.generationWarnings) ? source.generationWarnings.slice() : []
  };

  if (Object.prototype.hasOwnProperty.call(source, "format")) {
    episode.format = source.format;
  }

  if (Object.prototype.hasOwnProperty.call(source, "episode_type")) {
    episode.episode_type = source.episode_type;
  }

  return episode;
}

function buildCanonicalEpisodeV1(input) {
  const source = input && typeof input === "object" ? input : {};
  return buildEpisodeV1({
    ...source,
    format: EPISODE_CANONICAL_FORMAT,
    episode_type: EPISODE_CANONICAL_TYPE
  });
}

function containsLatinLetters(text) {
  return /[A-Za-z]/.test(String(text || ""));
}

function validateShadowingMarathonSections(episode) {
  const sections = Array.isArray(episode && episode.sections) ? episode.sections : [];
  if (sections.length !== SHADOWING_MARATHON_SECTION_ORDER.length) {
    return {
      valid: false,
      diagnostics: [
        `/sections must contain exactly ${SHADOWING_MARATHON_SECTION_ORDER.length} sections for shadowing_marathon`
      ]
    };
  }

  const diagnostics = [];
  for (let index = 0; index < SHADOWING_MARATHON_SECTION_ORDER.length; index += 1) {
    const expectedType = SHADOWING_MARATHON_SECTION_ORDER[index];
    const section = sections[index] || {};
    if (LEGACY_SECTION_NAMES.includes(section.type)) {
      diagnostics.push(`/sections/${index}/type must not use legacy section name ${section.type}`);
    }
    if (section.type !== expectedType) {
      diagnostics.push(`/sections/${index}/type must be ${expectedType}`);
    }
  }

  const phraseWarmup = sections[1] || {};
  const phraseWarmupJapaneseSteps = getJapaneseSteps(phraseWarmup).filter((step) => step.chunkType === "phrase");
  if (phraseWarmupJapaneseSteps.length < 6 || phraseWarmupJapaneseSteps.length > 8) {
    diagnostics.push("/sections/1/steps must include 6-8 Japanese phrase steps for phrase_warmup");
  }

  const sentenceBuild = sections[2] || {};
  const sentenceBuildJapaneseSteps = getJapaneseSteps(sentenceBuild).filter((step) => step.chunkType === "sentence");
  if (sentenceBuildJapaneseSteps.length < 4 || sentenceBuildJapaneseSteps.length > 6) {
    diagnostics.push("/sections/2/steps must include 4-6 Japanese sentence steps for sentence_build");
  }

  const controlledVariation = sections[3] || {};
  validateControlledVariation(controlledVariation, diagnostics);

  const miniDialogue = sections[4] || {};
  validateMiniDialogueStages(miniDialogue, diagnostics);

  const finalNaturalPass = sections[5] || {};
  validateFinalNaturalPassNarration(finalNaturalPass, diagnostics);

  validateLearnerResponsePauseRules(sections, diagnostics);
  validateRoleLanguageRules(sections, diagnostics);

  if (diagnostics.length > 0) {
    return { valid: false, diagnostics };
  }

  return { valid: true, diagnostics: [] };
}

function getJapaneseSteps(section) {
  const steps = Array.isArray(section && section.steps) ? section.steps : [];
  return steps.filter((step) => step && (step.role === "speaker_male_ja" || step.role === "speaker_female_ja"));
}

function containsJapaneseCharacters(text) {
  return /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(String(text || ""));
}

function isJapaneseSpeakerRole(role) {
  return role === "speaker_male_ja" || role === "speaker_female_ja";
}

function validateControlledVariation(section, diagnostics) {
  const steps = Array.isArray(section && section.steps) ? section.steps : [];
  if (steps.length % 2 !== 0) {
    diagnostics.push("/sections/3/steps must alternate prompt-answer pairs with even step count");
    return;
  }

  const pairCount = Math.floor(steps.length / 2);
  if (pairCount < 4 || pairCount > 6) {
    diagnostics.push("/sections/3/steps must include 4-6 controlled_variation prompt-answer pairs");
  }

  for (let index = 0; index < pairCount; index += 1) {
    const promptStep = steps[index * 2] || {};
    const answerStep = steps[index * 2 + 1] || {};

    if (promptStep.role !== "narrator_en") {
      diagnostics.push(`/sections/3/steps/${index * 2}/role must be narrator_en`);
    }
    const promptText = String(promptStep.text || "").trim();
    if (!/^say:/i.test(promptText)) {
      diagnostics.push(`/sections/3/steps/${index * 2}/text must use short Say:-style English prompt`);
    }
    if (containsJapaneseCharacters(promptText)) {
      diagnostics.push(`/sections/3/steps/${index * 2}/text must be English-only prompt`);
    }

    const isJapaneseSpeaker = answerStep.role === "speaker_male_ja" || answerStep.role === "speaker_female_ja";
    if (!isJapaneseSpeaker) {
      diagnostics.push(`/sections/3/steps/${index * 2 + 1}/role must be Japanese speaker`);
      continue;
    }
    if (!(answerStep.interaction === "repeat" || answerStep.interaction === "shadow" || answerStep.interaction === "answer")) {
      diagnostics.push(`/sections/3/steps/${index * 2 + 1}/interaction must be repeat, shadow, or answer`);
    }
    if (answerStep.expectsLearnerResponse !== true) {
      diagnostics.push(`/sections/3/steps/${index * 2 + 1}/expectsLearnerResponse must be true`);
    }
    if (Number(answerStep.pauseAfterMs) <= 0) {
      diagnostics.push(`/sections/3/steps/${index * 2 + 1}/pauseAfterMs must be > 0`);
    }
    if (!containsJapaneseCharacters(answerStep.text)) {
      diagnostics.push(`/sections/3/steps/${index * 2 + 1}/text must contain Japanese characters`);
    }
  }
}

function validateMiniDialogueStages(section, diagnostics) {
  const japaneseSteps = getJapaneseSteps(section);
  const clearStage = japaneseSteps.filter((step) =>
    step.interaction === "listen"
    && step.expectsLearnerResponse === false
    && Number(step.pauseAfterMs) === 0
    && Number(step.synthesisSpeed) <= 0.96
  );
  const repeatStage = japaneseSteps.filter((step) =>
    (step.interaction === "repeat" || step.interaction === "shadow" || step.interaction === "answer")
    && step.expectsLearnerResponse === true
    && Number(step.pauseAfterMs) > 0
  );
  const naturalStage = japaneseSteps.filter((step) =>
    step.interaction === "listen"
    && step.expectsLearnerResponse === false
    && Number(step.pauseAfterMs) === 0
    && Number(step.synthesisSpeed) >= 0.99
  );

  const baseLineCount = Math.min(clearStage.length, repeatStage.length, naturalStage.length);
  if (baseLineCount < 4 || baseLineCount > 8) {
    diagnostics.push("/sections/4/steps must support 4-8 mini_dialogue lines across clear/repeat/natural stages");
  }

  if (clearStage.length === 0 || repeatStage.length === 0 || naturalStage.length === 0) {
    diagnostics.push("/sections/4/steps must include clear full dialogue, repeat mode with pauses, and natural full dialogue stages");
  }
}

function validateFinalNaturalPassNarration(section, diagnostics) {
  const steps = Array.isArray(section && section.steps) ? section.steps : [];
  const japaneseSteps = getJapaneseSteps(section);
  const hasLearnerResponsePauses = japaneseSteps.some((step) => step.expectsLearnerResponse && Number(step.pauseAfterMs) > 0);
  if (hasLearnerResponsePauses) {
    return;
  }

  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index] || {};
    if (step.role !== "narrator_en") {
      continue;
    }
    const text = String(step.text || "").trim();
    if (FINAL_NARRATOR_ACTION_WORD_RE.test(text)) {
      diagnostics.push(`/sections/5/steps/${index}/text must not ask learner action words in listen-only final_natural_pass`);
    }
  }
}

function validateLearnerResponsePauseRules(sections, diagnostics) {
  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex += 1) {
    const section = sections[sectionIndex] || {};
    const steps = Array.isArray(section.steps) ? section.steps : [];
    for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
      const step = steps[stepIndex] || {};
      const isJapaneseSpeaker = step.role === "speaker_male_ja" || step.role === "speaker_female_ja";
      const isLearnerResponseInteraction = step.interaction === "repeat" || step.interaction === "shadow" || step.interaction === "answer";
      if (!isJapaneseSpeaker || !isLearnerResponseInteraction || !step.expectsLearnerResponse) {
        continue;
      }
      if (Number(step.pauseAfterMs) <= 0) {
        diagnostics.push(`/sections/${sectionIndex}/steps/${stepIndex}/pauseAfterMs must be > 0 for Japanese ${step.interaction} steps expecting learner response`);
      }
    }
  }
}

function validateRoleLanguageRules(sections, diagnostics) {
  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex += 1) {
    const section = sections[sectionIndex] || {};
    const steps = Array.isArray(section.steps) ? section.steps : [];
    for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
      const step = steps[stepIndex] || {};
      const text = String(step.text || "");

      const isJapaneseSpeaker = isJapaneseSpeakerRole(step.role);
      if (isJapaneseSpeaker && !containsJapaneseCharacters(text)) {
        diagnostics.push(`/sections/${sectionIndex}/steps/${stepIndex}/text Japanese speaker steps must contain Japanese characters`);
      }
    }
  }
}

function validateProgressiveGrammarDrillSections(episode) {
  const sections = Array.isArray(episode && episode.sections) ? episode.sections : [];
  if (sections.length !== PROGRESSIVE_GRAMMAR_DRILL_SECTION_ORDER.length) {
    return {
      valid: false,
      diagnostics: [
        `/sections must contain exactly ${PROGRESSIVE_GRAMMAR_DRILL_SECTION_ORDER.length} sections for progressive_grammar_drill`
      ]
    };
  }

  const diagnostics = [];
  for (let index = 0; index < PROGRESSIVE_GRAMMAR_DRILL_SECTION_ORDER.length; index += 1) {
    const expectedType = PROGRESSIVE_GRAMMAR_DRILL_SECTION_ORDER[index];
    const section = sections[index] || {};
    if (section.type !== expectedType) {
      diagnostics.push(`/sections/${index}/type must be ${expectedType}`);
    }
  }

  validateProgressiveBriefSetup(sections[0] || {}, diagnostics);
  validateProgressiveSentences(sections[1] || {}, diagnostics);

  if (diagnostics.length > 0) {
    return { valid: false, diagnostics };
  }

  return { valid: true, diagnostics: [] };
}

function validateProgressiveBriefSetup(section, diagnostics) {
  const steps = Array.isArray(section && section.steps) ? section.steps : [];
  if (steps.length !== 3) {
    diagnostics.push("/sections/0/steps must contain exactly 3 setup steps for brief_setup");
    return;
  }

  const step1 = steps[0] || {};
  const step2 = steps[1] || {};
  const step3 = steps[2] || {};

  if (step1.role !== "narrator_en") {
    diagnostics.push("/sections/0/steps/0/role must be narrator_en");
  }
  if (String(step1.text || "").trim() !== PROGRESSIVE_SETUP_LINE_1) {
    diagnostics.push(`/sections/0/steps/0/text must be exactly: ${PROGRESSIVE_SETUP_LINE_1}`);
  }

  if (!isJapaneseSpeakerRole(step2.role)) {
    diagnostics.push("/sections/0/steps/1/role must be speaker_male_ja or speaker_female_ja");
  }
  if (!containsJapaneseCharacters(step2.text)) {
    diagnostics.push("/sections/0/steps/1/text must contain Japanese grammar target text");
  }

  if (step3.role !== "narrator_en") {
    diagnostics.push("/sections/0/steps/2/role must be narrator_en");
  }
  if (String(step3.text || "").trim() !== PROGRESSIVE_SETUP_LINE_3) {
    diagnostics.push(`/sections/0/steps/2/text must be exactly: ${PROGRESSIVE_SETUP_LINE_3}`);
  }

  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index] || {};
    const text = String(step.text || "");
    if (step.role === "narrator_en" && containsJapaneseCharacters(text)) {
      diagnostics.push(`/sections/0/steps/${index}/text narrator_en steps must not contain Japanese text`);
    }
    if (isJapaneseSpeakerRole(step.role) && containsLatinLetters(text)) {
      diagnostics.push(`/sections/0/steps/${index}/text Japanese speaker steps must not contain English letters`);
    }
    if (containsJapaneseCharacters(text) && containsLatinLetters(text)) {
      diagnostics.push(`/sections/0/steps/${index}/text mixed-language spoken segments are not allowed; split by language`);
    }
  }
}

function validateProgressiveSentences(section, diagnostics) {
  const steps = Array.isArray(section && section.steps) ? section.steps : [];
  if (steps.length === 0 || steps.length % 2 !== 0) {
    diagnostics.push("/sections/1/steps must alternate narrator_en meaning and Japanese sentence steps");
    return;
  }

  for (let index = 0; index < steps.length; index += 2) {
    const pair = Math.floor(index / 2);
    const enStep = steps[index] || {};
    const jaStep = steps[index + 1] || {};

    if (enStep.role !== "narrator_en") {
      diagnostics.push(`/sections/1/steps/${index}/role must be narrator_en`);
    }
    if (!containsLatinLetters(enStep.text)) {
      diagnostics.push(`/sections/1/steps/${index}/text must be English meaning text`);
    }
    if (containsJapaneseCharacters(enStep.text)) {
      diagnostics.push(`/sections/1/steps/${index}/text narrator_en steps must not contain Japanese text`);
    }
    if (PROGRESSIVE_FORBIDDEN_ENGLISH_INSTRUCTION_RE.test(String(enStep.text || ""))) {
      diagnostics.push(`/sections/1/steps/${index}/text must be a direct meaning/translation, not instruction text`);
    }

    if (!isJapaneseSpeakerRole(jaStep.role)) {
      diagnostics.push(`/sections/1/steps/${index + 1}/role must be speaker_male_ja or speaker_female_ja`);
      continue;
    }
    if (!containsJapaneseCharacters(jaStep.text)) {
      diagnostics.push(`/sections/1/steps/${index + 1}/text must contain Japanese characters`);
    }
    if (containsLatinLetters(jaStep.text)) {
      diagnostics.push(`/sections/1/steps/${index + 1}/text Japanese sentence must not contain English letters`);
    }
    for (const term of PROGRESSIVE_FORBIDDEN_JAPANESE_META_TERMS) {
      if (String(jaStep.text || "").includes(term)) {
        diagnostics.push(`/sections/1/steps/${index + 1}/text must not include Japanese grammar-meta term: ${term}`);
      }
    }
    if (containsJapaneseCharacters(jaStep.text) && containsLatinLetters(jaStep.text)) {
      diagnostics.push(`/sections/1/steps/${index + 1}/text mixed-language spoken segments are not allowed; split by language`);
    }
    if (jaStep.repeatCount !== 2) {
      diagnostics.push(`/sections/1/steps/${index + 1}/repeatCount must be 2 for progressive sentence item ${pair + 1}`);
    }
    if (Number(jaStep.pauseAfterMs) <= 0) {
      diagnostics.push(`/sections/1/steps/${index + 1}/pauseAfterMs must be > 0 for progressive sentence item ${pair + 1}`);
    }
  }
}

function validateTextbookIntroOrOutro(section, sectionIndex, diagnostics) {
  const steps = Array.isArray(section && section.steps) ? section.steps : [];
  if (steps.length !== 2) {
    diagnostics.push(`/sections/${sectionIndex}/steps must contain exactly 2 steps: English narrator then Japanese speaker`);
    return;
  }

  const stepEn = steps[0] || {};
  const stepJa = steps[1] || {};

  if (stepEn.role !== "narrator_en" || !containsLatinLetters(stepEn.text) || containsJapaneseCharacters(stepEn.text)) {
    diagnostics.push(`/sections/${sectionIndex}/steps/0 must be English narrator text only`);
  }

  if (!isJapaneseSpeakerRole(stepJa.role) || !containsJapaneseCharacters(stepJa.text) || containsLatinLetters(stepJa.text)) {
    diagnostics.push(`/sections/${sectionIndex}/steps/1 must be Japanese speaker text only`);
  }
}

function validateTextbookPracticePattern(section, sectionIndex, diagnostics) {
  const steps = Array.isArray(section && section.steps) ? section.steps : [];

  if (!steps.length) {
    diagnostics.push(`/sections/${sectionIndex}/steps must contain at least one practice item`);
    return;
  }

  const looksTransformation = steps.length % 3 === 0;
  const looksUsage = steps.length % 2 === 0;

  if (!looksTransformation && !looksUsage) {
    diagnostics.push(`/sections/${sectionIndex}/steps must use a consistent transformation (3-step) or usage (2-step) pattern`);
    return;
  }

  const transformationErrors = [];
  if (looksTransformation) {
    for (let index = 0; index < steps.length; index += 3) {
      const meaning = steps[index] || {};
      const prompt = steps[index + 1] || {};
      const answer = steps[index + 2] || {};

      if (meaning.role !== "narrator_en" || containsJapaneseCharacters(meaning.text) || !containsLatinLetters(meaning.text)) {
        transformationErrors.push(`/sections/${sectionIndex}/steps/${index} must be English meaning text under narrator_en`);
      }
      if (!isJapaneseSpeakerRole(prompt.role) || !containsJapaneseCharacters(prompt.text)) {
        transformationErrors.push(`/sections/${sectionIndex}/steps/${index + 1} must be Japanese input sentence`);
      }
      if (!prompt.expectsLearnerResponse || Number(prompt.pauseAfterMs) <= 0) {
        transformationErrors.push(`/sections/${sectionIndex}/steps/${index + 1} must include a thinking pause`);
      }
      if (!isJapaneseSpeakerRole(answer.role) || !containsJapaneseCharacters(answer.text)) {
        transformationErrors.push(`/sections/${sectionIndex}/steps/${index + 2} must be Japanese output sentence`);
      }
      if (answer.interaction !== "repeat") {
        transformationErrors.push(`/sections/${sectionIndex}/steps/${index + 2}/interaction must be repeat`);
      }
      if (answer.repeatCount !== 2) {
        transformationErrors.push(`/sections/${sectionIndex}/steps/${index + 2}/repeatCount must be 2 to represent repeated output sentence`);
      }
      if (!answer.expectsLearnerResponse || Number(answer.pauseAfterMs) <= 0) {
        transformationErrors.push(`/sections/${sectionIndex}/steps/${index + 2} must include repetition pause`);
      }
    }
  }

  const usageErrors = [];
  if (looksUsage) {
    for (let index = 0; index < steps.length; index += 2) {
      const meaning = steps[index] || {};
      const answer = steps[index + 1] || {};

      if (meaning.role !== "narrator_en" || containsJapaneseCharacters(meaning.text) || !containsLatinLetters(meaning.text)) {
        usageErrors.push(`/sections/${sectionIndex}/steps/${index} must be English meaning text under narrator_en`);
      }
      if (!isJapaneseSpeakerRole(answer.role) || !containsJapaneseCharacters(answer.text)) {
        usageErrors.push(`/sections/${sectionIndex}/steps/${index + 1} must be Japanese sentence`);
      }
      if (answer.interaction !== "repeat") {
        usageErrors.push(`/sections/${sectionIndex}/steps/${index + 1}/interaction must be repeat`);
      }
      if (answer.repeatCount !== 2) {
        usageErrors.push(`/sections/${sectionIndex}/steps/${index + 1}/repeatCount must be 2 to represent repeated sentence playback`);
      }
      if (!answer.expectsLearnerResponse || Number(answer.pauseAfterMs) <= 0) {
        usageErrors.push(`/sections/${sectionIndex}/steps/${index + 1} must include repetition pause`);
      }
    }
  }

  if (looksTransformation && transformationErrors.length === 0) {
    return;
  }
  if (looksUsage && usageErrors.length === 0) {
    return;
  }

  const merged = [];
  if (looksTransformation) {
    merged.push(...transformationErrors);
  }
  if (looksUsage) {
    merged.push(...usageErrors);
  }

  if (merged.length) {
    diagnostics.push(...merged);
  } else {
    diagnostics.push(`/sections/${sectionIndex}/steps must use a consistent transformation (3-step) or usage (2-step) pattern`);
  }
}

function validateTextbookExerciseDrillSections(episode) {
  const sections = Array.isArray(episode && episode.sections) ? episode.sections : [];
  if (sections.length !== TEXTBOOK_EXERCISE_DRILL_SECTION_ORDER.length) {
    return {
      valid: false,
      diagnostics: [
        `/sections must contain exactly ${TEXTBOOK_EXERCISE_DRILL_SECTION_ORDER.length} sections for textbook_exercise_drill`
      ]
    };
  }

  const diagnostics = [];
  for (let index = 0; index < TEXTBOOK_EXERCISE_DRILL_SECTION_ORDER.length; index += 1) {
    const expectedType = TEXTBOOK_EXERCISE_DRILL_SECTION_ORDER[index];
    const section = sections[index] || {};
    if (section.type !== expectedType) {
      diagnostics.push(`/sections/${index}/type must be ${expectedType}`);
    }
  }

  validateTextbookIntroOrOutro(sections[0] || {}, 0, diagnostics);
  validateTextbookPracticePattern(sections[1] || {}, 1, diagnostics);
  validateTextbookIntroOrOutro(sections[2] || {}, 2, diagnostics);

  const allSteps = sections.flatMap((section) => Array.isArray(section.steps) ? section.steps : []);
  for (let index = 0; index < allSteps.length; index += 1) {
    const step = allSteps[index] || {};
    const text = String(step.text || "");
    if (step.role === "narrator_en" && containsJapaneseCharacters(text)) {
      diagnostics.push(`/steps/${index}/text narrator_en steps must not contain Japanese text`);
    }
    if (isJapaneseSpeakerRole(step.role) && containsLatinLetters(text)) {
      diagnostics.push(`/steps/${index}/text Japanese speaker steps must not contain English letters`);
    }
  }

  if (diagnostics.length > 0) {
    return { valid: false, diagnostics };
  }

  return { valid: true, diagnostics: [] };
}

function validateEpisodeV1(episode) {
  const ok = validate(episode);
  if (!ok) {
    return {
      valid: false,
      errorCodes: ["EPISODE_CONTRACT_INVALID"],
      diagnostics: (validate.errors || []).map((err) => `${err.instancePath || "/"} ${err.message}`)
    };
  }

  const canonicalType = String((episode && episode.episode_type) || "").trim();
  let sectionValidation;
  if (canonicalType === "progressive_grammar_drill") {
    sectionValidation = validateProgressiveGrammarDrillSections(episode);
  } else if (canonicalType === "textbook_exercise_drill") {
    sectionValidation = validateTextbookExerciseDrillSections(episode);
  } else {
    sectionValidation = validateShadowingMarathonSections(episode);
  }

  if (!sectionValidation.valid) {
    return {
      valid: false,
      errorCodes: ["EPISODE_CONTRACT_INVALID"],
      diagnostics: sectionValidation.diagnostics
    };
  }

  return { valid: true, errorCodes: [], diagnostics: [] };
}

module.exports = {
  EPISODE_FORMAT_VERSION,
  EPISODE_CANONICAL_FORMAT,
  EPISODE_CANONICAL_TYPE,
  EPISODE_CANONICAL_TYPES,
  EPISODE_TYPES,
  SHADOWING_MARATHON_SECTION_ORDER,
  PROGRESSIVE_GRAMMAR_DRILL_SECTION_ORDER,
  TEXTBOOK_EXERCISE_DRILL_SECTION_ORDER,
  EPISODE_ROLES,
  EPISODE_INTERACTIONS,
  buildEpisodeStep,
  buildEpisodeSection,
  buildEpisodeV1,
  buildCanonicalEpisodeV1,
  validateEpisodeV1,
  episodeSchema
};
