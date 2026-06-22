"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Ajv2020 = require("ajv/dist/2020");
const { detectJapaneseMetaLanguage } = require("./progressiveSentencePolicy");
const { isValidReadingKana } = require("./japaneseTextPolicy");

const EPISODE_FORMAT_VERSION = "episode_v1";
const EPISODE_CANONICAL_FORMAT = "podcast_drill";
const EPISODE_CANONICAL_TYPE = "dialogue_practice";
const EPISODE_CANONICAL_TYPES = [
  "dialogue_practice",
  "shadowing_marathon",
  "progressive_grammar_drill",
  "transformation_drill",
  "textbook_exercise_drill",
  "vocabulary_drill"
];
// genericity-check: allow -- infrastructure literal per genericity policy
const EPISODE_TYPES = [EPISODE_CANONICAL_FORMAT];
const DIALOGUE_PRACTICE_SECTION_ORDER = [
  "brief_intro",
  "natural_dialogue_first",
  "guided_dialogue",
  "natural_dialogue_final",
  "brief_outro"
];
const SHADOWING_MARATHON_SECTION_ORDER = [
  "setup",
  "phrase_warmup",
  "sentence_build",
  "controlled_variation",
  "mini_dialogue",
  "final_natural_pass"
];
const PROGRESSIVE_GRAMMAR_DRILL_SECTION_ORDER = ["brief_intro", "progressive_sentences", "brief_outro"];
const TRANSFORMATION_DRILL_SECTION_ORDER = [
  "brief_intro",
  "transformation_practice",
  "brief_outro"
];
const VOCABULARY_DRILL_SECTION_ORDER = [
  "brief_intro",
  "vocabulary_practice",
  "brief_outro"
];
const EPISODE_ROLES = ["narrator_en", "speaker_male_ja", "speaker_female_ja"];
const EPISODE_INTERACTIONS = ["listen", "repeat", "answer", "shadow"];
const LEGACY_SECTION_NAMES = [
  // genericity-check: allow -- infrastructure literal per genericity policy
  "vocabulary_warmup",
  // genericity-check: allow -- infrastructure literal per genericity policy
  "grammar_sandwich",
  // genericity-check: allow -- infrastructure literal per genericity policy
  "flowing_dialogue",
  // genericity-check: allow -- infrastructure literal per genericity policy
  "active_challenge",
  // genericity-check: allow -- infrastructure literal per genericity policy
  "outro_challenge"
];
// genericity-check: allow -- infrastructure literal per genericity policy
const FINAL_NARRATOR_ACTION_WORD_RE = /\b(shadow|repeat|answer|say|respond|speak)\b/i;
// genericity-check: allow -- infrastructure literal per genericity policy
const PROGRESSIVE_FORBIDDEN_ENGLISH_INSTRUCTION_RE = /(let'?s start|i will add|now connect|use the same pattern|final line)/i;
const PROGRESSIVE_NATURAL_SPEED_MIN = 0.99;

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
    // genericity-check: allow -- infrastructure literal per genericity policy
    // genericity-check: allow -- infrastructure literal per genericity policy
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

function validateDialoguePracticeSections(episode) {
  const sections = Array.isArray(episode && episode.sections) ? episode.sections : [];
  if (sections.length !== DIALOGUE_PRACTICE_SECTION_ORDER.length) {
    return {
      valid: false,
      diagnostics: [
        `/sections must contain exactly ${DIALOGUE_PRACTICE_SECTION_ORDER.length} sections for dialogue_practice`
      ]
    };
  }

  const diagnostics = [];
  for (let index = 0; index < DIALOGUE_PRACTICE_SECTION_ORDER.length; index += 1) {
    const expectedType = DIALOGUE_PRACTICE_SECTION_ORDER[index];
    const section = sections[index] || {};
    if (section.type !== expectedType) {
      diagnostics.push(`/sections/${index}/type must be ${expectedType}`);
    }
  }

  validateProgressiveBoundarySection(sections[0] || {}, 0, "brief_intro", diagnostics);
  validateProgressiveBoundarySection(sections[4] || {}, 4, "brief_outro", diagnostics);

  const firstDialogue = sections[1] || {};
  const guided = sections[2] || {};
  const finalDialogue = sections[3] || {};

  const firstSteps = Array.isArray(firstDialogue.steps) ? firstDialogue.steps : [];
  const finalSteps = Array.isArray(finalDialogue.steps) ? finalDialogue.steps : [];
  const guidedSteps = Array.isArray(guided.steps) ? guided.steps : [];

  if (!firstSteps.length) {
    diagnostics.push("/sections/1/steps must contain Japanese dialogue lines");
  }
  if (firstSteps.length !== finalSteps.length) {
    diagnostics.push("/sections/3/steps must match /sections/1/steps line count exactly");
  }

  for (let index = 0; index < firstSteps.length; index += 1) {
    const first = firstSteps[index] || {};
    const final = finalSteps[index] || {};

    if (!isJapaneseSpeakerRole(first.role)) {
      diagnostics.push(`/sections/1/steps/${index}/role must be Japanese speaker role`);
    }
    if (first.interaction !== "listen" || first.expectsLearnerResponse !== false || Number(first.pauseAfterMs) !== 0) {
      diagnostics.push(`/sections/1/steps/${index} must be listen-only with zero pause`);
    }
    if (Number(first.synthesisSpeed) < 0.99) {
      diagnostics.push(`/sections/1/steps/${index}/synthesisSpeed must be natural speed`);
    }
    if (!containsJapaneseCharacters(first.text) || containsLatinLetters(first.text)) {
      diagnostics.push(`/sections/1/steps/${index}/text must be Japanese-only`);
    }
    const firstMetaCode = detectJapaneseMetaLanguage(first.text);
    if (firstMetaCode) {
      diagnostics.push(`/sections/1/steps/${index}/text must not include Japanese grammar-meta language (${firstMetaCode})`);
    }

    if (!isJapaneseSpeakerRole(final.role)) {
      diagnostics.push(`/sections/3/steps/${index}/role must be Japanese speaker role`);
    }
    if (final.interaction !== "listen" || final.expectsLearnerResponse !== false || Number(final.pauseAfterMs) !== 0) {
      diagnostics.push(`/sections/3/steps/${index} must be listen-only with zero pause`);
    }
    if (Number(final.synthesisSpeed) < 0.99) {
      diagnostics.push(`/sections/3/steps/${index}/synthesisSpeed must be natural speed`);
    }
    if (!containsJapaneseCharacters(final.text) || containsLatinLetters(final.text)) {
      diagnostics.push(`/sections/3/steps/${index}/text must be Japanese-only`);
    }
    const finalMetaCode = detectJapaneseMetaLanguage(final.text);
    if (finalMetaCode) {
      diagnostics.push(`/sections/3/steps/${index}/text must not include Japanese grammar-meta language (${finalMetaCode})`);
    }

    if (String(first.text || "").trim() !== String(final.text || "").trim()) {
      diagnostics.push(`/sections/3/steps/${index}/text must match /sections/1/steps/${index}/text exactly`);
    }
    if (String(first.role || "") !== String(final.role || "")) {
      diagnostics.push(`/sections/3/steps/${index}/role must match /sections/1/steps/${index}/role exactly`);
    }
  }

  if (guidedSteps.length !== (firstSteps.length * 3)) {
    diagnostics.push("/sections/2/steps must contain exactly 3 guided steps per dialogue line");
  }

  for (let index = 0; index < firstSteps.length; index += 1) {
    const base = index * 3;
    const enStep = guidedSteps[base] || {};
    const jaClearStep = guidedSteps[base + 1] || {};
    const jaNaturalStep = guidedSteps[base + 2] || {};
    const source = firstSteps[index] || {};

    if (enStep.role !== "narrator_en") {
      diagnostics.push(`/sections/2/steps/${base}/role must be narrator_en`);
    }
    if (!containsLatinLetters(enStep.text) || containsJapaneseCharacters(enStep.text)) {
      diagnostics.push(`/sections/2/steps/${base}/text must be English-only meaning text`);
    }
    if (enStep.interaction !== "listen" || enStep.expectsLearnerResponse !== false || Number(enStep.pauseAfterMs) !== 0) {
      diagnostics.push(`/sections/2/steps/${base} must be listen-only with zero pause`);
    }

    if (!isJapaneseSpeakerRole(jaClearStep.role)) {
      diagnostics.push(`/sections/2/steps/${base + 1}/role must be Japanese speaker role`);
    }
    if (!isJapaneseSpeakerRole(jaNaturalStep.role)) {
      diagnostics.push(`/sections/2/steps/${base + 2}/role must be Japanese speaker role`);
    }
    if (String(jaClearStep.role || "") !== String(source.role || "")) {
      diagnostics.push(`/sections/2/steps/${base + 1}/role must match natural dialogue source role`);
    }
    if (String(jaNaturalStep.role || "") !== String(source.role || "")) {
      diagnostics.push(`/sections/2/steps/${base + 2}/role must match natural dialogue source role`);
    }

    if (jaClearStep.interaction !== "repeat" || jaClearStep.expectsLearnerResponse !== true || Number(jaClearStep.pauseAfterMs) <= 0) {
      diagnostics.push(`/sections/2/steps/${base + 1} must be repeat with learner pause`);
    }
    if (jaNaturalStep.interaction !== "shadow" || jaNaturalStep.expectsLearnerResponse !== true || Number(jaNaturalStep.pauseAfterMs) <= 0) {
      diagnostics.push(`/sections/2/steps/${base + 2} must be shadow with learner pause`);
    }
    if (Number(jaClearStep.synthesisSpeed) >= PROGRESSIVE_NATURAL_SPEED_MIN) {
      diagnostics.push(`/sections/2/steps/${base + 1}/synthesisSpeed must be clear/slower`);
    }
    if (Number(jaNaturalStep.synthesisSpeed) < PROGRESSIVE_NATURAL_SPEED_MIN) {
      diagnostics.push(`/sections/2/steps/${base + 2}/synthesisSpeed must be natural speed`);
    }

    if (!containsJapaneseCharacters(jaClearStep.text) || containsLatinLetters(jaClearStep.text)) {
      diagnostics.push(`/sections/2/steps/${base + 1}/text must be Japanese-only`);
    }
    if (!containsJapaneseCharacters(jaNaturalStep.text) || containsLatinLetters(jaNaturalStep.text)) {
      diagnostics.push(`/sections/2/steps/${base + 2}/text must be Japanese-only`);
    }

    if (String(jaClearStep.text || "").trim() !== String(jaNaturalStep.text || "").trim()) {
      diagnostics.push(`/sections/2/steps/${base + 1}/text must match /sections/2/steps/${base + 2}/text exactly`);
    }
    if (String(jaClearStep.text || "").trim() !== String(source.text || "").trim()) {
      diagnostics.push(`/sections/2/steps/${base + 1}/text must match /sections/1/steps/${index}/text exactly`);
    }
    if (String(jaNaturalStep.text || "").trim() !== String(source.text || "").trim()) {
      diagnostics.push(`/sections/2/steps/${base + 2}/text must match /sections/1/steps/${index}/text exactly`);
    }

    const clearMetaCode = detectJapaneseMetaLanguage(jaClearStep.text);
    const naturalMetaCode = detectJapaneseMetaLanguage(jaNaturalStep.text);
    if (clearMetaCode) {
      diagnostics.push(`/sections/2/steps/${base + 1}/text must not include Japanese grammar-meta language (${clearMetaCode})`);
    }
    if (naturalMetaCode) {
      diagnostics.push(`/sections/2/steps/${base + 2}/text must not include Japanese grammar-meta language (${naturalMetaCode})`);
    }
  }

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
    // genericity-check: allow -- infrastructure literal per genericity policy
    // genericity-check: allow -- infrastructure literal per genericity policy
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
    // genericity-check: allow -- infrastructure literal per genericity policy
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

  validateProgressiveBoundarySection(sections[0] || {}, 0, "brief_intro", diagnostics);
  validateProgressiveSentences(sections[1] || {}, episode, diagnostics);
  validateProgressiveBoundarySection(sections[2] || {}, 2, "brief_outro", diagnostics);

  if (diagnostics.length > 0) {
    return { valid: false, diagnostics };
  }

  return { valid: true, diagnostics: [] };
}

function validateProgressiveBoundarySection(section, sectionIndex, expectedType, diagnostics) {
  const steps = Array.isArray(section && section.steps) ? section.steps : [];
  if (section.type !== expectedType) {
    diagnostics.push(`/sections/${sectionIndex}/type must be ${expectedType}`);
  }
  if (steps.length !== 2) {
    diagnostics.push(`/sections/${sectionIndex}/steps must contain exactly 2 steps: English narrator then Japanese speaker`);
    return;
  }

  const stepEn = steps[0] || {};
  const stepJa = steps[1] || {};

  if (stepEn.role !== "narrator_en") {
    diagnostics.push(`/sections/${sectionIndex}/steps/0/role must be narrator_en`);
  }
  if (!containsLatinLetters(stepEn.text) || containsJapaneseCharacters(stepEn.text)) {
    diagnostics.push(`/sections/${sectionIndex}/steps/0/text must be English narrator text only`);
  }

  if (!isJapaneseSpeakerRole(stepJa.role)) {
    diagnostics.push(`/sections/${sectionIndex}/steps/1/role must be speaker_male_ja or speaker_female_ja`);
  }
  if (!containsJapaneseCharacters(stepJa.text) || containsLatinLetters(stepJa.text)) {
    diagnostics.push(`/sections/${sectionIndex}/steps/1/text must be Japanese speaker text only`);
  }
}

function normalizeGrammarNeedles(grammarFocus) {
  const raw = String(grammarFocus || "").trim().replace(/\s+/g, "");
  const needles = (raw.match(/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFFгЂ…гѓ¶гѓјгЂњпЅћ]+/g) || [])
    .map((value) => String(value || "").trim())
    .filter(Boolean);
  const set = new Set(needles);
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (raw.includes("гЃџг‚Љ")) {
    set.add("гЃџг‚Љ");
  }
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (raw.includes("гЃЁгЃ„гЃ„")) {
    set.add("гЃЁгЃ„гЃ„");
  }
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (raw.includes("гЃџгЃ„")) {
    set.add("гЃџгЃ„");
  }
  return Array.from(set);
}

