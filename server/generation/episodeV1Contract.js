"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Ajv2020 = require("ajv/dist/2020");
const { detectJapaneseMetaLanguage, detectRussianMeaningProblem } = require("./progressiveSentencePolicy");
const { detectRussianStudyInstruction, detectEnglishInRussian } = require("./dialoguePracticeStructuredValidator");
const { isValidReadingKana } = require("./japaneseTextPolicy");
const { isDeepStrictEqual } = require("node:util");
const {
  compileOwnTextMemorization,
  OWN_TEXT_VOICE_INSTRUCTION_REVISION
} = require("./ownTextMemorizationCompiler");
const {
  SECTION_ORDER: ACTIVE_PRODUCTION_DRILL_SECTION_ORDER,
  PRODUCTION_WINDOW,
  REPEAT_WINDOW,
  detectCueProblem,
  detectModelProblem
} = require("./activeProductionDrillPolicy");

const EPISODE_FORMAT_VERSION = "episode_v1";
const EPISODE_CANONICAL_FORMAT = "podcast_drill";
const EPISODE_CANONICAL_TYPE = "dialogue_practice";
const EPISODE_CANONICAL_TYPES = [
  "dialogue_practice",
  "shadowing_marathon",
  "progressive_grammar_drill",
  "transformation_drill",
  "textbook_exercise_drill",
  "vocabulary_drill",
  "guided_grammar_lesson",
  "active_production_drill",
  "own_text_memorization"
];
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
const GUIDED_GRAMMAR_LESSON_SECTION_ORDER = [
  "brief_intro",
  "guided_warmup",
  "recognition_drill",
  "production_drill",
  "contrast_or_variation_drill",
  "dialogue_recognition",
  "dialogue_repeat",
  "dialogue_shadowing",
  "listening_quiz",
  "brief_outro"
];
// narrator_ru is the real Russian narrator role. It is optional for every
// pre-existing episode type, so older episodes stay valid unchanged.
const EPISODE_ROLES = ["narrator_en", "narrator_ru", "speaker_male_ja", "speaker_female_ja"];
const EPISODE_INTERACTIONS = ["listen", "repeat", "answer", "shadow"];
const LEGACY_SECTION_NAMES = [
  "vocabulary_warmup",
  "grammar_sandwich",
  "flowing_dialogue",
  "active_challenge",
  "outro_challenge"
];
const FINAL_NARRATOR_ACTION_WORD_RE = /\b(shadow|repeat|answer|say|respond|speak)\b/i;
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
    // Preserve source text exactly: leading/trailing/internal whitespace from the
    // source content survives unchanged. IDs and structural labels may be trimmed,
    // but the spoken/displayed text must not be normalized here.
    text: typeof source.text === "string" ? source.text : (source.text == null ? "" : String(source.text)),
    speechText: typeof source.speechText === "undefined" ? null : source.speechText,
    pronunciation_kana: typeof source.pronunciation_kana === "undefined" ? null : source.pronunciation_kana,
    chunkType: source.chunkType || "sentence",
    repeatCount: Number.isInteger(source.repeatCount) ? source.repeatCount : 1,
    pauseAfterMs: Number.isInteger(source.pauseAfterMs) ? source.pauseAfterMs : 0,
    synthesisSpeed: Number.isFinite(source.synthesisSpeed) ? source.synthesisSpeed : 1,
    interaction: source.interaction || "listen",
    expectsLearnerResponse: Boolean(source.expectsLearnerResponse),
    pausePromptLabel: typeof source.pausePromptLabel === "undefined" ? null : source.pausePromptLabel,
    grammarEvidenceSpansJa: Array.isArray(source.grammarEvidenceSpansJa)
      ? source.grammarEvidenceSpansJa.map((span) => String(span || "")).filter(Boolean)
      : [],
    // Structured transformation-practice provenance. These survive the contract
    // whitelist so downstream validation can verify each cue/item against its
    // authoritative source section without parsing step IDs.
    ...(typeof source.sourceSectionId === "string" && source.sourceSectionId.trim()
      ? { sourceSectionId: source.sourceSectionId.trim() }
      : {}),
    ...(typeof source.sourceSectionObjective === "string" && source.sourceSectionObjective.trim()
      ? { sourceSectionObjective: source.sourceSectionObjective }
      : {}),
    ...(Number.isInteger(source.sourceIndex) && source.sourceIndex >= 1
      ? { sourceIndex: source.sourceIndex }
      : {})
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
      // narrator_ru is written only when the source declares it, so episodes
      // produced by the existing formats keep their exact speakerMap shape.
      ...(source.speakerMap && Object.prototype.hasOwnProperty.call(source.speakerMap, "narrator_ru")
        ? { narrator_ru: source.speakerMap.narrator_ru }
        : {}),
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
  if (Object.prototype.hasOwnProperty.call(source, "ownTextMemorization")) {
    episode.ownTextMemorization = source.ownTextMemorization;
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

function containsCyrillicLetters(text) {
  return /[\u0400-\u04FF]/.test(String(text || ""));
}

function containsLatinLetters(text) {
  return /[A-Za-z]/.test(String(text || ""));
}

function validateOwnTextMemorizationSections(episode) {
  const diagnostics = [];
  const metadata = episode.ownTextMemorization;
  if (!metadata || typeof metadata.source !== "string" || !metadata.source.trim()) {
    diagnostics.push("/ownTextMemorization/source must be the non-empty confirmed Japanese source");
    return { valid: false, diagnostics };
  }

  if (!Array.isArray(metadata.sentences) || !Array.isArray(metadata.paragraphs)) {
    return { valid: false, diagnostics: ["/ownTextMemorization must include the confirmed sentence and paragraph maps"] };
  }
  const meanings = metadata.confirmedMeanings && typeof metadata.confirmedMeanings === "object"
    ? metadata.confirmedMeanings
    : {};
  const hints = {};
  for (const sentence of metadata.sentences) {
    if (!sentence || typeof sentence.id !== "string" || typeof sentence.meaning !== "string") {
      return { valid: false, diagnostics: ["/ownTextMemorization/sentences contains an invalid entry"] };
    }
  }
  for (const paragraph of metadata.paragraphs) {
    if (!paragraph || typeof paragraph.id !== "string" || typeof paragraph.hint !== "string") {
      return { valid: false, diagnostics: ["/ownTextMemorization/paragraphs contains an invalid entry"] };
    }
    hints[paragraph.id] = paragraph.hint;
  }
  const voiceInstructionRevision = metadata.voiceInstructionRevision;
  const legacyPlan = typeof voiceInstructionRevision === "undefined";
  if (!legacyPlan && voiceInstructionRevision !== OWN_TEXT_VOICE_INSTRUCTION_REVISION) {
    return {
      valid: false,
      diagnostics: ["/ownTextMemorization/voiceInstructionRevision is unknown"]
    };
  }

  const compiled = compileOwnTextMemorization({
    input: { text: metadata.source, images: [] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: {
      confirmed: true,
      titleMode: metadata.titleMode,
      title: metadata.title,
      meanings,
      hints,
      sourceRevision: metadata.sourceRevision
    }
  }, {
    legacyPlan,
    fixedPausePolicy: !metadata.pausePolicy,
    pausePolicyData: metadata.pausePolicy
  });
  if (!compiled.ok) {
    return {
      valid: false,
      diagnostics: ["/ownTextMemorization does not describe a valid confirmed source plan"]
    };
  }

  const expected = buildEpisodeV1(compiled.episode);
  for (const field of [
    "formatVersion",
    "format",
    "episode_type",
    "title",
    "topic",
    "language",
    "learnerBoundary",
    "speakerMap",
    "sections",
    "generationWarnings",
    "ownTextMemorization"
  ]) {
    const actualValue = field === "sections"
      ? buildEpisodeV1(episode).sections
      : episode[field];
    if (!isDeepStrictEqual(actualValue, expected[field])) {
      diagnostics.push(`/${field} does not match the confirmed own-text plan`);
    }
  }
  return { valid: diagnostics.length === 0, diagnostics };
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

  validateRussianBoundarySection(sections[0] || {}, 0, "brief_intro", diagnostics);
  validateRussianBoundarySection(sections[4] || {}, 4, "brief_outro", diagnostics);

  const firstDialogue = sections[1] || {};
  const guided = sections[2] || {};
  const finalDialogue = sections[3] || {};

  const firstSteps = Array.isArray(firstDialogue.steps) ? firstDialogue.steps : [];
  const finalSteps = Array.isArray(finalDialogue.steps) ? finalDialogue.steps : [];
  const guidedSteps = Array.isArray(guided.steps) ? guided.steps : [];

  // Issue #73: the guided stage and the final full listen each open with one
  // short Russian stage announcement spoken immediately before the stage starts.
  // The brief_intro is the announcement of the first full listen, so sections 1
  // keeps Japanese-only lines with nothing spoken between them.
  validateRussianStageAnnouncementStep(guidedSteps[0], 2, diagnostics);
  validateRussianStageAnnouncementStep(finalSteps[0], 3, diagnostics);
  const finalLineSteps = finalSteps.slice(1);
  const guidedLineSteps = guidedSteps.slice(1);

  if (!firstSteps.length) {
    diagnostics.push("/sections/1/steps must contain Japanese dialogue lines");
  }
  if (firstSteps.length !== finalLineSteps.length) {
    diagnostics.push("/sections/3/steps must match /sections/1/steps line count exactly after the stage announcement");
  }

  for (let index = 0; index < firstSteps.length; index += 1) {
    const first = firstSteps[index] || {};
    const final = finalLineSteps[index] || {};
    const finalPos = index + 1;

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
      diagnostics.push(`/sections/3/steps/${finalPos}/role must be Japanese speaker role`);
    }
    if (final.interaction !== "listen" || final.expectsLearnerResponse !== false || Number(final.pauseAfterMs) !== 0) {
      diagnostics.push(`/sections/3/steps/${finalPos} must be listen-only with zero pause`);
    }
    if (Number(final.synthesisSpeed) < 0.99) {
      diagnostics.push(`/sections/3/steps/${finalPos}/synthesisSpeed must be natural speed`);
    }
    if (!containsJapaneseCharacters(final.text) || containsLatinLetters(final.text)) {
      diagnostics.push(`/sections/3/steps/${finalPos}/text must be Japanese-only`);
    }
    const finalMetaCode = detectJapaneseMetaLanguage(final.text);
    if (finalMetaCode) {
      diagnostics.push(`/sections/3/steps/${finalPos}/text must not include Japanese grammar-meta language (${finalMetaCode})`);
    }

    if (String(first.text || "").trim() !== String(final.text || "").trim()) {
      diagnostics.push(`/sections/3/steps/${finalPos}/text must match /sections/1/steps/${index}/text exactly`);
    }
    if (String(first.role || "") !== String(final.role || "")) {
      diagnostics.push(`/sections/3/steps/${finalPos}/role must match /sections/1/steps/${index}/role exactly`);
    }
  }

  if (guidedLineSteps.length !== (firstSteps.length * 3)) {
    diagnostics.push("/sections/2/steps must contain exactly 3 guided steps per dialogue line after the stage announcement");
  }

  for (let index = 0; index < firstSteps.length; index += 1) {
    const base = 1 + (index * 3);
    const cueStep = guidedSteps[base] || {};
    const jaClearStep = guidedSteps[base + 1] || {};
    const jaNaturalStep = guidedSteps[base + 2] || {};
    const source = firstSteps[index] || {};

    if (cueStep.role !== "narrator_ru") {
      diagnostics.push(`/sections/2/steps/${base}/role must be narrator_ru`);
    }
    // Any short Russian reply is a legitimate meaning ("Да."), so there is no
    // minimum length; the text only has to be Russian, free of Japanese and not
    // study narration. Faithfulness to the Japanese is the reviewer's job.
    if (!containsCyrillicLetters(cueStep.text) || containsJapaneseCharacters(cueStep.text) || detectEnglishInRussian(cueStep.text)) {
      diagnostics.push(`/sections/2/steps/${base}/text must be Russian-only meaning text`);
    } else if (detectRussianStudyInstruction(cueStep.text)) {
      diagnostics.push(`/sections/2/steps/${base}/text must be a translation of the line, not instruction text`);
    }
    if (cueStep.interaction !== "listen" || cueStep.expectsLearnerResponse !== false || Number(cueStep.pauseAfterMs) !== 0) {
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

  validateRussianBoundarySection(sections[0] || {}, 0, "brief_intro", diagnostics);
  validateProgressiveSentences(sections[1] || {}, episode, diagnostics);
  validateRussianBoundarySection(sections[2] || {}, 2, "brief_outro", diagnostics);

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

// Issue #73: the guided stage and the final full listen of Dialogue Practice
// each open with one short Russian stage announcement (narrator_ru, listen-only,
// zero pause) spoken immediately before the stage starts. It is an instruction,
// so the translation-cue rules do not apply to it.
function validateRussianStageAnnouncementStep(step, sectionIndex, diagnostics) {
  const announcement = step || {};
  if (announcement.role !== "narrator_ru") {
    diagnostics.push(`/sections/${sectionIndex}/steps/0/role must be narrator_ru stage announcement`);
  }
  if (!containsCyrillicLetters(announcement.text) || containsJapaneseCharacters(announcement.text) || containsLatinLetters(announcement.text)) {
    diagnostics.push(`/sections/${sectionIndex}/steps/0/text must be a Russian-only stage announcement`);
  }
  if (announcement.interaction !== "listen" || announcement.expectsLearnerResponse !== false || Number(announcement.pauseAfterMs) !== 0) {
    diagnostics.push(`/sections/${sectionIndex}/steps/0 must be listen-only with zero pause`);
  }
}

// Intro/outro of the Russian-narrated formats (Progressive Sentence Drill and
// Dialogue Practice) is a single Russian narrator step: no English, no Japanese
// meta-introduction, no second language repeating the same instruction.
function validateRussianBoundarySection(section, sectionIndex, expectedType, diagnostics) {
  const steps = Array.isArray(section && section.steps) ? section.steps : [];
  if (section.type !== expectedType) {
    diagnostics.push(`/sections/${sectionIndex}/type must be ${expectedType}`);
  }
  if (steps.length !== 1) {
    diagnostics.push(`/sections/${sectionIndex}/steps must contain exactly 1 Russian narrator step`);
    return;
  }

  const step = steps[0] || {};
  if (step.role !== "narrator_ru") {
    diagnostics.push(`/sections/${sectionIndex}/steps/0/role must be narrator_ru`);
  }
  if (!containsCyrillicLetters(step.text) || containsJapaneseCharacters(step.text) || containsLatinLetters(step.text)) {
    diagnostics.push(`/sections/${sectionIndex}/steps/0/text must be Russian narrator text only`);
  }
}

function validateProgressiveSentences(section, episode, diagnostics) {
  const steps = Array.isArray(section && section.steps) ? section.steps : [];
  if (steps.length === 0 || steps.length % 3 !== 0) {
    diagnostics.push("/sections/1/steps must follow 3-step pattern: Russian cue, Japanese clear/slower, Japanese natural");
    return;
  }

  const seenPairKeys = new Set();

  for (let index = 0; index < steps.length; index += 3) {
    const pair = Math.floor(index / 3);
    const cueStep = steps[index] || {};
    const jaClearStep = steps[index + 1] || {};
    const jaNaturalStep = steps[index + 2] || {};

    if (cueStep.role !== "narrator_ru") {
      diagnostics.push(`/sections/1/steps/${index}/role must be narrator_ru`);
    }
    const cueProblem = detectRussianMeaningProblem(cueStep.text);
    if (cueProblem === "meaning_not_russian") {
      diagnostics.push(`/sections/1/steps/${index}/text must be Russian meaning text`);
    } else if (cueProblem === "meaning_contains_japanese") {
      diagnostics.push(`/sections/1/steps/${index}/text narrator_ru steps must not contain Japanese text`);
    } else if (cueProblem === "meaning_is_instruction") {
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
    // Grammar presence is validated strictly against the reviewer-approved
    // evidence spans carried on the step. Every accepted pair must carry at
    // least one non-empty reviewed span; the clear and natural steps must carry
    // identical spans; and every span must be an exact substring of the
    // sentence. There is no fallback to the raw planner grammar target.
    const clearSpans = Array.isArray(jaClearStep.grammarEvidenceSpansJa)
      ? jaClearStep.grammarEvidenceSpansJa.map((span) => String(span || "").trim()).filter(Boolean)
      : [];
    const naturalSpans = Array.isArray(jaNaturalStep.grammarEvidenceSpansJa)
      ? jaNaturalStep.grammarEvidenceSpansJa.map((span) => String(span || "").trim()).filter(Boolean)
      : [];
    if (clearSpans.length === 0) {
      diagnostics.push(`/sections/1/steps/${index + 1}/grammarEvidenceSpansJa must contain at least one reviewed grammar evidence span`);
    }
    if (
      naturalSpans.length !== clearSpans.length
      || naturalSpans.some((span, spanIndex) => span !== clearSpans[spanIndex])
    ) {
      diagnostics.push(`/sections/1/steps/${index + 2}/grammarEvidenceSpansJa must match the clear step's approved spans exactly`);
    }
    for (const span of clearSpans) {
      if (!clearText.includes(span)) {
        diagnostics.push(`/sections/1/steps/${index + 1}/text must contain the approved grammar evidence span`);
      }
      if (!naturalText.includes(span)) {
        diagnostics.push(`/sections/1/steps/${index + 2}/text must contain the approved grammar evidence span`);
      }
    }

    const pairKey = `${String(cueStep.text || "").trim()}::${clearText}`;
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
  const allSteps = Array.isArray(section && section.steps) ? section.steps : [];
  const isCueStep = (step) => String(step && step.id || "").startsWith("tp-section-");

  // Walk the practice steps in their actual emitted order. Deterministic
  // multi-section cue steps (id "tp-section-N") announce each contiguous source
  // section; they are NOT stripped out and ignored. Instead their placement is
  // validated against the surrounding transformation items: a cue must sit at an
  // item boundary (immediately before a 4-step item), never inside one, its id
  // must be unique, and its ordinal must strictly increase so the audible A/B/C
  // grouping matches the source-section order. A non-contiguous repeated section
  // would reuse or lower an ordinal and therefore fail closed here.
  const seenCueIds = new Set();
  let lastCueOrdinal = 0;
  const practiceGroups = [];

  let ptr = 0;
  while (ptr < allSteps.length) {
    const step = allSteps[ptr] || {};
    if (isCueStep(step)) {
      if (step.role !== "narrator_en" || containsJapaneseCharacters(step.text) || !containsLatinLetters(step.text)) {
        diagnostics.push(`/sections/${sectionIndex}/steps/${ptr} section cue must be English-only narrator`);
      }
      if (step.interaction !== "listen" || step.expectsLearnerResponse !== false || Number(step.pauseAfterMs) !== 0) {
        diagnostics.push(`/sections/${sectionIndex}/steps/${ptr} section cue must be listen-only with zero pause`);
      }
      const cueId = String(step.id || "");
      if (seenCueIds.has(cueId)) {
        diagnostics.push(`/sections/${sectionIndex}/steps/${ptr} section cue id must be unique`);
      }
      seenCueIds.add(cueId);
      const ordinalMatch = cueId.match(/^tp-section-(\d+)$/);
      const ordinal = ordinalMatch ? Number(ordinalMatch[1]) : NaN;
      if (!Number.isInteger(ordinal) || ordinal <= lastCueOrdinal) {
        diagnostics.push(`/sections/${sectionIndex}/steps/${ptr} section cue ordinal must increase in source-section order`);
      } else {
        lastCueOrdinal = ordinal;
      }
      const next = allSteps[ptr + 1];
      if (!next || isCueStep(next)) {
        diagnostics.push(`/sections/${sectionIndex}/steps/${ptr} section cue must directly precede a transformation item`);
      }
      ptr += 1;
      continue;
    }

    // A non-cue step must be the head of a complete 4-step transformation item
    // with no cue interleaved inside it.
    if (ptr + 3 >= allSteps.length
      || isCueStep(allSteps[ptr + 1]) || isCueStep(allSteps[ptr + 2]) || isCueStep(allSteps[ptr + 3])) {
      diagnostics.push(`/sections/${sectionIndex}/steps/${ptr} must begin a complete 4-step transformation item`);
      ptr += 1;
      while (ptr < allSteps.length && !isCueStep(allSteps[ptr])) {
        ptr += 1;
      }
      continue;
    }
    practiceGroups.push(ptr);
    ptr += 4;
  }

  if (!practiceGroups.length) {
    diagnostics.push(`/sections/${sectionIndex}/steps must contain at least one practice item`);
    return;
  }

  // When section cues are present every source section must be announced,
  // including the first: the very first practice step must therefore be a cue.
  if (seenCueIds.size > 0 && !isCueStep(allSteps[0])) {
    diagnostics.push(`/sections/${sectionIndex}/steps a section cue must precede the first transformation item`);
  }

  // Structured provenance validation. Source-section provenance is carried on
  // first-class step fields (sourceSectionId / sourceSectionObjective /
  // sourceIndex), NOT recovered by parsing the "tp-section-N" cue id or item id.
  //
  // The check is triggered when the episode is sectioned at all — i.e. it carries
  // any section cue OR any step bearing provenance. This means provenance cannot
  // be bypassed by stripping the fields from the steps: the cues still mark the
  // episode as sectioned, so stripping the fields fails closed instead of
  // silently skipping the check.
  const hasStructuredProvenance = allSteps.some((step) => isCueStep(step))
    || allSteps.some((step) => step && typeof step.sourceSectionId === "string" && step.sourceSectionId);
  if (hasStructuredProvenance) {
    const headIndices = new Set(practiceGroups);
    const seenSectionRuns = new Set();
    let currentCue = null;
    let lastSourceIndex = 0;

    const provenanceComplete = (step) => step
      && typeof step.sourceSectionId === "string" && step.sourceSectionId
      && typeof step.sourceSectionObjective === "string" && step.sourceSectionObjective
      && Number.isInteger(step.sourceIndex) && step.sourceIndex >= 1;

    for (let i = 0; i < allSteps.length; i += 1) {
      const step = allSteps[i] || {};
      if (isCueStep(step)) {
        if (!provenanceComplete(step)) {
          diagnostics.push(`/sections/${sectionIndex}/steps/${i} section cue must carry complete provenance (sourceSectionId, sourceSectionObjective, sourceIndex>=1)`);
        }
        const cueSectionId = typeof step.sourceSectionId === "string" ? step.sourceSectionId : "";
        if (cueSectionId && seenSectionRuns.has(cueSectionId)) {
          diagnostics.push(`/sections/${sectionIndex}/steps/${i} source section ${cueSectionId} must not recur in a separate cue group`);
        }
        if (cueSectionId) {
          seenSectionRuns.add(cueSectionId);
        }
        currentCue = {
          index: i,
          sectionId: cueSectionId,
          objective: typeof step.sourceSectionObjective === "string" ? step.sourceSectionObjective : "",
          sourceIndex: Number.isInteger(step.sourceIndex) ? step.sourceIndex : null,
          firstItemSourceIndex: null
        };
        continue;
      }
      if (!headIndices.has(i)) {
        continue;
      }

      // Validate all four steps of the item, not just the head: every step must
      // carry complete provenance and the four must be byte-identical.
      const itemSteps = [allSteps[i], allSteps[i + 1], allSteps[i + 2], allSteps[i + 3]];
      let allComplete = true;
      for (let offset = 0; offset < itemSteps.length; offset += 1) {
        if (!provenanceComplete(itemSteps[offset])) {
          diagnostics.push(`/sections/${sectionIndex}/steps/${i + offset} transformation item step must carry complete provenance (sourceSectionId, sourceSectionObjective, sourceIndex>=1)`);
          allComplete = false;
        }
      }

      const head = itemSteps[0] || {};
      const headSectionId = typeof head.sourceSectionId === "string" ? head.sourceSectionId : "";
      const headObjective = typeof head.sourceSectionObjective === "string" ? head.sourceSectionObjective : "";
      const headSourceIndex = Number.isInteger(head.sourceIndex) ? head.sourceIndex : null;

      // The four steps must share identical provenance.
      for (let offset = 1; offset < itemSteps.length; offset += 1) {
        const s = itemSteps[offset] || {};
        if (String(s.sourceSectionId || "") !== headSectionId
          || String(s.sourceSectionObjective || "") !== headObjective
          || (Number.isInteger(s.sourceIndex) ? s.sourceIndex : null) !== headSourceIndex) {
          diagnostics.push(`/sections/${sectionIndex}/steps/${i + offset} item provenance must be identical across all four steps`);
        }
      }

      // Item must agree with its preceding cue on section id and objective.
      if (currentCue) {
        if (headSectionId && currentCue.sectionId && headSectionId !== currentCue.sectionId) {
          diagnostics.push(`/sections/${sectionIndex}/steps/${i} item sourceSectionId must match its preceding section cue`);
        }
        if (headObjective !== currentCue.objective) {
          diagnostics.push(`/sections/${sectionIndex}/steps/${i} item sourceSectionObjective must equal the preceding cue objective exactly`);
        }
        if (currentCue.firstItemSourceIndex === null) {
          currentCue.firstItemSourceIndex = headSourceIndex;
          // The cue's sourceIndex must equal the first item's sourceIndex.
          if (currentCue.sourceIndex !== headSourceIndex) {
            diagnostics.push(`/sections/${sectionIndex}/steps/${currentCue.index} section cue sourceIndex must equal its first item's sourceIndex`);
          }
        }
      } else {
        diagnostics.push(`/sections/${sectionIndex}/steps/${i} transformation item must be preceded by a section cue`);
      }

      // Global sourceIndex order: strictly increasing across all items, never
      // resetting when the section changes.
      if (headSourceIndex === null) {
        // already reported as incomplete provenance above
      } else if (headSourceIndex <= lastSourceIndex) {
        diagnostics.push(`/sections/${sectionIndex}/steps/${i} sourceIndex must increase globally in source order`);
      } else {
        lastSourceIndex = headSourceIndex;
      }

      if (!allComplete) {
        // continue scanning; diagnostics already recorded
      }
    }
  }

  const seenPairs = new Set();
  const seenAnswers = new Set();

  for (const index of practiceGroups) {
    const meaning = allSteps[index] || {};
    const source = allSteps[index + 1] || {};
    const clear = allSteps[index + 2] || {};
    const natural = allSteps[index + 3] || {};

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
      if (String(wordClear.chunkType || "") !== "phrase") {
        diagnostics.push(`/sections/1/steps/${index + 1}/chunkType must be phrase for Latin vocabulary display text`);
      }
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

// Guided grammar lesson topology.
//
// The ten canonical sections, their order, the Russian-only narration rule, and
// the three dialogue projections are all code-owned invariants. None of them is
// derived from the requested grammar, so this validator contains no knowledge of
// any particular construction.
function validateGuidedGrammarLessonSections(episode) {
  const sections = Array.isArray(episode && episode.sections) ? episode.sections : [];
  if (sections.length !== GUIDED_GRAMMAR_LESSON_SECTION_ORDER.length) {
    return {
      valid: false,
      diagnostics: [
        `/sections must contain exactly ${GUIDED_GRAMMAR_LESSON_SECTION_ORDER.length} sections for guided_grammar_lesson`
      ]
    };
  }

  const diagnostics = [];
  for (let index = 0; index < GUIDED_GRAMMAR_LESSON_SECTION_ORDER.length; index += 1) {
    const expected = GUIDED_GRAMMAR_LESSON_SECTION_ORDER[index];
    const section = sections[index] || {};
    if (section.type !== expected) {
      diagnostics.push(`/sections/${index}/type must be ${expected}`);
    }
    if (section.id !== expected) {
      diagnostics.push(`/sections/${index}/id must be ${expected}`);
    }
  }

  // No spoken English: the lesson uses the Russian narrator and Japanese
  // speakers only. The invariant is structural (role plus language), not
  // orthographic: Russian narration must actually be Russian, but it may still
  // cite a textbook name, a JLPT level, or a romanized form in Latin script.
  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex += 1) {
    const steps = Array.isArray(sections[sectionIndex] && sections[sectionIndex].steps)
      ? sections[sectionIndex].steps
      : [];
    for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
      const step = steps[stepIndex] || {};
      if (step.role === "narrator_en") {
        diagnostics.push(`/sections/${sectionIndex}/steps/${stepIndex}/role must not be narrator_en in guided_grammar_lesson`);
        continue;
      }
      if (step.role === "narrator_ru" && !containsCyrillicLetters(step.text)) {
        diagnostics.push(`/sections/${sectionIndex}/steps/${stepIndex}/text narrator_ru steps must contain Russian text`);
      }
    }
  }

  const dialogueSections = [5, 6, 7].map((index) => sections[index] || {});
  const japaneseLinesPerPass = dialogueSections.map((section) => getJapaneseSteps(section).map((step) => String(step.text || "")));
  const [recognitionLines, repeatLines, shadowingLines] = japaneseLinesPerPass;
  if (recognitionLines.length === 0) {
    diagnostics.push("/sections/5/steps must contain at least one Japanese dialogue line");
  }
  if (repeatLines.join("\u0000") !== recognitionLines.join("\u0000")) {
    diagnostics.push("/sections/6/steps must repeat the same Japanese dialogue lines in the same order");
  }
  if (shadowingLines.join("\u0000") !== recognitionLines.join("\u0000")) {
    diagnostics.push("/sections/7/steps must shadow the same Japanese dialogue lines in the same order");
  }

  // The repeat and shadowing passes carry no Russian translation of the lines:
  // only the single leading Russian instruction is allowed.
  for (const sectionIndex of [6, 7]) {
    const steps = Array.isArray(sections[sectionIndex] && sections[sectionIndex].steps)
      ? sections[sectionIndex].steps
      : [];
    for (let stepIndex = 1; stepIndex < steps.length; stepIndex += 1) {
      if ((steps[stepIndex] || {}).role === "narrator_ru") {
        diagnostics.push(`/sections/${sectionIndex}/steps/${stepIndex} must not interleave narration between dialogue lines`);
      }
    }
  }

  validateLearnerResponsePauseRules(sections, diagnostics);
  validateRoleLanguageRules(sections, diagnostics);

  if (diagnostics.length > 0) {
    return { valid: false, diagnostics };
  }

  return { valid: true, diagnostics: [] };
}

// Active Production Drill topology: Russian intro, then strict pairs of
// (Russian cue with a silent answer window, ONE Japanese model with a repeat
// pause), then Russian outro. The order itself is what prevents answer leakage:
// the only Japanese in the episode is a model, and each model comes after its own
// answer window. One Japanese voice is used so the voice cannot signal an answer.
function validateActiveProductionDrillSections(episode) {
  const sections = Array.isArray(episode && episode.sections) ? episode.sections : [];
  if (sections.length !== ACTIVE_PRODUCTION_DRILL_SECTION_ORDER.length) {
    return {
      valid: false,
      diagnostics: [
        `/sections must contain exactly ${ACTIVE_PRODUCTION_DRILL_SECTION_ORDER.length} sections for active_production_drill`
      ]
    };
  }

  const diagnostics = [];
  ACTIVE_PRODUCTION_DRILL_SECTION_ORDER.forEach((expectedType, index) => {
    if ((sections[index] || {}).type !== expectedType) {
      diagnostics.push(`/sections/${index}/type must be ${expectedType}`);
    }
  });

  validateRussianBoundarySection(sections[0] || {}, 0, "brief_intro", diagnostics);
  validateActiveProductionPractice(sections[1] || {}, diagnostics);
  validateRussianBoundarySection(sections[2] || {}, 2, "brief_outro", diagnostics);

  return { valid: diagnostics.length === 0, diagnostics };
}

function validateActiveProductionPractice(section, diagnostics) {
  const steps = Array.isArray(section && section.steps) ? section.steps : [];
  if (steps.length === 0 || steps.length % 2 !== 0) {
    diagnostics.push("/sections/1/steps must follow the 2-step pattern: Russian cue with answer window, Japanese model with repeat pause");
    return;
  }

  const seenCues = new Set();
  const seenModels = new Set();
  let modelRole = null;
  const inRange = (value, window) => Number.isInteger(value) && value >= window.minMs && value <= window.maxMs;

  for (let index = 0; index < steps.length; index += 2) {
    const cue = steps[index] || {};
    const model = steps[index + 1] || {};
    const at = (offset) => `/sections/1/steps/${index + offset}`;

    if (cue.repeatCount !== 1 || model.repeatCount !== 1) {
      diagnostics.push(`${at(0)} and ${at(1)} must be played once: the model is heard one time per item`);
    }
    if (cue.role !== "narrator_ru") {
      diagnostics.push(`${at(0)}/role must be narrator_ru`);
    }
    if (cue.interaction !== "answer" || cue.expectsLearnerResponse !== true) {
      diagnostics.push(`${at(0)} must be an answer window that expects a learner response`);
    }
    if (!inRange(cue.pauseAfterMs, PRODUCTION_WINDOW)) {
      diagnostics.push(`${at(0)}/pauseAfterMs must be a silent answer window of ${PRODUCTION_WINDOW.minMs}-${PRODUCTION_WINDOW.maxMs} ms`);
    }
    const cueProblem = detectCueProblem(cue.text);
    if (cueProblem) {
      diagnostics.push(`${at(0)}/text is not a valid Russian cue (${cueProblem})`);
    }
    // The spoken text of a cue must never carry Japanese: that would play the answer
    // inside the answer window.
    if (typeof cue.speechText === "string" && (containsJapaneseCharacters(cue.speechText) || !containsCyrillicLetters(cue.speechText))) {
      diagnostics.push(`${at(0)}/speechText must be Russian only`);
    }

    if (!isJapaneseSpeakerRole(model.role)) {
      diagnostics.push(`${at(1)}/role must be a Japanese speaker role`);
    } else if (modelRole === null) {
      modelRole = model.role;
    } else if (model.role !== modelRole) {
      diagnostics.push(`${at(1)}/role must be the same Japanese voice as every other model`);
    }
    if (model.interaction !== "repeat" || model.expectsLearnerResponse !== true) {
      diagnostics.push(`${at(1)} must be a repeat pause that expects a learner response`);
    }
    if (!inRange(model.pauseAfterMs, REPEAT_WINDOW)) {
      diagnostics.push(`${at(1)}/pauseAfterMs must be a repeat pause of ${REPEAT_WINDOW.minMs}-${REPEAT_WINDOW.maxMs} ms`);
    }
    const modelProblem = detectModelProblem(model.text);
    if (modelProblem) {
      diagnostics.push(`${at(1)}/text is not a valid Japanese model (${modelProblem})`);
    }

    const cueKey = String(cue.text || "").trim();
    const modelKey = String(model.text || "").trim();
    if (seenCues.has(cueKey) || seenModels.has(modelKey)) {
      diagnostics.push(`${at(0)} duplicates another production item`);
    }
    seenCues.add(cueKey);
    seenModels.add(modelKey);
  }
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
  if (canonicalType === "dialogue_practice") {
    sectionValidation = validateDialoguePracticeSections(episode);
  } else if (canonicalType === "progressive_grammar_drill") {
    sectionValidation = validateProgressiveGrammarDrillSections(episode);
  } else if (canonicalType === "textbook_exercise_drill" || canonicalType === "transformation_drill") {
    sectionValidation = validateTransformationDrillSections(episode);
  } else if (canonicalType === "vocabulary_drill") {
    sectionValidation = validateVocabularyDrillSections(episode);
  } else if (canonicalType === "guided_grammar_lesson") {
    sectionValidation = validateGuidedGrammarLessonSections(episode);
  } else if (canonicalType === "active_production_drill") {
    sectionValidation = validateActiveProductionDrillSections(episode);
  } else if (canonicalType === "own_text_memorization") {
    sectionValidation = validateOwnTextMemorizationSections(episode);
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
  GUIDED_GRAMMAR_LESSON_SECTION_ORDER,
  ACTIVE_PRODUCTION_DRILL_SECTION_ORDER,
  EPISODE_ROLES,
  EPISODE_INTERACTIONS,
  buildEpisodeStep,
  buildEpisodeSection,
  buildEpisodeV1,
  buildCanonicalEpisodeV1,
  validateEpisodeV1,
  episodeSchema
};