function sentenceUsesGrammarNeedle(text, needles) {
  const sentence = String(text || "").replace(/\s+/g, "");
  if (!sentence || !Array.isArray(needles) || needles.length === 0) {
    return true;
  }
  return needles.some((needle) => needle && sentence.includes(needle));
}

function validateProgressiveSentences(section, episode, diagnostics) {
  const steps = Array.isArray(section && section.steps) ? section.steps : [];
  if (steps.length === 0 || steps.length % 3 !== 0) {
    diagnostics.push("/sections/1/steps must follow 3-step pattern: English cue, Japanese clear/slower, Japanese natural");
    return;
  }

  const grammarNeedles = normalizeGrammarNeedles(
    episode && episode.learnerBoundary && episode.learnerBoundary.grammarFocus
  );
  const seenPairKeys = new Set();

  for (let index = 0; index < steps.length; index += 3) {
    const pair = Math.floor(index / 3);
    const enStep = steps[index] || {};
    const jaClearStep = steps[index + 1] || {};
    const jaNaturalStep = steps[index + 2] || {};

    if (enStep.role !== "narrator_en") {
      diagnostics.push(`/sections/1/steps/${index}/role must be narrator_en`);
    }
    if (!containsLatinLetters(enStep.text)) {
      diagnostics.push(`/sections/1/steps/${index}/text must be English meaning text`);
    }
    if (containsJapaneseCharacters(enStep.text)) {
      diagnostics.push(`/sections/1/steps/${index}/text narrator_en steps must not contain Japanese text`);
    }
    // genericity-check: allow -- infrastructure literal per genericity policy
    if (PROGRESSIVE_FORBIDDEN_ENGLISH_INSTRUCTION_RE.test(String(enStep.text || ""))) {
      diagnostics.push(`/sections/1/steps/${index}/text must be a direct meaning/translation, not instruction text`);
    }

    if (!isJapaneseSpeakerRole(jaClearStep.role)) {
      diagnostics.push(`/sections/1/steps/${index + 1}/role must be speaker_male_ja or speaker_female_ja`);
    }
    if (!isJapaneseSpeakerRole(jaNaturalStep.role)) {
      diagnostics.push(`/sections/1/steps/${index + 2}/role must be speaker_male_ja or speaker_female_ja`);
    }

    if (!containsJapaneseCharacters(jaClearStep.text)) {
      diagnostics.push(`/sections/1/steps/${index + 1}/text must contain Japanese characters`);
    }
    if (!containsJapaneseCharacters(jaNaturalStep.text)) {
      diagnostics.push(`/sections/1/steps/${index + 2}/text must contain Japanese characters`);
    }
    if (containsLatinLetters(jaClearStep.text)) {
      diagnostics.push(`/sections/1/steps/${index + 1}/text Japanese sentence must not contain English letters`);
    }
    if (containsLatinLetters(jaNaturalStep.text)) {
      diagnostics.push(`/sections/1/steps/${index + 2}/text Japanese sentence must not contain English letters`);
    }
    const clearMetaCode = detectJapaneseMetaLanguage(jaClearStep.text);
    const naturalMetaCode = detectJapaneseMetaLanguage(jaNaturalStep.text);
    if (clearMetaCode) {
      diagnostics.push(`/sections/1/steps/${index + 1}/text must not include Japanese grammar-meta language (${clearMetaCode})`);
    }
    if (naturalMetaCode) {
      diagnostics.push(`/sections/1/steps/${index + 2}/text must not include Japanese grammar-meta language (${naturalMetaCode})`);
    }
    if (containsJapaneseCharacters(jaClearStep.text) && containsLatinLetters(jaClearStep.text)) {
      diagnostics.push(`/sections/1/steps/${index + 1}/text mixed-language spoken segments are not allowed; split by language`);
    }
    if (containsJapaneseCharacters(jaNaturalStep.text) && containsLatinLetters(jaNaturalStep.text)) {
      diagnostics.push(`/sections/1/steps/${index + 2}/text mixed-language spoken segments are not allowed; split by language`);
    }

    const clearText = String(jaClearStep.text || "").trim();
    const naturalText = String(jaNaturalStep.text || "").trim();
    if (clearText !== naturalText) {
      diagnostics.push(`/sections/1/steps/${index + 1}/text must match /sections/1/steps/${index + 2}/text exactly`);
    }

    if (jaClearStep.interaction !== "repeat") {
      diagnostics.push(`/sections/1/steps/${index + 1}/interaction must be repeat`);
    }
    if (jaNaturalStep.interaction !== "shadow") {
      diagnostics.push(`/sections/1/steps/${index + 2}/interaction must be shadow`);
    }
    if (jaClearStep.expectsLearnerResponse !== true) {
      diagnostics.push(`/sections/1/steps/${index + 1}/expectsLearnerResponse must be true`);
    }
    if (jaNaturalStep.expectsLearnerResponse !== true) {
      diagnostics.push(`/sections/1/steps/${index + 2}/expectsLearnerResponse must be true`);
    }
    if (Number(jaClearStep.pauseAfterMs) <= 0) {
      diagnostics.push(`/sections/1/steps/${index + 1}/pauseAfterMs must be > 0 for progressive sentence item ${pair + 1}`);
    }
    if (Number(jaNaturalStep.pauseAfterMs) <= 0) {
      diagnostics.push(`/sections/1/steps/${index + 2}/pauseAfterMs must be > 0 for progressive sentence item ${pair + 1}`);
    }
    if (Number(jaClearStep.synthesisSpeed) >= PROGRESSIVE_NATURAL_SPEED_MIN) {
      diagnostics.push(`/sections/1/steps/${index + 1}/synthesisSpeed must be clear/slower than natural speed`);
    }
    if (Number(jaNaturalStep.synthesisSpeed) < PROGRESSIVE_NATURAL_SPEED_MIN) {
      diagnostics.push(`/sections/1/steps/${index + 2}/synthesisSpeed must be natural speed`);
    }
    if (!sentenceUsesGrammarNeedle(clearText, grammarNeedles)) {
      diagnostics.push(`/sections/1/steps/${index + 1}/text must include requested grammar target`);
    }

    const pairKey = `${String(enStep.text || "").trim()}::${clearText}`;
    if (seenPairKeys.has(pairKey)) {
      diagnostics.push(`/sections/1/steps/${index}/text and Japanese pair must be unique`);
    } else {
      seenPairKeys.add(pairKey);
    }
  }
}

function validateTransformationBoundarySection(section, sectionIndex, diagnostics) {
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
  if (stepEn.interaction !== "listen" || stepEn.expectsLearnerResponse !== false || Number(stepEn.pauseAfterMs) !== 0) {
    diagnostics.push(`/sections/${sectionIndex}/steps/0 must be listen-only with zero pause and no learner response`);
  }

  if (!isJapaneseSpeakerRole(stepJa.role) || !containsJapaneseCharacters(stepJa.text) || containsLatinLetters(stepJa.text)) {
    diagnostics.push(`/sections/${sectionIndex}/steps/1 must be Japanese speaker text only`);
  }
  if (stepJa.interaction !== "listen" || stepJa.expectsLearnerResponse !== false || Number(stepJa.pauseAfterMs) !== 0) {
    diagnostics.push(`/sections/${sectionIndex}/steps/1 must be listen-only with zero pause and no learner response`);
  }
}

function validateTransformationPracticePattern(section, sectionIndex, diagnostics) {
  const steps = Array.isArray(section && section.steps) ? section.steps : [];

  if (!steps.length) {
    diagnostics.push(`/sections/${sectionIndex}/steps must contain at least one practice item`);
    return;
  }

  if (steps.length % 4 !== 0) {
    diagnostics.push(`/sections/${sectionIndex}/steps must contain exactly 4 steps per transformation item`);
    return;
  }


  const seenPairs = new Set();
  const seenAnswers = new Set();

  for (let index = 0; index < steps.length; index += 4) {
    const meaning = steps[index] || {};
    const source = steps[index + 1] || {};
    const clear = steps[index + 2] || {};
    const natural = steps[index + 3] || {};

    if (meaning.role !== "narrator_en" || containsJapaneseCharacters(meaning.text) || !containsLatinLetters(meaning.text)) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${index} must be English-only narrator meaning`);
    }
    if (meaning.interaction !== "listen" || meaning.expectsLearnerResponse !== false || Number(meaning.pauseAfterMs) !== 0) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${index} must be listen-only with zero pause`);
    }

    if (!isJapaneseSpeakerRole(source.role) || !containsJapaneseCharacters(source.text) || containsLatinLetters(source.text)) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${index + 1} must be Japanese source prompt`);
    }
    if (source.interaction !== "answer" || source.expectsLearnerResponse !== true || Number(source.pauseAfterMs) <= 0) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${index + 1} must be answer with thinking pause`);
    }

    if (!isJapaneseSpeakerRole(clear.role) || !containsJapaneseCharacters(clear.text) || containsLatinLetters(clear.text)) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${index + 2} must be Japanese clear answer`);
    }
    if (clear.interaction !== "repeat" || clear.expectsLearnerResponse !== true || Number(clear.pauseAfterMs) <= 0) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${index + 2} must be repeat with learner pause`);
    }

    if (!isJapaneseSpeakerRole(natural.role) || !containsJapaneseCharacters(natural.text) || containsLatinLetters(natural.text)) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${index + 3} must be Japanese natural answer`);
    }
    if (natural.interaction !== "shadow" || natural.expectsLearnerResponse !== true || Number(natural.pauseAfterMs) <= 0) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${index + 3} must be shadow with learner pause`);
    }

    const clearText = String(clear.text || "").trim();
    const naturalText = String(natural.text || "").trim();
    const sourceText = String(source.text || "").trim();
    if (!clearText || clearText !== naturalText) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${index + 2}/text must match /sections/${sectionIndex}/steps/${index + 3}/text exactly`);
    }
    if (sourceText && clearText && sourceText === clearText) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${index + 1}/text source and answer text must differ`);
    }
    if (String(clear.role || "") !== String(natural.role || "")) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${index + 3}/role must match /sections/${sectionIndex}/steps/${index + 2}/role`);
    }
    if (Number(clear.synthesisSpeed) >= PROGRESSIVE_NATURAL_SPEED_MIN) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${index + 2}/synthesisSpeed must be clear/slower`);
    }
    if (Number(natural.synthesisSpeed) < PROGRESSIVE_NATURAL_SPEED_MIN) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${index + 3}/synthesisSpeed must be natural speed`);
    }

    const pairKey = `${sourceText}::${clearText}`;
    if (seenPairs.has(pairKey)) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${index + 1} source/answer pair must be unique`);
    }
    seenPairs.add(pairKey);
    if (seenAnswers.has(clearText)) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${index + 2} answer text must be unique`);
    }
    seenAnswers.add(clearText);
  }
}

function validateTransformationDrillSections(episode) {
  const sections = Array.isArray(episode && episode.sections) ? episode.sections : [];
  if (sections.length !== TRANSFORMATION_DRILL_SECTION_ORDER.length) {
    return {
      valid: false,
      diagnostics: [
        `/sections must contain exactly ${TRANSFORMATION_DRILL_SECTION_ORDER.length} sections for transformation_drill`
      ]
    };
  }

  const diagnostics = [];
  for (let index = 0; index < TRANSFORMATION_DRILL_SECTION_ORDER.length; index += 1) {
    const expectedType = TRANSFORMATION_DRILL_SECTION_ORDER[index];
    const section = sections[index] || {};
    if (section.type !== expectedType) {
      diagnostics.push(`/sections/${index}/type must be ${expectedType}`);
    }
  }

  validateTransformationBoundarySection(sections[0] || {}, 0, diagnostics);
  validateTransformationPracticePattern(sections[1] || {}, 1, diagnostics);
  validateTransformationBoundarySection(sections[2] || {}, 2, diagnostics);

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

function validateVocabularyDrillSections(episode) {
  const sections = Array.isArray(episode && episode.sections) ? episode.sections : [];
  if (sections.length !== VOCABULARY_DRILL_SECTION_ORDER.length) {
    return {
      valid: false,
      diagnostics: [
        `/sections must contain exactly ${VOCABULARY_DRILL_SECTION_ORDER.length} sections for vocabulary_drill`
      ]
    };
  }

  const diagnostics = [];
  for (let index = 0; index < VOCABULARY_DRILL_SECTION_ORDER.length; index += 1) {
    const expectedType = VOCABULARY_DRILL_SECTION_ORDER[index];
    const section = sections[index] || {};
    if (section.type !== expectedType) {
      diagnostics.push(`/sections/${index}/type must be ${expectedType}`);
    }
  }

  validateProgressiveBoundarySection(sections[0] || {}, 0, "brief_intro", diagnostics);
  validateProgressiveBoundarySection(sections[2] || {}, 2, "brief_outro", diagnostics);

  const practice = sections[1] || {};
  const steps = Array.isArray(practice.steps) ? practice.steps : [];
  if (steps.length < 9 || steps.length % 9 !== 0) {
    diagnostics.push("/sections/1/steps must contain 9-step groups per vocabulary item");
  }

  for (let index = 0; index + 8 < steps.length; index += 9) {
    const meaningEn = steps[index] || {};
    const wordClear = steps[index + 1] || {};
    const wordNatural = steps[index + 2] || {};
    const collocationMeaningEn = steps[index + 3] || {};
    const collocationClear = steps[index + 4] || {};
    const collocationNatural = steps[index + 5] || {};
    const exampleEn = steps[index + 6] || {};
    const exampleClear = steps[index + 7] || {};
    const exampleNatural = steps[index + 8] || {};

    const groupOffset = `/sections/1/steps/${index}`;

    if (meaningEn.role !== "narrator_en" || meaningEn.interaction !== "listen" || meaningEn.expectsLearnerResponse !== false) {
      diagnostics.push(`${groupOffset} must be English narrator listen step`);
    }
    if (collocationMeaningEn.role !== "narrator_en" || collocationMeaningEn.interaction !== "listen" || collocationMeaningEn.expectsLearnerResponse !== false) {
      diagnostics.push(`/sections/1/steps/${index + 3} must be English narrator listen step`);
    }
    if (exampleEn.role !== "narrator_en" || exampleEn.interaction !== "listen" || exampleEn.expectsLearnerResponse !== false) {
      diagnostics.push(`/sections/1/steps/${index + 6} must be English narrator listen step`);
    }

    const japanesePairs = [
      [wordClear, wordNatural, index + 1, index + 2],
      [collocationClear, collocationNatural, index + 4, index + 5],
      [exampleClear, exampleNatural, index + 7, index + 8]
    ];

    for (const pair of japanesePairs) {
      const clear = pair[0] || {};
      const natural = pair[1] || {};
      const clearIndex = pair[2];
      const naturalIndex = pair[3];

      if (!isJapaneseSpeakerRole(clear.role) || clear.interaction !== "repeat" || clear.expectsLearnerResponse !== true || Number(clear.pauseAfterMs) <= 0) {
        diagnostics.push(`/sections/1/steps/${clearIndex} must be Japanese clear repeat with learner pause`);
      }
      if (!isJapaneseSpeakerRole(natural.role) || natural.interaction !== "shadow" || natural.expectsLearnerResponse !== true || Number(natural.pauseAfterMs) <= 0) {
        diagnostics.push(`/sections/1/steps/${naturalIndex} must be Japanese natural shadow with learner pause`);
      }
      if (String(clear.text || "").trim() !== String(natural.text || "").trim()) {
        diagnostics.push(`/sections/1/steps/${naturalIndex}/text must match /sections/1/steps/${clearIndex}/text exactly`);
      }
      if (String(clear.role || "") !== String(natural.role || "")) {
        diagnostics.push(`/sections/1/steps/${naturalIndex}/role must match /sections/1/steps/${clearIndex}/role`);
      }
      if (Number(clear.synthesisSpeed) >= PROGRESSIVE_NATURAL_SPEED_MIN) {
        diagnostics.push(`/sections/1/steps/${clearIndex}/synthesisSpeed must be clear/slower`);
      }
      if (Number(natural.synthesisSpeed) < PROGRESSIVE_NATURAL_SPEED_MIN) {
        diagnostics.push(`/sections/1/steps/${naturalIndex}/synthesisSpeed must be natural speed`);
      }
    }

    const wordText = String(wordClear.text || "").trim();
    const wordNaturalText = String(wordNatural.text || "").trim();
    const wordHasLatin = containsLatinLetters(wordText) || containsLatinLetters(wordNaturalText);
    if (wordHasLatin) {
      // genericity-check: allow -- infrastructure literal per genericity policy
      if (String(wordClear.chunkType || "") !== "phrase") {
        diagnostics.push(`/sections/1/steps/${index + 1}/chunkType must be phrase for Latin vocabulary display text`);
      }
      // genericity-check: allow -- infrastructure literal per genericity policy
      if (String(wordNatural.chunkType || "") !== "phrase") {
        diagnostics.push(`/sections/1/steps/${index + 2}/chunkType must be phrase for Latin vocabulary display text`);
      }
      if (!isValidReadingKana(wordClear.pronunciation_kana)) {
        diagnostics.push(`/sections/1/steps/${index + 1}/pronunciation_kana must be valid kana for Latin vocabulary display text`);
      }
      if (!isValidReadingKana(wordNatural.pronunciation_kana)) {
        diagnostics.push(`/sections/1/steps/${index + 2}/pronunciation_kana must be valid kana for Latin vocabulary display text`);
      }
      if (String(wordClear.pronunciation_kana || "").trim() !== String(wordNatural.pronunciation_kana || "").trim()) {
        diagnostics.push(`/sections/1/steps/${index + 2}/pronunciation_kana must match /sections/1/steps/${index + 1}/pronunciation_kana exactly`);
      }
    }

    const sentencePairs = [
      [collocationClear, collocationNatural, index + 4, index + 5],
      [exampleClear, exampleNatural, index + 7, index + 8]
    ];

    for (const [clear, natural, clearIndex, naturalIndex] of sentencePairs) {
      const clearText = String(clear.text || "").trim();
      const naturalText = String(natural.text || "").trim();
      const hasLatinDisplay = containsLatinLetters(clearText) || containsLatinLetters(naturalText);
      if (!hasLatinDisplay) {
        continue;
      }

      const clearSpeechText = String(clear.speechText || "").trim();
      const naturalSpeechText = String(natural.speechText || "").trim();

      if (!clearSpeechText) {
        diagnostics.push(`/sections/1/steps/${clearIndex}/speechText is required when Japanese display text contains Latin letters`);
      }
      if (!naturalSpeechText) {
        diagnostics.push(`/sections/1/steps/${naturalIndex}/speechText is required when Japanese display text contains Latin letters`);
      }
      if (clearSpeechText && !containsJapaneseCharacters(clearSpeechText)) {
        diagnostics.push(`/sections/1/steps/${clearIndex}/speechText must contain Japanese characters`);
      }
      if (naturalSpeechText && !containsJapaneseCharacters(naturalSpeechText)) {
        diagnostics.push(`/sections/1/steps/${naturalIndex}/speechText must contain Japanese characters`);
      }
      if (containsLatinLetters(clearSpeechText)) {
        diagnostics.push(`/sections/1/steps/${clearIndex}/speechText must not contain unresolved Latin letters`);
      }
      if (containsLatinLetters(naturalSpeechText)) {
        diagnostics.push(`/sections/1/steps/${naturalIndex}/speechText must not contain unresolved Latin letters`);
      }
      if (clearSpeechText !== naturalSpeechText) {
        diagnostics.push(`/sections/1/steps/${naturalIndex}/speechText must match /sections/1/steps/${clearIndex}/speechText exactly`);
      }
    }
  }

  const allSteps = sections.flatMap((section) => Array.isArray(section.steps) ? section.steps : []);
  for (let index = 0; index < allSteps.length; index += 1) {
    const step = allSteps[index] || {};
    const text = String(step.text || "");
    if (step.role === "narrator_en" && containsJapaneseCharacters(text)) {
      diagnostics.push(`/steps/${index}/text narrator_en steps must not contain Japanese text`);
    }
    if (isJapaneseSpeakerRole(step.role) && containsLatinLetters(text)) {
      const stepId = String(step.id || "");
      // genericity-check: allow -- infrastructure literal per genericity policy
      // genericity-check: allow -- infrastructure literal per genericity policy
      const isWordStep = /-word-(clear|natural)$/.test(stepId);
      const isSentenceStep = /-(collocation|example)-(clear|natural)$/.test(stepId);

      if (isWordStep) {
        if (!isValidReadingKana(step.pronunciation_kana)) {
          diagnostics.push(`/steps/${index}/pronunciation_kana is required and must be valid for Latin vocabulary display text`);
        }
      } else if (isSentenceStep) {
        const speechText = String(step.speechText || "").trim();
        if (!speechText) {
          diagnostics.push(`/steps/${index}/speechText is required when Japanese speaker vocabulary sentence text contains Latin letters`);
        } else {
          if (!containsJapaneseCharacters(speechText)) {
            diagnostics.push(`/steps/${index}/speechText must contain Japanese characters`);
          }
          if (containsLatinLetters(speechText)) {
            diagnostics.push(`/steps/${index}/speechText must not contain unresolved Latin letters`);
          }
        }
      } else {
        diagnostics.push(`/steps/${index}/text Japanese speaker steps must not contain English letters`);
      }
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
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (canonicalType === "dialogue_practice") {
    sectionValidation = validateDialoguePracticeSections(episode);
  // genericity-check: allow -- infrastructure literal per genericity policy
  } else if (canonicalType === "progressive_grammar_drill") {
    sectionValidation = validateProgressiveGrammarDrillSections(episode);
  // genericity-check: allow -- infrastructure literal per genericity policy
  // genericity-check: allow -- infrastructure literal per genericity policy
  } else if (canonicalType === "textbook_exercise_drill" || canonicalType === "transformation_drill") {
    sectionValidation = validateTransformationDrillSections(episode);
  // genericity-check: allow -- infrastructure literal per genericity policy
  } else if (canonicalType === "vocabulary_drill") {
    sectionValidation = validateVocabularyDrillSections(episode);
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
  DIALOGUE_PRACTICE_SECTION_ORDER,
  SHADOWING_MARATHON_SECTION_ORDER,
  PROGRESSIVE_GRAMMAR_DRILL_SECTION_ORDER,
  TRANSFORMATION_DRILL_SECTION_ORDER,
  VOCABULARY_DRILL_SECTION_ORDER,
  EPISODE_ROLES,
  EPISODE_INTERACTIONS,
  buildEpisodeStep,
  buildEpisodeSection,
  buildEpisodeV1,
  buildCanonicalEpisodeV1,
  validateEpisodeV1,
  episodeSchema
};
